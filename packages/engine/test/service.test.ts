import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ControlAnswer } from "../src/control.ts";
import { NoAnswerError, NoEngineError } from "../src/control.ts";
import { UnreadableAnswerError } from "../src/control-client.ts";
import { macUnitEnv } from "../src/mac-unit.ts";
import { CLOSED_MS } from "../src/record-switch.ts";
import { Refusal, refusalOf } from "../src/refusal.ts";
import { PortTakenError } from "../src/start.ts";
import {
  rotateServiceLog,
  runBounded,
  runService,
  LINGER_COMMAND_MS,
  NO_SESSION_LINE,
  SERVICE_LABEL,
  SERVICE_LOG,
  SERVICE_UNLOADED,
  stableProgram,
  SYSTEMD_UNIT,
  type ServiceOptions,
  type ServiceRun,
} from "../src/service.ts";
import { LOCK_STALE_MS, UPDATE_LOCK } from "../src/update-lock.ts";

const MARKER =
  "Written by clawtrate-engine service install; clawtrate-engine service uninstall removes it.";
const NODE = "/made/up/person/node/bin/node";
const ENTRY = "/made/up/person/engine/src/bin.ts";
const PERSON = "/made/up/person";
const PATH = "/made/up/person/bin:/usr/bin:/bin";

interface Stand {
  root: string;
  home: string;
  unitFolder: string;
  file: string;
  commands: string[][];
  printed: () => string;
  options: (argv: readonly string[], change?: Partial<ServiceOptions>) => ServiceOptions;
  /** What the system says: whether the service is loaded and runs, and whether lingering is on. */
  state: "running" | "stopped" | "unloaded" | "unknown";
  /** Undefined: `loginctl` fails, as when the system has no record of the user. */
  lingering: boolean | undefined;
  /** What `loginctl enable-linger` does: turns it on, is refused, is not there, or runs too long. */
  enable: "on" | "refused" | "missing" | "slow";
  /** The deadline each `enable-linger` was given. */
  enableDeadlines: (number | undefined)[];
  /** What `launchctl bootstrap` gives, in place of success. */
  bootstrap?: ServiceRun;
  /** What the engine on the home answers; undefined when none does. */
  answer: ControlAnswer | undefined;
  /** Why asking the engine fails, in place of `answer`. */
  askError?: Error;
  stopFails: boolean;
  /** What `systemctl show` prints, in place of what `state` gives. */
  show?: string;
  /** What `launchctl print` prints, in place of what `state` gives. */
  print?: string;
  /** The exit code of the service's last run that ended, as the system gives it with its state. */
  ended?: number;
  /** How many `launchctl print`s after a `bootout` still find the job, as launchd stops it. */
  stopping: number;
  /** Those still to come, until one says the job is gone; undefined when no `bootout` is pending. */
  leaving?: number | undefined;
}

function stand(platform: "darwin" | "linux", home?: string): Stand {
  const root = tempDir("service-");
  const unitFolder = join(root, "units", platform === "darwin" ? "LaunchAgents" : "systemd-user");
  const chunks: string[] = [];
  const s: Stand = {
    root,
    home: home ?? join(root, "engine home"),
    unitFolder,
    file: join(unitFolder, platform === "darwin" ? `${SERVICE_LABEL}.plist` : SYSTEMD_UNIT),
    commands: [],
    printed: () => chunks.join(""),
    state: "unloaded",
    lingering: false,
    enable: "refused",
    enableDeadlines: [],
    answer: undefined,
    stopFails: false,
    stopping: 0,
    options: (argv, change = {}) => ({
      argv,
      platform,
      personHome: PERSON,
      node: NODE,
      entry: ENTRY,
      version: "2.0.0",
      path: PATH,
      env: {},
      unitFolder,
      uid: 501,
      euid: 501,
      user: "person",
      watchMs: 0,
      starter: (command, deadline) => {
        s.commands.push([...command]);
        const run = (code: number, stdout = ""): Promise<ServiceRun> =>
          Promise.resolve({ code, stdout, stderr: code === 0 ? "" : "it failed\n" });
        if (command[1] === "print") {
          if (s.leaving !== undefined) {
            if (s.leaving === 0) {
              s.leaving = undefined;
              return run(113, "");
            }
            s.leaving -= 1;
          }
          if (s.print !== undefined) return run(0, s.print);
          if (s.state === "unloaded") return run(113, "");
          if (s.state === "unknown") return run(1);
          const ended = s.ended === undefined ? "(never exited)" : String(s.ended);
          return run(
            0,
            `\tstate = ${s.state === "running" ? "running" : "not running"}\n\tlast exit code = ${ended}\n`,
          );
        }
        if (command[2] === "show") {
          if (s.show !== undefined) return run(0, s.show);
          if (s.state === "unknown") return run(1);
          const ended =
            s.ended === undefined
              ? "ExecMainCode=0\nExecMainStatus=0\n"
              : `ExecMainCode=1\nExecMainStatus=${s.ended}\n`;
          return run(
            0,
            {
              running: "LoadState=loaded\nActiveState=active\nUnitFileState=enabled\n",
              stopped: "LoadState=loaded\nActiveState=failed\nUnitFileState=enabled\n",
              unloaded: "LoadState=loaded\nActiveState=inactive\nUnitFileState=disabled\n",
            }[s.state] + ended,
          );
        }
        if (command.includes("enable-linger")) s.enableDeadlines.push(deadline);
        if (command[0] === "loginctl" && s.enable === "missing") {
          return Promise.resolve({
            code: null,
            stdout: "",
            stderr: "loginctl could not be started",
          });
        }
        if (command[0] === "loginctl" && command.includes("enable-linger")) {
          if (s.enable === "slow") {
            return Promise.resolve({
              code: null,
              stdout: "",
              stderr: "loginctl did not finish within 10 seconds",
            });
          }
          if (s.enable === "on") s.lingering = true;
          return s.enable === "on" ? run(0) : run(1);
        }
        if (command[0] === "loginctl") {
          return s.lingering === undefined ? run(1) : run(0, s.lingering ? "yes\n" : "no\n");
        }
        if (command[1] === "bootstrap" && s.bootstrap !== undefined) {
          return Promise.resolve(s.bootstrap);
        }
        if (s.stopFails && (command[1] === "bootout" || command[3] === "--now")) return run(1);
        if (command[1] === "bootout") s.leaving = s.stopping;
        return run(0);
      },
      ask: () =>
        s.askError !== undefined
          ? Promise.reject(s.askError)
          : s.answer === undefined
            ? Promise.reject(new NoEngineError("no socket"))
            : Promise.resolve(s.answer),
      stdout: new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk.toString("utf8"));
          done();
        },
      }),
      ...change,
    }),
  };
  return s;
}

const APP_LINES = `  <key>AssociatedBundleIdentifiers</key>
  <string>dev.clawtrate.desktop</string>
`;
const plist = (home: string, node = NODE) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MARKER} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.clawtrate.engine</string>
  <key>ProgramArguments</key>
  <array>
    <string>${node}</string>
    <string>${ENTRY}</string>
    <string>serve</string>
    <string>--home</string>
    <string>${home}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>/made/up/person</string>
    <key>PATH</key>
    <string>/made/up/person/bin:/usr/bin:/bin</string>
    <key>CLAWTRATE_ENGINE_SERVICE</key>
    <string>1</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>/made/up/person</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${home}/service.log</string>
  <key>StandardErrorPath</key>
  <string>${home}/service.log</string>
${APP_LINES}</dict>
</plist>
`;
/** As a version from before #5313 wrote it. */
const earlierPlist = (home: string, node = NODE) => plist(home, node).replace(APP_LINES, "");

const unit = (home: string, node = NODE) => `# ${MARKER}
[Unit]
Description=Clawtrate engine
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=%h
Environment="HOME=/made/up/person"
Environment="PATH=/made/up/person/bin:/usr/bin:/bin"
Environment="CLAWTRATE_ENGINE_SERVICE=1"
ExecStart="${node}" "${ENTRY}" "serve" "--home" "${home}"
Restart=always
RestartSec=5
OOMPolicy=continue
StandardOutput=append:${home}/service.log
StandardError=append:${home}/service.log

