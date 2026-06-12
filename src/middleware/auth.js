const { getAuth } = require("../firebase");

async function authenticateFirebaseToken(req, res, next) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ success: false, error: "Missing Authorization Bearer token" });
  }

  try {
    const decoded = await getAuth().verifyIdToken(match[1]);
    req.user = decoded;
    return next();
  } catch (err) {
    console.warn("Firebase auth failed", err.message);
    return res.status(401).json({ success: false, error: "Invalid or expired Firebase token" });
  }
}

module.exports = { authenticateFirebaseToken };
