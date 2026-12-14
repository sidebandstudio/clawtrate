// The engine's own key and certificate for the local network, kept in its home. The key is made
// once with Node's own crypto (ECDSA P-256); the certificate is self-signed from it by the system's
// `openssl`, which runs only when `lan.on` needs a certificate and never at a start. A device pins
// the key, never the certificate: a certificate made again from the same key keeps the pin.
import { spawn } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { createSecureContext } from "node:tls";

/** The folder in the engine's home that holds the key and the certificate, this user's alone. */
export const LAN_FOLDER = "lan";
/** The key, PKCS #8 PEM, readable by this user alone. */
export const LAN_KEY_FILE = "key.pem";
/** The self-signed certificate made from the key. */
export const LAN_CERT_FILE = "cert.pem";
/** How long a certificate is made for. */
export const LAN_CERT_DAYS = 3650;
/** A certificate this close to its end is made again, from the same key, at the next `lan.on`. */
export const LAN_CERT_RENEW_MS = 30 * 24 * 60 * 60_000;
/** The certificate's subject: fixed, naming no person or computer. */
export const LAN_CERT_SUBJECT = "/CN=clawtrate-engine";
/** How long `openssl` has to make the certificate. */
export const OPENSSL_MS = 10_000;
/**
 * The pin a device keeps: the SHA-256 of the key's SubjectPublicKeyInfo DER, base64url without
 * padding. Always this many characters.
 */
export const PIN_CHARS = 43;
/** A pin as it is written: 42 characters, then one that ends 32 bytes' encoding. */
export const PIN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export const LAN_NO_OPENSSL =
  "The engine makes its certificate for the local network with the openssl program, and this computer has none.";
export const LAN_NOT_ON_WINDOWS = "The local network is not available on Windows yet.";
export const LAN_CERT_FAILED =
  "openssl did not make the engine's certificate for the local network.";
export const LAN_KEY_UNREADABLE =
  "The engine's key for the local network can't be read; it is left as it is.";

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

/** The arguments `openssl` is given: the certificate made from the key, for `LAN_CERT_DAYS`. */
export const opensslArgs = (keyPath: string, certPath: string): string[] => [
  "req",
  "-x509",
  "-new",
  "-key",
  keyPath,
  "-out",
  certPath,
  "-days",
  String(LAN_CERT_DAYS),
  "-sha256",
  "-subj",
  LAN_CERT_SUBJECT,
  "-batch",
];

/**
 * Where `openssl` is: `/usr/bin/openssl` on macOS, else the first on `path`; none on Windows. It is
 * only looked for, never run.
 */
export function findOpenssl(path: string, platform: NodeJS.Platform): string | undefined {
  if (platform === "win32") return undefined;
  const dirs =
    platform === "darwin" ? ["/usr/bin", ...path.split(delimiter)] : path.split(delimiter);
  for (const dir of dirs) {
    if (!dir.startsWith("/")) continue;
    const candidate = join(dir, "openssl");
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not there, or not a program this user can run.
    }
  }
  return undefined;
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

