const axios = require("axios");
const { config, sanitizeSecret } = require("./config");
const { getFirestore, admin } = require("./firebase");
const {
  buildTemplateBody,
  loadMessagingConfig,
  PROACTIVE_EVENT_TYPES,
} = require("./whatsappMessaging");
const { agentLog } = require("./debugLog");

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 800;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePhoneToE164Digits(phone) {
  let digits = String(phone ?? "").trim().replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }
  if (digits.length < 10) {
    throw new Error("Invalid customer phone number");
  }
  return digits;
}

function buildDeliveryNote(eventType, toDigits, recipientWaId, sendMode, messaging) {
  const business = messaging.businessDisplayPhone ?? "your business number";
  const parts = [];

  if (sendMode === "template") {
    parts.push(
      `Sent using approved template to +${toDigits}. Customer should see a message from WhatsApp Business +91 ${business}.`
    );
  } else {
    parts.push(
      `Sent as session text to +${toDigits}. In Live mode this only delivers if the customer messaged +91 ${business} within 24 hours.`
    );
  }

  if (recipientWaId && recipientWaId !== toDigits) {
    parts.push(`WhatsApp ID: ${recipientWaId}.`);
  }

  if (PROACTIVE_EVENT_TYPES.has(eventType) && sendMode === "text") {
    parts.push(
      "For reliable job updates, create Meta templates and set whatsapp_config/messaging in Firestore."
    );
  }

  return parts.join(" ");
}

function formatWhatsAppApiError(message, code) {
  const lower = String(message).toLowerCase();
  const isAuth =
    code === 190 ||
    code === 102 ||
    code === 401 ||
    lower.includes("authentication") ||
    lower.includes("access token") ||
    lower.includes("oauth") ||
    lower.includes("session has expired") ||
    lower.includes("invalid token");

  if (code === 131030) {
    return `${message} — Recipient not allowed. Add the customer as a test number (Development) or use Live mode.`;
  }
  if (code === 131047) {
    return `${message} — Outside 24-hour window. Use an approved Message Template or manual WhatsApp send.`;
  }
  if (code === 132000 || code === 132001 || lower.includes("template")) {
    return `${message} — Template missing or not approved in Meta WhatsApp Manager.`;
  }
  if (code === 131026) {
    return `${message} — Phone number may not be registered on WhatsApp.`;
  }

  if (!isAuth) {
    return message;
  }

  return (
    `${message} — Meta rejected the access token. ` +
    "Use a permanent System User token (whatsapp_business_messaging + whatsapp_business_management). " +
    "Update WHATSAPP_ACCESS_TOKEN on Render and redeploy."
  );
}

