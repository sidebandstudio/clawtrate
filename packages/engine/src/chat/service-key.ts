// The engine's own key to the channel service (#4187): an Ed25519 key made for nothing else, kept
// in the engine's home where only its user can read it. The service knows an engine by it alone.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

export const CHAT_KEY_FILE = "chat-service.key";

export interface ChatKey {
  /** The raw public key, base64url. */
  readonly key: string;
  /** What the service names this engine by: it follows from the key, so nobody chooses it. */
  readonly engineId: string;
  sign(text: string): string;
}

function keyOf(privateKey: KeyObject): ChatKey {
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Not the chat service's key.");
  const { x } = createPublicKey(privateKey).export({ format: "jwk" });
  const raw = Buffer.from(x!, "base64url");
  return {
    key: raw.toString("base64url"),
    engineId: createHash("sha256").update(raw).digest("base64url"),
    sign: (text) => sign(null, Buffer.from(text), privateKey).toString("base64url"),
  };
}

/**
 * The home's key, made the first time it is needed. One that is a link, not only this user's or
 * can't be read is an error, never replaced: another key would be another engine to the service.
 * Windows has no such mode, and Node says there that all may read every file.
 */
export function chatKey(home: string, platform: NodeJS.Platform = process.platform): ChatKey {
  const path = join(home, CHAT_KEY_FILE);
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) {
    const { privateKey } = generateKeyPairSync("ed25519");
    const fresh = `${path}.${randomUUID()}`;
    try {
      const file = openSync(fresh, "wx", 0o600);
      try {
        writeSync(file, privateKey.export({ format: "pem", type: "pkcs8" }));
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      // Never over one that is there.
      linkSync(fresh, path);
    } finally {
      rmSync(fresh, { force: true });
    }
    return keyOf(privateKey);
  }
  if (!found.isFile() || (platform !== "win32" && (found.mode & 0o077) !== 0))
    throw new Error("The chat service's key can't be used: its file isn't this user's alone.");
  return keyOf(createPrivateKey(readFileSync(path)));
}
