require("dotenv").config();

function sanitizeSecret(value) {
  return (value ?? "").trim().replace(/[\r\n]+/g, "");
}

const config = {
  port: Number(process.env.PORT) || 10000,
  verifyToken: (process.env.VERIFY_TOKEN || "").trim(),
  appSecret: process.env.APP_SECRET || "",
  whatsapp: {
    accessToken: sanitizeSecret(process.env.WHATSAPP_ACCESS_TOKEN || process.env.ACCESS_TOKEN),
    phoneNumberId: sanitizeSecret(process.env.WHATSAPP_PHONE_NUMBER_ID),
    wabaId: sanitizeSecret(process.env.WHATSAPP_WABA_ID),
  },
  firebase: {
    serviceAccountBase64: process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "",
    serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT || "",
    projectId: process.env.FIREBASE_PROJECT_ID || "",
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || "",
    privateKey: process.env.FIREBASE_PRIVATE_KEY || "",
  },
  enableOutboxListener: process.env.ENABLE_OUTBOX_LISTENER !== "false",
  graphApiVersion: process.env.WHATSAPP_GRAPH_API_VERSION || "v25.0",
};

function getMissingEnvVars() {
  const missing = [];
  if (!config.verifyToken) missing.push("VERIFY_TOKEN");
  if (!config.whatsapp.accessToken) missing.push("WHATSAPP_ACCESS_TOKEN");
  if (!config.whatsapp.phoneNumberId) missing.push("WHATSAPP_PHONE_NUMBER_ID");

  const hasFirebase =
    Boolean(config.firebase.serviceAccountBase64) ||
    Boolean(config.firebase.serviceAccountJson) ||
    (Boolean(config.firebase.projectId) &&
      Boolean(config.firebase.clientEmail) &&
      Boolean(config.firebase.privateKey));

  if (!hasFirebase) {
    missing.push(
      "FIREBASE_SERVICE_ACCOUNT_BASE64 (or FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY)"
    );
  }

  return missing;
}

module.exports = { config, sanitizeSecret, getMissingEnvVars };
