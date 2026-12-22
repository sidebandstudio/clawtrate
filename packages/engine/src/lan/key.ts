// The engine's own key and certificate for the local network, kept in its home. Both are made with
// Node's own crypto: the key (ECDSA P-256) once, the certificate from it whenever there is none that
// fits. A device pins the key, never the certificate: one made again from the same key keeps the pin.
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
export const LAN_KEY_UNREADABLE =
  "The engine's key for the local network can't be read; it is left as it is.";
export const LAN_NOT_SAVED = "The engine could not save its key for the local network.";
/** Said at a start that finds no key: a new one is made only once a person turns it on again. */
export const LAN_NO_KEY_LINE =
  "The engine's key for the local network is gone. Turning the local network on again makes a new one, and each device paired there must then pair again.";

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

/** Said at a start whose key, certificate or their folder can't be made this user's alone. */
export const LAN_NOT_PRIVATE_LINE =
  "The engine's key for the local network is not this user's alone; it does not listen there.";

/**
 * Puts what there is of them right: the folder at 0700, the key and the certificate at 0600. False
 * when one is a link or not a plain file or folder, belongs to another user, or can't be changed.
 */
function keepPrivate(folder: string): boolean {
  const uid = process.getuid?.();
  const entries: [string, number, boolean][] = [
    [folder, 0o700, true],
    [join(folder, LAN_KEY_FILE), 0o600, false],
    [join(folder, LAN_CERT_FILE), 0o600, false],
  ];
  try {
    for (const [path, mode, isFolder] of entries) {
      let found;
      try {
        found = lstatSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (found.isSymbolicLink() || (isFolder ? !found.isDirectory() : !found.isFile())) {
        return false;
      }
      if (uid !== undefined && found.uid !== uid) return false;
      if ((found.mode & 0o777) !== mode) chmodSync(path, mode);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * What a listener is made with: the key and the certificate kept in `home`, a certificate that is
 * missing or not the key's made again from it. A missing key is made only with `makeKey`, when a
 * person turns the local network on: a new key is one no paired device knows. A key that is there
 * and can't be read, or can't be this user's alone, is left as it is and refused.
 */
export function lanMaterial(home: string, makeKey: boolean): LanMaterial | { refused: string } {
  const folder = join(home, LAN_FOLDER);
  const keyPath = join(folder, LAN_KEY_FILE);
  const certPath = join(folder, LAN_CERT_FILE);
  if (!keepPrivate(folder)) return { refused: LAN_NOT_PRIVATE_LINE };
  let kept;
  try {
    kept = keptKey(keyPath);
  } catch {
    return { refused: LAN_KEY_UNREADABLE };
  }
  if (kept === undefined) {
    if (!makeKey) return { refused: LAN_NO_KEY_LINE };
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
    cert = readPlain(certPath);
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
