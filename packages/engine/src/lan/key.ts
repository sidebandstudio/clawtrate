// The engine's own key and certificate, kept in its home, by which a device knows the engine it was
// paired with. Both are made with Node's own crypto: the key (ECDSA P-256) once, at the first start,
// the certificate from it whenever there is none that fits. A device pins the key, never the
// certificate: one made again from the same key keeps the pin.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createSecureContext } from "node:tls";
import { KEY_GONE, KEY_UNREADABLE } from "../key-words.ts";
import { shellWord } from "../shell-word.ts";

/** The folder in the engine's home that holds the key and the certificate, this user's alone. */
export const LAN_FOLDER = "lan";
/** The key, PKCS #8 PEM, readable by this user alone. */
export const LAN_KEY_FILE = "key.pem";
/** The self-signed certificate made from the key. */
export const LAN_CERT_FILE = "cert.pem";
/**
 * The pin a device keeps: the SHA-256 of the key's SubjectPublicKeyInfo DER, base64url without
 * padding. Always this many characters.
 */
export const PIN_CHARS = 43;
/** A pin as it is written: 42 characters, then one that ends 32 bytes' encoding. */
export const PIN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export const LAN_NOT_ON_WINDOWS = "The local network is not available on Windows yet.";
export const LAN_NOT_SAVED = "The engine couldn't save its key, so no device can be added.";

/** The key, the certificate and the pin a listener is made with. */
export interface LanMaterial {
  key: string;
  cert: string;
  pin: string;
}

/** A key's public half as SubjectPublicKeyInfo DER, from either half. */
const spkiOf = (key: KeyObject): Buffer =>
  (key.type === "public" ? key : createPublicKey(key)).export({ type: "spki", format: "der" });

/** The pin of a key: the SHA-256 of its public key's SubjectPublicKeyInfo DER, base64url. */
export const pinOf = (key: KeyObject): string =>
  createHash("sha256").update(spkiOf(key)).digest("base64url");

/** One DER element: its tag, its length and its content. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  const n = content.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}
const SEQUENCE = 0x30;
/** `ecdsa-with-SHA256`, as an algorithm. */
const ECDSA_SHA256 = der(SEQUENCE, Buffer.from("06082a8648ce3d040302", "hex"));
/** `CN=clawtrate-engine`, the certificate's subject and issuer. It names no person or computer. */
const CERT_NAME = der(
  SEQUENCE,
  der(
    0x31,
    der(SEQUENCE, Buffer.from("0603550403", "hex"), der(0x0c, Buffer.from("clawtrate-engine"))),
  ),
);

/**
 * A self-signed X.509 certificate of `key`, in PEM. Beside the key and a random serial number every
 * field is fixed, so nothing a person or another computer wrote goes into it. So are its dates, 2025
 * to 2049: no clock is read. They are in the short form every date before 2050 must have.
 */
export function certificateOf(
  key: KeyObject,
  from = "250101000000Z",
  to = "491231235959Z",
): string {
  const serial = randomBytes(16);
  // Positive, and never shortened: DER allows a number no zeros in front.
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const signed = der(
    SEQUENCE,
    der(0xa0, der(0x02, Buffer.from([2]))), // Version 3.
    der(0x02, serial),
    ECDSA_SHA256,
    CERT_NAME,
    der(SEQUENCE, der(0x17, Buffer.from(from)), der(0x17, Buffer.from(to))),
    CERT_NAME,
    spkiOf(key),
  );
  const signature = der(0x03, Buffer.from([0]), sign("sha256", signed, key));
  const lines = der(SEQUENCE, signed, ECDSA_SHA256, signature)
    .toString("base64")
    .match(/.{1,64}/g)!;
  return ["-----BEGIN CERTIFICATE-----", ...lines, "-----END CERTIFICATE-----", ""].join("\n");
}

