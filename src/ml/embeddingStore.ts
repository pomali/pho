const ML_DB_NAME = "pho-ml-v1";
const ML_DB_VERSION = 1;
const STORE_NAME = "embeddings";

let dbPromise: Promise<IDBDatabase> | null = null;

function openMlDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(ML_DB_NAME, ML_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open ML DB"));
  });
  return dbPromise;
}

export async function loadAllEmbeddings(): Promise<Map<string, Float32Array>> {
  const db = await openMlDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const out = new Map<string, Float32Array>();
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(out);
        return;
      }
      const key = String(cursor.key);
      const val = cursor.value;
      if (val instanceof Float32Array) {
        out.set(key, val);
      } else if (val instanceof ArrayBuffer) {
        out.set(key, new Float32Array(val));
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveEmbedding(
  thumbKey: string,
  vector: Float32Array
): Promise<void> {
  const db = await openMlDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(vector, thumbKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
