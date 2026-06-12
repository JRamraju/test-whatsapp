const { getFirestore } = require("./firebase");
const { agentLog } = require("./debugLog");

const DEFAULT_TEMPLATES = {
  job_created: {
    name: process.env.WHATSAPP_JOB_CREATED_TEMPLATE_NAME?.trim() || "service_details_1",
    languageCode: process.env.WHATSAPP_JOB_CREATED_TEMPLATE_LANGUAGE?.trim() || "en_US",
    bodyParameterFields: [
      "customerName",
      "jobSheetId",
      "deviceDescription",
      "issueDescription",
      "statusLabel",
      "estimatedPrice",
      "advanceAmount",
    ],
  },
  quote_sent: {
    name: "byteverse_quote_sent",
    languageCode: "en",
    bodyParameterFields: ["customerName", "jobSheetId"],
  },
  ready_for_delivery: {
    name: "byteverse_ready_delivery",
    languageCode: "en",
    bodyParameterFields: ["customerName", "jobSheetId"],
  },
  payment_reminder: {
    name: "byteverse_payment_reminder",
    languageCode: "en",
    bodyParameterFields: ["customerName", "jobSheetId"],
  },
};

const PROACTIVE_EVENT_TYPES = new Set([
  "job_created",
  "quote_sent",
  "quote_approved",
  "device_under_repair",
  "ready_for_delivery",
  "payment_reminder",
  "invoice_sent",
]);

function mergeTemplates(firestoreTemplates) {
  const merged = { ...DEFAULT_TEMPLATES, ...(firestoreTemplates || {}) };
  const envLang = process.env.WHATSAPP_JOB_CREATED_TEMPLATE_LANGUAGE?.trim();
  const envName = process.env.WHATSAPP_JOB_CREATED_TEMPLATE_NAME?.trim();
  if (merged.job_created) {
    if (envLang) merged.job_created.languageCode = envLang;
    if (envName) merged.job_created.name = envName;
  }
  return merged;
}

async function loadMessagingConfig() {
  const doc = await getFirestore().collection("whatsapp_config").doc("messaging").get();
  if (!doc.exists) {
    const templates = mergeTemplates({});
    // #region agent log
    agentLog({
      hypothesisId: "H3",
      location: "whatsappMessaging.js:loadMessagingConfig",
      message: "messaging config loaded",
      data: {
        source: "defaults",
        jobCreatedName: templates.job_created?.name,
        jobCreatedLanguage: templates.job_created?.languageCode,
      },
    });
    // #endregion
    return {
      proactiveUseTemplates: true,
      businessDisplayPhone: "8189984437",
      templates,
    };
  }

  const data = doc.data() ?? {};
  const templates = mergeTemplates(data.templates);
  // #region agent log
  agentLog({
    hypothesisId: "H3",
    location: "whatsappMessaging.js:loadMessagingConfig",
    message: "messaging config loaded",
    data: {
      source: "firestore+defaults",
      firestoreJobCreated: data.templates?.job_created ?? null,
      jobCreatedName: templates.job_created?.name,
      jobCreatedLanguage: templates.job_created?.languageCode,
    },
  });
  // #endregion
  return {
    proactiveUseTemplates: data.proactiveUseTemplates !== false,
    businessDisplayPhone: data.businessDisplayPhone || "8189984437",
    templates,
  };
}

function resolveTemplateFieldValue(field, payload) {
  switch (field) {
    case "customerName":
      return (payload.customerName ?? "").trim() || "Customer";
    case "jobSheetId":
      return (payload.jobSheetId ?? "").trim() || "—";
    case "deviceDescription":
      return (payload.deviceDescription ?? "").trim() || "—";
    case "issueDescription":
      return (payload.issueDescription ?? "").trim() || "—";
    case "statusLabel":
      return (payload.statusLabel ?? "").trim() || "Device Submitted";
    case "estimatedPrice":
      return (payload.estimatedPrice ?? "").trim() || "0";
    case "advanceAmount":
      return (payload.advanceAmount ?? "").trim() || "0";
    default:
      return "";
  }
}

function buildTemplateBody(template, payload) {
  const parameters = template.bodyParameterFields.map((field) => ({
    type: "text",
    text: resolveTemplateFieldValue(field, payload).slice(0, 1024),
  }));

  return {
    messaging_product: "whatsapp",
    type: "template",
    template: {
      name: template.name,
      language: { code: template.languageCode },
      components: [{ type: "body", parameters }],
    },
  };
}

module.exports = {
  DEFAULT_TEMPLATES,
  PROACTIVE_EVENT_TYPES,
  loadMessagingConfig,
  buildTemplateBody,
};
