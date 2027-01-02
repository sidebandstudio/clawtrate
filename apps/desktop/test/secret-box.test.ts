// Which launches keep this device's credentials in the Keychain through safeStorage, and
// that no shipped host turns full access on: it stays off until the paths that need it
// bring their own consent and transport checks (docs/decisions.md, "Scopes, once, at the first pairing").

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { resolveSetupLaunch } from "../src/setup/sandbox.ts";
import { mustSandbox, SANDBOX_MARKERS, SANDBOX_SWITCHES } from "../src/setup/world.ts";
import {
  askKeyringAtLaunch,
  keychainCheckName,
  KEYCHAIN_CHECK_SIGNALS,
  LINUX_KEYRINGS,
  MOCK_KEYCHAIN_SWITCH,
  observedForKeychainCheck,
  passwordStoreFor,
  PASSWORD_STORE_SWITCH,
  safeStorageBox,
  usesSecureStorage,
  type SafeStorageLike,
} from "../src/main/secret-box.ts";

const ROOT = join(import.meta.dirname, "../../..");

function fakeSafeStorage(available: boolean, backend = "unknown"): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (text) => Buffer.from(`sealed:${text}`),
    decryptStringAsync: async (data) => ({ result: data.toString().replace(/^sealed:/, "") }),
    getSelectedStorageBackend: () => backend,
  };
}

/**
 * Electron's safeStorage on Linux as Chromium answers there: sealed under `v11` with the keyring's
 * key while `keyring` is on, else under `v10` with its fixed password, and no error either way.
 * `asked` has each call but the backend's, in order.
 */
function linuxSafeStorage(backend: string, keyring = true) {
  const asked: string[] = [];
  const sealing = (tag: string, text: string) => Buffer.from(`${tag}sealed:${text}`);
  return {
    asked,
    isAsyncEncryptionAvailable: async () => {
      asked.push("available");
      return true;
    },
    encryptStringAsync: async (text: string) => {
      asked.push("encrypt");
      return sealing(keyring ? "v11" : "v10", text);
    },
    decryptStringAsync: async (data: Buffer) => {
      asked.push("decrypt");
      return { result: data.toString().replace(/^v1[01]sealed:/, "") };
    },
    getSelectedStorageBackend: () => backend,
  } satisfies SafeStorageLike & { asked: string[] };
}