[Install]
WantedBy=default.target
`;

const LINUX_START = [
  ["systemctl", "--user", "daemon-reload"],
  ["systemctl", "--user", "enable", "clawtrate-engine.service"],
  ["systemctl", "--user", "reset-failed", "clawtrate-engine.service"],
  ["systemctl", "--user", "restart", "clawtrate-engine.service"],
];
const LINUX_STATE = [
  "systemctl",
  "--user",
  "show",
  SYSTEMD_UNIT,
  "--property=LoadState",
  "--property=ActiveState",
  "--property=UnitFileState",
  "--property=ExecMainCode",
  "--property=ExecMainStatus",
  "--property=MainPID",
];
const LINGER_OFF =
  "Lingering is off for person, so the service stops when they log out; an administrator turns it on with: sudo loginctl enable-linger person";
const LINGER_ON = "Lingering is on for person, so the service keeps running after they log out.";
const MAC_STATE = ["launchctl", "print", `gui/501/${SERVICE_LABEL}`];
const LINGER = ["loginctl", "show-user", "person", "--property=Linger", "--value"];
/** What an engine that its service holds closed answers, and the line `status` says of it. */
const HELD = {
  ok: false,
  reason: "held",
  service: true,
  why: "failing",
  version: "2.0.0",
  failures: 3,
  schema: 80,
  reads: 81,
  detail: "The disk is full.",
} as const;
const HELD_LINE =
  "The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed and has left its record as it was before the update. The last failure: The disk is full.";
/** What it answers once tried again with no room for its copy: its failures are counted from none. */
const NO_COPY = { ...HELD, why: "no-copy", failures: 0, detail: "ENOSPC" } as const;
const NO_COPY_LINE =
  "The engine 2.0.0 is not open to apps. It could not keep a copy of its record before changing it (ENOSPC), so it is staying closed and has changed nothing.";
const ENABLE = ["loginctl", "--no-ask-password", "enable-linger", "person"];
/** What `install` runs about lingering while it is off: a look, a try, and a look again. */
const LINGER_TRIED = [LINGER, ENABLE, LINGER];

/** A program as `status` prints it. */
const shown = (program: string[]) =>
  program.map((word) => (/[\s"'\\$]/.test(word) ? JSON.stringify(word) : word)).join(" ");

/** Every path under `root`, with each file's bytes and each entry's mode. */
function treeHash(root: string): string {
  const hash = createHash("sha256");
  const walk = (path: string): void => {
    const found = lstatSync(path);
    hash.update(`${path}\0${found.mode}\0`);
    if (found.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name));
    else if (found.isFile()) hash.update(readFileSync(path));
  };
  walk(root);
  return hash.digest("hex");
}

describe("service install", () => {
  it("writes a launch agent on macOS and loads it into the person's own session", async () => {
    vi.stubEnv("CLAWTRATE_SERVICE_MARKER", "copied");
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home]));
    expect(readFileSync(s.file, "utf8")).toBe(plist(s.home));
    expect(readFileSync(s.file, "utf8")).not.toContain("CLAWTRATE_SERVICE_MARKER");
    expect(statSync(s.file).mode & 0o777).toBe(0o644);
    expect(readdirSync(s.unitFolder)).toEqual([`${SERVICE_LABEL}.plist`]);
    expect(statSync(s.home).mode & 0o777).toBe(0o700);
    expect(s.commands).toEqual([["launchctl", "bootstrap", "gui/501", s.file], MAC_STATE]);
    expect(s.printed()).toBe(
      [
        `The service is in ${s.file}.`,
        `The engine is starting in ${s.home}; its log is ${s.home}/service.log.`,
        `To let a device in, run: clawtrate-engine pair --home '${s.home}'`,
        "It runs while you are logged in on this Mac.",
        "",
      ].join("\n"),
    );
  });

  it("#4124: says the launcher's whole path where it is there", async () => {
    const program = "~/.local/bin/clawtrate-engine";
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home], { program }));
    expect(s.printed()).toContain(`run: ${program} pair --home '${s.home}'\n`);
  });

  it("writes a systemd user unit on Linux, starts it, and says when lingering is off", async () => {
    vi.stubEnv("CLAWTRATE_SERVICE_MARKER", "copied");
    const s = stand("linux");
    await runService(s.options(["install", "--home", s.home]));
    expect(readFileSync(s.file, "utf8")).toBe(unit(s.home));
    expect(readFileSync(s.file, "utf8")).not.toContain("CLAWTRATE_SERVICE_MARKER");
    expect(statSync(s.file).mode & 0o777).toBe(0o644);
    expect(s.commands).toEqual([...LINUX_START, LINUX_STATE, ...LINGER_TRIED]);
    expect(s.printed().split("\n").at(-2)).toBe(
      "Lingering is off for person, so the service stops when they log out; an administrator turns it on with: sudo loginctl enable-linger person",
    );
  });

  it("says when lingering is on, and when the system did not say", async () => {
    for (const [lingering, line] of [
      [true, LINGER_ON],
      [
        undefined,
        "The system did not say whether lingering is on for person; to check: loginctl show-user person --property=Linger",
      ],
    ] as const) {
      const s = stand("linux");
      s.lingering = lingering;
      await runService(s.options(["install", "--home", s.home]));
      expect(s.printed().split("\n").at(-2)).toBe(line);
      await runService(s.options(["status"]));
      expect(s.printed().split("\n").at(-3)).toContain(` ${line}`);
    }
  });

  it("writes paths with spaces, quotes and markup safely for each format", async () => {
    const odd = "a \"b\" 'c' $HOME %h \\x </string><key>K</key> & ;";
    const node = `/made/up/${odd}/node`;
    const mac = stand("darwin", join(tempDir("service-"), odd));
    await runService(mac.options(["install", "--home", mac.home], { node }));
    const escaped = (value: string) =>
      value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    expect(readFileSync(mac.file, "utf8")).toBe(plist(escaped(mac.home), escaped(node)));
    // The program reads back as it was given: nothing in it is taken as another key or word.
    await runService(mac.options(["status"]));
    expect(mac.printed()).toContain(
      `The service is installed to run ${shown([node, ENTRY, "serve", "--home", mac.home])}, but`,
    );

    // On Linux the program's path is systemd's first word: no variables there, so `$` is kept as is.
    const linuxNode = "/made/up/it is $dollar %h ; & </x>/node";
    const linux = stand("linux", join(tempDir("service-"), odd));
    await runService(linux.options(["install", "--home", linux.home], { node: linuxNode }));
    const word = (value: string) =>
      value
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("$", "$$$$")
        .replaceAll("%", "%%");
    const expected = unit(word(linux.home), linuxNode.replaceAll("%", "%%"))
      .replace(`append:${word(linux.home)}`, `append:${linux.home.replaceAll("%", "%%")}`)
      .replace(`append:${word(linux.home)}`, `append:${linux.home.replaceAll("%", "%%")}`);
    expect(readFileSync(linux.file, "utf8")).toBe(expected);
    expect(readFileSync(linux.file, "utf8")).toContain(
      `ExecStart="/made/up/it is $dollar %%h ; & </x>/node" "${ENTRY}" "serve" "--home" "`,
    );
    await runService(linux.options(["status"]));
    expect(linux.printed()).toContain(
      `The service is installed to run ${shown([linuxNode, ENTRY, "serve", "--home", linux.home])}, but`,
    );
  });

  it("refuses on Linux a program path systemd can't take as its first word", async () => {
    for (const node of [
      "/made/up/it's $dollar/node",
      '/made/up/a "b"/node',
      "/made/up/a\\b/node",
      "/made/up/*/node",
      "/made/up/a?/node",
      "/made/up/[a]/node",
    ]) {
      const s = stand("linux");
      await expect(runService(s.options(["install", "--home", s.home], { node }))).rejects.toThrow(
        `${node} can't be the program of a systemd unit: its path holds a backslash, a quote, *, ? or [. Install with a Node program at another path.`,
      );
      expect(existsSync(s.unitFolder)).toBe(false);
      expect(existsSync(s.home)).toBe(false);
      expect(s.commands).toEqual([]);
    }
    // A launch agent runs its program with no shell, no variables and no globbing: any path is taken.
    const mac = stand("darwin");
    await runService(
      mac.options(["install", "--home", mac.home], { node: "/made/up/it's $dollar/*/node" }),
    );
    expect(readFileSync(mac.file, "utf8")).toContain(
      "<string>/made/up/it's $dollar/*/node</string>",
    );
  });

  it("refuses a path with a line break: nothing is written and nothing runs", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      await expect(
        runService(
          s.options(["install", "--home", s.home], { node: "/made/up/node\nExecStartPre=/x" }),
        ),
      ).rejects.toThrow("holds a line break or another control character");
      expect(existsSync(s.unitFolder)).toBe(false);
      expect(existsSync(s.home)).toBe(false);
      expect(s.commands).toEqual([]);
    }
  });

  it("carries where the person keeps the homes bots come from into each unit, and nothing else", async () => {
    const env = {
      OPENCLAW_STATE_DIR: "/made/up/person/open claw",
      HERMES_HOME: "/made/up/person/.hermes",
      OPENCLAW_WORKSPACE_DIR: "/made/up/person/work & <play>",
      OPENCLAW_PROFILE: "work",
      SECRET_TOKEN: "not-copied",
    };
    const mac = stand("darwin");
    await runService(mac.options(["install", "--home", mac.home], { env }));
    expect(readFileSync(mac.file, "utf8")).toBe(
      plist(mac.home).replace(
        `    <string>1</string>\n  </dict>`,
        [
          "    <string>1</string>",
          "    <key>OPENCLAW_STATE_DIR</key>",
          "    <string>/made/up/person/open claw</string>",
          "    <key>OPENCLAW_WORKSPACE_DIR</key>",
          "    <string>/made/up/person/work &amp; &lt;play&gt;</string>",
          "    <key>HERMES_HOME</key>",
          "    <string>/made/up/person/.hermes</string>",
          "  </dict>",
        ].join("\n"),
      ),
    );

    const linux = stand("linux");
    await runService(linux.options(["install", "--home", linux.home], { env }));
    expect(readFileSync(linux.file, "utf8")).toBe(
      unit(linux.home).replace(
        `Environment="CLAWTRATE_ENGINE_SERVICE=1"\n`,
        [
          `Environment="CLAWTRATE_ENGINE_SERVICE=1"`,
          `Environment="OPENCLAW_STATE_DIR=/made/up/person/open claw"`,
          `Environment="OPENCLAW_WORKSPACE_DIR=/made/up/person/work & <play>"`,
          `Environment="HERMES_HOME=/made/up/person/.hermes"`,
          "",
        ].join("\n"),
      ),
    );
    for (const file of [mac.file, linux.file]) {
      expect(readFileSync(file, "utf8")).not.toContain("OPENCLAW_PROFILE");
      expect(readFileSync(file, "utf8")).not.toContain("not-copied");
    }

    // Unset, or set to nothing: the unit is as before.
    const none = stand("linux");
    await runService(none.options(["install", "--home", none.home], { env: { HERMES_HOME: "" } }));
    expect(readFileSync(none.file, "utf8")).toBe(unit(none.home));
  });

  it("makes a leading ~/ the person's home, and leaves out what is still not an absolute folder, never failing", async () => {
    const env = {
      OPENCLAW_STATE_DIR: "~/open claw",
      HERMES_HOME: "relative/hermes",
      OPENCLAW_WORKSPACE_DIR: "/made/up/a\nEnvironment=X=1",
    };
    const linux = stand("linux");
    await runService(linux.options(["install", "--home", linux.home], { env }));
    const text = readFileSync(linux.file, "utf8");
    expect(text).toContain(`Environment="OPENCLAW_STATE_DIR=${PERSON}/open claw"\n`);
    expect(text).not.toContain("HERMES_HOME");
    expect(text).not.toContain("OPENCLAW_WORKSPACE_DIR");
    expect(linux.printed().split("\n")[0]).toBe(
      "Not carried into the service, as not an absolute folder: OPENCLAW_WORKSPACE_DIR, HERMES_HOME.",
    );

    const mac = stand("darwin");
    await runService(
      mac.options(["install", "--home", mac.home, "--json"], {
        env: { HERMES_HOME: "~", OPENCLAW_STATE_DIR: "~other/state" },
      }),
    );
    expect(readFileSync(mac.file, "utf8")).toContain(
      `    <key>HERMES_HOME</key>\n    <string>${PERSON}</string>\n`,
    );
    expect(readFileSync(mac.file, "utf8")).not.toContain("OPENCLAW_STATE_DIR");
    const said = JSON.parse(mac.printed()) as Record<string, unknown>;
    expect(said).toMatchObject({ installed: true, notCarried: ["OPENCLAW_STATE_DIR"] });
  });

  it("refuses a PATH with an empty or relative entry: nothing is written and nothing runs", async () => {
    for (const [path, held] of [
      ["", "an empty entry"],
      ["/usr/bin::/bin", "an empty entry"],
      [":/usr/bin", "an empty entry"],
      ["/usr/bin:", "an empty entry"],
      ["bin:/usr/bin", 'a relative entry, "bin"'],
      ["/usr/bin:./tools", 'a relative entry, "./tools"'],
    ] as const) {
      const s = stand("darwin");
      await expect(runService(s.options(["install", "--home", s.home], { path }))).rejects.toThrow(
        `This terminal's PATH holds ${held}, which the service would look for programs in; take it out of PATH and install again.`,
      );
      expect(existsSync(s.unitFolder)).toBe(false);
      expect(existsSync(s.home)).toBe(false);
      expect(s.commands).toEqual([]);
    }
  });

  it("writes nothing while an engine already runs on the home", async () => {
    const s = stand("darwin");
    s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
      `An engine is already running in ${s.home}; stop it first, as a running engine and the service can't both hold its home.`,
    );
    expect(existsSync(s.unitFolder)).toBe(false);
    expect(existsSync(s.home)).toBe(false);
    expect(s.commands).toEqual([]);
  });

  it("changes nothing when the same unit is installed and running", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      await runService(s.options(["install", "--home", s.home]));
      const before = lstatSync(s.file);
      s.commands.length = 0;
      s.state = "running";
      s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
      await runService(s.options(["install", "--home", s.home]));
      // Nothing is written or started; on Linux lingering is tried, as by every install.
      expect(s.commands).toEqual(
        platform === "darwin" ? [MAC_STATE] : [LINUX_STATE, ...LINGER_TRIED],
      );
      expect(lstatSync(s.file).ino).toBe(before.ino);
      expect(lstatSync(s.file).mtimeMs).toBe(before.mtimeMs);
      // On Linux lingering is still off after its try, so the first install's line is said too.
      expect(
        s
          .printed()
          .split("\n")
          .slice(platform === "darwin" ? -2 : -3),
      ).toEqual([
        `The engine is already installed as a service, in ${s.file}, and the system says it is running.`,
        ...(platform === "linux" ? [LINGER_OFF] : []),
        "",
      ]);
    }
  });

  it("#5313: a new launch file names the app; one that is there is left as it is, and never comes to name it", async () => {
    const fresh = stand("darwin");
    await runService(fresh.options(["install", "--home", fresh.home]));
    expect(readFileSync(fresh.file, "utf8")).toContain(APP_LINES);
    // As the app runs it on another computer over SSH, whatever version wrote the file.
    for (const there of [plist, earlierPlist]) {
      const s = stand("darwin");
      mkdirSync(s.unitFolder, { recursive: true });
      writeFileSync(s.file, there(s.home));
      const before = lstatSync(s.file);
      s.state = "running";
      s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
      await runService(s.options(["install", "--json", "--home", s.home]));
      expect(s.commands).toEqual([MAC_STATE]);
      expect(lstatSync(s.file).ino).toBe(before.ino);
      expect(lstatSync(s.file).mtimeMs).toBe(before.mtimeMs);

      // Its program moved: written again, and naming the app only where it did.
      const node = "/made/up/moved/node";
      await runService(s.options(["install", "--home", s.home], { node }));
      expect(readFileSync(s.file, "utf8")).toBe(there(s.home, node));
    }
  });

  it("starts the same unit again when the system has not loaded it or it is not running", async () => {
    const cases = [
      [
        "darwin",
        "unloaded",
        [["launchctl", "bootstrap", "gui/501"]],
        "was not loaded; it is loaded now.",
      ],
      [
        "darwin",
        "stopped",
        [
          ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
          MAC_STATE,
          ["launchctl", "bootstrap", "gui/501"],
        ],
        "was loaded but not running; it is started again.",
      ],
      ["linux", "unloaded", LINUX_START, "was not loaded; it is loaded now."],
      ["linux", "stopped", LINUX_START, "was loaded but not running; it is started again."],
    ] as const;
    for (const [platform, state, steps, said] of cases) {
      const s = stand(platform);
      // Written, but its load failed: the next install finds the same text.
      mkdirSync(s.unitFolder, { recursive: true });
      mkdirSync(s.home);
      writeFileSync(s.file, platform === "darwin" ? plist(s.home) : unit(s.home));
      const before = lstatSync(s.file);
      s.state = state;
      await runService(s.options(["install", "--home", s.home]));
      const first = platform === "darwin" ? MAC_STATE : LINUX_STATE;
      const bootstrap = (step: readonly string[]) =>
        step[1] === "bootstrap" ? [...step, s.file] : [...step];
      expect(s.commands).toEqual([
        first,
        ...steps.map(bootstrap),
        first,
        ...(platform === "linux" ? LINGER_TRIED : []),
      ]);
      expect(lstatSync(s.file).ino).toBe(before.ino);
      expect(s.printed().split("\n")[0]).toBe(`The service in ${s.file} ${said}`);
    }
  });

  it("does not start the same unit while an engine it does not run holds the home", async () => {
    const s = stand("linux");
    mkdirSync(s.unitFolder, { recursive: true });
    writeFileSync(s.file, unit(s.home));
    s.state = "stopped";
    s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
      "An engine is already running",
    );
    expect(s.commands).toEqual([LINUX_STATE]);
  });

  it("rewrites a different unit of ours and restarts the service", async () => {
    const mac = stand("darwin");
    await runService(mac.options(["install", "--home", mac.home]));
    mac.commands.length = 0;
    // The service's own engine answers on its home: a moved program is rewritten all the same.
    mac.state = "running";
    mac.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    await runService(mac.options(["install", "--home", mac.home], { node: "/made/up/moved/node" }));
    expect(readFileSync(mac.file, "utf8")).toBe(plist(mac.home, "/made/up/moved/node"));
    expect(mac.commands).toEqual([
      ["launchctl", "print", `gui/501/${SERVICE_LABEL}`],
      ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
      MAC_STATE,
      ["launchctl", "bootstrap", "gui/501", mac.file],
      MAC_STATE,
    ]);
    expect(mac.printed()).toContain(`The service in ${mac.file} is rewritten.`);

    const linux = stand("linux");
    await runService(linux.options(["install", "--home", linux.home]));
    linux.commands.length = 0;
    const other = join(linux.root, "other home");
    await runService(linux.options(["install", "--home", other]));
    expect(readFileSync(linux.file, "utf8")).toBe(unit(other));
    expect(linux.commands).toEqual([...LINUX_START, LINUX_STATE, ...LINGER_TRIED]);
  });

  it.each(["linux", "darwin"] as const)(
    "#5459: on %s, one cut off between writing the file and loading it is loaded by the next, once, also while the engine before it runs",
    async (platform) => {
      const s = stand(platform);
      const install = (node: string, change: Partial<ServiceOptions> = {}) =>
        runService(s.options(["install", "--home", s.home], { node, ...change }));
      await install(NODE);
      const mark = join(s.home, SERVICE_UNLOADED);
      expect(existsSync(mark)).toBe(false);
      s.state = "running";
      s.answer = { ok: true, port: 4790, engineId: "e-1", version: "2.0.0", devices: 0 };
      const moved = "/made/up/moved/node";
      const { starter } = s.options([]);
      const loads = (command: readonly string[]) =>
        ["daemon-reload", "bootout", "bootstrap"].some((each) => command.includes(each));
      // Its process is ended at its first command after the file is there: nothing more happens.
      const cut = install(moved, {
        starter: (command, deadline) =>
          loads(command) ? Promise.reject(new Error("cut off")) : starter(command, deadline),
      });
      await expect(cut).rejects.toThrow("cut off");
      expect(readFileSync(s.file, "utf8")).toContain(moved);
      expect(existsSync(mark)).toBe(true);

      s.commands.length = 0;
      await install(moved);
      expect(s.commands.filter(loads).length).toBeGreaterThan(0);
      expect(s.printed()).toContain(
        `The system had not loaded the last change to ${s.file}; the service is started again with it.`,
      );
      expect(existsSync(mark)).toBe(false);

      s.commands.length = 0;
      await install(moved);
      expect(s.commands.filter(loads)).toEqual([]);
      expect(s.printed()).toContain("is already installed as a service");
    },
  );

  describe.each(["darwin", "linux"] as const)("#5459: on %s, a running service", (platform) => {
    /** A service that runs as `NODE`'s file says, and an install that is cut off where `at` says. */
    const running = async () => {
      const s = stand(platform);
      const install = (node: string, change: Partial<ServiceOptions> = {}) =>
        runService(s.options(["install", "--home", s.home], { node, ...change }));
      await install(NODE);
      s.state = "running";
      s.answer = { ok: true, port: 4790, engineId: "e-1", version: "2.0.0", devices: 0 };
      const cutOff = async (node: string, at: "before the file" | "after the file") => {
        const { starter } = s.options([]);
        // A folder that takes no file stands for an end just before it is written.
        if (at === "before the file") chmodSync(s.unitFolder, 0o500);
        const cut = install(node, {
          starter: (command, deadline) =>
            LOADS.some((each) => command.includes(each))
              ? Promise.reject(new Error("cut off"))
              : starter(command, deadline),
        });
        await expect(cut).rejects.toThrow(at === "before the file" ? "EACCES" : "cut off");
        chmodSync(s.unitFolder, 0o700);
        expect(existsSync(join(s.home, SERVICE_UNLOADED))).toBe(true);
        s.commands.length = 0;
      };
      const loaded = () =>
        s.commands.filter((command) => LOADS.some((each) => command.includes(each))).length > 0;
      return { s, install, cutOff, loaded };
    };
    const LOADS = ["daemon-reload", "bootout", "bootstrap"];
    const MOVED = "/made/up/moved/node";

    it("#5459: is left running once the computer has started again since the install was cut off", async () => {
      const { s, install, cutOff, loaded } = await running();
      await cutOff(MOVED, "after the file");
      await install(MOVED, { bootedAt: Date.now() + 60_000 });
      expect(loaded()).toBe(false);
      expect(s.printed()).toContain("is already installed as a service");
      expect(existsSync(join(s.home, SERVICE_UNLOADED))).toBe(false);
    });

    it("#5459: is left running when the install was cut off before it wrote the file", async () => {
      const { s, install, cutOff, loaded } = await running();
      await cutOff(MOVED, "before the file");
      await install(NODE);
      expect(loaded()).toBe(false);
      expect(s.printed()).toContain("is already installed as a service");
      expect(existsSync(join(s.home, SERVICE_UNLOADED))).toBe(false);
    });

    it("#5459: is started again for a file left unloaded, also after another install was cut off before its own", async () => {
      const { s, install, cutOff, loaded } = await running();
      await cutOff(MOVED, "after the file");
      await cutOff("/made/up/third/node", "before the file");
      await install(MOVED);
      expect(loaded()).toBe(true);
      expect(s.printed()).toContain("The system had not loaded the last change");
    });
  });

  it("loads the launch agent again only once launchd says the one taken out is gone", async () => {
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home]));
    s.commands.length = 0;
    s.state = "running";
    s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    // launchd still has the job for two looks after `bootout` returns.
    s.stopping = 2;
    await runService(
      s.options(["install", "--home", s.home], { node: "/made/up/moved/node", stopWaitMs: 5_000 }),
    );
    expect(s.commands).toEqual([
      MAC_STATE,
      ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
      MAC_STATE,
      MAC_STATE,
      // Exit 113: not found. Only then is it loaded again.
      MAC_STATE,
      ["launchctl", "bootstrap", "gui/501", s.file],
      MAC_STATE,
    ]);
    expect(s.printed()).toContain(`The service in ${s.file} is rewritten.`);
  });

  it("gives up waiting for launchd to stop the launch agent at its limit, and loads nothing", async () => {
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home]));
    s.commands.length = 0;
    s.state = "running";
    s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    s.stopping = Number.POSITIVE_INFINITY;
    const started = Date.now();
    await expect(
      runService(
        s.options(["install", "--home", s.home], {
          node: "/made/up/moved/node",
          stopWaitMs: 2_000,
        }),
      ),
    ).rejects.toThrow(
      `The service is in ${s.file}, but it was still stopping 2 seconds after launchctl bootout gui/501/${SERVICE_LABEL}.`,
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
    expect(s.commands.slice(0, 3)).toEqual([
      MAC_STATE,
      ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
      MAC_STATE,
    ]);
    // Looked again within the limit, and never loaded it.
    expect(s.commands.slice(2).every((command) => command[1] === "print")).toBe(true);
    expect(s.commands.length).toBeGreaterThan(3);
  });

  it("keeps the home the unit names when no --home is given, and says when another moves it", async () => {
    const s = stand("linux");
    await runService(s.options(["install", "--home", s.home]));
    s.commands.length = 0;
    await runService(s.options(["install"], { node: "/made/up/moved/node" }));
    expect(readFileSync(s.file, "utf8")).toBe(unit(s.home, "/made/up/moved/node"));
    const other = join(s.root, "other home");
    const before = s.printed().length;
    await runService(s.options(["install", "--home", other], { node: "/made/up/moved/node" }));
    expect(s.printed().slice(before).split("\n").slice(0, 2)).toEqual([
      `The service runs on ${s.home}; it moves to ${other}.`,
      `The service in ${s.file} is rewritten.`,
    ]);
    expect(readFileSync(s.file, "utf8")).toBe(unit(other, "/made/up/moved/node"));
  });

  it("refuses a different unit of ours while an engine the service does not run holds the home", async () => {
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home]));
    const before = readFileSync(s.file, "utf8");
    s.commands.length = 0;
    s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    await expect(
      runService(s.options(["install", "--home", s.home], { node: "/made/up/moved/node" })),
    ).rejects.toThrow("An engine is already running");
    expect(readFileSync(s.file, "utf8")).toBe(before);
    expect(s.commands).toEqual([["launchctl", "print", `gui/501/${SERVICE_LABEL}`]]);
  });

  it("leaves a link, a folder or a file it did not write at the unit's path", async () => {
    const cases: [string, (file: string, root: string) => void][] = [
      ["is a link", (file, root) => symlinkSync(join(root, "elsewhere"), file)],
      ["is a folder", (file) => mkdirSync(file)],
      ["was not written by clawtrate-engine", (file) => writeFileSync(file, "[Unit]\n")],
    ];
    for (const [what, make] of cases) {
      const s = stand("linux");
      mkdirSync(s.unitFolder, { recursive: true });
      make(s.file, s.root);
      const before = treeHash(s.root);
      await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
        `${s.file} ${what}; it is left as it is.`,
      );
      expect(treeHash(s.root)).toBe(before);
      expect(existsSync(join(s.root, "elsewhere"))).toBe(false);
      expect(s.commands).toEqual([]);
    }
  });

  it("is not available on Windows", async () => {
    const s = stand("linux");
    await expect(runService(s.options(["install"], { platform: "win32" }))).rejects.toThrow(
      "clawtrate-engine service is not available on Windows yet.",
    );
    expect(s.commands).toEqual([]);
  });
});

