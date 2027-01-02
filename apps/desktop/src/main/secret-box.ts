// This device's credentials go to the system's secure storage through Electron's
// safeStorage (docs/decisions.md, "Pairing and tasks across an update", "Paired computers in
// Windows secure storage" and "Paired computers in a Linux keyring"). On macOS it keeps one
// encryption key in the login Keychain, under the app's name and readable
// without a prompt only by this app's signature, and returns ciphertext the
// host stores in its data folder. On Windows it keeps that key in the app's data
// folder (`Local State`), sealed by DPAPI for the signed-in account, so any program running as
// that account can open it. On Linux it keeps the key in the person's keyring, GNOME's or KWallet,
// where any program running as that user can read it while the keyring is unlocked. It ships with
// Electron, so no native module is added, and nothing passes a secret through a command line, as
// the `security` tool would. The async calls are the ones Electron 45 keeps.
//
// Linux's `basic_text` backend encrypts with a fixed password, which protects nothing, so it
// counts as unavailable there. So does a keyring backend whose keyring didn't answer: Chromium
// then seals with that same fixed password, and says so only by the tag before what it sealed.

import type { SecretBox } from "@clawtrate/core/node";

/** The safeStorage calls the box uses. */
export type SafeStorageLike = {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string }>;
  getSelectedStorageBackend(): string;
};

/** The Linux backends that keep safeStorage's key in a keyring (`getSelectedStorageBackend`). */
export const LINUX_KEYRINGS: readonly string[] = [
  "gnome_libsecret",
  "kwallet",
  "kwallet5",
  "kwallet6",
];

/**
 * The tag Chromium puts before what it sealed with the keyring's key on Linux. Where the keyring
 * didn't answer it seals with its fixed password under `v10` instead, and raises no error.
 */
export const KEYRING_TAG = "v11";

/** What the box seals to read the tag: Chromium returns an empty text as it is, untagged. */
const PROBE = "clawtrate";

/** The box, and on Linux whether this run can seal nothing for want of a keyring. */
export type SafeStorageBox = SecretBox & {
  /**
   * On Linux, whether nothing is sealed this run: the backend is no keyring, or the last ask found
   * none. Always false elsewhere.
   */
  noKeyring(): boolean;
  /** Calls `told` whenever `noKeyring` changes; what it returns stops that. */
  follow(told: () => void): () => void;
};

export function safeStorageBox(safeStorage: SafeStorageLike, platform: string): SafeStorageBox {
  const decrypt = async (data: Uint8Array) =>
    (await safeStorage.decryptStringAsync(Buffer.from(data))).result;
  if (platform !== "linux")
    return {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptStringAsync(text),
      decrypt,
      noKeyring: () => false,
      follow: () => () => {},
    };
  // The backend is asked first, every time, and one that is no keyring ends the ask there: under
  // `basic_text` on a desktop Chromium doesn't know, its own lookup still goes to a keyring it finds.
  const keyring = () => LINUX_KEYRINGS.includes(safeStorage.getSelectedStorageBackend());
  const byKeyring = (data: Uint8Array) =>
    Buffer.from(data).subarray(0, KEYRING_TAG.length).toString("latin1") === KEYRING_TAG;
  const refused = () => new Error("Only a keyring seals here.");
  const followers = new Set<() => void>();
  /** The last ask found no keyring. */
  let away = false;
  const noKeyring = () => away || !keyring();
  /** Keeps the answer; a change to `noKeyring` tells each follower. */
  const answered = (yes: boolean) => {
    const was = noKeyring();
    away = !yes;
    if (noKeyring() !== was) for (const told of followers) told();
    return yes;
  };
  /**
   * A probe came back under the keyring's tag. Chromium settles on one key for the whole run, so a
   * keyring that answered isn't asked again; one that didn't is, though it answers only after a
   * restart.
   */
  let sealing = false;
  return {
    async available() {
      if (!keyring()) return answered(false);
      sealing ||=
        (await safeStorage.isAsyncEncryptionAvailable().catch(() => false)) &&
        byKeyring(await safeStorage.encryptStringAsync(PROBE).catch(() => Buffer.alloc(0)));
      return answered(sealing);
    },
    async encrypt(text) {
      if (!keyring()) throw refused();
      // The keyring stopped answering, by a seal without its tag or by no seal at all: Settings ›
      // Computers says so, as after an ask, and the next ask tries the keyring again.
      const gone = () => {
        sealing = false;
        answered(false);
        return refused();
      };
      const sealed = await safeStorage.encryptStringAsync(text).catch(() => null);
      if (sealed === null || !byKeyring(sealed)) throw gone();
      // Sealed under the keyring's key: the keyring answers, also after an ask that failed.
      sealing = true;
      answered(true);
      return sealed;
    },
    async decrypt(data) {
      if (!keyring() || !byKeyring(data)) throw refused();
      return decrypt(data);
    },
    noKeyring,
    follow(told) {
      followers.add(told);
      return () => void followers.delete(told);
    },
  };
}