/** A plain file's text, never through a link; undefined when there is none. */
function readPlain(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a file.`);
    return readFileSync(fd, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Puts `text` at `path`, readable by this user alone: whole, or what was there stays. */
function writeWhole(path: string, text: string): void {
  const staged = `${path}.new`;
  rmSync(staged, { force: true });
  try {
    const fd = openSync(
      staged,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(staged, path);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

/** The key kept, or undefined when there is none; throws for one that can't be read. */
function keptKey(path: string): { key: KeyObject; text: string } | undefined {
  const text = readPlain(path);
  if (text === undefined) return undefined;
  const key = createPrivateKey(text);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("The key is not an ECDSA P-256 key.");
  }
  return { key, text };
}

/**
 * Whether `cert` is a certificate of `key` a listener can use. Its dates are left aside, so neither
 * its end nor a wrong clock stops the listener: a device decides by the key alone.
 */
function certFits(key: KeyObject, keyText: string, cert: string): boolean {
  try {
    if (!spkiOf(new X509Certificate(cert).publicKey).equals(spkiOf(key))) return false;
    createSecureContext({ key: keyText, cert });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether what is at `path`, if anything, is this user's alone, its mode put right: the folder at
 * 0700, a file at 0600. Never a link, another user's, or one that can't be changed.
 */
function ownAlone(path: string, kind: "folder" | "file"): boolean {
  const mode = kind === "folder" ? 0o700 : 0o600;
  const uid = process.getuid?.();
  try {
    const found = lstatSync(path);
    if (!(kind === "folder" ? found.isDirectory() : found.isFile())) return false;
    if (uid !== undefined && found.uid !== uid) return false;
    if ((found.mode & 0o777) !== mode) chmodSync(path, mode);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * What a listener is made with: the key and the certificate kept in `home`, a certificate that is
 * missing or not the key's made again from it. A missing key is made only with `makeKey`: a new key
 * is one no paired device knows. A key that is there and can't be read, or that can't be this user's
 * alone, itself or by its folder, is left as it is and refused.
 */
export function lanMaterial(home: string, makeKey: boolean): LanMaterial | { refused: string } {
  const folder = join(home, LAN_FOLDER);
  const keyPath = join(folder, LAN_KEY_FILE);
  const certPath = join(folder, LAN_CERT_FILE);
  if (!ownAlone(folder, "folder") || !ownAlone(keyPath, "file")) return { refused: KEY_UNREADABLE };
  let kept;
  try {
    kept = keptKey(keyPath);
  } catch {
    return { refused: KEY_UNREADABLE };
  }
  if (kept === undefined) {
    if (!makeKey) return { refused: KEY_GONE };
    // None was there a moment ago, and only one engine at a time holds a home: this replaces none.
    const { privateKey: key } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    kept = { key, text: key.export({ type: "pkcs8", format: "pem" }) as string };
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeWhole(keyPath, kept.text);
    } catch {
      return { refused: LAN_NOT_SAVED };
    }
  }
  const { key, text } = kept;
  let cert: string | undefined;
  try {
    cert = ownAlone(certPath, "file") ? readPlain(certPath) : undefined;
    if (cert === undefined || !certFits(key, text, cert)) {
      cert = certificateOf(key);
      writeWhole(certPath, cert);
    }
  } catch {
    // It can't be read or saved: the listener has one all the same, and the next start makes another.
    cert ??= certificateOf(key);
  }
  return { key: text, cert, pin: pinOf(key) };
}

/** What the record keeps of the engine's key: whether it ever had one, and that one's pin. */
export interface KeyKept {
  keyKept(): { had: boolean; pin: string | undefined };
  keepKey(pin: string): void;
}

/** The engine's one key while it runs, for every way in that shows it and every device told it. */
export interface EngineKey {
  /** The key and its certificate, or the sentence that says why there is none. */
  now(): LanMaterial | { refused: string };
  /**
   * `now`, with a new key where the one devices know is gone or can't be read: a person here asked
   * for it. A file in its place, unreadable or with another key, is kept under another name, and so
   * is a folder that isn't this user's alone, whole; `byHand` is the command that moves it where the
   * engine can't.
   */
  renew(): LanMaterial | { refused: string } | { byHand: string };
  /** Calls `listener` once `now` has a key it didn't have before, whoever asked for it. */
  onRead(listener: () => void): void;
}

/** Why `key` has none to show, as it is refused; undefined while it has one. */
export function noKeyOf(key: EngineKey | undefined): { refused: string } | undefined {
  const found = key?.now();
  return found !== undefined && "refused" in found ? found : undefined;
}

/**
 * The key kept in `home`, made at the first start. One that is gone, or is another than the record
 * names, is the same to a paired device: it is said, and only `renew` makes another, as for one that
 * can't be read. Once read, the key stays for as long as the engine runs.
 */
export function engineKey(home: string, record: KeyKept, move = renameSync): EngineKey {
  let held: LanMaterial | undefined;
  /** What `onRead` was given. */
  let read = (): void => {};
  const hold = (found: LanMaterial): LanMaterial => {
    record.keepKey(found.pin);
    return (held = found);
  };
  const now = (): LanMaterial | { refused: string } => {
    if (held !== undefined) return held;
    const { had, pin } = record.keyKept();
    const found = lanMaterial(home, !had);
    if ("refused" in found) return found;
    if (pin !== undefined && pin !== found.pin) return { refused: KEY_GONE };
    hold(found);
    read();
    return found;
  };
  const folder = join(home, LAN_FOLDER);
  const there = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  return {
    now,
    onRead(listener) {
      read = listener;
    },
    renew() {
      const found = now();
      if (!("refused" in found)) return found;
      const { refused } = found;
      if (refused !== KEY_GONE && refused !== KEY_UNREADABLE) return found;
      const whole = !ownAlone(folder, "folder");
      const from = whole ? folder : join(folder, LAN_KEY_FILE);
      if (there(from)) {
        const why = refused === KEY_UNREADABLE ? "unreadable" : "other";
        const aside = (n: number) =>
          whole ? `${folder}-${why}-${n}` : join(folder, `key-${why}-${n}.pem`);
        let n = 1;
        while (there(aside(n))) n += 1;
        const to = aside(n);
        try {
          move(from, to);
        } catch {
          // Windows has no such command to give.
          if (process.platform === "win32") return found;
          return { byHand: `sudo mv ${shellWord(from)} ${shellWord(to)}` };
        }
      }
      const made = lanMaterial(home, true);
      return "refused" in made ? made : hold(made);
    },
  };
}