describe("a packaged engine's service", () => {
  /** `<root>/<version>/lib/{node,engine.mjs}` for each version, and `current` at the first. */
  function packaged(versions: string[], parent = tempDir("packaged-")) {
    const root = join(realpathSync(parent), "program");
    for (const version of versions) {
      mkdirSync(join(root, version, "lib"), { recursive: true });
      writeFileSync(join(root, version, "lib", "node"), "");
      writeFileSync(join(root, version, "lib", "engine.mjs"), "");
    }
    symlinkSync(versions[0]!, join(root, "current"));
    const lib = (version: string) => join(root, version, "lib");
    const point = (version: string) => {
      rmSync(join(root, "current"));
      symlinkSync(version, join(root, "current"));
    };
    return { root, lib, point };
  }

  it("names the current link, never the version's own folder", () => {
    const p = packaged(["1.0.0", "2.0.0"]);
    const current = join(p.root, "current", "lib");
    const named = {
      node: join(current, "node"),
      entry: join(current, "engine.mjs"),
      current: true,
    };
    const from = (version: string) =>
      stableProgram(join(p.lib(version), "node"), join(p.lib(version), "engine.mjs"));
    expect(from("1.0.0")).toEqual(named);
    // Started through the link itself, as a launcher that keeps its path may.
    expect(stableProgram(join(current, "node"), join(current, "engine.mjs"))).toEqual(named);
    // A version the link does not point at, a checkout and a build elsewhere are named as they are.
    const as = (node: string, entry: string) =>
      expect(stableProgram(node, entry)).toEqual({ node, entry, current: false });
    as(join(p.lib("2.0.0"), "node"), join(p.lib("2.0.0"), "engine.mjs"));
    as(NODE, ENTRY);
    as(NODE, "/made/up/person/engine/dist/engine.mjs");
    // `current` a folder, not a link; no Node beside the file.
    const folder = packaged(["1.0.0"]);
    rmSync(join(folder.root, "current"));
    mkdirSync(join(folder.root, "current"));
    as(NODE, join(folder.lib("1.0.0"), "engine.mjs"));
    const bare = packaged(["1.0.0"]);
    rmSync(join(bare.lib("1.0.0"), "node"));
    as(NODE, join(bare.lib("1.0.0"), "engine.mjs"));
  });

  it("knows the current link's folder by its identity, not by its path's spelling", () => {
    // A file system that does not tell case apart: `current` holds `1.0.0-RC`, the folder is
    // `1.0.0-rc`, and both are one folder. The lookups stand in for that system's.
    const root = "/made/up/person/.clawtrate-engine/program";
    const lib = `${root}/1.0.0-rc/lib`;
    const folder = (dev: number, ino: number) => ({ dev, ino, isFile: () => false });
    const lookOf = (current: { dev: number; ino: number }) => ({
      lstat: (path: string) => ({ isSymbolicLink: () => path === `${root}/current` }),
      stat: (path: string) => {
        if (path === `${root}/current`) return { ...current, isFile: () => false };
        if (path === `${root}/1.0.0-rc`) return folder(7, 42);
        if (path === `${lib}/node`) return { dev: 7, ino: 43, isFile: () => true };
        throw Object.assign(new Error("not there"), { code: "ENOENT" });
      },
    });
    const named = stableProgram(`${lib}/node`, `${lib}/engine.mjs`, lookOf({ dev: 7, ino: 42 }));
    expect(named).toEqual({
      node: `${root}/current/lib/node`,
      entry: `${root}/current/lib/engine.mjs`,
      current: true,
    });
    // Another folder, by its file number or its device: named as it is.
    for (const other of [
      { dev: 7, ino: 99 },
      { dev: 8, ino: 42 },
    ]) {
      expect(stableProgram(`${lib}/node`, `${lib}/engine.mjs`, lookOf(other))).toEqual({
        node: `${lib}/node`,
        entry: `${lib}/engine.mjs`,
        current: false,
      });
    }
  });

  it("takes two links to one folder for the same folder", () => {
    const p = packaged(["1.0.0"]);
    // `current` names the version through another link, so the two paths are spelled apart.
    symlinkSync("1.0.0", join(p.root, "in-use"));
    rmSync(join(p.root, "current"));
    symlinkSync("in-use", join(p.root, "current"));
    expect(stableProgram(join(p.lib("1.0.0"), "node"), join(p.lib("1.0.0"), "engine.mjs"))).toEqual(
      {
        node: join(p.root, "current", "lib", "node"),
        entry: join(p.root, "current", "lib", "engine.mjs"),
        current: true,
      },
    );
  });

  it("says an update was not applied when the engine does not say its version", async () => {
    const line =
      "The service still runs the version it had, as its engine did not say which version it runs; run clawtrate-engine service install again to apply 2.0.0.";
    const cases = [
      ["busy", { ok: false, reason: "busy" } as const, undefined],
      ["slow", undefined, new NoAnswerError()],
    ] as const;
    for (const platform of ["darwin", "linux"] as const) {
      for (const [reason, answer, askError] of cases) {
        for (const json of [false, true]) {
          const s = stand(platform);
          const p = packaged(["1.0.0", "2.0.0"]);
          const run = (version: string, argv: string[]) =>
            runService(
              s.options([...argv, ...(json ? ["--json"] : [])], {
                node: join(p.lib(version), "node"),
                entry: join(p.lib(version), "engine.mjs"),
                version,
              }),
            );
          await run("1.0.0", ["install", "--home", s.home]);
          p.point("2.0.0");
          s.state = "running";
          s.answer = answer;
          if (askError !== undefined) s.askError = askError;
          s.commands.length = 0;
          const printed = s.printed().length;
          await expect(run("2.0.0", ["install"])).rejects.toThrow(new Refusal(line, reason));
          // Nothing restarted or said: the old version runs on, and the next run applies it.
          expect(s.commands).toEqual([platform === "darwin" ? MAC_STATE : LINUX_STATE]);
          expect(s.printed().slice(printed)).toBe("");
        }
      }
    }
  });

  it("says what it said before for a re-run outside a packaged folder, whatever the engine answers", async () => {
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home]));
    s.state = "running";
    s.answer = { ok: false, reason: "busy" };
    await runService(s.options(["install"]));
    expect(s.printed().split("\n").at(-2)).toBe(
      `The engine is already installed as a service, in ${s.file}, and the system says it is running.`,
    );
  });

  it("keeps its unit through an update and starts the engine again once on the new version", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      s.lingering = true;
      const p = packaged(["1.0.0", "2.0.0"]);
      const run = (version: string, argv: string[]) =>
        runService(
          s.options(argv, {
            node: join(p.lib(version), "node"),
            entry: join(p.lib(version), "engine.mjs"),
            version,
          }),
        );
      await run("1.0.0", ["install", "--home", s.home]);
      const current = join(p.root, "current", "lib");
      const text = readFileSync(s.file, "utf8");
      expect(text).toContain(join(current, "node"));
      expect(text).toContain(join(current, "engine.mjs"));
      expect(text).not.toContain(join(p.root, "1.0.0"));
      const before = lstatSync(s.file);

      // The update: the new version beside the old, `current` moved to it, the old engine running.
      p.point("2.0.0");
      s.state = "running";
      s.answer = {
        ok: true,
        port: 4790,
        engineId: "e-1",
        version: "1.0.0",
        sharing: false,
        devices: 0,
      };
      s.commands.length = 0;
      const printed = s.printed().length;
      await run("2.0.0", ["install"]);
      expect(lstatSync(s.file).ino).toBe(before.ino);
      expect(readFileSync(s.file, "utf8")).toBe(text);
      const state = platform === "darwin" ? MAC_STATE : LINUX_STATE;
      const restart =
        platform === "darwin"
          ? [
              ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
              MAC_STATE,
              ["launchctl", "bootstrap", "gui/501", s.file],
            ]
          : LINUX_START;
      expect(s.commands).toEqual([
        state,
        ...restart,
        state,
        ...(platform === "linux" ? [LINGER] : []),
      ]);
      expect(s.printed().slice(printed).split("\n")[0]).toBe(
        `The service in ${s.file} ran version 1.0.0; it is started again on 2.0.0.`,
      );

      // Once: the engine now running is this version, so nothing more happens.
      s.answer = { ...s.answer, version: "2.0.0" };
      s.commands.length = 0;
      await run("2.0.0", ["install"]);
      expect(s.commands).toEqual([state, ...(platform === "linux" ? [LINGER] : [])]);
      expect(s.printed().split("\n").at(-2)).toBe(
        `The engine is already installed as a service, in ${s.file}, and the system says it is running.`,
      );
    }
  });

  it.each(["darwin", "linux"] as const)(
    "#5664: %s: one that its service holds closed is started again once, not refused",
    async (platform) => {
      const s = stand(platform);
      s.lingering = true;
      const p = packaged(["1.0.0", "2.0.0"]);
      const run = (version: string, argv: string[] = []) =>
        runService(
          s.options(["install", ...argv], {
            node: join(p.lib(version), "node"),
            entry: join(p.lib(version), "engine.mjs"),
            version,
          }),
        );
      await run("1.0.0", ["--home", s.home]);
      p.point("2.0.0");
      s.state = "running";
      s.answer = HELD;
      s.commands.length = 0;
      await run("2.0.0");
      const state = platform === "darwin" ? MAC_STATE : LINUX_STATE;
      expect(s.commands).toEqual(
        platform === "darwin"
          ? [
              state,
              ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
              state,
              ["launchctl", "bootstrap", "gui/501", s.file],
              state,
            ]
          : [state, ...LINUX_START, state, LINGER],
      );
      expect(s.printed()).toContain(HELD_LINE);
      // One started another way, or changing its record, is refused as before.
      for (const answer of [
        { ...HELD, service: false },
        { ok: false, reason: "settling", version: "2.0.0", schema: 81 } as const,
      ]) {
        s.answer = answer;
        s.commands.length = 0;
        await expect(run("2.0.0")).rejects.toThrow("did not say which version it runs");
        expect(s.commands).toEqual([state]);
      }
    },
  );

  it.each(["darwin", "linux"] as const)(
    "#4124: %s: one held closed is left alone while its program is updated or goes back",
    async (platform) => {
      const s = stand(platform);
      const p = packaged(["1.0.0", "2.0.0"]);
      const run = (version: string, argv: string[] = []) =>
        runService(
          s.options(["install", ...argv], {
            node: join(p.lib(version), "node"),
            entry: join(p.lib(version), "engine.mjs"),
            version,
          }),
        );
      p.point("2.0.0");
      await run("2.0.0", ["--home", s.home]);
      s.state = "running";
      s.answer = HELD;
      const unit = readFileSync(s.file, "utf8");
      const lock = join(p.lib("2.0.0"), "..", "..", UPDATE_LOCK);
      writeFileSync(lock, `${process.pid}\n`);
      const state = platform === "darwin" ? MAC_STATE : LINUX_STATE;
      const line =
        "The engine's program is being updated or going back, which starts the engine itself; nothing is changed. To see how it went: clawtrate-engine status";
      // From the version in use, and from one that isn't, whose own folder the service would name.
      for (const version of ["2.0.0", "1.0.0"]) {
        s.commands.length = 0;
        const refused = await run(version).catch((error: unknown) => error as Error);
        expect(refusalOf(refused as Error)).toBe("busy");
        expect((refused as Error).message).toContain(line);
        expect(s.commands.every((command) => command.join() === state.join())).toBe(true);
        expect(readFileSync(s.file, "utf8")).toBe(unit);
      }
      // A lock whose run is gone holds nothing up.
      writeFileSync(lock, "1\n");
      s.commands.length = 0;
      await run("2.0.0");
      expect(s.commands.length).toBeGreaterThan(2);
    },
  );

  it.each(["darwin", "linux"] as const)(
    "#6007: %s: one that doesn't run is left to the update that goes on, and started once that update is over or was cut off",
    async (platform) => {
      const s = stand(platform);
      const p = packaged(["2.0.0"]);
      const run = (argv: string[] = []) =>
        runService(
          s.options(["install", ...argv], {
            node: join(p.lib("2.0.0"), "node"),
            entry: join(p.lib("2.0.0"), "engine.mjs"),
          }),
        );
      await run(["--home", s.home]);
      const lock = join(p.root, UPDATE_LOCK);
      const state = platform === "darwin" ? MAC_STATE : LINUX_STATE;
      // Between the engine's end and its next start, the system may have it loaded or not.
      for (const now of ["stopped", "unloaded"] as const) {
        s.state = now;
        writeFileSync(lock, `${process.pid}\n`);
        s.commands.length = 0;
        const refused = await run().catch((error: unknown) => error as Error);
        expect(refusalOf(refused as Error)).toBe("busy");
        expect((refused as Error).message).toContain("which starts the engine itself");
        expect(s.commands).toEqual([state]);
        // Cut off: its process is gone, or its lock is older than any update leaves it.
        for (const cut of ["gone", "old"] as const) {
          if (cut === "gone") writeFileSync(lock, "1\n");
          else {
            writeFileSync(lock, `${process.pid}\n`);
            const then = new Date(Date.now() - LOCK_STALE_MS - 60_000);
            utimesSync(lock, then, then);
          }
          s.commands.length = 0;
          await run();
          expect(s.commands.length).toBeGreaterThan(2);
        }
        rmSync(lock);
        s.commands.length = 0;
        await run();
        expect(s.commands.length).toBeGreaterThan(2);
      }
    },
  );
});

