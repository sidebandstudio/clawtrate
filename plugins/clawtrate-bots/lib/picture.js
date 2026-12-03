// A bot's picture, set in the gateway's settings only (#864, #1646). `agents.update` with an
// avatar also rewrites the bot's IDENTITY.md from the whole configured identity; this writes
// `agents.entries.<bot>.identity.avatar` and nothing else, through the gateway's own config
// mutation, so no file in any workspace is touched.

import { createHash } from "node:crypto";
import { Refusal } from "./ledger.js";

/** The longest picture taken, in characters: the app's own `MAX_PICTURE_CHARS`. */
export const PICTURE_MAX_CHARS = 32_768;
const PNG_PREFIX = "data:image/png;base64,";
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const BOT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const DIGEST = /^[0-9a-f]{64}$/;
/** A picture the app can show: what it compares with the one the person saw. */
const SHOWABLE = /^(?:data:image\/(?:png|jpeg|webp|gif);base64,|https:\/\/)/i;

export const SAID = {
  uploads: "File and image uploads are turned off on this gateway, so the picture wasn't changed.",
  bot: "This bot isn't in the gateway's settings, so its picture can't be set here.",
  changed: "This bot's picture changed since you opened it. Look at it again, then choose.",
  elsewhere: "This bot's picture is set in a way Clawtrate can't show, so it wasn't replaced.",
  authority: "This connection no longer has admin access, so the picture wasn't changed.",
  unavailable: "This gateway can't change a bot's settings from a plugin.",
  conflict: "The gateway's settings changed while the picture was being saved. Try again.",
};

export const digest = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const bad = (message) => new Refusal("invalid", message);

/** A PNG data URL of at most `PICTURE_MAX_CHARS`: its signature, then whole chunks up to IEND. */
export function isPng(avatar) {
  if (typeof avatar !== "string" || avatar.length > PICTURE_MAX_CHARS) return false;
  if (!avatar.startsWith(PNG_PREFIX)) return false;
  const body = avatar.slice(PNG_PREFIX.length);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body) || body.length % 4 !== 0) return false;
  const bytes = Buffer.from(body, "base64");
  if (bytes.length < 8 + 12 * 2 || SIGNATURE.some((b, i) => bytes[i] !== b)) return false;
  let at = 8;
  let first = true;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (first && type !== "IHDR") return false;
    first = false;
    at += 12 + length;
    if (at > bytes.length) return false;
    if (type === "IEND") return at === bytes.length;
  }
  return false;
}

const uploadsOn = (config) => config?.gateway?.uploads?.enabled !== false;

/**
 * `clawtrate-bots.picture.set {bot, expected, avatar}`: `bot` a listed bot's id; `expected` the
 * SHA-256 of the picture the person saw (null when none); `avatar` the new PNG. Refused unless
 * uploads are on (at admission, and again with the caller's authority just before the config is
 * published), the bot has an entry in the settings, and the picture in the very snapshot the
 * mutation starts from is the one the person saw.
 */
export async function setPicture({ runtimeConfig, listBots, params, opts }) {
  const keys = Object.keys(params);
  if (keys.some((key) => !["bot", "expected", "avatar"].includes(key)))
    throw bad("Only bot, expected and avatar are taken.");
  const { bot, expected, avatar } = params;
  if (typeof bot !== "string" || !BOT_ID.test(bot)) throw bad("bot must be a bot's id.");
  if (expected !== null && (typeof expected !== "string" || !DIGEST.test(expected)))
    throw bad("expected must be the shown picture's SHA-256, or null for none.");
  if (!isPng(avatar))
    throw bad(`avatar must be a PNG data URL of at most ${PICTURE_MAX_CHARS} characters.`);
  if (
    typeof runtimeConfig?.mutateConfigFile !== "function" ||
    typeof runtimeConfig.current !== "function"
  )
    throw new Refusal("unavailable", SAID.unavailable);
  if (!uploadsOn(runtimeConfig.current())) throw new Refusal("uploads-disabled", SAID.uploads);
  if (!(await listBots()).some((each) => each.id?.toLowerCase() === bot.toLowerCase()))
    throw new Refusal("bot", SAID.bot);
  // Right before publication: the caller still holds this connection's authority, and the
  // gateway's committed settings still take uploads.
  const assertCurrent = () => {
    if (
      opts.hasCurrentClientAuthority?.() === false ||
      opts.client?.invalidated === true ||
      opts.client?.connectionSignal?.aborted === true
    )
      throw new Refusal("authority", SAID.authority);
    if (!uploadsOn(runtimeConfig.current())) throw new Refusal("uploads-disabled", SAID.uploads);
  };
  let key = null;
  const mutation = runtimeConfig.mutateConfigFile({
    afterWrite: { mode: "auto" },
    writeOptions: { assertCurrent },
    mutate: (draft) => {
      const entries = draft?.agents?.entries;
      key = entries && Object.keys(entries).find((k) => k.toLowerCase() === bot.toLowerCase());
      const entry = key === undefined || key === null ? null : entries[key];
      // Never makes an entry: a bot the settings don't name is the gateway's to describe.
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        throw new Refusal("bot", SAID.bot);
      const identity =
        entry.identity && typeof entry.identity === "object" && !Array.isArray(entry.identity)
          ? entry.identity
          : {};
      const now =
        typeof identity.avatar === "string" && identity.avatar.trim()
          ? identity.avatar.trim()
          : null;
      if (now !== null && !SHOWABLE.test(now))
        throw new Refusal("picture-elsewhere", SAID.elsewhere);
      if ((now === null ? null : digest(now)) !== expected)
        throw new Refusal("picture-changed", SAID.changed);
      entry.identity = { ...identity, avatar };
    },
  });
  try {
    await mutation;
  } catch (error) {
    // The settings changed between the snapshot the picture was checked in and its publication:
    // nothing was written, and the person's Try again checks the picture against the new ones.
    if (error?.name === "ConfigMutationConflictError")
      throw new Refusal("config-changed", SAID.conflict);
    throw error;
  }
  return { bot: key, avatar: digest(avatar) };
}
