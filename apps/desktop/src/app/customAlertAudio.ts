type Slot = "notification" | "ring";
const buffers = new Map<Slot, AudioBuffer>();

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("cirvo-alert-audio", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveAlertAudio(slot: Slot, file: File, ctx: AudioContext): Promise<void> {
  if (!file.size || file.size > 8 * 1024 * 1024) throw new Error("size");
  const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
  if (buffer.duration > 60) throw new Error("duration");
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("files", "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.objectStore("files").put(file, slot);
    });
    buffers.set(slot, buffer);
  } finally { db.close(); }
}

export async function alertBuffer(slot: Slot, ctx: AudioContext): Promise<AudioBuffer> {
  const cached = buffers.get(slot);
  if (cached) return cached;
  const db = await database();
  try {
    const file = await new Promise<Blob>((resolve, reject) => {
      const request = db.transaction("files").objectStore("files").get(slot);
      request.onsuccess = () => request.result instanceof Blob ? resolve(request.result) : reject(new Error("missing"));
      request.onerror = () => reject(request.error);
    });
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    if (!buffers.has(slot)) buffers.set(slot, buffer);
    return buffers.get(slot)!;
  } finally { db.close(); }
}