/**
 * On Linux, asks the keyring once as the app starts, so Settings › Computers says whether it keeps
 * the computers added before any is. A locked keyring shows its prompt then. Null elsewhere.
 */
export function askKeyringAtLaunch(box: SecretBox, platform: string): Promise<boolean> | null {
  return platform === "linux" ? box.available().catch(() => false) : null;
}

/** The switch a packaged launch check passes to give the app a Keychain name of its own. */
export const KEYCHAIN_CHECK_SWITCH = "clawtrate-keychain-check";

/**
 * The app name a packaged launch check runs under, `Clawtrate Check <16 hex>`, so the
 * key safeStorage keeps is in a Keychain item of the check's own (service "<name> Safe Storage", account "<name> Key"),
 * never a person's Clawtrate's. Only a sandboxed packaged app on macOS takes it, and the
 * switch itself makes a launch sandboxed (`SANDBOX_SWITCHES`).
 */
export function keychainCheckName(
  launch: { kind: string },
  packaged: boolean,
  platform: string,
  value: string,
  mockKeychain = false,
): string | null {
  return !mockKeychain &&
    launch.kind === "sandbox" &&
    packaged &&
    platform === "darwin" &&
    /^[0-9a-f]{16}$/.test(value)
    ? `Clawtrate Check ${value}`
    : null;
}

/**
 * Whether this launch keeps credentials in secure storage: a person's app on macOS, Windows or
 * Linux (`production`), or a packaged launch check under its own Keychain name on macOS. A
 * development build and every other automated run keep their data folder's files and never touch
 * the Keychain, DPAPI or a keyring. Such a host has no full access.
 */
export function usesSecureStorage(
  launch: { kind: string },
  platform: string,
  keychainCheck: string | null,
  mockKeychain = false,
): boolean {
  // Chromium's mock Keychain keeps its key in memory: a record sealed under it can't be
  // opened after exit, so nothing may move there.
  if (mockKeychain) return false;
  if (platform === "win32" || platform === "linux")
    return launch.kind === "production" && keychainCheck === null;
  return platform === "darwin" && (launch.kind === "production" || keychainCheck !== null);
}

/** The switch that says where Chromium keeps its key on Linux. */
export const PASSWORD_STORE_SWITCH = "password-store";

/**
 * What a launch passes for `PASSWORD_STORE_SWITCH`, before the app is ready, when Chromium reads
 * it: on Linux `basic` for every launch but a person's own, so no development build or check
 * prompts for a keyring or writes to one. Null passes nothing.
 */
export function passwordStoreFor(launch: { kind: string }, platform: string): "basic" | null {
  return platform === "linux" && launch.kind !== "production" ? "basic" : null;
}

/**
 * The only lines a packaged launch check's app adds to its output: that the real secure-storage
 * box is in use, and that its availability was asked. Constants: nothing asked or answered,
 * and no path, name or value, is ever in them.
 */
export const KEYCHAIN_CHECK_SIGNALS = {
  box: "clawtrate keychain check: the secure storage box is in use",
  asked: "clawtrate keychain check: secure storage availability asked",
} as const;

/**
 * safeStorage as it is, for a packaged launch check only (`keychainCheckName`): each call goes
 * straight to it, and each availability ask first writes its constant line with `say`.
 */
export function observedForKeychainCheck(
  safeStorage: SafeStorageLike,
  say: (line: string) => void,
): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: () => {
      say(KEYCHAIN_CHECK_SIGNALS.asked);
      return safeStorage.isAsyncEncryptionAvailable();
    },
    encryptStringAsync: (text) => safeStorage.encryptStringAsync(text),
    decryptStringAsync: (data) => safeStorage.decryptStringAsync(data),
    getSelectedStorageBackend: () => safeStorage.getSelectedStorageBackend(),
  };
}

/** The switch that gives Chromium an in-memory stand-in for the Keychain. */
export const MOCK_KEYCHAIN_SWITCH = "use-mock-keychain";