/** Every TypeScript source file under a folder. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the Keychain through safeStorage", () => {
  it("is available where safeStorage says so, except Linux's basic_text, which protects nothing", async () => {
    expect(await safeStorageBox(fakeSafeStorage(true), "darwin").available()).toBe(true);
    expect(await safeStorageBox(fakeSafeStorage(false), "darwin").available()).toBe(false);
    const basic = fakeSafeStorage(true, "basic_text");
    expect(await safeStorageBox(basic, "linux").available()).toBe(false);
    expect(await safeStorageBox(linuxSafeStorage("gnome_libsecret"), "linux").available()).toBe(
      true,
    );
    const box = safeStorageBox(fakeSafeStorage(true), "darwin");
    expect(await box.decrypt(await box.encrypt("record"))).toBe("record");
  });

  it("is used by a person's app on macOS, and by a packaged launch check under its own name only", () => {
    const production = { kind: "production" };
    const sandbox = { kind: "sandbox" };
    expect(usesSecureStorage(production, "darwin", null)).toBe(true);
    expect(usesSecureStorage(sandbox, "darwin", null)).toBe(false);
    expect(usesSecureStorage({ kind: "refused" }, "darwin", null)).toBe(false);

    const hex = "0123456789abcdef";
    expect(keychainCheckName(sandbox, true, "darwin", hex)).toBe(`Clawtrate Check ${hex}`);
    expect(usesSecureStorage(sandbox, "darwin", `Clawtrate Check ${hex}`)).toBe(true);
    // Never a person's app, a development build, another system or another name.
    expect(keychainCheckName(production, true, "darwin", hex)).toBe(null);
    expect(keychainCheckName(sandbox, false, "darwin", hex)).toBe(null);
    expect(keychainCheckName(sandbox, true, "win32", hex)).toBe(null);
    for (const value of ["", "0123456789ABCDEF", `${hex}0`, "Clawtrate", "../x"])
      expect(keychainCheckName(sandbox, true, "darwin", value), value).toBe(null);
  });

  it("#654: on Windows only a person's own launch seals its computers, through safeStorage as it answers", async () => {
    const box = (packaged: boolean, env: NodeJS.ProcessEnv, flag = "") => {
      const launch = resolveSetupLaunch({
        packaged,
        env,
        switches: (name) => name === flag,
        switchValue: () => "",
        context: { platform: "win32", home: null, uid: null },
      });
      return usesSecureStorage(launch, "win32", null, flag === MOCK_KEYCHAIN_SWITCH);
    };
    expect(box(true, {})).toBe(true);
    // A development build, and any run a marker or a switch says is automated, keeps nothing.
    expect(box(false, {})).toBe(false);
    for (const marker of SANDBOX_MARKERS) expect(box(true, { [marker]: "" }), marker).toBe(false);
    for (const flag of SANDBOX_SWITCHES) expect(box(true, {}, flag), flag).toBe(false);
    for (const kind of ["sandbox", "windows", "refused"])
      expect(usesSecureStorage({ kind }, "win32", null), kind).toBe(false);
    expect(usesSecureStorage({ kind: "production" }, "win32", null, true)).toBe(false);
    expect(usesSecureStorage({ kind: "production" }, "win32", "Clawtrate Check 0")).toBe(false);

    // Available exactly as safeStorage says. The backend is Linux's question: never asked here.
    const windows = (available: boolean): SafeStorageLike => ({
      ...fakeSafeStorage(available),
      getSelectedStorageBackend: () => {
        throw new Error("Linux only");
      },
    });
    expect(await safeStorageBox(windows(true), "win32").available()).toBe(true);
    expect(await safeStorageBox(windows(false), "win32").available()).toBe(false);
    const sealed = safeStorageBox(windows(true), "win32");
    expect(await sealed.decrypt(await sealed.encrypt("record"))).toBe("record");
  });

  it("#6985: on Linux only a person's own launch seals its computers, and only with a keyring backend, GNOME's or KWallet", async () => {
    const box = (packaged: boolean, env: NodeJS.ProcessEnv, flag = "") => {
      const launch = resolveSetupLaunch({
        packaged,
        env,
        switches: (name) => name === flag,
        switchValue: () => "",
        context: { platform: "linux", home: null, uid: null },
      });
      return usesSecureStorage(launch, "linux", null, flag === MOCK_KEYCHAIN_SWITCH);
    };
    expect(box(true, {})).toBe(true);
    // A development build, and any run a marker or a switch says is automated, keeps nothing.
    expect(box(false, {})).toBe(false);
    for (const marker of SANDBOX_MARKERS) expect(box(true, { [marker]: "" }), marker).toBe(false);
    for (const flag of SANDBOX_SWITCHES) expect(box(true, {}, flag), flag).toBe(false);
    for (const kind of ["sandbox", "windows", "refused"])
      expect(usesSecureStorage({ kind }, "linux", null), kind).toBe(false);

    // Each keyring backend seals, and opens what it sealed.
    expect(LINUX_KEYRINGS).toEqual(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);
    for (const backend of LINUX_KEYRINGS) {
      const sealed = safeStorageBox(linuxSafeStorage(backend), "linux");
      expect(await sealed.available(), backend).toBe(true);
      expect(sealed.noKeyring(), backend).toBe(false);
      const record = await sealed.encrypt("record");
      expect(record.subarray(0, 3).toString(), backend).toBe("v11");
      expect(await sealed.decrypt(record), backend).toBe("record");
    }
    // basic_text, unknown or anything else: refused before safeStorage is asked anything more,
    // as Chromium's own lookup can still go to a keyring it finds.
    for (const backend of ["basic_text", "unknown", "", "gnome_libsecret "]) {
      const storage = linuxSafeStorage(backend);
      const refused = safeStorageBox(storage, "linux");
      expect(refused.noKeyring(), backend).toBe(true);
      expect(await refused.available(), backend).toBe(false);
      await expect(refused.encrypt("record"), backend).rejects.toThrow();
      await expect(refused.decrypt(Buffer.from("v11sealed:record")), backend).rejects.toThrow();
      expect(storage.asked, backend).toEqual([]);
    }
  });

  it("#6985: on Linux a keyring backend whose keyring didn't answer is no keyring: Chromium's fixed password seals nothing and opens nothing, and the box says so", async () => {
    const storage = linuxSafeStorage("gnome_libsecret", false);
    const box = safeStorageBox(storage, "linux");
    const told: boolean[] = [];
    const stop = box.follow(() => told.push(box.noKeyring()));
    // Not known before the first ask: nothing is said yet.
    expect(box.noKeyring()).toBe(false);
    expect(await box.available()).toBe(false);
    expect(box.noKeyring()).toBe(true);
    expect(told).toEqual([true]);
    // Asked again, the same answer tells no one again.
    expect(await box.available()).toBe(false);
    expect(told).toEqual([true]);
    await expect(box.encrypt("record")).rejects.toThrow();
    // A record under Chromium's fixed password is never opened, nor one with no tag at all.
    for (const data of [Buffer.from("v10sealed:record"), Buffer.from("record"), Buffer.alloc(0)])
      await expect(box.decrypt(data)).rejects.toThrow();
    expect(storage.asked).not.toContain("decrypt");

    // A keyring that answers at a later ask: sealing again, and the box says so.
    const later = linuxSafeStorage("kwallet6", false);
    const back = safeStorageBox(later, "linux");
    back.follow(() => told.push(back.noKeyring()));
    expect(await back.available()).toBe(false);
    Object.assign(later, linuxSafeStorage("kwallet6", true), { asked: later.asked });
    expect(await back.available()).toBe(true);
    expect(back.noKeyring()).toBe(false);
    expect(told).toEqual([true, true, false]);
    stop();
    expect(await box.available()).toBe(false);
    expect(told).toEqual([true, true, false]);

    // Elsewhere there is no keyring to want: never said, and the backend is never asked.
    for (const platform of ["darwin", "win32"]) {
      const other = safeStorageBox(
        {
          ...fakeSafeStorage(false),
          getSelectedStorageBackend: () => {
            throw new Error("Linux only");
          },
        },
        platform,
      );
      expect(await other.available(), platform).toBe(false);
      expect(other.noKeyring(), platform).toBe(false);
    }
  });

  it("#6985: on Linux the app asks the keyring as it starts, so Computers says before anything is added that nothing is kept, and a seal that comes back untagged says so too", async () => {
    // No keyring answers: known at launch, before any computer is added.
    const away = linuxSafeStorage("gnome_libsecret", false);
    const box = safeStorageBox(away, "linux");
    const told: boolean[] = [];
    box.follow(() => told.push(box.noKeyring()));
    expect(await askKeyringAtLaunch(box, "linux")).toBe(false);
    expect(box.noKeyring()).toBe(true);
    expect(told).toEqual([true]);

    // A keyring that answered is asked once a run, since Chromium keeps one key for the run.
    const answering = linuxSafeStorage("gnome_libsecret");
    const kept = safeStorageBox(answering, "linux");
    kept.follow(() => told.push(kept.noKeyring()));
    expect(await askKeyringAtLaunch(kept, "linux")).toBe(true);
    expect(await kept.available()).toBe(true);
    expect(answering.asked).toEqual(["available", "encrypt"]);
    // A seal that comes back under the fixed password: refused, and Computers says so at once.
    Object.assign(answering, linuxSafeStorage("gnome_libsecret", false), {
      asked: answering.asked,
    });
    await expect(kept.encrypt("record")).rejects.toThrow();
    expect(kept.noKeyring()).toBe(true);
    expect(told).toEqual([true, true]);
    expect(await kept.available()).toBe(false);

    // Elsewhere nothing is asked at launch.
    const mac = fakeSafeStorage(true);
    const asked = vi.spyOn(mac, "isAsyncEncryptionAvailable");
    for (const platform of ["darwin", "win32"])
      expect(askKeyringAtLaunch(safeStorageBox(mac, platform), platform), platform).toBe(null);
    expect(asked).not.toHaveBeenCalled();
  });

  it("#6985: on Linux a seal under the keyring's tag after a failed ask clears the no-keyring line at once", async () => {
    const storage = linuxSafeStorage("gnome_libsecret");
    // The launch's ask fails once, before Chromium has answered.
    storage.isAsyncEncryptionAvailable = async () => {
      throw new Error("Not yet.");
    };
    const box = safeStorageBox(storage, "linux");
    const told: boolean[] = [];
    box.follow(() => told.push(box.noKeyring()));
    expect(await askKeyringAtLaunch(box, "linux")).toBe(false);
    expect(box.noKeyring()).toBe(true);
    const record = await box.encrypt("record");
    expect(record.subarray(0, 3).toString()).toBe("v11");
    expect(box.noKeyring()).toBe(false);
    expect(told).toEqual([true, false]);
    // A keyring that answered isn't asked again this run.
    storage.asked.length = 0;
    expect(await box.available()).toBe(true);
    expect(storage.asked).toEqual([]);
  });

  it("#6985: on Linux a seal that fails outright marks the keyring gone, as an untagged one does, so Computers says so at once", async () => {
    const storage = linuxSafeStorage("gnome_libsecret");
    const box = safeStorageBox(storage, "linux");
    const told: boolean[] = [];
    box.follow(() => told.push(box.noKeyring()));
    expect(await askKeyringAtLaunch(box, "linux")).toBe(true);
    expect(box.noKeyring()).toBe(false);
    // The keyring goes away: Chromium's seal rejects instead of coming back.
    storage.encryptStringAsync = async () => {
      throw new Error("The keyring went away.");
    };
    await expect(box.encrypt("record")).rejects.toThrow("Only a keyring seals here.");
    expect(box.noKeyring()).toBe(true);
    expect(told).toEqual([true]);
    // The next ask tries the keyring again, and finds none.
    expect(await box.available()).toBe(false);
    expect(told).toEqual([true]);
  });

  it("#6985: development and automated Linux launches keep Chromium's key off the keyring with --password-store=basic, a person's own passes nothing", () => {
    expect(PASSWORD_STORE_SWITCH).toBe("password-store");
    const launch = (platform: NodeJS.Platform, packaged: boolean, env: NodeJS.ProcessEnv) =>
      resolveSetupLaunch({
        packaged,
        env,
        switches: () => false,
        switchValue: () => "",
        context: { platform, home: null, uid: null },
      });
    expect(passwordStoreFor(launch("linux", true, {}), "linux")).toBe(null);
    expect(passwordStoreFor(launch("linux", false, {}), "linux")).toBe("basic");
    for (const marker of SANDBOX_MARKERS)
      expect(passwordStoreFor(launch("linux", true, { [marker]: "" }), "linux"), marker).toBe(
        "basic",
      );
    for (const kind of ["sandbox", "windows", "refused"])
      expect(passwordStoreFor({ kind }, "linux"), kind).toBe("basic");
    // No other system has the switch.
    for (const platform of ["darwin", "win32"] as const)
      for (const kind of ["production", "sandbox", "windows", "refused"])
        expect(passwordStoreFor({ kind }, platform), `${platform} ${kind}`).toBe(null);
  });

  it("a packaged launch check writes one constant line at each availability ask, and changes no answer", async () => {
    const lines: string[] = [];
    const real = fakeSafeStorage(true);
    const observed = observedForKeychainCheck(real, (line) => lines.push(line));
    const box = safeStorageBox(observed, "darwin");
    expect(lines).toEqual([]);
    expect(await box.available()).toBe(true);
    expect(lines).toEqual([KEYCHAIN_CHECK_SIGNALS.asked]);
    // Sealing, opening and the backend go straight through, and write nothing.
    const sealed = await box.encrypt("record");
    expect(sealed).toEqual(await real.encryptStringAsync("record"));
    expect(await box.decrypt(sealed)).toBe("record");
    expect(observed.getSelectedStorageBackend()).toBe("unknown");
    expect(
      await safeStorageBox(
        observedForKeychainCheck(fakeSafeStorage(false), (line) => lines.push(line)),
        "darwin",
      ).available(),
    ).toBe(false);
    expect(lines).toEqual([KEYCHAIN_CHECK_SIGNALS.asked, KEYCHAIN_CHECK_SIGNALS.asked]);
    // Constants only: no value, path or name in either line.
    for (const line of Object.values(KEYCHAIN_CHECK_SIGNALS))
      expect(line).toMatch(/^clawtrate keychain check: [a-z ]+$/);
  });

  it("only the main process writes those lines, and only under a packaged launch check's name", () => {
    const users = sources(join(ROOT, "apps/desktop/src"))
      .filter((file) => !file.endsWith(join("main", "secret-box.ts")))
      .filter((file) =>
        /observedForKeychainCheck|KEYCHAIN_CHECK_SIGNALS/.test(readFileSync(file, "utf8")),
      )
      .map((file) => relative(ROOT, file).split(sep).join("/"));
    expect(users).toEqual(["apps/desktop/src/main/index.ts"]);
    const main = readFileSync(join(ROOT, "apps/desktop/src/main/index.ts"), "utf8");
    const uses = main
      .split("\n")
      .filter((line) => /observedForKeychainCheck\(|KEYCHAIN_CHECK_SIGNALS\./.test(line));
    expect(uses.map((line) => line.trim())).toEqual([
      "KEYCHAIN_CHECK ? observedForKeychainCheck(safeStorage, console.log) : safeStorage,",
      "if (box !== null && KEYCHAIN_CHECK) console.log(KEYCHAIN_CHECK_SIGNALS.box);",
    ]);
  });

  it("Chromium's mock Keychain is never used: such a launch is sandboxed, and keeps no credentials there", () => {
    const mock = (name: string) => name === MOCK_KEYCHAIN_SWITCH;
    expect(mustSandbox({ packaged: true, env: {}, switches: mock })).toBe(true);
    const hex = "0123456789abcdef";
    for (const kind of ["production", "sandbox"]) {
      expect(usesSecureStorage({ kind }, "darwin", null, true), kind).toBe(false);
      expect(keychainCheckName({ kind }, true, "darwin", hex, true), kind).toBe(null);
    }
    expect(usesSecureStorage({ kind: "sandbox" }, "darwin", `Clawtrate Check ${hex}`, true)).toBe(
      false,
    );
  });

  it("full access has no switch, and nothing shipped names it", () => {
    const shipped = [
      ...sources(join(ROOT, "apps/desktop/src")),
      ...sources(join(ROOT, "packages/ui/src")),
      ...sources(join(ROOT, "packages/core/src")),
    ];
    // No option turns it on or off (docs/decisions.md, 2026-11-25), and nothing shipped names it.
    const found: string[] = [];
    const named = (name: ts.Node | undefined) =>
      name !== undefined &&
      (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isPrivateIdentifier(name)
        ? name.text === "fullAccess"
        : ts.isComputedPropertyName(name));
    for (const file of shipped) {
      const path = relative(ROOT, file).split(sep).join("/");
      const text = readFileSync(file, "utf8");
      if (!text.includes("fullAccess")) continue;
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        const say = (kind: string, at: ts.Node = node) =>
          found.push(`${path} ${kind} ${at.getText(source).replace(/\s+/g, " ")}`);
        if (
          (ts.isPropertyAssignment(node) ||
            ts.isShorthandPropertyAssignment(node) ||
            ts.isPropertyDeclaration(node) ||
            ts.isPropertySignature(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node)) &&
          named(node.name) &&
          !ts.isComputedPropertyName(node.name)
        )
          say(ts.SyntaxKind[node.kind]!);
        else if (ts.isStringLiteralLike(node) && node.text.includes("fullAccess")) say("string");
        else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
          node.left.getText(source).includes("fullAccess")
        )
          say("assignment");
        else if (
          ts.isPropertyAccessExpression(node) &&
          node.name.text === "fullAccess" &&
          !(
            ts.isBinaryExpression(node.parent) &&
            node.parent.left === node &&
            node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ) &&
          !ts.isPropertyAccessExpression(node.parent)
        )
          say("read");
        else if (ts.isElementAccessExpression(node) || ts.isComputedPropertyName(node)) {
          if (node.getText(source).includes("fullAccess")) say("computed");
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
    // The main process makes the Keychain box only in the branch that uses it.
    const main = readFileSync(join(ROOT, "apps/desktop/src/main/index.ts"), "utf8");
    expect(main).toMatch(
      /hasSwitch\(MOCK_KEYCHAIN_SWITCH\),\s*\)\s*\?\s*safeStorageBox\(\s*(\/\/[^\n]*\s*)?KEYCHAIN_CHECK \? observedForKeychainCheck\(safeStorage, console\.log\) : safeStorage,\s*process\.platform,\s*\)\s*:\s*null;/,
    );
  });
});