describe("a service whose engine stays closed to apps", () => {
  const OPEN = { ok: true, port: 4790, engineId: "e-1", version: "2.0.0" } as const;
  const SETTLING = { ok: false, reason: "settling", version: "2.0.0", schema: 81 } as const;
  const installed = async (platform: "darwin" | "linux") => {
    const s = stand(platform);
    s.lingering = true;
    await runService(s.options(["install", "--home", s.home]));
    s.state = "running";
    const state = platform === "darwin" ? MAC_STATE : LINUX_STATE;
    const stops =
      platform === "darwin"
        ? ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`]
        : LINUX_START.at(-1)!;
    /**
     * Installs again: the engine gives `before` until its service is stopped, then each of `after`
     * in turn, the last one from then on; undefined for no answer. A function gives each, watched
     * for as long as a person's install is. What was printed, how often the service was stopped,
     * and what it failed with.
     */
    const again = async (
      before: ControlAnswer | Error,
      after: readonly (ControlAnswer | undefined)[] | (() => ControlAnswer) = [],
      { json = false, ...change }: Partial<ServiceOptions> & { json?: boolean } = {},
    ) => {
      s.commands.length = 0;
      const printed = s.printed().length;
      const stopped = () => s.commands.filter((each) => each.join(" ") === stops.join(" ")).length;
      const left = typeof after === "function" ? [] : [...after];
      const next = () =>
        typeof after === "function" ? after() : left.length > 1 ? left.shift() : left[0];
      const options = s.options(["install", ...(json ? ["--json"] : [])], {
        ask: async () => {
          const said = stopped() === 0 ? before : next();
          return said === undefined || said instanceof Error
            ? Promise.reject(said ?? new NoEngineError("no socket"))
            : Promise.resolve(said);
        },
        ...change,
      });
      if (typeof after === "function" && change.watchMs === undefined) delete options.watchMs;
      const failed = await runService(options).then(
        () => undefined,
        (error: unknown) => error,
      );
      return { said: s.printed().slice(printed), stopped: stopped(), failed };
    };
    return { s, again, state };
  };

  it("#5664: linux: install gives the failed start's own reason, though the next one writes to the log meanwhile", async () => {
    const { s, again } = await installed("linux");
    s.lingering = false;
    const log = join(s.home, SERVICE_LOG);
    writeFileSync(log, "An earlier start's reason.\n");
    const { starter } = s.options([]);
    const { said, stopped } = await again(
      HELD,
      () => {
        Object.assign(s, { state: "stopped", ended: 1 });
        writeFileSync(log, "An earlier start's reason.\nThe disk is full.\n");
        throw new NoEngineError("no socket");
      },
      {
        // The watch ends at the first run that failed, long before this.
        watchMs: 60_000,
        starter: (command, deadline) => {
          // The system's next start comes up while lingering is tried.
          if (command.includes("enable-linger")) {
            appendFileSync(log, "To let a device in, run: clawtrate-engine pair\n");
          }
          return starter(command, deadline);
        },
      },
    );
    expect(stopped).toBe(1);
    expect(said).toContain("\nIt tried again and failed to start: The disk is full.\n");
  });

  for (const platform of ["darwin", "linux"] as const) {
    it(`#5664: ${platform}: install starts it again once and says that it opened`, async () => {
      const { s, again, state } = await installed(platform);
      const unit = lstatSync(s.file);
      const { said, stopped, failed } = await again(HELD, [OPEN]);
      expect(failed).toBeUndefined();
      expect(stopped).toBe(1);
      expect(s.commands).toEqual(
        platform === "darwin"
          ? [
              state,
              ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
              state,
              ["launchctl", "bootstrap", "gui/501", s.file],
              state,
            ]
          : [state, ...LINUX_START, state, LINGER],
      );
      expect(said.split("\n").slice(0, 3)).toEqual([
        `The engine was staying closed to apps, so its service in ${s.file} is started again.`,
        "It is open to apps now.",
        `To let a device in, run: clawtrate-engine pair --home '${s.home}'`,
      ]);
      expect(lstatSync(s.file).ino).toBe(unit.ino);
      // Open now, so another install starts nothing again.
      expect((await again(OPEN)).stopped).toBe(0);
    });

    it(`#5664: ${platform}: install starts it again once and says why it is still closed`, async () => {
      const { again } = await installed(platform);
      const { said, stopped } = await again(HELD, [NO_COPY]);
      expect(stopped).toBe(1);
      expect(said).toContain(
        `\nIt tried again. ${NO_COPY_LINE} To try again once the cause is fixed`,
      );
      expect(said).not.toMatch(/open to apps now|is starting|pair/);
      const json = await again(HELD, [NO_COPY], { json: true });
      expect(json.stopped).toBe(1);
      expect(JSON.parse(json.said)).toMatchObject({
        installed: true,
        running: true,
        held: { why: "no-copy" },
      });
      const opened = await again(HELD, [OPEN], { json: true });
      expect(Object.keys(JSON.parse(opened.said) as object)).not.toContain("held");
    });

    it(`#5664: ${platform}: install says why it is still closed when the copy to put back is gone, and never how to go back`, async () => {
      const { again } = await installed(platform);
      // The record as the migration left it: the version before can't read it.
      const gone = { ...HELD, schema: HELD.reads, copyGone: true } as const;
      const { said, stopped, failed } = await again(gone, [gone]);
      expect(failed).toBeUndefined();
      expect(stopped).toBe(1);
      expect(said).toContain(
        "\nIt tried again. The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed. It could not put its record back as it was before the update, because the copy it made first is gone or can't be used.",
      );
      expect(said).toContain("If it still can't start, install a newer version once there is one.");
      expect(said).not.toMatch(/update --back|go back|open to apps now|is starting|pair/);
      const json = await again(gone, [gone], { json: true });
      expect(json.stopped).toBe(1);
      expect(JSON.parse(json.said)).toMatchObject({ installed: true, running: true });
      expect((JSON.parse(json.said) as { held: object }).held).toEqual({
        why: "failing",
        copyGone: true,
      });
      // With the copy there, nothing says it is gone.
      const kept = await again(HELD, [HELD], { json: true });
      expect((JSON.parse(kept.said) as { held: object }).held).toEqual({ why: "failing" });
    });

    it(`#5664: ${platform}: install waits for a start that changes the record, and never stops it`, async () => {
      const { again } = await installed(platform);
      const opened = await again(HELD, [undefined, SETTLING, OPEN], { watchMs: 5_000 });
      expect(opened).toMatchObject({ stopped: 1, failed: undefined });
      expect(opened.said).toContain("It is open to apps now.");
      // Still under way at the end of the wait, busy or with no answer: neither open nor closed.
      const busy = { ok: false, reason: "busy" } as const;
      for (const after of [SETTLING, busy, undefined]) {
        const { said, stopped } = await again(HELD, [after]);
        expect(stopped).toBe(1);
        expect(said).toContain("The engine is starting in ");
        expect(said).toContain("To see whether it opened, run: clawtrate-engine status --home ");
        expect(said).not.toMatch(/open to apps now|staying closed and/);
      }
    });

    it(`#5664: ${platform}: install waits past the time a changed record stays closed`, async () => {
      const { again } = await installed(platform);
      // Each answer moves the clock on: the engine opens only after `CLOSED_MS` and its own start.
      const real = Date.now.bind(Date);
      let on = 0;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + on);
      onTestFinished(() => clock.mockRestore());
      const { said, stopped } = await again(HELD, () =>
        (on += 2_000) > CLOSED_MS + 1_000 ? OPEN : SETTLING,
      );
      expect(stopped).toBe(1);
      expect(said).toContain("It is open to apps now.");
    });

    it(`#5664: ${platform}: install says that the start it tried failed, why, and never that it is starting`, async () => {
      const { s, again } = await installed(platform);
      const log = join(s.home, SERVICE_LOG);
      const earlier = "An earlier start's reason.\n";
      const first = `The engine was staying closed to apps, so its service in ${s.file} is started again.`;
      const next = [
        `Fix the cause first; its log is ${log}. The system starts it again by itself a few times.`,
        `Once it is fixed, see whether it opened: clawtrate-engine status --home '${s.home}'`,
      ];
      for (const [ended, state, wrote, why] of [
        [1, "stopped", "The disk is full.\n", ": The disk is full."],
        // launchd can say running between two runs, with the last one's exit.
        [1, "running", "One line.\nThe disk is full.\n", ": The disk is full."],
        // A crash of Node's own, nothing said, and a run killed before it said why.
        [1, "stopped", "Error: x\n    at y\n\nNode.js v26.15.1\n", "."],
        [1, "stopped", "", "."],
        [undefined, "stopped", "To let a device in, run: clawtrate-engine pair\n", "."],
        // A taken port that the log doesn't name.
        [3, "stopped", "", "."],
      ] as const) {
        writeFileSync(log, earlier);
        Object.assign(s, { state: "running", ended: undefined });
        const { said, stopped, failed } = await again(
          HELD,
          () => {
            // Asked after the restart: the run it started has ended by now.
            Object.assign(s, { state, ended });
            writeFileSync(log, `${earlier}${wrote}`);
            throw new NoEngineError("no socket");
          },
          { watchMs: 600 },
        );
        expect({ stopped, failed }).toEqual({ stopped: 1, failed: undefined });
        expect(said.split("\n").slice(0, 4)).toEqual([
          first,
          `It tried again and failed to start${why}`,
          ...next,
        ]);
        expect(said).not.toMatch(/is starting|open to apps now|service install/);
      }
      // The log emptied as the service started: all of it is the new run's.
      writeFileSync(log, earlier.repeat(9));
      Object.assign(s, { state: "running", ended: undefined });
      const emptied = await again(
        HELD,
        () => {
          Object.assign(s, { state: "stopped", ended: 1 });
          writeFileSync(log, "The disk is full.\n");
          throw new NoEngineError("no socket");
        },
        { watchMs: 600 },
      );
      expect(emptied.said).toContain("failed to start: The disk is full.\n");
    });

    it(`#5664: ${platform}: install names the port when the start it tried finds it taken`, async () => {
      const { s, again } = await installed(platform);
      const taken = new PortTakenError(4795).message;
      writeFileSync(join(s.home, SERVICE_LOG), `${taken}\n`);
      s.ended = 3;
      const { said, stopped } = await again(HELD, [undefined]);
      expect(stopped).toBe(1);
      expect(said).toBe(`The service in ${s.file} can't start. ${taken}\n`);
    });

    it(`#5664: ${platform}: install says an engine is held in --json only after it tried again`, async () => {
      const { s, again } = await installed(platform);
      // Another version, started again on this one, and a service that had stopped.
      const older = await again({ ...OPEN, version: "1.0.0" }, [NO_COPY], {
        json: true,
        watchMs: 600,
      });
      s.state = "stopped";
      const stopped = await again(new NoEngineError("no socket"), [NO_COPY], {
        json: true,
        watchMs: 600,
      });
      for (const { said, stopped: times } of [older, stopped]) {
        expect(times).toBe(1);
        expect(JSON.parse(said)).not.toHaveProperty("held");
      }
    });

    it.each([
      ["is held by an engine started another way", { ...HELD, service: false }],
      ["doesn't say who holds it", { ...HELD, service: "true" }],
      ["is changing its record", SETTLING],
      ["is busy", { ok: false, reason: "busy" } as const],
      ["gives no answer in time", new NoAnswerError()],
      ["isn't there", new NoEngineError("no socket")],
      ["can't be read", new UnreadableAnswerError()],
    ])(
      `#5664: ${platform}: install starts nothing again when the engine %s`,
      async (_what, before) => {
        const { s, again, state } = await installed(platform);
        const { said, stopped, failed } = await again(before);
        expect({ stopped, failed }).toEqual({ stopped: 0, failed: undefined });
        expect(s.commands).toEqual([state, ...(platform === "linux" ? [LINGER] : [])]);
        expect(said).toBe(
          `The engine is already installed as a service, in ${s.file}, and the system says it is running.\n`,
        );
      },
    );
  }
});