async function updateWhatsAppConfigStatus(patch) {
  await getFirestore()
    .collection("whatsapp_config")
    .doc("status")
    .set(
      {
        ...patch,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
}

async function writeWhatsAppLog(params) {
  const ref = getFirestore().collection("whatsapp_logs").doc();
  await ref.set({
    messageId: params.messageId,
    jobSheetId: params.jobSheetId,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
    messageContent: params.messageContent,
    status: params.status,
    sentAt: admin.firestore.FieldValue.serverTimestamp(),
    response: params.response ?? null,
    eventType: params.eventType,
    outboxId: params.outboxId ?? null,
    error: params.error ?? null,
    source: "RENDER_WHATSAPP_API",
  });
  return ref.id;
}

async function postToMeta(url, accessToken, body) {
  const { data } = await axios.post(url, body, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    timeout: 30000,
  });

  const messageId = data.messages?.[0]?.id ?? null;
  if (data.error) {
    return {
      data,
      messageId: null,
      error: data.error.message ?? "Meta API returned an error",
      code: data.error.code,
    };
  }
  if (!messageId) {
    return { data, messageId: null, error: "Meta API response missing message id" };
  }
  return { data, messageId };
}

function getWhatsAppSecrets() {
  return {
    accessToken: sanitizeSecret(config.whatsapp.accessToken),
    phoneNumberId: sanitizeSecret(config.whatsapp.phoneNumberId),
    wabaId: sanitizeSecret(config.whatsapp.wabaId),
  };
}

async function sendWhatsAppMessageCore(payload, secrets = getWhatsAppSecrets()) {
  const accessToken = secrets.accessToken;
  const phoneNumberId = secrets.phoneNumberId;
  const wabaId = secrets.wabaId;

  if (!accessToken || !phoneNumberId) {
    const err = "WhatsApp API is not configured (missing WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID)";
    await updateWhatsAppConfigStatus({
      connectionStatus: "not_configured",
      tokenStatus: "missing",
      lastApiResponse: err,
      phoneNumberId: phoneNumberId || "",
      wabaId: wabaId || "",
    });
    return { success: false, messageId: null, response: { error: err }, error: err };
  }

  if (accessToken.length < 50) {
    const err = formatWhatsAppApiError(
      "WHATSAPP_ACCESS_TOKEN looks too short or invalid (wrong value pasted?)"
    );
    await updateWhatsAppConfigStatus({
      connectionStatus: "error",
      tokenStatus: "invalid",
      lastApiResponse: err,
      phoneNumberId,
      wabaId: wabaId || "",
    });
    return { success: false, messageId: null, response: { error: err }, error: err };
  }

  const to = normalizePhoneToE164Digits(payload.customerPhone);
  const body = payload.messageContent?.trim();
  if (!body) {
    throw new Error("messageContent is required");
  }

  const messaging = await loadMessagingConfig();
  const eventType = payload.eventType ?? "manual";
  const templateConfig = messaging.templates[eventType];
  const useTemplate =
    messaging.proactiveUseTemplates &&
    PROACTIVE_EVENT_TYPES.has(eventType) &&
    templateConfig != null;

  const url = `https://graph.facebook.com/${config.graphApiVersion}/${phoneNumberId}/messages`;
  let lastError;
  let lastResponse;
  let lastCode;

  const attempts = [];
  if (useTemplate && templateConfig) {
    const templateBody = buildTemplateBody(templateConfig, payload);
    // #region agent log
    agentLog({
      hypothesisId: "H1",
      location: "whatsappSend.js:sendWhatsAppMessageCore",
      message: "template send attempt",
      data: {
        eventType,
        templateName: templateConfig.name,
        languageCode: templateConfig.languageCode,
        paramCount: templateConfig.bodyParameterFields?.length ?? 0,
        hasDeviceField: Boolean(payload.deviceDescription),
      },
    });
    // #endregion
    attempts.push({
      mode: "template",
      requestBody: { ...templateBody, to },
    });
  }
  attempts.push({
    mode: "text",
    requestBody: {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body },
    },
  });

  for (const { mode, requestBody } of attempts) {
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
      try {
        const result = await postToMeta(url, accessToken, requestBody);
        lastResponse = result.data;

        if (result.error) {
          lastError = formatWhatsAppApiError(result.error, result.code);
          lastCode = result.code;
          // #region agent log
          agentLog({
            hypothesisId: "H1",
            location: "whatsappSend.js:postToMeta",
            message: "meta api error",
            data: { mode, attempt, eventType, status: result.code, errorCode: lastCode },
          });
          // #endregion
          console.warn("WhatsApp API error", { mode, attempt, eventType, error: lastError });
          break;
        }

        const recipientWaId = result.data.contacts?.[0]?.wa_id ?? null;
        const deliveryNote = buildDeliveryNote(eventType, to, recipientWaId, mode, messaging);
        await updateWhatsAppConfigStatus({
          connectionStatus: "connected",
          tokenStatus: "configured",
          lastApiResponse: `Success (${mode}): ${result.messageId}`,
          phoneNumberId,
          wabaId: wabaId || "",
        });

        return {
          success: true,
          messageId: result.messageId,
          response: result.data,
          sendMode: mode,
          deliveryNote,
        };
      } catch (err) {
        const axErr = err;
        lastResponse = axErr.response?.data ?? { message: axErr.message };
        const metaMsg = axErr.response?.data?.error?.message;
        lastCode = axErr.response?.data?.error?.code;
        lastError = formatWhatsAppApiError(
          metaMsg ?? axErr.message ?? "WhatsApp API request failed",
          lastCode
        );
        console.error("WhatsApp API attempt failed", {
          mode,
          attempt,
          status: axErr.response?.status,
          error: lastError,
        });
      }

      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_BASE_MS * attempt);
      }
    }

    if (lastError && useTemplate && mode === "template") {
      console.warn("Template send failed, falling back to session text", { lastError });
      lastError = undefined;
      continue;
    }
    break;
  }

  await updateWhatsAppConfigStatus({
    connectionStatus: "error",
    tokenStatus: "configured",
    lastApiResponse: lastError ?? "Unknown error",
    phoneNumberId,
    wabaId: wabaId || "",
  });

  return {
    success: false,
    messageId: null,
    response: lastResponse,
    error: lastError,
  };
}

async function processOutboxDocument(outboxId, data) {
  const db = getFirestore();
  const outboxRef = db.collection("whatsapp_outbox").doc(outboxId);

  if (data.status !== "pending") {
    return;
  }

  await outboxRef.update({
    status: "processing",
    processingAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const result = await sendWhatsAppMessageCore({
    customerPhone: data.customerPhone,
    messageContent: data.messageContent,
    customerName: data.customerName,
    jobSheetId: data.jobSheetId,
    quotationId: data.quotationId,
    quickServiceId: data.quickServiceId,
    eventType: data.eventType,
    createdBy: data.createdBy,
    source: data.source,
    deviceDescription: data.deviceDescription,
    issueDescription: data.issueDescription,
    statusLabel: data.statusLabel,
    estimatedPrice: data.estimatedPrice,
    advanceAmount: data.advanceAmount,
  });

  const logId = await writeWhatsAppLog({
    messageId: result.messageId,
    jobSheetId: data.jobSheetId ?? "",
    customerName: data.customerName ?? "",
    customerPhone: data.customerPhone ?? "",
    messageContent: data.messageContent ?? "",
    status: result.success ? "sent" : "failed",
    response: result.response,
    eventType: data.eventType ?? "manual",
    outboxId,
    error: result.error,
  });

  const metaResponse = result.response;
  const recipientWaId = metaResponse?.contacts?.[0]?.wa_id ?? null;
  let toDigits = "";
  try {
    toDigits = normalizePhoneToE164Digits(String(data.customerPhone ?? ""));
  } catch {
    toDigits = String(data.customerPhone ?? "").replace(/\D/g, "");
  }

  await outboxRef.update({
    status: result.success ? "sent" : "failed",
    messageId: result.messageId,
    logId,
    response: result.response ?? null,
    error: result.error ?? null,
    sendMode: result.sendMode ?? null,
    deliveryNote: result.deliveryNote ?? null,
    recipientWaId,
    sentToDigits: toDigits,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

module.exports = {
  sendWhatsAppMessageCore,
  processOutboxDocument,
  writeWhatsAppLog,
  normalizePhoneToE164Digits,
  getWhatsAppSecrets,
};
