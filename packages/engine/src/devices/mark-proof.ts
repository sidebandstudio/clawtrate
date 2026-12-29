// The engine's proof, to an app that asks over SSH, that this is its computer: made before that app
// gives an administrator's password there (`administrator.ts` of `@clawtrate/machines`). An engine's id
// and its key's pin are no secrets, so whoever answers in its place can say them. The engine signs
// the app's own word instead, with the key every device of its knows, and only for who asks on its
// control socket. A computer in between could pass the word on and hand the signature back, so the
// SSH keys of the engine's computer are signed too: the app compares them with the key its own
// connection was made with. The text names what it is for, and is no other text the engine signs.
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pinOf } from "../lan/key.ts";

/** Where a Mac and Linux keep the keys their own SSH shows; every account may read the public ones. */
export const SSH_FOLDER = "/etc/ssh";
const HOST_KEY_FILE = /^ssh_host_[a-z0-9]+_key\.pub$/;
/** A public key as SSH writes it: its kind and the key, before any comment. */
const HOST_KEY = /^([a-z0-9@.-]{1,64}) ([A-Za-z0-9+/]{1,2048}={0,2})(?: |$)/;
const MAX_HOST_KEYS = 16;

/** What the app made up for one connection. */
export const isMarkWord = (word: unknown): word is string =>
  typeof word === "string" && /^[a-z0-9-]{32,64}$/.test(word);

/** What is signed. */
export interface MarkSaid {
  engineId: string;
  /** The device the mark is for. */
  deviceId: string;
  word: string;
  hostKeys: readonly string[];
}

export interface MarkProof {
  /** The engine's public key, SubjectPublicKeyInfo DER in base64: its pin is what a device knows. */
  key: string;
  hostKeys: readonly string[];
  signature: string;
}

const PURPOSE = "Clawtrate: this is the engine's own computer, for marking a device over SSH. 1";
const textOf = ({ engineId, deviceId, word, hostKeys }: MarkSaid): Buffer =>
  Buffer.from(JSON.stringify([PURPOSE, engineId, deviceId, word, hostKeys]));

/** The public keys of this computer's own SSH, in the order of their files' names. */
export function hostKeysIn(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => HOST_KEY_FILE.test(name));
  } catch {
    return [];
  }
  return names
    .sort()
    .flatMap((name) => {
      try {
        const [, kind, key] =
          HOST_KEY.exec(readFileSync(join(folder, name), "utf8").trimEnd()) ?? [];
        return kind === undefined ? [] : [`${kind} ${key}`];
      } catch {
        return [];
      }
    })
    .slice(0, MAX_HOST_KEYS);
}

/** `key`: the engine's private key as its file holds it. */
export function proveMark(key: string, said: MarkSaid): MarkProof {
  const own = createPrivateKey(key);
  const shown = createPublicKey(own).export({ type: "spki", format: "der" });
  return {
    key: shown.toString("base64"),
    hostKeys: said.hostKeys,
    signature: sign("sha256", textOf(said), own).toString("base64"),
  };
}

/**
 * The SSH keys of the computer the engine with `key`, its pin, runs on, once `proof` is that engine's
 * for this word and device; null for anything else.
 */
export function provenMark(
  proof: unknown,
  { key: pin, ...said }: Omit<MarkSaid, "hostKeys"> & { key: string },
): readonly string[] | null {
  if (typeof proof !== "object" || proof === null) return null;
  const { key, hostKeys, signature } = proof as Record<string, unknown>;
  if (typeof key !== "string" || typeof signature !== "string" || !Array.isArray(hostKeys))
    return null;
  if (hostKeys.length > MAX_HOST_KEYS) return null;
  if (!hostKeys.every((each): each is string => typeof each === "string")) return null;
  let shown: KeyObject;
  try {
    shown = createPublicKey({ key: Buffer.from(key, "base64"), type: "spki", format: "der" });
    if (pinOf(shown) !== pin) return null;
    const text = textOf({ ...said, hostKeys });
    return verify("sha256", text, shown, Buffer.from(signature, "base64")) ? hostKeys : null;
  } catch {
    return null;
  }
}
