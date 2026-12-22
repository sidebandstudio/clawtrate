// A bot's picture (bots.md section 8; #864): saved with the bots plugin's
// `clawtrate-bots.picture.set` where the gateway's hello lists it, which writes the picture in
// the bot's settings only. Never `agents.update`, which also rewrites the bot's IDENTITY.md from
// the whole configured identity. The plugin saves only while the settings hold the picture Edit
// picture showed (`expected`). A gateway without that method gets the rename's settings write
// (#1646): one `config.patch` of `agents.entries.<bot>.identity.avatar` only,
// under the hash of the settings read when Edit picture opened (`pictureRead`), and only while
// that read holds the picture it showed.

import { sha256Hex, utf8Bytes } from "./bytes.ts";

/** What the person is told when a picture was refused: each time, nothing was written. */
export const PICTURE_REFUSED = {
  missing:
    "This gateway doesn't have Clawtrate's bots plugin, so a bot's picture can't be changed here.",
  unavailable:
    "This gateway can't change a bot's settings from a plugin, so the picture wasn't changed.",
  "uploads-disabled":
    "File and image uploads are turned off on this gateway, so the picture wasn't changed.",
  bot: "This bot isn't in the gateway's settings, so its picture can't be set here.",
  "picture-changed":
    "This bot's picture changed since you opened it. Look at it again, then choose.",
  "picture-elsewhere":
    "This bot's picture is set in a way Clawtrate can't show, so it wasn't replaced.",
  authority: "This connection no longer has admin access, so the picture wasn't changed.",
  "config-changed": "The gateway's settings changed while the picture was being saved. Try again.",
} as const;

/** The picture Edit picture showed, as the plugin compares it: its URL's SHA-256, null for none. */
export function pictureDigest(shown: string | null): string | null {
  const url = shown?.trim();
  return url ? sha256Hex(utf8Bytes(url)) : null;
}
