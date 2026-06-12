const crypto = require("crypto");
const { config } = require("./config");
const { getFirestore, admin } = require("./firebase");

function verifyMetaSignature(rawBody, signatureHeader) {
  const appSecret = config.appSecret;
  if (!appSecret) {
    return true;
  }
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }

  const expected =
    "sha256=" + crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");

  try {
    return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
  } catch {
    return false;
  }
}

function extractIncomingMessages(payload) {
  const messages = [];
  const statuses = [];

  if (payload?.object !== "whatsapp_business_account") {
    return { messages, statuses };
  }

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      for (const message of value.messages ?? []) {
        messages.push({
          messageId: message.id,
          from: message.from,
          timestamp: message.timestamp,
          type: message.type,
          text: message.text?.body ?? "",
          raw: message,
          metadata: value.metadata ?? {},
          contacts: value.contacts ?? [],
        });
      }
      for (const status of value.statuses ?? []) {
        statuses.push({
          messageId: status.id,
          recipientId: status.recipient_id,
          status: status.status,
          timestamp: status.timestamp,
          raw: status,
        });
      }
    }
  }

  return { messages, statuses };
}

async function persistWebhookEvent(kind, item) {
  const db = getFirestore();
  const batch = db.batch();
  const receivedAt = admin.firestore.FieldValue.serverTimestamp();

  if (kind === "message") {
    const ref = db.collection("whatsapp_incoming").doc();
    batch.set(ref, {
      ...item,
      receivedAt,
      source: "RENDER_WHATSAPP_API",
    });
  } else if (kind === "status") {
    const ref = db.collection("whatsapp_delivery_status").doc();
    batch.set(ref, {
      ...item,
      receivedAt,
      source: "RENDER_WHATSAPP_API",
    });
  }

  await batch.commit();
}

async function handleWebhookPayload(payload) {
  const { messages, statuses } = extractIncomingMessages(payload);

  for (const message of messages) {
    await persistWebhookEvent("message", message);
    console.log("📩 Incoming WhatsApp message", {
      from: message.from,
      messageId: message.messageId,
      preview: message.text?.slice(0, 80),
    });
  }

  for (const status of statuses) {
    await persistWebhookEvent("status", status);
    console.log("📬 Delivery status update", {
      messageId: status.messageId,
      status: status.status,
      recipientId: status.recipientId,
    });
  }

  return { messages: messages.length, statuses: statuses.length };
}

module.exports = {
  verifyMetaSignature,
  handleWebhookPayload,
};
