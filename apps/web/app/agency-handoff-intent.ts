type Intent = { transactionId: string; verifier: string; csrf: string; targetOrigin: string; expiresAt: number };
const intentKey = "open-triage.agency-handoff.intent.v2";
const storeName = "keys";

// Keep the return proof scoped to the initiating tab. Only a non-exportable,
// single-use key crosses navigations in IndexedDB. Abandoned keys are pruned
// on the next handoff and never extend the server's 90-second deadline.
async function exchangeKey(id: string, issued?: { key: CryptoKey; expiresAt: number }): Promise<CryptoKey | undefined> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("open-triage-handoff", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName).createIndex("expiresAt", "expiresAt");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      let key: CryptoKey | undefined;
      transaction.oncomplete = () => resolve(key);
      transaction.onabort = () => reject(transaction.error);
      if (issued) {
        const expired = store.index("expiresAt").openCursor(IDBKeyRange.upperBound(Date.now()));
        expired.onsuccess = () => {
          const cursor = expired.result;
          if (cursor) { cursor.delete(); cursor.continue(); }
        };
        store.add(issued, id);
      } else {
        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result?.expiresAt > Date.now()) key = request.result.key;
        };
        store.delete(id);
      }
    });
  } finally { database.close(); }
}

export async function saveHandoffIntent(input: Omit<Intent, "expiresAt">): Promise<void> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const expiresAt = Date.now() + 90_000;
  const bytes = new TextEncoder().encode(JSON.stringify({ ...input, expiresAt }));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
  await exchangeKey(input.transactionId, { key, expiresAt });
  sessionStorage.removeItem("open-triage.agency-handoff.intent.v1");
  sessionStorage.setItem(intentKey, JSON.stringify({ id: input.transactionId, iv: [...iv], data: [...new Uint8Array(ciphertext)] }));
}

export async function takeHandoffIntent(transactionId: string): Promise<Intent | null> {
  const raw = sessionStorage.getItem(intentKey);
  if (!raw) return null;
  try {
    const envelope = JSON.parse(raw);
    if (envelope.id !== transactionId) return null;
    sessionStorage.removeItem(intentKey);
    const key = await exchangeKey(transactionId);
    if (!key) return null;
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Uint8Array.from(envelope.iv) }, key, Uint8Array.from(envelope.data));
    const intent = JSON.parse(new TextDecoder().decode(bytes)) as Intent;
    return intent.transactionId === transactionId && intent.expiresAt > Date.now() ? intent : null;
  } catch { return null; }
}
