const fs = require("fs");
const DEBUG_LOG_PATH =
  process.env.DEBUG_LOG_PATH ||
  "/Users/jasperkeyplay/AndroidStudioProjects/Byteverse/.cursor/debug-0b38e3.log";
const DEBUG_SESSION_ID = "0b38e3";
const DEBUG_ENDPOINT = "http://127.0.0.1:7730/ingest/602ec06f-c387-47fa-a152-6789532baf5e";

function agentLog(payload) {
  const entry = {
    sessionId: DEBUG_SESSION_ID,
    timestamp: Date.now(),
    ...payload,
  };
  console.log("[agent-debug]", JSON.stringify(entry));
  try {
    fs.appendFileSync(DEBUG_LOG_PATH, `${JSON.stringify(entry)}\n`);
  } catch {
    // Render has no local debug log path — console is sufficient
  }
  if (typeof fetch === "function") {
    fetch(DEBUG_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Debug-Session-Id": DEBUG_SESSION_ID,
      },
      body: JSON.stringify(entry),
    }).catch(() => {});
  }
}

module.exports = { agentLog };
