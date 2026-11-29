// The system's own pickers for "+" (F-284), from Expo's packages: Photos is the system photo
// picker (PHPicker), which runs outside the app and needs no access to the library, so nothing
// is asked; Camera asks for the camera, as iOS does the first time, only once Camera is chosen;
// Files is the document picker. Each gives the app a copy in its cache, read only when the
// message is sent and deleted once it no longer needs it (`attached.ts`). A picture goes as the
// library keeps it, its original bytes copied, never re-encoded or made smaller.

import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";

/** A file the person chose: the app's copy, with its name, type and size. */
export type PickedFile = { uri: string; name: string; mimeType: string; bytes: number };

/** What a picker gave: files, nothing (closed), or the camera is off for the app. */
export type Picked =
  { status: "picked"; files: PickedFile[] } | { status: "cancelled" } | { status: "camera-off" };

export type Pickers = {
  /** Pictures and videos from the library, at most `most` of them, in the order chosen. */
  photos(most: number): Promise<Picked>;
  /** One photo taken now. */
  camera(): Promise<Picked>;
  /** Any files from Files. */
  files(): Promise<Picked>;
  /** A copy's content as base64. */
  read(uri: string): Promise<string>;
  /** Let go of a copy: only the app's own, in its cache, is ever deleted. */
  remove(uri: string): void;
  /** Delete the copies an earlier launch left: no file chosen then is kept for this one. */
  sweep(): void;
};

/** The folders in the app's cache the pickers put their copies in, and nothing else. */
const COPIES = ["ImagePicker", "DocumentPicker"];

/** The type a file goes as when its picker names none, as the desktop's. */
const UNTYPED = "application/octet-stream";

/** A copy's name: the one the picker gave, else the last part of its address. */
const nameOf = (uri: string, given: string | null | undefined) =>
  given || decodeURIComponent(uri.slice(uri.lastIndexOf("/") + 1)) || "file";

/** A copy as chosen, its size read from the copy itself: the bytes that will go. */
function picked(uri: string, name: string | null | undefined, mimeType: string | undefined) {
  return { uri, name: nameOf(uri, name), mimeType: mimeType || UNTYPED, bytes: new File(uri).size };
}

export function createPickers(): Pickers {
  return {
    photos: async (most) => {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images", "videos"],
        allowsMultipleSelection: true,
        // 0 would be no limit.
        selectionLimit: Math.max(1, most),
        orderedSelection: true,
        // The original file, copied as it is: no re-encoding, no smaller copy.
        quality: 1,
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
      });
      if (result.canceled) return { status: "cancelled" };
      return {
        status: "picked",
        files: result.assets.map((each) => picked(each.uri, each.fileName, each.mimeType)),
      };
    },
    camera: async () => {
      // Asked only now that Camera was chosen; once refused, iOS asks no more and says so here.
      const access = await ImagePicker.requestCameraPermissionsAsync();
      if (!access.granted) return { status: "camera-off" };
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 });
      if (result.canceled) return { status: "cancelled" };
      return {
        status: "picked",
        files: result.assets.map((each) => picked(each.uri, each.fileName, each.mimeType)),
      };
    },
    files: async () => {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return { status: "cancelled" };
      return {
        status: "picked",
        files: result.assets.map((each) => picked(each.uri, each.name, each.mimeType)),
      };
    },
    read: (uri) => new File(uri).base64(),
    remove: (uri) => {
      if (!uri.startsWith(Paths.cache.uri)) return;
      try {
        const copy = new File(uri);
        if (copy.exists) copy.delete();
      } catch {
        // A copy that can't be deleted now is iOS's to clear with the rest of the cache.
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
