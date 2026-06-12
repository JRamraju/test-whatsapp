const express = require("express");
const cors = require("cors"); // 1. Imported the CORS package
const { config, getMissingEnvVars } = require("./src/config");
const { mountRoutes } = require("./src/routes");
const { startOutboxListener } = require("./src/outboxProcessor");
const { tryInitFirebase } = require("./src/firebase");

const app = express();

// 2. Enable CORS for all incoming requests (Must be BEFORE mountRoutes)
app.use(cors());

const missingEnv = getMissingEnvVars();
if (missingEnv.length > 0) {
  console.warn("⚠️ Missing environment variables:");
  missingEnv.forEach((name) => console.warn(`   - ${name}`));
  console.warn("   Set them in Render Dashboard → Environment, then redeploy.");
}

mountRoutes(app);

app.use((err, req, res, _next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    console.error("⚠️ Malformed JSON payload");
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  console.error("🔥 Unhandled server error:", err.stack);
  res.status(500).json({ success: false, error: "Internal server error" });
});

let outboxUnsubscribe = null;
if (config.enableOutboxListener) {
  if (tryInitFirebase()) {
    outboxUnsubscribe = startOutboxListener();
  } else {
    console.warn("ℹ️ Outbox listener not started — Firebase not configured.");
  }
} else {
  console.log("ℹ️ Outbox listener disabled (ENABLE_OUTBOX_LISTENER=false)");
}

const server = app.listen(config.port, () => {
  console.log(`\n🚀 WhatsApp API listening on port ${config.port}`);
  console.log(`   Health:  GET /health`);
  console.log(`   Webhook: GET/POST /webhook (or / for legacy Meta config)`);
  console.log(`   Send:    POST /api/whatsapp/send (Firebase Bearer token)\n`);
});

function shutdown() {
  console.log("Shutting down...");
  if (typeof outboxUnsubscribe === "function") {
    outboxUnsubscribe();
  }
  server.close(() => process.exit(0));
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);