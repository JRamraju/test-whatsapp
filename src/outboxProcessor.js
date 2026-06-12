const { getFirestore, admin } = require("./firebase");
const { processOutboxDocument } = require("./whatsappSend");

const processing = new Set();

async function handleOutboxDoc(outboxId, data) {
  if (!data || data.status !== "pending") {
    return;
  }
  if (processing.has(outboxId)) {
    return;
  }

  processing.add(outboxId);
  try {
    await processOutboxDocument(outboxId, data);
  } catch (err) {
    console.error("processOutboxDocument failed", { outboxId, err: err.message });
    try {
      await getFirestore()
        .collection("whatsapp_outbox")
        .doc(outboxId)
        .update({
          status: "failed",
          error: err.message || "Processing failed",
          processedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
    } catch (updateErr) {
      console.error("Failed to mark outbox as failed", { outboxId, updateErr: updateErr.message });
    }
  } finally {
    processing.delete(outboxId);
  }
}

function startOutboxListener() {
  const db = getFirestore();
  console.log("👂 Listening to Firestore whatsapp_outbox (status=pending)...");

  return db
    .collection("whatsapp_outbox")
    .where("status", "==", "pending")
    .onSnapshot(
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type === "added" || change.type === "modified") {
            handleOutboxDoc(change.doc.id, change.doc.data());
          }
        });
      },
      (error) => {
        console.error("whatsapp_outbox listener error", error);
      }
    );
}

module.exports = { startOutboxListener, handleOutboxDoc };
