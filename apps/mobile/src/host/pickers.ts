// The system's own pickers for "+" (F-284), from Expo's packages: Photos is the system photo
// picker (PHPicker), which runs outside the app and needs no access to the library, so nothing
// is asked; Camera asks for the camera, as iOS does the first time, only once Camera is chosen,
// on a device that has one (`modules/clawtrate-camera`); Files is the document picker. Each gives
// the app a copy in its cache, read only when the message is sent and deleted once it no longer
// needs it (`attached.ts`); a file a held message gives back to be edited becomes such a copy
// again (`write`). A copy kept with a draft across launches moves to a folder of the app's own,
// one per session, in Application Support, which iOS doesn't clear as it may the cache and the
// Files app never shows (`keep`, `kept`, `keptFolders`). Photos asks the system for its
// compatible form of each, so a HEIC
// photo comes as the JPEG the system makes of it, which every bot can read; nothing else makes a
// picture smaller. A camera photo is a JPEG at quality 0.8, so a 12-megapixel one fits the
// gateway's picture limit. A file goes by the name, type and size of the copy handed over.
// Images pasted into the composer come the same way (`modules/clawtrate-paste`): only on the
// person's own Paste or Command+V, PNG, JPEG, GIF and WebP as they are, any other as JPEG.

import { fromBase64 } from "@clawtrate/core";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { DeviceFull } from "../attached.ts";

/** A file the person chose: the app's copy, with its name, type and size. */
export type PickedFile = {
  uri: string;
  name: string;
  mimeType: string;
  bytes: number;
  /** A delivery from another app keeps the same copy name across a restart. */
  opened?: string;
};

/** What a picker gave: files, nothing (closed), the camera off for the app, or no camera here. */
export type Picked =
  | { status: "picked"; files: PickedFile[] }
  | { status: "cancelled" }
  | { status: "camera-off" }
  | { status: "no-camera" };

/** What modules/clawtrate-camera gives JavaScript: whether the device has a camera to open. */
export type CameraCheck = { available(): Promise<boolean> };

/** Images pasted into the composer: the app's copies, and how many couldn't be read. */
export type Pasted = { files: PickedFile[]; unread: number };

/** What modules/clawtrate-paste gives JavaScript: each paste of images while it is listened to. */
export type NativePaste = {
  addListener(
    event: "onPaste",
    listener: (paste: {
      files: Array<{ uri: string; name: string; mimeType: string }>;
      unread: number;
    }) => void,
  ): { remove(): void };
};

export type Pickers = {
  /** Pictures and videos from the library, at most `most` of them, in the order chosen. */
  photos(most: number): Promise<Picked>;
  /** One photo taken now. */
  camera(): Promise<Picked>;
  /** Any files from Files. */
  files(multiple?: boolean): Promise<Picked>;
  /**
   * Images pasted into the focused field, Paste or Command+V, while this listens: the
   * pasteboard's images then go here and nothing goes into the text. With no listener, and for a
   * paste with no image, the field pastes as ever. Stop listening with the function it gives.
   */
  pasted(listener: (paste: Pasted) => void): () => void;
  /** A copy's content as base64. */
  read(uri: string): Promise<string>;
  /** Keep a file given back to be edited, from its base64, as a new copy; the copy's address. */
  write(content: string): Promise<string>;
  /**
   * Keep a copy with a draft in its session's folder, or in the cache for a draft that lives only
   * this launch. Throws `DeviceFull` when that failed for want of space.
   */
  keep(uri: string, folder: string | null): string;
  /**
   * The copies `keep` put in `folder`, by name: each one's address, in order, or null where it is
   * no longer there. Every other copy there is deleted: no draft holds it any more.
   */
  kept(folder: string, names: readonly string[]): Array<string | null>;
  /**
   * Delete the kept folders of every session but these: a phone restored from a backup has the
   * files of sessions it no longer has.
   */
  keptFolders(folders: readonly string[]): void;
  /**
   * Let go of a copy: only the app's own, in its cache, its kept folders or opened in the app, is
   * ever deleted.
   */
  remove(uri: string, strict?: boolean): void;
  /** Delete the copies an earlier launch left in the cache: those kept with a draft stay. */
  sweep(): void;
};

