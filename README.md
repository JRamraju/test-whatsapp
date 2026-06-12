# WhatsApp API (Render)

Dedicated Express service for **Byteverse WhatsApp Cloud API**. Host on Render instead of Firebase Functions.

**Does not replace `bs-backend-26_v1.0`** — this is a separate microservice.

## What it does

| Feature | Replaces |
|---------|----------|
| Firestore `whatsapp_outbox` listener | Firebase `processWhatsAppOutbox` |
| `POST /api/whatsapp/send` | Firebase callable `sendWhatsAppMessage` |
| `GET/POST /webhook` | Incoming Meta webhooks → Firestore |

### Outbound flow (unchanged for Android)

```
Android → Firestore whatsapp_outbox (status: pending)
       → this service (Admin SDK)
       → Meta Graph API
       → updates outbox + whatsapp_logs + whatsapp_config/status
```

The Android app **does not need changes** — it still enqueues to `whatsapp_outbox` and waits for `sent` / `failed`.

### Inbound flow

```
Meta webhook → POST /webhook
            → Firestore whatsapp_incoming / whatsapp_delivery_status
```

## Endpoints

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/health` | None | Health check |
| GET | `/webhook` or `/` | None | Meta webhook verification |
| POST | `/webhook` or `/` | Meta signature | Incoming events |
| POST | `/api/whatsapp/send` | Firebase Bearer token | Direct send (optional) |

## Environment variables

Copy `.env.example` to `.env` locally.

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Default `10000` |
| `VERIFY_TOKEN` | Yes | Meta webhook verify token |
| `APP_SECRET` | Recommended | Meta app secret for `X-Hub-Signature-256` |
| `WHATSAPP_ACCESS_TOKEN` | Yes | Permanent System User token |
| `WHATSAPP_PHONE_NUMBER_ID` | Yes | From Meta API Setup |
| `WHATSAPP_WABA_ID` | Recommended | Shown in Admin WhatsApp settings |
| `FIREBASE_SERVICE_ACCOUNT_BASE64` | Yes | Firebase Admin JSON (base64) |
| `FIREBASE_PROJECT_ID` | No | Defaults from service account |
| `ENABLE_OUTBOX_LISTENER` | No | Default `true` |

## Local run

```bash
npm install
cp .env.example .env
# fill .env
npm start
```

## Deploy on Render

1. New **Web Service** → connect this repo
2. **Build command:** `npm install` (not `npm install express` — that skips `firebase-admin` / `axios`)
3. **Start command:** `npm start`
4. **Health check path:** `/health`
5. **Environment tab** — add every variable from `.env.example` (Render does **not** read a `.env` file from git)
6. After deploy, open `https://YOUR-SERVICE.onrender.com/health` — `missingEnv` lists anything still unset
7. In Meta Developer Console → WhatsApp → Configuration:
   - Callback URL: `https://YOUR-SERVICE.onrender.com/webhook`
   - Verify token: same as `VERIFY_TOKEN`

## Firebase secrets migration

Move values from Firebase Functions secrets to Render env:

| Firebase secret | Render env |
|-----------------|------------|
| `WHATSAPP_ACCESS_TOKEN` | `WHATSAPP_ACCESS_TOKEN` |
| `WHATSAPP_PHONE_NUMBER_ID` | `WHATSAPP_PHONE_NUMBER_ID` |
| `WHATSAPP_WABA_ID` | `WHATSAPP_WABA_ID` |

After Render is live and processing outbox:

```bash
# Optional — disable Firebase Functions to avoid duplicate sends
firebase functions:delete processWhatsAppOutbox --region asia-south1
firebase functions:delete sendWhatsAppMessage --region asia-south1
```

## Firestore collections

| Collection | Written by |
|------------|------------|
| `whatsapp_outbox` | Android (create), this service (update) |
| `whatsapp_logs` | This service |
| `whatsapp_config/status` | This service |
| `whatsapp_incoming` | This service (inbound messages) |
| `whatsapp_delivery_status` | This service (delivery receipts) |

Uses **Firebase Admin SDK** — bypasses client Firestore rules.

## Templates

### Job sheet created — `service_details_1`

| Meta param | Outbox field | Source |
|------------|--------------|--------|
| `{{1}}` | `customerName` | Customer / company name |
| `{{2}}` | `jobSheetId` | Job sheet number |
| `{{3}}` | `deviceDescription` | Brand + model (or category) |
| `{{4}}` | `issueDescription` | Primary issue |
| `{{5}}` | `statusLabel` | Status (e.g. Device Submitted) |
| `{{6}}` | `estimatedPrice` | Estimated cost (no ₹ prefix) |
| `{{7}}` | `advanceAmount` | Advance collected (no ₹ prefix) |

Header and Call / Website buttons are static in Meta — no API parameters.

Optional Firestore override `whatsapp_config/messaging`:

```json
{
  "proactiveUseTemplates": true,
  "templates": {
    "job_created": {
      "name": "service_details_1",
      "languageCode": "en",
      "bodyParameterFields": [
        "customerName",
        "jobSheetId",
        "deviceDescription",
        "issueDescription",
        "statusLabel",
        "estimatedPrice",
        "advanceAmount"
      ]
    }
  }
}
```

Other proactive events (`quote_sent`, etc.) use Meta templates when configured in `whatsapp_config/messaging`.

## Troubleshooting

| Symptom | Check |
|---------|--------|
| Outbox stuck `pending` | Render logs; `ENABLE_OUTBOX_LISTENER=true`; Firebase credentials |
| Duplicate messages | Both Firebase Functions and this service running — delete Functions |
| Webhook 403 | `VERIFY_TOKEN` mismatch or invalid `APP_SECRET` signature |
| Auth error on send | `WHATSAPP_ACCESS_TOKEN` — use permanent System User token |
