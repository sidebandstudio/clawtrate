import { readInWorker } from "../work/docx/worker.ts";
import { digestWallpaper } from "./wallpaper-digest.ts";

const SPACE =
  "There’s no space to save this wallpaper. Remove a saved photo or try a smaller image. Your theme is unchanged.";
const DAY = 24 * 60 * 60 * 1000;
const PHOTOS = "pictures";
const ORPHANS = "unused";
/** Moving wallpapers (#3353): each file as a Blob, by the sha256 of its bytes. */
const CLIPS = "clips";
/** A moving wallpaper's contrast step over a theme, by what it was checked against. */
const CHECKS = "checks";
const STORES = [PHOTOS, ORPHANS, CLIPS, CHECKS];

/** Even starting an asynchronous digest copies the input. Send large clips to
 * a worker as Blobs so the page never needs to read or copy those bytes. */
export async function wallpaperId(asset: string | Blob, wanted = () => true): Promise<string> {
  if (typeof asset !== "string" && asset.size >= 4 * 1024 * 1024 && typeof Worker === "function") {
    try {
      return await readInWorker<string, Blob>(
        asset,
        wanted,
        () => new Worker(new URL("./wallpaper-worker.ts", import.meta.url), { type: "module" }),
      );
    } catch (error) {
      if (!wanted()) throw error;
      // A host that cannot load the worker can still check and show a saved wallpaper.
    }
  }
  return digestWallpaper(asset);
}

type Stores = Record<"photos" | "unused" | "clips" | "checks", IDBObjectStore>;

/** Only report a write after every store has committed. Never hold a connection across calls. */
function transaction(mode: IDBTransactionMode, run: (stores: Stores) => void) {
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("clawtrate.studio.pictures", 2);
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error(SPACE));
    };
    // From nothing, or from the first version's two stores: each one missing is made.
    open.onupgradeneeded = () => {
      for (const name of STORES)
        if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (blocked) return;
        const tx = db.transaction(STORES, mode);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        run({
          photos: tx.objectStore(PHOTOS),
          unused: tx.objectStore(ORPHANS),
          clips: tx.objectStore(CLIPS),
          checks: tx.objectStore(CHECKS),
        });
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function putPicture(url: string) {
  const id = await wallpaperId(url);
  await transaction("readwrite", ({ photos, unused }) => {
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
  await transaction("readonly", ({ photos }) => {
    read = photos.get(id);
  });
  return read!.result;
}

/** A moving wallpaper's file, kept as it is, by the sha256 of its bytes; its id. */
export async function putClip(clip: Blob) {
  const id = await wallpaperId(clip);
  await transaction("readwrite", ({ clips, unused }) => {
    clips.put(clip, id);
    // Collected like a picture if the theme that uses it is never saved.
    unused.put(Date.now(), id);
  }).catch(() => {
    throw new Error(SPACE);
  });
  return id;
}

export async function getClip(id: string): Promise<unknown> {
  let read: IDBRequest<unknown>;
  await transaction("readonly", ({ clips }) => {
    read = clips.get(id);
  });
  return read!.result;
}

/** A contrast step kept for a moving wallpaper over a theme, by what it was checked against. */
export async function getCheck(key: string): Promise<unknown> {
  let read: IDBRequest<unknown>;
  await transaction("readonly", ({ checks }) => {
    read = checks.get(key);
  });
  return read!.result;
}

export async function putCheck(key: string, step: string) {
  await transaction("readwrite", ({ checks }) => {
    checks.put(step, key);
  });
}

/** Scan keys only. The grace period starts at removal, even for a years-old picture. Nothing goes, and
 * no grace period starts, while `inUse` can't say. */
export async function collectPictures(inUse: () => Set<string> | null, now = Date.now()) {
  if (typeof indexedDB === "undefined") return;
  await transaction("readwrite", ({ photos, unused, clips, checks }) => {
    // Pictures and moving wallpapers alike, each kept a day after nothing uses it.
    for (const store of [photos, clips]) {
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        const keep = inUse();
        if (!keep) return;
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
              store.delete(key);
              unused.delete(key);
            }
          };
        }
      };
    }
    // A check is cheap to make again: kept only while its moving wallpaper is.
    const kept = checks.getAllKeys();
    kept.onsuccess = () => {
      const keep = inUse();
      if (!keep) return;
      for (const key of kept.result)
        if (typeof key === "string" && !keep.has(key.slice(0, 64))) checks.delete(key);
    };
  });
}