/** The folder for copies of files given back to be edited (`write`). */
const EDITED = "Edited";
/** The folders in the app's cache the pickers put their copies in, and nothing else. */
const COPIES = ["ImagePicker", "DocumentPicker", "Pasted", EDITED];
/** Room iOS keeps for itself: with less free beyond a file, writing it fails for want of space. */
const FULL_BELOW = 100 * 1024 * 1024;

/** Where copies kept with drafts go (`keep`), a folder for each session in it. */
const keptRoot = () => new Directory(Paths.cache.parentDirectory, "Application Support", "Drafts");

/** The type a file goes as when its picker names none, as the desktop's. */
const UNTYPED = "application/octet-stream";

/** A name's extension, without its dot; "" when it has none. */
const extension = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
};

/**
 * A copy's name: the one the picker gave, ending as the copy handed over does (a photo the system
 * handed over as JPEG is `.jpg`), else the last part of the copy's address.
 */
function nameOf(uri: string, given: string | null | undefined): string {
  const own = decodeURIComponent(uri.slice(uri.lastIndexOf("/") + 1));
  if (!given) return own || "file";
  const handed = extension(own);
  const named = extension(given);
  if (!handed || named.toLowerCase() === handed.toLowerCase()) return given;
  return `${named ? given.slice(0, -named.length - 1) : given}.${handed}`;
}

/** A copy as chosen, its size read from the copy itself: the bytes that will go. */
function picked(uri: string, name: string | null | undefined, mimeType: string | undefined) {
  return { uri, name: nameOf(uri, name), mimeType: mimeType || UNTYPED, bytes: new File(uri).size };
}

const handedOver = new Map<string, { name: string; draft?: string; finish: () => void }>();

function finishOpened(uri: string) {
  for (const [source, opened] of handedOver) {
    if (source !== uri && opened.draft !== uri) continue;
    // A send, Remove or Forget can release the draft before the Keychain write lands.
    if (source !== uri) {
      const incoming = new File(source);
      if (incoming.exists) incoming.delete();
    }
    handedOver.delete(source);
    opened.finish();
    return;
  }
}

/** Files can clear its temporary Inbox even while the computer is reconnecting. */
export function openedFile(path: string, id: string, finish: () => void): PickedFile | null {
  // An update can change the container, including for URLs queued by earlier builds.
  const inbox = /^(?:file:.*\/)?((?:Documents\/Inbox|tmp\/[^/]+-Inbox)\/[^/]+)$/.exec(path);
  const uri = inbox ? `${Paths.document.parentDirectory.uri.replace(/\/$/, "")}/${inbox[1]}` : path;
  if (!uri.startsWith("file:")) return null;
  const source = new File(uri);
  const mimeType = source.type || UNTYPED;
  const folder = new Directory(Paths.cache.parentDirectory, "Application Support", "Opened");
  const opened = `opened-${id}`;
  const copy = new File(folder, opened);
  let file = copy;
  if (!copy.exists) {
    if (!source.exists) return null;
    try {
      source.moveSync(copy);
    } catch {
      // The Inbox copy may still be readable on a full phone.
      file = source;
    }
  }
  handedOver.set(file.uri, { name: opened, finish });
  return { uri: file.uri, name: nameOf(uri, null), mimeType, bytes: file.size, opened };
}

