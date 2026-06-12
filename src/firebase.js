const admin = require("firebase-admin");
const { config } = require("./config");

let initialized = false;
let initError = null;

function stripOuterQuotes(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function normalizePrivateKey(value) {
  let key = stripOuterQuotes(value.trim());
  while (key.includes("\\n")) {
    key = key.replace(/\\n/g, "\n");
  }
  if (!key.includes("\n") && key.includes("-----BEGIN PRIVATE KEY-----")) {
    const begin = "-----BEGIN PRIVATE KEY-----";
    const end = "-----END PRIVATE KEY-----";
    const start = key.indexOf(begin) + begin.length;
    const endIdx = key.indexOf(end);
    if (endIdx > start) {
      const body = key.slice(start, endIdx).replace(/\s+/g, "");
      const lines = body.match(/.{1,64}/g) ?? [body];
      key = `${begin}\n${lines.join("\n")}\n${end}\n`;
    }
  }
  return key.trim();
}

function loadFromSplitEnvVars() {
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (!projectId || !clientEmail || !privateKey) {
    return null;
  }
  return {
    type: "service_account",
    project_id: projectId,
    client_email: clientEmail,
    private_key: normalizePrivateKey(privateKey),
  };
}

function loadServiceAccount() {
  const rawBase64 = config.firebase.serviceAccountBase64?.trim();
  if (rawBase64) {
    const decoded = Buffer.from(stripOuterQuotes(rawBase64).replace(/\s+/g, ""), "base64").toString("utf8");
    return JSON.parse(decoded);
  }

  const split = loadFromSplitEnvVars();
  if (split) {
    return split;
  }

  const rawJson = config.firebase.serviceAccountJson?.trim();
  if (rawJson) {
    return JSON.parse(stripOuterQuotes(rawJson));
  }

  return null;
}

function isFirebaseConfigured() {
  return loadServiceAccount() != null;
}

function getFirebaseConfigHint() {
  return (
    "Set FIREBASE_SERVICE_ACCOUNT_BASE64 (recommended on Render), or " +
    "FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, or " +
    "FIREBASE_SERVICE_ACCOUNT JSON."
  );
}

function tryInitFirebase() {
  if (initialized) {
    return true;
  }
  if (initError) {
    return false;
  }

  const serviceAccount = loadServiceAccount();
  if (!serviceAccount) {
    initError = new Error(`Firebase credentials missing. ${getFirebaseConfigHint()}`);
    console.error(`❌ ${initError.message}`);
    return false;
  }

  try {
    const projectId = config.firebase.projectId || serviceAccount.project_id;
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      projectId,
    });
    initialized = true;
    console.log(`✅ Firebase Admin initialized (project: ${projectId})`);
    return true;
  } catch (error) {
    initError = error;
    console.error("❌ Firebase Admin init failed:", error.message);
    return false;
  }
}

function initFirebase() {
  if (!tryInitFirebase()) {
    throw initError ?? new Error(getFirebaseConfigHint());
  }
  return admin;
}

function getFirestore() {
  initFirebase();
  return admin.firestore();
}

function getAuth() {
  initFirebase();
  return admin.auth();
}

function getFirebaseStatus() {
  return {
    configured: isFirebaseConfigured(),
    initialized,
    error: initError?.message ?? null,
  };
}

module.exports = {
  initFirebase,
  tryInitFirebase,
  isFirebaseConfigured,
  getFirestore,
  getAuth,
  getFirebaseStatus,
  getFirebaseConfigHint,
  admin,
};
