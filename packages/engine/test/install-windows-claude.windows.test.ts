// Claude Code's install on a real Windows PC, in its own Windows PowerShell, with nothing of its
// maker's: nothing is fetched, and Node, which its own maker signed, stands in for the program. In
// a profile that no PowerShell ran in before, one can take half a minute on a hosted runner, so the
// cases run side by side, each with a profile of its own. Such a runner has administrator rights,
// which an install isn't given, so there the one line that refuses them is left out of all but its
// own case.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { InstallerGet } from "../src/agents/install.ts";
import { claudeInstall, PUBLISHER } from "../src/agents/install-windows-claude.ts";
import { madeNotes } from "../src/agents/install-left.ts";
import {
  installOnWindows,
  windowsPlaces,
  type WindowsInstall,
} from "../src/agents/install-windows.ts";
import { spawnAwayProgram, spawnSetUpProgram } from "../src/agents/setup.ts";

const SLOW = 300_000;
/** Who signed Node. */
const SIGNER = "OpenJS Foundation";

/** The file's own folder, with the profiles in it: a case that ends takes no other's with it. */
let root = "";
let node: Buffer;

/** What the maker's addresses answer when `program` is the newest, with `checksum` in its list. */
const maker =
  (program: Buffer, checksum: string): InstallerGet =>
  async (url) => {
    const listed = { checksum, size: program.length };
    const body = url.href.endsWith("/latest")
      ? Buffer.from("1.2.3")
      : url.href.endsWith("/manifest.json")
        ? Buffer.from(JSON.stringify({ platforms: { "win32-x64": listed, "win32-arm64": listed } }))
        : program;
    return {
      status: 200,
      location: null,
      body: (async function* () {
        yield body;
      })(),
      close: () => {},
    };
  };

/** Whether the tests run with administrator rights, as a hosted runner's do: at the high level. */
const asAdministrator = () =>
  /S-1-16-(?:12288|16384)\b/u.test(
    spawnSync(
      join(process.env.SystemRoot!, "System32", "whoami.exe"),
      ["/groups", "/fo", "csv", "/nh"],
      { encoding: "utf8" },
    ).stdout,
  );

/** `install` where the text PowerShell is given is `changed` first. */
const withText = (install: WindowsInstall, changed: (text: string) => string): WindowsInstall => ({
  ...install,
  prepare: (at) =>
    install.prepare({
      ...at,
      talk: ({ command, args }, pick) =>
        at.talk({ command, args: [...args.slice(0, -1), changed(args.at(-1)!)] }, pick),
    }),
});
/**
 * Claude Code's install of a program `publisher` signed, for an administrator too. Windows isn't asked
 * whether the certificate was withdrawn, as that goes over the network: it's `withdrawn`'s to say.
 */
