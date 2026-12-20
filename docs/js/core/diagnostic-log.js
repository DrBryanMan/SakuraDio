// Shared by the page and watchdog. Store one bounded log per browser origin.
let database;
function openLog() {
  if (!database) database = new Promise((resolve, reject) => {
    const req = indexedDB.open("sakuradio-diagnostics", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("events", { autoIncrement: true });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  return database;
}

async function transaction(mode, run) {
  const db = await openLog();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("events", mode);
    const result = run(tx.objectStore("events"));
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function recordDiagnostic(event) {
  // Storage can be unavailable in private browsing or when the disk is full.
  return transaction("readwrite", (store) => {
    store.add({ time: Date.now(), ...event });
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result.slice(0, -40)) store.delete(key);
    };
  }).catch(() => {});
}

export const readDiagnostics = () => transaction("readonly", (store) => store.getAll());
export const clearDiagnostics = () => transaction("readwrite", (store) => store.clear());
