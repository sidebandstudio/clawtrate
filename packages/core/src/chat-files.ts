// A file a bot handed over in a task that isn't a picture (F-115), read only
// when the person asks to save it. It takes the same route as a bot's picture
// (`pictures.ts`): `artifacts.download` issues a download on the gateway's own
// origin with a short ticket, and only that is fetched, by the host. Any type
// is read, never by its bytes: the viewer only hands them to the host to save,
// and nothing opens or runs them.

import type { FileTransferStart } from "./files.ts";
import { MAX_SAVE_BYTES } from "./files.ts";

/** The largest file saved: the most the host saves for a viewer (`MAX_SAVE_BYTES`, 5 MB). */
export const MAX_CHAT_FILE_BYTES = MAX_SAVE_BYTES;

export type ChatFileRead =
  | {
      status: "content";
      /** The type the gateway served it as, lower-cased; empty when it named none. */
      mimeType: string;
      /** The exact number of bytes fetched. */
      bytes: number;
      transfer: FileTransferStart;
    }
  | { status: "too-large"; limit: number }
  /** The gateway lists the file but has no content to send: nothing to open or save. */
  | { status: "unsupported"; message: string }
  /**
   * The gateway named an address that isn't on it: never fetched. `url` is as the gateway passed
   * it, for the person to open themselves, or null when it carries a user name or a password
   * (never passed on); `host` is its host name.
   */
  | { status: "elsewhere"; url: string | null; host: string; message: string }
  /** `gone`: the file's content is no longer kept anywhere, so trying again finds nothing. */
  | { status: "failed"; message: string; gone?: true };

/**
 * The most of a page a bot handed over that is drawn in a frame (256 KiB), in the conversation or
 * the Work pane, and of code shown under its message: at most the Work pane's text preview
 * (`MAX_PREVIEW_CHARS`). A larger page shows its facts and this limit; it can still be saved.
 */
export const MAX_DRAWN_PAGE_BYTES = 262_144;

/**
 * Frames drawing a bot's pages alive at once in one conversation. A frame lives only while it is
 * near the view; one that would be past this many shows its name and "Open in the pane" instead.
 */
export const MAX_LIVE_PAGE_FRAMES = 3;

/**
 * The most work the cleaning of one page's styles may take: characters looked at, over all its
 * `style` attributes and elements (512 KiB of them, twice the most of a page that is drawn). Each
 * character is looked at once, so a page of a size that is drawn stays well inside it; one that
 * spends it is not drawn, and says so.
 */
export const MAX_PAGE_CLEAN_WORK = 524_288;

/**
 * Levels of the highlighter's spans that carry their classes in a piece of code a bot handed
 * over, or a fenced block. A text can nest spans as deep as it likes (a template inside a
 * template); a span deeper keeps the classes of the level at this bound, so its text is still
 * whole and in order, and colouring takes work in a straight line with the text.
 */
export const MAX_HIGHLIGHT_NESTING = 32;

/** Whether a file of this size, as the gateway gave it, is over what Clawtrate saves. */
export const isTooLargeToSave = (sizeBytes: number | null): boolean =>
  sizeBytes !== null && sizeBytes > MAX_CHAT_FILE_BYTES;