const installOf = (publisher: string, withdrawn = "good") =>
  withText(claudeInstall(publisher), (text) => {
    const asked = text.replace("$asks={param($k,$path)", `$&\nreturn '${withdrawn}'`);
    return asAdministrator()
      ? asked.replace(/^if \(\[Security\.Principal\.WindowsPrincipal\].*\n/mu, "")
      : asked;
  });

const sum = (program: Buffer) => createHash("sha256").update(program).digest("hex");

/**
 * The whole install in a new profile, of `program`. Node runs the profile's `install.js` as
 * `claude.exe install`: it says what it was started with, and whether its own file can be changed.
 */
async function installed({
  install,
  program = node,
  checksum = sum(program),
}: {
  install: WindowsInstall;
  program?: Buffer;
  checksum?: string;
}) {
  const home = realpathSync.native(mkdtempSync(join(root, "o'brien-")));
  const local = join(home, "AppData", "Local");
  mkdirSync(join(local, "Temp"), { recursive: true });
  const windows = windowsPlaces(
    { SYSTEMROOT: process.env.SystemRoot!, USERPROFILE: home, LOCALAPPDATA: local },
    home,
    existsSync,
  )!;
  const ran = join(home, "ran.json");
  // The installer runs in the home folder, where `install` is this file to Node.
  writeFileSync(
    join(home, "install.js"),
    `const fs = require("node:fs");
    let change = "changed";
    try { fs.closeSync(fs.openSync(process.execPath, "r+")); } catch (error) { change = error.code; }
    fs.writeFileSync(${JSON.stringify(ran)}, JSON.stringify({ args: process.argv.slice(2), change }));`,
  );
  let fetched = false;
  const get: InstallerGet = (url, signal) => {
    fetched = true;
    return maker(program, checksum)(url, signal);
  };
  const result = await installOnWindows({
    ...{ agent: "claude", windows, home, install, get, notes: madeNotes(join(home, "left")) },
    start: (launch) => spawnSetUpProgram(launch),
    startTalk: spawnAwayProgram,
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    closing: new AbortController().signal,
    now: Date.now,
    step: () => {},
    pathLeft: () => {},
    isThere: async () => false,
    stopped: () => false,
    began: () => {},
    ended: () => {},
    endedLate: () => {},
    limitMs: SLOW,
  });
  return {
    result,
    ran: existsSync(ran) ? (JSON.parse(readFileSync(ran, "utf8")) as unknown) : undefined,
    fetched,
    left: readdirSync(join(local, "Temp")),
  };
}

const TOGETHER = { concurrent: true };
describe.runIf(process.platform === "win32")(
  "Claude Code's install on real Windows",
  TOGETHER,
  () => {
    beforeAll(() => {
      root = realpathSync.native(tempDir("install-claude-"));
      node = readFileSync(process.execPath);
    });

    it(
      "#2109: runs the very file it checked: nothing can change, move or delete it or its folder from the check to its start, nor change it while it runs",
      async () => {
        const tried: string[] = [];
        const got = await installed({
          install: {
            ...installOf(SIGNER),
            async prepare(at) {
              const ready = await installOf(SIGNER).prepare(at);
              const path = join(at.folder, "claude.exe");
              for (const change of [
                () => writeFileSync(path, "another program"),
                () => renameSync(path, `${path}.old`),
                () => rmSync(path),
                () => renameSync(at.folder, `${at.folder}.old`),
              ])
                try {
                  change();
                  tried.push("done");
                } catch {
                  tried.push("refused");
                }
              return ready;
            },
          },
        });
        expect(tried).toEqual(["refused", "refused", "refused", "refused"]);
        expect(got).toEqual({
          result: "ran",
          ran: { args: ["latest"], change: expect.stringMatching(/^E(?:BUSY|PERM|ACCES)$/u) },
          fetched: true,
          left: [],
        });
      },
      SLOW,
    );

    it(
      "#2109: a person with administrator rights gets no install, and nothing is fetched",
      async () => {
        const admin = asAdministrator();
        expect(await installed({ install: claudeInstall(SIGNER) })).toMatchObject({
          ...{ result: admin ? "as-administrator" : "ran", fetched: !admin, left: [] },
        });
      },
      SLOW,
    );

    /** Node with one byte of its code another: its signature is there, and no longer good. */
    const altered = () => {
      const other = Buffer.from(node);
      const at = Math.floor(other.length / 2);
      other[at] = other[at]! ^ 0xff;
      return other;
    };
    it.each<[string, string, () => Parameters<typeof installed>[0]]>([
      ["another maker signed", "not-genuine", () => ({ install: installOf(PUBLISHER) })],
      [
        "was changed after it was signed",
        "not-genuine",
        () => ({ install: installOf(SIGNER), program: altered() }),
      ],
      [
        "isn't what its maker's list says",
        "download-failed",
        () => ({ install: installOf(SIGNER), checksum: "0".repeat(64) }),
      ],
      [
        "was signed with a certificate that was withdrawn",
        "not-genuine",
        () => ({ install: installOf(SIGNER, "withdrawn") }),
      ],
      [
        "has a certificate that couldn't be looked up",
        "check-too-long",
        () => ({ install: installOf(SIGNER, "unknown") }),
      ],
      [
        "has a signature that Windows doesn't trust after all",
        "could-not-check",
        () => ({ install: installOf(SIGNER, "other") }),
      ],
      [
        "can't be checked, as a policy limits PowerShell's language",
        "blocked-by-policy",
        () => ({ install: limited() }),
      ],
    ])(
      "#2109: a program that %s never runs, and nothing is left: %s",
      async (_, result, given) => {
        expect(await installed(given())).toEqual({
          ...{ result, ran: undefined, left: [] },
          // Asked first, it says that a policy leaves it nothing to check with.
          fetched: result !== "blocked-by-policy",
        });
      },
      SLOW,
    );
  },
);

/** The install where PowerShell has only the language that such a policy leaves it. */
const limited = () =>
  withText(
    installOf(SIGNER),
    (text) => `$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'\n${text}`,
  );