describe("a service whose port is taken", () => {
  /** The port the stand's engine says is taken, in its log; never one an engine here listens on. */
  const TAKEN = 4795;
  const logTaken = (s: Stand) => {
    mkdirSync(s.home, { recursive: true });
    const line = new PortTakenError(TAKEN).message;
    writeFileSync(join(s.home, SERVICE_LOG), `The engine is running in ${s.home}.\n${line}\n`);
  };
  const json = (s: Stand) => JSON.parse(s.printed().trim().split("\n").at(-1)!) as object;
  const refused = (s: Stand) => ({
    installed: true,
    running: false,
    unit: s.file,
    refused: "port-in-use",
    port: TAKEN,
  });

  it("says the port when a fresh install's runs end with exit 3", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      logTaken(s);
      s.state = "stopped";
      s.ended = 3;
      await runService(s.options(["install", "--home", s.home, "--json"]));
      expect(json(s)).toEqual(refused(s));

      const plain = stand(platform);
      logTaken(plain);
      plain.state = "stopped";
      plain.ended = 3;
      await runService(plain.options(["install", "--home", plain.home]));
      expect(plain.printed()).toBe(
        `The service in ${plain.file} can't start. Port ${TAKEN} is in use by another program; the engine keeps its port for its devices.\n`,
      );
    }
  });

  it("answers as today for any other exit, and for exit 3 with no port in the log", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      for (const [ended, logged] of [
        [1, true],
        [0, true],
        [3, false],
      ] as const) {
        const s = stand(platform);
        if (logged) logTaken(s);
        s.state = "stopped";
        s.ended = ended;
        await runService(s.options(["install", "--home", s.home, "--json"]));
        expect(json(s)).toMatchObject({ installed: true, running: false, unit: s.file });
        expect(json(s)).not.toHaveProperty("refused");
      }
    }
  });

  it("starts the same unit afresh when it is loaded but its runs end with exit 3, and says the port", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      mkdirSync(s.unitFolder, { recursive: true });
      writeFileSync(s.file, platform === "darwin" ? plist(s.home) : unit(s.home));
      logTaken(s);
      // Between two runs launchd says running, with the last one's exit.
      s.state = "running";
      s.ended = 3;
      await runService(s.options(["install", "--home", s.home, "--json"]));
      expect(json(s)).toEqual(refused(s));
      const state = platform === "darwin" ? MAC_STATE : LINUX_STATE;
      const restart =
        platform === "darwin"
          ? [
              ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
              MAC_STATE,
              ["launchctl", "bootstrap", "gui/501", s.file],
            ]
          : LINUX_START;
      expect(s.commands).toEqual([state, ...restart, state]);

      // Exit 1 on the same unit: as today, already installed and running.
      const other = stand(platform);
      mkdirSync(other.unitFolder, { recursive: true });
      writeFileSync(other.file, platform === "darwin" ? plist(other.home) : unit(other.home));
      logTaken(other);
      other.state = "running";
      other.ended = 1;
      other.lingering = true;
      await runService(other.options(["install", "--home", other.home, "--json"]));
      expect(json(other)).toMatchObject({ installed: true, running: true, unit: other.file });
      expect(json(other)).not.toHaveProperty("refused");
      expect(other.commands).toEqual([state, ...(platform === "linux" ? [LINGER] : [])]);
    }
  });

  it("looks again within its wait until a run ends, and stops once the engine answers", async () => {
    const s = stand("darwin");
    logTaken(s);
    s.state = "running";
    // Install asks once before it writes; the watch's first look finds the run going, and it ends
    // before the next.
    let asked = 0;
    const ask = () => {
      asked += 1;
      if (asked === 2) s.ended = 3;
      return Promise.reject(new NoEngineError("no socket"));
    };
    await runService(s.options(["install", "--home", s.home, "--json"], { watchMs: 2_000, ask }));
    expect(json(s)).toEqual(refused(s));
    expect(s.commands.filter((command) => command[1] === "print")).toHaveLength(2);

    const up = stand("darwin");
    logTaken(up);
    up.state = "running";
    // None answers before the install; its engine does once started.
    let looks = 0;
    const answers = () =>
      (looks += 1) === 1
        ? Promise.reject(new NoEngineError("no socket"))
        : Promise.resolve<ControlAnswer>({ ok: true, engineId: "e-1" });
    const started = Date.now();
    await runService(
      up.options(["install", "--home", up.home, "--json"], { watchMs: 60_000, ask: answers }),
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(json(up)).toEqual({ installed: true, running: true, unit: up.file });
  });

  it("reads only a run that exited: launchd's code, and systemd's when not killed by a signal", async () => {
    const mac = stand("darwin");
    logTaken(mac);
    mac.print = "\tstate = not running\n\tlast exit code = (never exited)\n\tlast exit code = 3x\n";
    await runService(mac.options(["install", "--home", mac.home, "--json"]));
    expect(json(mac)).not.toHaveProperty("refused");
    // The code with its name after it, as some macOS versions print it.
    const named = stand("darwin");
    logTaken(named);
    named.print = "\tstate = not running\n\tlast exit code = 3: No such process\n";
    await runService(named.options(["install", "--home", named.home, "--json"]));
    expect(json(named)).toEqual(refused(named));

    const linux = stand("linux");
    logTaken(linux);
    // Killed by signal 3 (SIGQUIT): systemd gives the signal as the status, with code 2.
    linux.show =
      "LoadState=loaded\nActiveState=activating\nUnitFileState=enabled\nExecMainCode=2\nExecMainStatus=3\n";
    await runService(linux.options(["install", "--home", linux.home, "--json"]));
    expect(json(linux)).not.toHaveProperty("refused");
    const exited = stand("linux");
    logTaken(exited);
    exited.show = linux.show.replace("ExecMainCode=2", "ExecMainCode=1");
    await runService(exited.options(["install", "--home", exited.home, "--json"]));
    expect(json(exited)).toEqual(refused(exited));
  });
});

