import { sha256Hex, utf8Bytes } from "@clawtrate/core";

const SPACE =
  "There’s no space to save this wallpaper. Remove a saved photo or try a smaller image. Your theme is unchanged.";
const DAY = 24 * 60 * 60 * 1000;
const PHOTOS = "pictures";
const ORPHANS = "unused";

export const pictureId = (url: string) => sha256Hex(utf8Bytes(url));

/** Only report a write after both stores have committed. Never hold a connection across calls. */
function transaction(
  mode: IDBTransactionMode,
  run: (photos: IDBObjectStore, unused: IDBObjectStore) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("clawtrate.studio.pictures", 1);
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error(SPACE));
    };
    open.onupgradeneeded = () => {
      open.result.createObjectStore(PHOTOS);
      open.result.createObjectStore(ORPHANS);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (blocked) return;
        const tx = db.transaction([PHOTOS, ORPHANS], mode);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        run(tx.objectStore(PHOTOS), tx.objectStore(ORPHANS));
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function putPicture(url: string) {
  const id = pictureId(url);
  await transaction("readwrite", (photos, unused) => {
    photos.put(url, id);
    // If saving the theme fails or the window closes, this picture can still be collected.
    unused.put(Date.now(), id);
  }).catch(() => {
    throw new Error(SPACE);
  });
  return id;
}

export async function getPicture(id: string): Promise<unknown> {
  let read: IDBRequest<unknown>;
  await transaction("readonly", (photos) => {
    read = photos.get(id);
  });
  return read!.result;
}

/** Scan keys only. The grace period starts at removal, even for a years-old picture. */
export async function collectPictures(inUse: () => Set<string>, now = Date.now()) {
  if (typeof indexedDB === "undefined") return;
  await transaction("readwrite", (photos, unused) => {
    const keys = photos.getAllKeys();
    keys.onsuccess = () => {
      const keep = inUse();
      for (const key of keys.result) {
        if (typeof key !== "string") continue;
        if (keep.has(key)) {
          unused.delete(key);
          continue;
        }
        const since = unused.get(key);
        since.onsuccess = () => {
          if (typeof since.result !== "number") unused.put(now, key);
          else if (now - since.result >= DAY) {
            photos.delete(key);
            unused.delete(key);
          }
        };
      }
    };
  });
}
