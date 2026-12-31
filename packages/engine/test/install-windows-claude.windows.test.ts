// Claude Code's install on a real Windows PC, in its own Windows PowerShell, with nothing of its
// maker's: nothing is fetched, and Node, which its own maker signed, stands in for the program. In
// a profile that no PowerShell ran in before, one can take half a minute on a hosted runner, so the
// cases run side by side, each with a profile of its own.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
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
import {
  installOnWindows,
  windowsPlaces,
  type WindowsAttempt,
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

const sum = (program: Buffer) => createHash("sha256").update(program).digest("hex");

/**
 * The whole install in a new profile, of `program`. Node runs `install.js` of its own folder as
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
  const attempts = join(home, "installs");
  const result = await installOnWindows({
    ...{ agent: "claude", windows, home, root: attempts, get: maker(program, checksum) },
    async install(at) {
      writeFileSync(
        join(at.folder, "install.js"),
        `const fs = require("node:fs");
        let change = "changed";
        try { fs.closeSync(fs.openSync(process.execPath, "r+")); } catch (error) { change = error.code; }
        fs.writeFileSync(${JSON.stringify(ran)}, JSON.stringify({ args: process.argv.slice(2), change }));`,
      );
      return install(at);
    },
    start: (launch) => spawnSetUpProgram(launch),
    startTalk: spawnAwayProgram,
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    closing: new AbortController().signal,
    step: () => {},
    isThere: async () => false,
    stopped: () => false,
    began: () => {},
    ended: () => {},
    limitMs: SLOW,
  });
  return {
    result,
    ran: existsSync(ran) ? (JSON.parse(readFileSync(ran, "utf8")) as unknown) : undefined,
    left: readdirSync(attempts),
  };
}

/** Who has access to what is at `path`, and whether it takes any from above, as Windows saves it. */
function access(at: WindowsAttempt, path: string) {
  const saved = join(at.folder, "access.txt");
  execFileSync(at.windows.icacls, [path, "/save", saved, "/q"], { windowsHide: true });
  const text = readFileSync(saved, "utf16le");
  rmSync(saved);
  return {
    closed: /^D:P/mu.test(text),
    who: [...text.matchAll(/;;;([^)]+)\)/gu)].map((match) => match[1]).toSorted(),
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
      "#2109: runs the very file it checked: in a folder of the person's own, and nothing can change, move or delete it from the check to its end",
      async () => {
        const tried: string[] = [];
        const got = await installed({
          async install(at) {
            const ready = await claudeInstall(SIGNER)(at);
            expect(ready).toBeTypeOf("object");
            const path = join(at.folder, "claude.exe");
            expect(access(at, at.folder)).toEqual({ closed: true, who: ["OW", "SY"] });
            expect(access(at, path).who).toEqual(["OW", "SY"]);
            for (const change of [
              () => writeFileSync(path, "another program"),
              () => renameSync(path, `${path}.old`),
              () => rmSync(path),
            ])
              try {
                change();
                tried.push("done");
              } catch {
                tried.push("refused");
              }
            accessSync(path, constants.R_OK);
            return ready;
          },
        });
        expect(tried).toEqual(["refused", "refused", "refused"]);
        expect(got).toEqual({
          result: "ran",
          ran: { args: ["latest"], change: expect.stringMatching(/^E(?:BUSY|PERM|ACCES)$/u) },
          left: [],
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
      ["another maker signed", "not-genuine", () => ({ install: claudeInstall(PUBLISHER) })],
      [
        "was changed after it was signed",
        "not-genuine",
        () => ({ install: claudeInstall(SIGNER), program: altered() }),
      ],
      [
        "isn't what its maker's list says",
        "download-failed",
        () => ({ install: claudeInstall(SIGNER), checksum: "0".repeat(64) }),
      ],
      [
        "can't be checked, as a policy limits PowerShell's language",
        "blocked-by-policy",
        () => ({ install: limited }),
      ],
    ])(
      "#2109: a program that %s never runs, and nothing is left: %s",
      async (_, result, given) => {
        expect(await installed(given())).toEqual({ result, ran: undefined, left: [] });
      },
      SLOW,
    );
  },
);

/** The install where PowerShell has only the language that such a policy leaves it. */
const limited: WindowsInstall = (at) =>
  claudeInstall(SIGNER)({
    ...at,
    talk: ({ args, ...launch }, pick) =>
      at.talk(
        {
          ...launch,
          args: [
            ...args.slice(0, -1),
            `$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'\n${args.at(-1)!}`,
          ],
        },
        pick,
      ),
  });