describe("lingering at install", () => {
  it("is tried for the person's own user, asking nothing, then looked at again", async () => {
    const cases = [
      ["on", LINGER_ON, LINGER_TRIED, { lingering: "on" }],
      [
        "refused",
        LINGER_OFF,
        LINGER_TRIED,
        { lingering: "off", lingerCommand: "sudo loginctl enable-linger person" },
      ],
      [
        "slow",
        LINGER_OFF,
        LINGER_TRIED,
        { lingering: "off", lingerCommand: "sudo loginctl enable-linger person" },
      ],
      [
        "missing",
        "The system did not say whether lingering is on for person; to check: loginctl show-user person --property=Linger",
        LINGER_TRIED,
        { lingering: "unknown" },
      ],
    ] as const;
    for (const [enable, line, commands, json] of cases) {
      for (const asJson of [false, true]) {
        const s = stand("linux");
        s.enable = enable;
        await runService(s.options(["install", "--home", s.home, ...(asJson ? ["--json"] : [])]));
        // The watch's look, the lingering try, then with --json the state asked again.
        expect(s.commands).toEqual([
          ...LINUX_START,
          LINUX_STATE,
          ...commands,
          ...(asJson ? [LINUX_STATE] : []),
        ]);
        expect(s.enableDeadlines).toEqual([LINGER_COMMAND_MS]);
        if (asJson) expect(JSON.parse(s.printed())).toMatchObject(json);
        else expect(s.printed().split("\n").at(-2)).toBe(line);
      }
    }
  });

  it("is not tried when it is already on, and never by status", async () => {
    const s = stand("linux");
    s.lingering = true;
    await runService(s.options(["install", "--home", s.home]));
    expect(s.commands).toEqual([...LINUX_START, LINUX_STATE, LINGER]);
    s.lingering = false;
    s.commands.length = 0;
    await runService(s.options(["status"]));
    expect(s.commands.filter((command) => command.includes("enable-linger"))).toEqual([]);
    expect(s.enableDeadlines).toEqual([]);
  });
});