/** Writes `text` to a new file at `path`, made only where nothing is, readable by this user alone. */
function writeNew(path: string, text: string): void {
  rmSync(path, { force: true });
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** The folder, made when missing, only this user can enter; a link or a file is refused. */
function ownFolder(path: string): void {
  let found;
  try {
    found = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (found?.isSymbolicLink()) throw new Error(`${path} is a link; the engine needs a folder.`);
  if (found !== undefined && !found.isDirectory()) throw new Error(`${path} is not a folder.`);
  if (found === undefined) mkdirSync(path, { mode: 0o700 });
  chmodSync(path, 0o700);
}

/** The key kept, or undefined when there is none; throws for one that can't be read. */
function keptKey(folder: string): KeyObject | undefined {
  const text = readPlain(join(folder, LAN_KEY_FILE));
  if (text === undefined) return undefined;
  const key = createPrivateKey(text);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("The key is not an ECDSA P-256 key.");
  }
  return key;
}

/**
 * Whether `cert` is a certificate of `key` that is good now (the computer's own time) and not
 * within `LAN_CERT_RENEW_MS` of its end, and makes a context with it.
 */
function certFits(key: KeyObject, keyText: string, cert: string | undefined): boolean {
  if (cert === undefined) return false;
  try {
    const x509 = new X509Certificate(cert);
    if (!spkiOf(x509.publicKey).equals(spkiOf(key))) return false;
    const from = Date.parse(x509.validFrom);
    const to = Date.parse(x509.validTo);
    const now = Date.now();
    if (!(from <= now && now < to - LAN_CERT_RENEW_MS)) return false;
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
 * Puts the folder at 0700 and the key and certificate (when there is one) at 0600. False when one is
 * a link or not a plain file or folder, belongs to another user, or can't be changed.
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
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && path.endsWith(LAN_CERT_FILE)) {
          continue;
        }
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
 * The key and the certificate kept in `home`, when both are there and fit: what a start listens
 * with, their modes put right first (`not-private` when they can't be). Nothing is made and nothing
 * is run.
 */
export function readLanMaterial(home: string): LanMaterial | "missing" | "not-private" {
  const folder = join(home, LAN_FOLDER);
  try {
    if (readPlain(join(folder, LAN_KEY_FILE)) === undefined) return "missing";
  } catch {
    return "not-private";
  }
  if (!keepPrivate(folder)) return "not-private";
  try {
    const keyText = readPlain(join(folder, LAN_KEY_FILE))!;
    const key = keptKey(folder)!;
    const cert = readPlain(join(folder, LAN_CERT_FILE));
    if (!certFits(key, keyText, cert)) return "missing";
    return { key: keyText, cert: cert!, pin: pinOf(key) };
  } catch {
    return "missing";
  }
}

/** Runs `openssl` with `args`, with nothing of the engine's environment, and says how it ended. */
function runOpenssl(program: string, args: readonly string[], cwd: string, signal: AbortSignal) {
  return new Promise<"done" | "not-found" | "failed">((resolve) => {
    const child = spawn(program, [...args], {
      cwd,
      env: {},
      stdio: "ignore",
      shell: false,
      signal,
      timeout: OPENSSL_MS,
    });
    child.once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ENOENT" ? "not-found" : "failed"),
    );
    child.once("close", (code) => resolve(code === 0 ? "done" : "failed"));
  });
}

export interface MakeLanMaterial {
  home: string;
  /** Where `openssl` is, looked for only when a certificate must be made; undefined for none. */
  openssl: () => string | undefined;
  signal: AbortSignal;
}

/**
 * The key and certificate for `lan.on`: the key kept, or one made once; the certificate kept while
 * it fits the key, else made from the key by `openssl`. Without `openssl` a missing certificate is
 * refused with `LAN_NO_OPENSSL`, before anything is made.
 */
export async function makeLanMaterial(
  options: MakeLanMaterial,
): Promise<LanMaterial | { refused: string }> {
  const { home, signal } = options;
  const folder = join(home, LAN_FOLDER);
  ownFolder(folder);
  if (!keepPrivate(folder) && existsSync(join(folder, LAN_KEY_FILE))) {
    return { refused: LAN_NOT_PRIVATE_LINE };
  }
  const keyPath = join(folder, LAN_KEY_FILE);
  let key: KeyObject | undefined;
  try {
    key = keptKey(folder);
  } catch {
    return { refused: LAN_KEY_UNREADABLE };
  }
  const keyText = key === undefined ? undefined : readPlain(keyPath)!;
  const certPath = join(folder, LAN_CERT_FILE);
  const cert = readPlain(certPath);
  if (key !== undefined && certFits(key, keyText!, cert)) {
    return { key: keyText!, cert: cert!, pin: pinOf(key) };
  }
  const program = options.openssl();
  if (program === undefined) return { refused: LAN_NO_OPENSSL };
  try {
    if (!statSync(program).isFile()) return { refused: LAN_NO_OPENSSL };
  } catch {
    return { refused: LAN_NO_OPENSSL };
  }
  let made = keyText;
  if (key === undefined) {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    made = pair.privateKey.export({ type: "pkcs8", format: "pem" });
    writeNew(keyPath, made);
    key = pair.privateKey;
  }
  chmodSync(keyPath, 0o600);
  // The certificate is made beside the one kept and put in its place once it fits the key.
  const staged = `${certPath}.new`;
  rmSync(staged, { force: true });
  const ran = await runOpenssl(program, opensslArgs(keyPath, staged), folder, signal);
  if (ran !== "done") {
    rmSync(staged, { force: true });
    return { refused: ran === "not-found" ? LAN_NO_OPENSSL : LAN_CERT_FAILED };
  }
  const fresh = readPlain(staged);
  if (!certFits(key, made!, fresh)) {
    rmSync(staged, { force: true });
    return { refused: LAN_CERT_FAILED };
  }
  chmodSync(staged, 0o600);
  renameSync(staged, certPath);
  return { key: made!, cert: fresh!, pin: pinOf(key) };
}
