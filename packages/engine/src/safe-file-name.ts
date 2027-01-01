// The name a file another program or person named is saved under: by the app, and by the engine for
// a file a bot gets from another bot. No file system here: the engine and its clients share it.
import { utf8Length } from "@clawtrate/core";
import { MAX_FILE_NAME_BYTES } from "./wire/frames.ts";

/** The most characters of a name that are read: a longer one is cut to this many first. */
const MAX_RAW_NAME_CHARS = 8_192;
/** An ending longer than this many characters, its dot included, is cut with the rest of a name. */
const ENDING_CHARS = 16;

/**
 * Format, ignorable and separator characters, the blank braille pattern and lone surrogates: they
 * don't show, or turn the text's order.
 */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cs}\p{Zl}\p{Zp}\u2800]/gu;

/**
 * A name's stem and its ending, which starts with its dot (".tar.gz" is one); no ending for none or
 * a long one.
 */
export function nameParts(name: string): { stem: string; ending: string } {
  const packed = /\.tar\.[a-z0-9]{1,5}$/iu.exec(name);
  const dot = packed?.index || name.lastIndexOf(".");
  const at = dot > 0 && name.length - dot <= ENDING_CHARS ? dot : name.length;
  return { stem: name.slice(0, at), ending: name.slice(at) };
}

/**
 * `stem` and `ending` as one name of at most `max` UTF-8 bytes: a longer stem is cut between
 * characters and ends in "…".
 */
export function fitName(stem: string, ending: string, max = MAX_FILE_NAME_BYTES): string {
  const room = max - utf8Length(ending);
  if (utf8Length(stem) <= room) return stem + ending;
  let kept = "";
  let left = room - utf8Length("…");
  for (const char of stem) {
    left -= utf8Length(char);
    if (left < 0) break;
    kept += char;
  }
  return `${kept}…${ending}`;
}

/**
 * A name safe to save under: its last part alone, never a folder; no character that doesn't show
 * or that turns the text's order; control characters and those a file system refuses as "_"; no
 * dot or space at its start, and one space for several, so its ending stays in view; at most `max`
 * UTF-8 bytes, cut between characters with its ending kept (`fitName`).
 * "file" when nothing is left.
 */
export function safeFileName(raw: unknown, max = MAX_FILE_NAME_BYTES): string {
  const name = typeof raw === "string" ? raw.slice(0, MAX_RAW_NAME_CHARS) : "";
  const path = name.replace(UNSEEN, "").replaceAll("\\", "/").replace(/\/+$/, "");
  const cleaned = path
    .slice(path.lastIndexOf("/") + 1)
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\p{Cc}/gu, "_")
    .replace(/^[\s.]+/u, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned === "") return "file";
  const { stem, ending } = nameParts(cleaned);
  return fitName(stem, ending, max);
}
