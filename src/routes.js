const express = require("express");
const axios = require("axios");
const { config, getMissingEnvVars } = require("./config");
// const { authenticateFirebaseToken } = require("./middleware/auth"); // Commented out for frontend testing
const { verifyMetaSignature, handleWebhookPayload } = require("./webhook");
const { getFirebaseStatus } = require("./firebase");
const { loadMessagingConfig } = require("./whatsappMessaging");
const {
  sendWhatsAppMessageCore,
  writeWhatsAppLog,
  getWhatsAppSecrets,
} = require("./whatsappSend");

// ------------------------------------------------------------------
// Webhook Handlers
// ------------------------------------------------------------------

function verifyWebhookGet(req, res) {
  try {
    const mode = String(req.query["hub.mode"] ?? "");
    const token = String(req.query["hub.verify_token"] ?? "").trim();
    const challenge = req.query["hub.challenge"];

    // Handle Render health checks / browser pings gracefully
    if (!mode || !token) {
      return res.status(200).send("Byteverse WhatsApp webhook endpoint is active.");
    }

    if (!config.verifyToken) {
      console.warn("🚫 VERIFY_TOKEN is not set on the server.");
      return res.status(403).send("Server configuration error.");
    }

    // Verify Meta's token
    if (mode === "subscribe" && token === config.verifyToken) {
      console.log("✅ WEBHOOK VERIFIED BY META");
      return res.status(200).send(String(challenge ?? ""));
    }

    console.warn("🚫 Webhook verification failed — token mismatch.");
    return res.status(403).end();
  } catch (error) {
    console.error("Webhook GET error:", error.message);
    return res.status(500).send("Internal Server Error");
  }
}

async function handleWebhookPost(req, res) {
  try {
    const rawBody = req.body;
    if (!rawBody || rawBody.length === 0) {
      return res.status(400).send("Empty payload");
    }

    // Secure the webhook payload using the App Secret
    const signature = req.headers["x-hub-signature-256"];
    if (!verifyMetaSignature(rawBody, signature)) {
      console.warn("🚫 Invalid webhook signature detected.");
      return res.status(403).send("Invalid signature");
    }

    // Process the verified payload
    const payload = JSON.parse(rawBody.toString("utf8"));
    const summary = await handleWebhookPayload(payload);
    
    console.log("✅ Webhook processed successfully:", summary);
    return res.status(200).send("EVENT_RECEIVED");
  } catch (error) {
    console.error("Webhook POST error:", error.message);
    // Always return 200 to Meta even on internal errors to prevent retry-spam
    return res.status(200).send("EVENT_RECEIVED_WITH_ERRORS");
  }
}

// ------------------------------------------------------------------
// Route Mounters
// ------------------------------------------------------------------

function mountWebhookRoutes(app) {
  // Webhooks require raw body parsing for HMAC SHA-256 signature verification
  const webhookPostMiddleware = express.raw({ type: "application/json" });

  app.get(["/webhook", "/"], verifyWebhookGet);
  app.post(["/webhook", "/"], webhookPostMiddleware, handleWebhookPost);
}

function mountApiRoutes(app) {
  const router = express.Router();

  // 1. System Health Check
  router.get("/health", async (_req, res) => {
    const missingEnv = getMissingEnvVars();
    const firebase = getFirebaseStatus();
    const whatsappConfigured = Boolean(config.whatsapp.accessToken && config.whatsapp.phoneNumberId);
    
    let jobCreatedTemplate = null;
    try {
      const messaging = await loadMessagingConfig();
      jobCreatedTemplate = messaging.templates?.job_created ?? null;
    } catch {
      // Fail silently for the health check
    }

    res.json({
      ok: missingEnv.length === 0 && firebase.initialized,
      service: "whats_app_api",
      outboxListener: config.enableOutboxListener,
      whatsappConfigured,
      firebase,
      missingEnv,
      jobCreatedTemplate,
      hint: missingEnv.length > 0 ? "Check Render Dashboard Environment Variables." : "All systems nominal.",
    });
  });

  // 2. Fetch Meta Template Info
  router.get("/api/whatsapp/template-info", async (_req, res) => {
    try {
      const { accessToken, wabaId } = getWhatsAppSecrets();
      
      if (!accessToken || !wabaId) {
        return res.status(400).json({ error: "Missing WhatsApp credentials in server config." });
      }

      const messaging = await loadMessagingConfig();
      const configuredName = messaging.templates?.job_created?.name || "service_details_1";
      const url = `https://graph.facebook.com/${config.graphApiVersion}/${wabaId}/message_templates`;
      
      const { data } = await axios.get(url, {
        params: { name: configuredName, limit: 20 },
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: 20000,
      });

      const templates = (data.data || []).map(({ name, language, status, category, id }) => ({
        name, language, status, category, id
      }));

      return res.json({
        configuredName,
        configuredLanguage: messaging.templates?.job_created?.languageCode,
        metaTemplates: templates,
        hint: templates.length === 0 ? "No templates found matching this name." : "Ready.",
      });
    } catch (error) {
      return res.status(500).json({
        error: error.response?.data?.error?.message || error.message,
      });
    }
  });

  // 3. Open Send Endpoint (Frontend calls this)
  // ⚠️ SECURITY WARNING: authenticateFirebaseToken is removed. This is fully open to the public.
  router.post("/api/whatsapp/send", async (req, res) => {
    try {
      // Extract specific fields to prevent prototype pollution or junk data
      const { customerPhone, messageContent, ...restData } = req.body ?? {};

      if (!customerPhone || !messageContent) {
        return res.status(400).json({
          success: false,
          error: "Missing required fields: 'customerPhone' and 'messageContent'",
        });
      }

      const payloadData = { customerPhone, messageContent, ...restData };

      // Dispatch to Meta
      const result = await sendWhatsAppMessageCore(payloadData);
      
      // Log the result in Firestore
      const logId = await writeWhatsAppLog({
        messageId: result.messageId,
        jobSheetId: payloadData.jobSheetId ?? "",
        customerName: payloadData.customerName ?? "",
        customerPhone,
        messageContent,
        status: result.success ? "sent" : "failed",
        response: result.response,
        eventType: payloadData.eventType ?? "api",
        error: result.error,
      });

      return res.status(result.success ? 200 : 500).json({
        success: result.success,
        messageId: result.messageId,
        logId,
        error: result.error ?? null,
        sendMode: result.sendMode ?? null,
        deliveryNote: result.deliveryNote ?? null,
        response: result.response,
      });
    } catch (error) {
      console.error("POST /api/whatsapp/send failed:", error.message);
      return res.status(500).json({ success: false, error: "Internal server error during dispatch." });
    }
  });

  app.use(router);
}

function mountRoutes(app) {
  mountWebhookRoutes(app);
  // Standard JSON body parser for API routes (applied AFTER webhook raw parser)
  app.use(express.json({ limit: "1mb" }));
  mountApiRoutes(app);
}

module.exports = { mountRoutes, mountWebhookRoutes, mountApiRoutes };