describe("lingering on a re-run", () => {
  it("is said when still off after its try, and not when it was turned on", async () => {
    for (const enable of ["refused", "on"] as const) {
      const s = stand("linux");
      await runService(s.options(["install", "--home", s.home]));
      s.state = "running";
      s.enable = enable;
      const from = s.printed().length;
      await runService(s.options(["install"]));
      const running = `The engine is already installed as a service, in ${s.file}, and the system says it is running.`;
      expect(s.printed().slice(from)).toBe(
        enable === "on" ? `${running}\n` : `${running}\n${LINGER_OFF}\n`,
      );
    }
  });
});

describe("root", () => {
  it("is refused by install before anything is written or run", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      const before = treeHash(s.root);
      for (const argv of [["install"], ["install", "--json"]]) {
        const refused = runService(s.options([...argv, "--home", s.home], { euid: 0 }));
        await expect(refused).rejects.toThrow(
          new Refusal("Clawtrate doesn't run bots as root.", "root"),
        );
      }
      expect(treeHash(s.root)).toBe(before);
      expect(s.commands).toEqual([]);
      expect(s.printed()).toBe("");
    }
  });
});

describe("a Mac with nobody at the screen", () => {
  it("is its own refusal, with one sentence, and the unit stays for the next login", async () => {
    for (const [code, said] of [
      [125, "Bootstrap failed: 125: Domain does not support specified action\n"],
      [112, "Bootstrap failed: 112: Could not find specified domain\n"],
    ] as const) {
      const s = stand("darwin");
      s.bootstrap = { code, stdout: "", stderr: said };
      await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
        new Refusal(NO_SESSION_LINE, "no-session"),
      );
      expect(readFileSync(s.file, "utf8")).toBe(plist(s.home));
    }
    expect(NO_SESSION_LINE).toBe(
      "Nobody is logged in at this Mac's screen, so the service has no session to start in; it starts when you next log in there.",
    );
    // Any other failure is said as before.
    const s = stand("darwin");
    s.bootstrap = { code: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error\n" };
    await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
      `The service is in ${s.file}, but launchctl bootstrap gui/501 ${s.file} failed: Bootstrap failed: 5: Input/output error.`,
    );
  });
});

describe("service uninstall", () => {
  it("stops the service and removes only its unit, leaving the home as it is", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      await runService(s.options(["install", "--home", s.home]));
      writeFileSync(join(s.unitFolder, "someone-else.service"), "kept\n");
      writeFileSync(join(s.home, "record.sqlite"), "the record");
      const home = treeHash(s.home);
      s.commands.length = 0;
      await runService(s.options(["uninstall"]));
      expect(existsSync(s.file)).toBe(false);
      expect(readdirSync(s.unitFolder)).toEqual(["someone-else.service"]);
      expect(treeHash(s.home)).toBe(home);
      expect(s.commands).toEqual(
        platform === "darwin"
          ? [["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`], MAC_STATE]
          : [
              ["systemctl", "--user", "disable", "--now", SYSTEMD_UNIT],
              ["systemctl", "--user", "daemon-reload"],
            ],
      );
      expect(s.printed().split("\n").slice(-3)).toEqual([
        `The service is stopped and ${s.file} is removed.`,
        `The engine's home ${s.home} is left as it is, with its record and its bots.`,
        "",
      ]);
    }
  });

  it("removes the launch agent only once launchd says it is gone, up to its limit", async () => {
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home]));
    s.commands.length = 0;
    s.state = "running";
    s.stopping = 1;
    await runService(s.options(["uninstall"], { stopWaitMs: 5_000 }));
    expect(s.commands).toEqual([
      ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
      MAC_STATE,
      MAC_STATE,
    ]);
    expect(existsSync(s.file)).toBe(false);

    // Still there at the limit: the unit stays, as after any stop that did not happen.
    const slow = stand("darwin");
    await runService(slow.options(["install", "--home", slow.home]));
    slow.state = "running";
    slow.stopping = Number.POSITIVE_INFINITY;
    await expect(runService(slow.options(["uninstall"], { stopWaitMs: 0 }))).rejects.toThrow(
      `The service could not be stopped, so ${slow.file} is left as it is: it was still stopping 0 seconds after launchctl bootout gui/501/${SERVICE_LABEL}.`,
    );
    expect(existsSync(slow.file)).toBe(true);
  });

  it("says so when nothing is installed", async () => {
    const s = stand("darwin");
    await runService(s.options(["uninstall"]));
    expect(s.printed()).toBe("The engine is not installed as a service.\n");
    expect(s.commands).toEqual([]);
  });

  it("leaves a unit it did not write", async () => {
    const s = stand("darwin");
    mkdirSync(s.unitFolder, { recursive: true });
    writeFileSync(s.file, "<plist/>\n");
    await expect(runService(s.options(["uninstall"]))).rejects.toThrow(
      `${s.file} was not written by clawtrate-engine; it is left as it is.`,
    );
    expect(readFileSync(s.file, "utf8")).toBe("<plist/>\n");
    expect(s.commands).toEqual([]);
  });

  it("removes the unit after a failed stop only when the system says the service is not loaded or inactive", async () => {
    const cases = [
      ["darwin", "unloaded", true],
      ["darwin", "stopped", false],
      ["darwin", "unknown", false],
      ["linux", "unloaded", true],
      ["linux", "stopped", false],
      ["linux", "unknown", false],
    ] as const;
    for (const [platform, state, removed] of cases) {
      const s = stand(platform);
      await runService(s.options(["install", "--home", s.home]));
      s.state = state;
      s.stopFails = true;
      const uninstalling = runService(s.options(["uninstall"]));
      if (removed) await uninstalling;
      else {
        await expect(uninstalling).rejects.toThrow(
          `The service could not be stopped, so ${s.file} is left as it is: ${platform === "darwin" ? `launchctl bootout gui/501/${SERVICE_LABEL}` : `systemctl --user disable --now ${SYSTEMD_UNIT}`} failed: it failed.`,
        );
      }
      expect(existsSync(s.file)).toBe(!removed);
    }
    // A unit the user manager no longer knows is gone too.
    const s = stand("linux");
    await runService(s.options(["install", "--home", s.home]));
    s.stopFails = true;
    s.show = "LoadState=not-found\nActiveState=inactive\nUnitFileState=\n";
    await runService(s.options(["uninstall"]));
    expect(existsSync(s.file)).toBe(false);
  });
});