export function createPickers(device: CameraCheck, paste: NativePaste): Pickers {
  /** Copies written in this launch; the folder is swept at the next (`sweep`). */
  let written = 0;
  return {
    photos: async (most) => {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images", "videos"],
        allowsMultipleSelection: true,
        // 0 would be no limit.
        selectionLimit: Math.max(1, most),
        orderedSelection: true,
        // The system's compatible form: JPEG for a HEIC photo. At quality 1 nothing is made
        // smaller: a JPEG, a GIF or WebP comes as it is, a PNG drawn again as PNG.
        quality: 1,
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      });
      if (result.canceled) return { status: "cancelled" };
      return {
        status: "picked",
        files: result.assets.map((each) => picked(each.uri, each.fileName, each.mimeType)),
      };
    },
    camera: async () => {
      // With no camera, UIKit would end the app rather than open the picker: nothing is asked.
      if (!(await device.available())) return { status: "no-camera" };
      // Asked only now that Camera was chosen; once refused, iOS asks no more and says so here.
      const access = await ImagePicker.requestCameraPermissionsAsync();
      if (!access.granted) return { status: "camera-off" };
      // A JPEG at 0.8: a 12-megapixel photo stays within the gateway's picture limit.
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.8 });
      if (result.canceled) return { status: "cancelled" };
      return {
        status: "picked",
        files: result.assets.map((each) => picked(each.uri, each.fileName, each.mimeType)),
      };
    },
    files: async (multiple = true) => {
      const result = await DocumentPicker.getDocumentAsync({
        multiple,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return { status: "cancelled" };
      return {
        status: "picked",
        files: result.assets.map((each) => picked(each.uri, each.name, each.mimeType)),
      };
    },
    pasted: (listener) => {
      const subscription = paste.addListener("onPaste", ({ files, unread }) =>
        listener({
          files: files.map((each) => picked(each.uri, each.name, each.mimeType)),
          unread,
        }),
      );
      return () => subscription.remove();
    },
    read: (uri) => new File(uri).base64(),
    write: async (content) => {
      const bytes = fromBase64(content);
      if (!bytes) throw new Error("The file's content isn't base64.");
      const folder = new Directory(Paths.cache, EDITED);
      folder.create({ intermediates: true, idempotent: true });
      const copy = folder.createFile(`${Date.now()}-${(written += 1)}`, null);
      await copy.write(bytes);
      return copy.uri;
    },
    keep: (uri, folder) => {
      const file = new File(uri);
      try {
        const into =
          folder === null
            ? new Directory(Paths.cache, "DocumentPicker")
            : new Directory(keptRoot(), folder);
        into.create({ intermediates: true, idempotent: true });
        const opened = handedOver.get(uri);
        const copy = new File(into, opened?.name ?? `${Date.now()}-${(written += 1)}`);
        // The incoming copy stays until the Keychain has the draft.
        if (opened && folder !== null) {
          file.copySync(copy);
          opened.draft = copy.uri;
        } else {
          file.moveSync(copy);
          finishOpened(uri);
        }
        return copy.uri;
      } catch (error) {
        // Expo passes on no error code, so the free space the system reports says if it was room.
        // shortcut: another failure with this little room left is put down to it too; read the
        // error's code once Expo passes it on.
        if (Paths.availableDiskSpace < file.size + FULL_BELOW) throw new DeviceFull();
        throw error;
      }
    },
    kept: (folder, names) => {
      const into = new Directory(keptRoot(), folder);
      const named = new Set(names);
      try {
        for (const each of into.exists ? into.list() : []) if (!named.has(each.name)) each.delete();
      } catch {
        // What is left goes at the next launch.
      }
      return names.map((name) => {
        const copy = new File(into, name);
        return copy.exists ? copy.uri : null;
      });
    },
    keptFolders: (folders) => {
      const root = keptRoot();
      const saved = new Set(folders);
      try {
        for (const each of root.exists ? root.list() : []) if (!saved.has(each.name)) each.delete();
      } catch {
        // What is left goes at the next launch.
      }
    },
    remove: (uri, strict) => {
      const opened = handedOver.get(uri);
      if (!opened && !uri.startsWith(Paths.cache.uri) && !uri.startsWith(keptRoot().uri)) return;
      try {
        const copy = new File(uri);
        if (copy.exists) copy.delete();
        finishOpened(uri);
      } catch (error) {
        if (strict) throw error;
        // A copy that can't be deleted now is iOS's to clear with the rest of the cache, or, kept,
        // the next launch's (`kept`).
      }
    },
    sweep: () => {
      for (const name of COPIES) {
        try {
          const folder = new Directory(Paths.cache, name);
          if (folder.exists) folder.delete();
        } catch {
          // As above: iOS clears the cache in time.
        }
      }
    },
  };
}
