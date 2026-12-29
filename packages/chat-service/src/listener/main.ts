// The listener as a program: its settings and files, its health line and how it ends. Everything
// it prints is a fixed line or a number.
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { record } from "../slack.ts";
import { startListener, type Recent, type Resume } from "./listener.ts";
import { deletedOf, snowflake } from "./protocol.ts";

export const SETTINGS = [
  "CHAT_ORIGIN",
  "CHAT_LISTENER_LOGIN_FILE",
  "CHAT_LISTENER_KEY_FILE",
] as const;
/** The program ends with this when starting it again would only do harm (`listener.service`). */
export const OF_NO_USE = 78;
const HEALTH_MS = 60_000;
const SAVE_MS = 1_000;

export class SettingError extends Error {
  override name = "SettingError";
}
function setting(env: NodeJS.ProcessEnv, name: (typeof SETTINGS)[number]): string {
  const value = env[name]?.trim();
  if (!value) throw new SettingError(`${name} is not set; the listener can't start without it.`);
  return value;
}
/** A file that this user alone may read. */
function secret(env: NodeJS.ProcessEnv, name: (typeof SETTINGS)[number]): string {
  const path = setting(env, name);
  let found: { mode: number; text: string };
  try {
    found = { mode: statSync(path).mode, text: readFileSync(path, "utf8").trim() };
  } catch {
    throw new SettingError(`${name} names no file that can be read.`);
  }
  if ((found.mode & 0o077) !== 0)
    throw new SettingError(`${name} names a file that others may read.`);
  if (!found.text) throw new SettingError(`${name} names an empty file.`);
  return found.text;
}

export function readSettings(env: NodeJS.ProcessEnv) {
  const url = URL.parse(setting(env, "CHAT_ORIGIN"));
  if (url?.protocol !== "https:") throw new SettingError("CHAT_ORIGIN must be https.");
  const login = secret(env, "CHAT_LISTENER_LOGIN_FILE");
  if (!/^[A-Za-z0-9_.-]+$/.test(login))
    throw new SettingError("CHAT_LISTENER_LOGIN_FILE holds no bot login.");
  const pem = secret(env, "CHAT_LISTENER_KEY_FILE");
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    // Said below, without a word of what the file holds.
  }
  if (key?.asymmetricKeyType !== "ed25519")
    throw new SettingError("CHAT_LISTENER_KEY_FILE holds no Ed25519 key.");
  const own = key;
  return {
    origin: url.origin,
    login,
    publicKey: createPublicKey(own).export({ format: "jwk" }).x!,
    sign: (text: string) => sign(null, Buffer.from(text), own).toString("base64url"),
    // Kept in memory by the system and gone when the machine restarts.
    folder: env.RUNTIME_DIRECTORY?.trim() || null,
  };
}

const whole = (value: unknown): value is number => Number.isSafeInteger(value);
const recentOf = (value: unknown): Recent[] => {
  const message = deletedOf(value);
  const at = record(value)?.at;
  return message && whole(at) ? [{ ...message, at }] : [];
};
/**
 * Where Discord's session stands, so that a restart loses no message, and for three minutes whose
 * each one is, so that it loses no deletion: ids, numbers, times and Discord's address to resume at.
 */
export function sessionFile(folder: string | null) {
  const path = folder && join(folder, "session.json");
  let saved = "";
  return {
    load(): Resume | null {
      try {
        const file = record(JSON.parse(readFileSync(path!, "utf8"))) ?? {};
        const { id, url, seq, me, seen, recent } = file;
        if (typeof id !== "string" || typeof url !== "string" || !snowflake(me)) return null;
        if (!whole(seq) || !whole(seen)) return null;
        const list = Array.isArray(recent) ? recent.flatMap(recentOf) : [];
        return { id, url, seq, me, seen, recent: list };
      } catch {
        return null;
      }
    },
    save(session: Resume | null): void {
      const text = JSON.stringify(session);
      if (!path || text === saved) return;
      if (session === null) rmSync(path, { force: true });
      else {
        writeFileSync(`${path}.new`, text, { mode: 0o600 });
        renameSync(`${path}.new`, path);
      }
      saved = text;
    },
  };
}

if (import.meta.main) {
  const log = (line: string) => process.stdout.write(`${line}\n`);
  // An error can hold a message, an address or the login, so only this line says that there was one.
  for (const kind of ["uncaughtException", "unhandledRejection"] as const)
    process.on(kind, () => {
      log("The listener failed.");
      process.exit(1);
    });
  try {
    const settings = readSettings(process.env);
    log(`The listener's public key is ${settings.publicKey}.`);
    const file = sessionFile(settings.folder);
    const listener = startListener({
      ...settings,
      open: (url) => new WebSocket(url),
      fetch: (input, init) => fetch(input, init),
      pause,
      random: Math.random,
      now: Date.now,
      log,
      session: file.load(),
    });
    setInterval(() => file.save(listener.session()), SAVE_MS);
    setInterval(() => log(listener.health()), HEALTH_MS);
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => {
        file.save(listener.session());
        listener.stop();
        // Long enough for the two connections to say goodbye.
        setTimeout(() => process.exit(0), 500);
      });
    const why = await listener.done;
    // The session's file may be the other one's by now.
    if (why === "replaced") log("Another listener has taken this one's place.");
    else if (why !== null) {
      file.save(null);
      log(`Discord doesn't take the listener (${why}). It won't try again by itself.`);
    }
    if (why !== null) process.exit(OF_NO_USE);
  } catch (error) {
    log(error instanceof SettingError ? error.message : "The listener couldn't start.");
    process.exit(OF_NO_USE);
  }
}