describe("service status", () => {
  const status = { ok: true as const, port: 4790, engineId: "e-1", sharing: true, devices: 2 };

  const states = ["running", "stopped", "unloaded", "unknown"] as const;
  for (const platform of ["darwin", "linux"] as const) {
    for (const installed of [false, true]) {
      for (const state of installed ? states : (["unloaded"] as const)) {
        for (const answering of [false, true]) {
          it(`${platform}: installed ${installed}, ${state}, answering ${answering}`, async () => {
            const s = stand(platform);
            const node = join(s.root, "node");
            const entry = join(s.root, "entry.ts");
            writeFileSync(node, "");
            writeFileSync(entry, "");
            if (installed) {
              await runService(s.options(["install", "--home", s.home], { node, entry }));
            }
            s.commands.length = 0;
            s.state = state;
            s.answer = answering ? status : undefined;
            await runService(s.options(["status"], { node, entry }));
            // With no --home, the unit's own home, else the default one.
            const home = installed ? s.home : join(PERSON, ".clawtrate-engine");
            const program = shown([node, entry, "serve", "--home", home]);
            const repair = `clawtrate-engine service install --home '${home}'`;
            const unitLine = !installed
              ? "The engine is not installed as a service."
              : {
                  running: `The service runs ${program}; the system says it is running.`,
                  stopped: `The service runs ${program}; the system has it loaded but says it is not running. To start it again: ${repair}`,
                  unloaded: `The service is installed to run ${program}, but the system has not loaded it. To load it: ${repair}`,
                  unknown: `The service is installed to run ${program}; the system did not say whether it is loaded or running.`,
                }[state] + (platform === "linux" ? ` ${LINGER_OFF}` : "");
            const engineLine = answering
              ? "The engine e-1 listens on 127.0.0.1:4790. Sharing is on, with 2 devices."
              : `No engine answers in ${home}.`;
            expect(s.printed().split("\n").slice(-3)).toEqual([unitLine, engineLine, ""]);
            // Only looked at: nothing is started, stopped or changed.
            const looked = platform === "darwin" ? [MAC_STATE] : [LINUX_STATE, LINGER];
            expect(s.commands).toEqual(installed ? looked : []);
          });
        }
      }
    }
  }

  it("says when the program the unit names is no longer there", async () => {
    const s = stand("linux");
    s.lingering = true;
    const entry = join(s.root, "entry.ts");
    writeFileSync(entry, "");
    await runService(s.options(["install", "--home", s.home], { entry }));
    await runService(s.options(["status", "--home", s.home], { entry }));
    expect(s.printed().split("\n").at(-3)).toBe(
      `The service is installed to run ${shown([NODE, entry, "serve", "--home", s.home])}, but ${NODE} is no longer there; install again to repair it: clawtrate-engine service install --home '${s.home}' ${LINGER_ON}`,
    );
  });
});

describe("--json", () => {
  /** The one JSON object printed since `from`, checked to be the only thing printed. */
  const saidSince = (s: Stand, from: number): unknown => {
    const text = s.printed().slice(from);
    expect(text.split("\n")).toHaveLength(2);
    return JSON.parse(text);
  };

  it("install, status and uninstall each give one object", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const s = stand(platform);
      const node = join(s.root, "node");
      const entry = join(s.root, "entry.ts");
      writeFileSync(node, "");
      writeFileSync(entry, "");
      const linger =
        platform === "linux"
          ? { lingering: "off", lingerCommand: "sudo loginctl enable-linger person" }
          : {};
      const json = async (argv: string[]) => {
        const from = s.printed().length;
        await runService(s.options([...argv, "--json"], { node, entry }));
        return saidSince(s, from);
      };
      expect(await json(["status"])).toEqual({
        installed: false,
        running: false,
        unit: s.file,
        ...linger,
      });
      s.state = "running";
      expect(await json(["install", "--home", s.home])).toEqual({
        installed: true,
        running: true,
        unit: s.file,
        ...linger,
      });
      expect(readFileSync(s.file, "utf8")).toContain(`${entry}`);
      // Again, with the same unit running: nothing is changed, and it says the same.
      s.lingering = true;
      const on = platform === "linux" ? { lingering: "on" } : {};
      expect(await json(["install"])).toEqual({
        installed: true,
        running: true,
        unit: s.file,
        ...on,
      });
      s.state = "stopped";
      expect(await json(["status"])).toEqual({
        installed: true,
        running: false,
        unit: s.file,
        ...on,
      });
      expect(await json(["uninstall"])).toEqual({ installed: false, unit: s.file, removed: true });
      expect(await json(["uninstall"])).toEqual({ installed: false, unit: s.file, removed: false });
    }
  });

  it("refuses with a fixed word", async () => {
    const reasonOf = (s: Stand, argv: string[], change?: Partial<ServiceOptions>) =>
      runService(s.options([...argv, "--json"], change)).then(
        () => "none",
        (error: unknown) => refusalOf(error),
      );
    const s = stand("linux");
    expect(await reasonOf(s, ["start"])).toBe("usage");
    expect(await reasonOf(s, ["status", "--what"])).toBe("usage");
    expect(await reasonOf(s, ["install"], { platform: "win32" })).toBe("platform");
    expect(await reasonOf(s, ["install"], { path: "bin:/usr/bin" })).toBe("unit-value");
    expect(await reasonOf(s, ["install"], { node: "/made/up/no*de" })).toBe("unit-value");
    s.answer = { ok: true, port: 4790, engineId: "e-1", sharing: false, devices: 0 };
    expect(await reasonOf(s, ["install", "--home", s.home])).toBe("engine-running");
    mkdirSync(s.file, { recursive: true });
    expect(await reasonOf(s, ["install", "--home", s.home])).toBe("unit-not-ours");
    expect(await reasonOf(s, ["uninstall"])).toBe("unit-not-ours");
    expect(s.printed()).toBe("");
  });
});

describe("a service program's run", () => {
  const node = (script: string) => [process.execPath, "-e", script];

  it("gives the code and both outputs of a program that finishes", async () => {
    expect(
      await runBounded(
        node("process.stdout.write('out'); process.stderr.write('err'); process.exit(4)"),
      ),
    ).toEqual({ code: 4, stdout: "out", stderr: "err" });
  });

  it("ends a program that runs past its deadline", async () => {
    const started = Date.now();
    const run = await runBounded(node("setTimeout(() => {}, 60000)"), { deadline: 300 });
    expect(run).toEqual({
      code: null,
      stdout: "",
      stderr: `${process.execPath} did not finish within 1 seconds`,
    });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("ends a program that prints past its limit", async () => {
    const run = await runBounded(
      node("process.stdout.write('x'.repeat(1000000)); setTimeout(() => {}, 60000)"),
      { limit: 1000 },
    );
    expect(run).toEqual({
      code: null,
      stdout: "",
      stderr: `${process.execPath} printed more than 1000 bytes`,
    });
  });

  it("says a program that is not there could not be started", async () => {
    const missing = join(tempDir("service-"), "nothing");
    expect(await runBounded([missing])).toEqual({
      code: null,
      stdout: "",
      stderr: `${missing} could not be started`,
    });
  });

  it("prints one cleaned line of what a failed program said", async () => {
    const s = stand("darwin");
    const said = "\u001b[31mBootstrap failed:\t5: Input/output error\u001b[0m\r\nTry again later\n";
    const failing = runService(
      s.options(["install", "--home", s.home], {
        starter: (command) =>
          Promise.resolve(
            command[1] === "bootstrap"
              ? { code: 5, stdout: "", stderr: said }
              : { code: 0, stdout: "", stderr: "" },
          ),
      }),
    );
    await expect(failing).rejects.toThrow(
      `The service is in ${s.file}, but launchctl bootstrap gui/501 ${s.file} failed: [31mBootstrap failed: 5: Input/output error [0m.`,
    );
  });
});

describe("the service's log", () => {
  it("is moved aside past its size when serve starts under the service, once, one copy kept", () => {
    const home = tempDir("service-log-");
    const log = join(home, SERVICE_LOG);
    writeFileSync(log, "x".repeat(101));
    const fd = openSync(log, "a");
    try {
      rotateServiceLog(home, true, fd, 100);
      expect(readFileSync(`${log}.1`, "utf8")).toBe("x".repeat(101));
      expect(statSync(log).size).toBe(0);
      // Written on, the log stays where the service writes; under the size it is left.
      appendFileSync(fd, "y".repeat(50));
      rotateServiceLog(home, true, fd, 100);
      expect(readFileSync(log, "utf8")).toBe("y".repeat(50));
      expect(readFileSync(`${log}.1`, "utf8")).toBe("x".repeat(101));
      appendFileSync(fd, "z".repeat(51));
      rotateServiceLog(home, true, fd, 100);
      expect(readFileSync(`${log}.1`, "utf8")).toBe(`${"y".repeat(50)}${"z".repeat(51)}`);
      appendFileSync(fd, "after");
      expect(readFileSync(log, "utf8")).toBe("after");
      expect(readdirSync(home).sort()).toEqual([SERVICE_LOG, `${SERVICE_LOG}.1`]);
    } finally {
      closeSync(fd);
    }
  });

  it("is never touched when serve was not started by the service, whatever its output", () => {
    const home = tempDir("service-log-");
    const log = join(home, SERVICE_LOG);
    writeFileSync(log, "");
    // As `serve > service.log` by hand would give, the output written on past the size.
    const fd = openSync(log, "r+");
    try {
      writeSync(fd, "x".repeat(101));
      rotateServiceLog(home, false, fd, 100);
      writeSync(fd, "next");
    } finally {
      closeSync(fd);
    }
    expect(existsSync(`${log}.1`)).toBe(false);
    // Nothing was written into it to find anything out.
    expect(readFileSync(log, "utf8")).toBe(`${"x".repeat(101)}next`);
  });

  it("is left alone when serve's output is not the log", () => {
    const home = tempDir("service-log-");
    const log = join(home, SERVICE_LOG);
    writeFileSync(log, "x".repeat(101));
    const other = openSync(join(home, "other"), "a");
    try {
      rotateServiceLog(home, true, other, 100);
    } finally {
      closeSync(other);
    }
    expect(statSync(log).size).toBe(101);
    expect(existsSync(`${log}.1`)).toBe(false);
  });
});

describe("what a launch file carries, read again", () => {
  const installed = async (path: string, env: Record<string, string>) => {
    const s = stand("darwin");
    await runService(s.options(["install", "--home", s.home], { path, env }));
    return { s, text: readFileSync(s.file, "utf8") };
  };

  it("#4124: an install run with what the launch file carries leaves it as it is", async () => {
    for (const env of [
      {},
      { HERMES_HOME: "/made/up/a & b" },
      {
        OPENCLAW_STATE_DIR: "/made/up/<claws>",
        OPENCLAW_WORKSPACE_DIR: "/made/up/&amp;",
        HERMES_HOME: "/made/up/hermes",
      },
    ]) {
      const path = "/made/up/a & b/bin:/opt/made-up/bin:/usr/bin";
      const { s, text } = await installed(path, env);
      const carried = macUnitEnv(text);
      expect(carried).toEqual({ PATH: path, ...env });
      const { PATH: again, ...rest } = carried!;
      await runService(
        s.options(["install", "--home", s.home], { path: again!, env: { ...rest, SECRET: "x" } }),
      );
      expect(readFileSync(s.file, "utf8")).toBe(text);
    }
  });

  it("#4124: a launch file whose PATH can't be read carries nothing", async () => {
    const { text } = await installed("/usr/bin", {});
    expect(macUnitEnv(text.replace("<key>PATH</key>", "<key>PATHS</key>"))).toBeUndefined();
    expect(
      macUnitEnv(text.replace("    <string>/usr/bin</string>", "    <true/>")),
    ).toBeUndefined();
    expect(macUnitEnv("")).toBeUndefined();
  });
});
