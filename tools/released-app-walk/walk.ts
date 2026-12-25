// Walks the released Mac app on a GitHub-hosted Mac as a person would who has never seen it: from
// the website's download to a bot's first answer, then to connecting a phone and adding a computer.
// It says how long each step took and what the screen said, and keeps a picture of every second.
// Claude Code is installed by the app itself; from its sign-in on, a stand-in answers
// (`stand-in.ts`). No account, no key. It refuses to run anywhere but a hosted runner.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { ANSWER, standInApi, standInProgram } from "./stand-in.ts";

if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.platform !== "darwin" ||
  userInfo().username !== "runner"
)
  throw new Error("This walk runs only on a GitHub-hosted Mac.");

const OUT = join(process.env.RUNNER_TEMP!, "walk");
const PLACE = process.env.WALK_PLACE === "applications" ? "applications" : "downloads";
const DOWNLOADS = join(homedir(), "Downloads");
const APP_ID = "dev.clawtrate.desktop";
mkdirSync(join(OUT, "seconds"), { recursive: true });
mkdirSync(DOWNLOADS, { recursive: true });

const began = performance.now();
const at = () => ((performance.now() - began) / 1000).toFixed(1).padStart(6);
const log = (line: string) => {
  const text = `[${at()}s] ${line}`;
  console.log(text);
  appendFileSync(join(OUT, "walk.log"), `${text}\n`);
};
const run = promisify(execFile);

// One picture a second, named by the second of the walk, until the walk ends.
let watching = true;
const watched = (async () => {
  while (watching) {
    const next = performance.now() + 1000;
    const second = String(Math.round((performance.now() - began) / 1000)).padStart(4, "0");
    const file = join(OUT, "seconds", `${second}.jpg`);
    await run("/usr/sbin/screencapture", ["-x", "-t", "jpg", file], { timeout: 8000 }).catch(
      () => {},
    );
    await sleep(Math.max(50, next - performance.now()));
  }
})();

const ui = async (who: string, mode: string, target = "", which = 1): Promise<string> => {
  try {
    const args = [join(import.meta.dirname, "ui.applescript"), who, mode, target, String(which)];
    return (await run("/usr/bin/osascript", args, { timeout: 45_000 })).stdout.trimEnd();
  } catch (error) {
    return `error ${String((error as { stderr?: string }).stderr ?? error).slice(0, 200)}`;
  }
};
interface Line {
  role: string;
  off: boolean;
  text: string;
}
const read = async (who: string): Promise<Line[]> =>
  (await ui(who, "read")).split("\n").flatMap((line) => {
    const [role = "", state = "", ...text] = line.split("\t");
    return role.startsWith("AX") ? [{ role, off: state === "off", text: text.join(" ") }] : [];
  });
const SHORT: Record<string, string> = {
  AXButton: "button",
  AXLink: "link",
  AXHeading: "heading",
  AXStaticText: "text",
  AXWindow: "window",
};
const shown = (lines: Line[]) =>
  lines
    .map(({ role, off, text }) => `${SHORT[role] ?? role.slice(2)}${off ? " (off)" : ""}: ${text}`)
    .filter((line, index, all) => line !== all[index - 1])
    .join("\n      ");

interface Shown {
  owner: string;
  title: string | null;
  layer: number;
  bounds: { X: number; Y: number; Width: number; Height: number };
}
/** Every window on the screen that isn't the system's own furniture. */
const windowsShown = async () => {
  const script = join(import.meta.dirname, "../../e2e-packaged/first-run/window-server.js");
  const args = ["-l", "JavaScript", script];
  const { stdout } = await run("/usr/bin/osascript", args, { timeout: 10_000 });
  return (JSON.parse(stdout) as Shown[]).filter(({ layer }) => layer < 25);
};
/** The same by name, with the program that owns it. */
const onScreen = async () => [
  ...new Set((await windowsShown()).map((w) => `${w.owner}: ${w.title ?? ""}`)),
];

let pictures = 0;
const picture = async (name: string) => {
  pictures += 1;
  const file = `${String(pictures).padStart(2, "0")}-${name}.png`;
  await run("/usr/sbin/screencapture", ["-x", join(OUT, file)], { timeout: 10_000 }).catch(
    () => {},
  );
  const windows = await onScreen().catch(() => ["(windows not read)"]);
  log(`picture ${file}; on screen: ${windows.join(" | ")}`);
};

const problems: string[] = [];
/** The walk's end: red when a step failed, with the log and the pictures kept either way. */
const finish = async (): Promise<never> => {
  log(problems.length === 0 ? "every step went" : `steps that failed: ${problems.join("; ")}`);
  watching = false;
  await watched;
  spawnSync("/usr/bin/osascript", ["-e", `tell application id "${APP_ID}" to quit`], {
    timeout: 15_000,
  });
  process.exit(problems.length === 0 ? 0 : 1);
};
/** One step, timed. A step that fails is said and the walk goes on. */
const step = async (name: string, action: () => Promise<unknown>): Promise<boolean> => {
  const from = performance.now();
  log(`--- ${name}`);
  let ok = true;
  try {
    await action();
  } catch (error) {
    ok = false;
    problems.push(name);
    log(`FAILED ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  log(`=== ${name}: ${((performance.now() - from) / 1000).toFixed(1)} s${ok ? "" : " (failed)"}`);
  await picture(
    name
      .replaceAll(/[^a-z0-9]+/gi, "-")
      .toLowerCase()
      .slice(0, 50),
  );
  return ok;
};

const until = async <T>(what: string, seconds: number, ask: () => Promise<T | undefined>) => {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const found = await ask();
    if (found !== undefined) return found;
    if (performance.now() > end) throw new Error(`${what} didn't come within ${seconds} s`);
    await sleep(300);
  }
};

// The app itself, by its own process: a copy run from Downloads can be at a path of macOS's making.
const appProcess = (): { pid: number; path: string } | undefined => {
  const all = execFileSync("/bin/ps", ["-axww", "-o", "pid=,comm="], { encoding: "utf8" });
  for (const line of all.split("\n")) {
    const found = /^\s*(\d+)\s+(.*\/Clawtrate\.app\/Contents\/MacOS\/Clawtrate)$/.exec(line);
    if (found) return { pid: Number(found[1]), path: found[2]! };
  }
  return undefined;
};
const app = () => {
  const found = appProcess();
  if (found === undefined) throw new Error("Clawtrate isn't running");
  return `pid:${found.pid}`;
};
const press = async (target: string, which = 1, who = app()) => {
  const said = await ui(who, "press", target, which);
  log(`press "${target}"${which > 1 ? ` (${which})` : ""}: ${said}`);
  if (said !== "ok") throw new Error(`"${target}" couldn't be pressed: ${said}`);
};
/** Waits until the app says `words`, then gives and logs all it says. */
const says = async (words: RegExp, seconds: number, quiet = false) => {
  let last: Line[] = [];
  try {
    await until(String(words), seconds, async () => {
      last = await read(app());
      return last.some(({ text }) => words.test(text)) ? true : undefined;
    });
  } finally {
    if (!quiet) log(`the app says:\n      ${shown(last)}`);
  }
  return last;
};
const focusApp = () => ui(app(), "focus");

// ---------------------------------------------------------------- the download

const zipped = () => readdirSync(DOWNLOADS).filter((name) => /^Clawtrate/.test(name));
const downloaded = join(DOWNLOADS, "Clawtrate.app");

await step("the website opens in Safari", async () => {
  execFileSync("/usr/bin/open", ["-a", "Safari", "https://clawtrate.dev/"]);
  await until("the page", 60, async () =>
    (await read("name:Safari")).some(({ text }) => /Download for Mac/.test(text))
      ? true
      : undefined,
  );
  log(`Safari says:\n      ${shown((await read("name:Safari")).slice(0, 40))}`);
});
await step("the download page", async () => {
  await press("Download for Mac", 1, "name:Safari").catch(() =>
    execFileSync("/usr/bin/open", ["-a", "Safari", "https://clawtrate.dev/download/mac/"]),
  );
  await until("both kinds of Mac", 40, async () =>
    (await read("name:Safari")).some(({ text }) => /^Apple silicon$/.test(text)) ? true : undefined,
  );
  log(`Safari says:\n      ${shown((await read("name:Safari")).slice(0, 60))}`);
});
const safari = await step("the download, by Safari", async () => {
  await press("Apple silicon*", 1, "name:Safari");
  let asked = false;
  let last = "";
  await until("the app in Downloads", 240, async () => {
    const now = zipped()
      .map((name) => {
        const { size } = statSync(join(DOWNLOADS, name), { throwIfNoEntry: false }) ?? { size: 0 };
        return `${name} ${Math.round(size / 1e6)} MB`;
      })
      .join(", ");
    if (now !== last) log(`Downloads: ${(last = now) || "empty"}`);
    if (!asked && now === "") {
      const lines = await read("name:Safari");
      if (lines.some(({ text }) => /allow downloads/i.test(text))) {
        asked = true;
        log(
          `Safari asks:\n      ${shown(lines.filter(({ text }) => /download|allow/i.test(text)))}`,
        );
        await picture("safari-asks");
        await press("Allow", 1, "name:Safari");
      }
    }
    return existsSync(downloaded) ? true : undefined;
  });
});
if (!safari)
  await step("the download, by curl with Safari's mark", async () => {
    const page = execFileSync("/usr/bin/curl", ["-fsSL", "https://clawtrate.dev/download/mac/"], {
      encoding: "utf8",
    });
    const url =
      /href="(https:\/\/github\.com\/sidebandstudio\/clawtrate\/releases\/download\/[^"]+-mac-arm64\.zip)"/.exec(
        page,
      )![1]!;
    const zip = join(process.env.RUNNER_TEMP!, "Clawtrate.zip");
    execFileSync("/usr/bin/curl", ["-fsSL", "-o", zip, url]);
    execFileSync("/usr/bin/ditto", ["-x", "-k", zip, DOWNLOADS]);
    const mark = `0083;${Math.floor(Date.now() / 1000).toString(16)};Safari;`;
    execFileSync("/usr/bin/xattr", ["-r", "-w", "com.apple.quarantine", mark, downloaded]);
  });
const versionOf = (path: string) =>
  spawnSync(
    "/usr/bin/defaults",
    ["read", join(path, "Contents/Info"), "CFBundleShortVersionString"],
    {
      encoding: "utf8",
    },
  ).stdout.trim();
log(`the app downloaded: ${versionOf(downloaded)}`);
await step("the Downloads folder", async () => {
  execFileSync("/usr/bin/open", [DOWNLOADS]);
  await sleep(2500);
});

// ---------------------------------------------------------------- the first start

let place = downloaded;
if (PLACE === "applications")
  await step("moved to Applications in Finder", async () => {
    const say = `tell application "Finder" to move (POSIX file "${downloaded}" as alias) to folder "Applications" of startup disk`;
    const moved = spawnSync("/usr/bin/osascript", ["-e", say], {
      encoding: "utf8",
      timeout: 60_000,
    });
    log(`Finder: ${(moved.stdout + moved.stderr).trim()}`);
    place = "/Applications/Clawtrate.app";
    if (!existsSync(place)) {
      renameSync(downloaded, place);
      log("moved by hand instead");
    }
  });
const mark = () =>
  spawnSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", place], {
    encoding: "utf8",
  }).stdout.trim();
/** The app's mark with one flag more; the rest of it stays. */
const marked = (flag: number) => {
  const [flags = "0083", ...rest] = mark().split(";");
  const next = (Number.parseInt(flags, 16) | flag).toString(16).padStart(4, "0");
  const args = ["-w", "com.apple.quarantine", [next, ...rest].join(";"), place];
  execFileSync("/usr/bin/xattr", args);
};
log(`its mark: ${mark()}`);
if (PLACE === "applications") {
  // Finder says so of an app a person dragged there; a script's move leaves it out.
  marked(0x0100);
  log(`its mark, as after a drag by hand: ${mark()}`);
}

const openApp = () =>
  spawn("/usr/bin/open", [place, "--args", "--force-renderer-accessibility"], {
    stdio: "ignore",
    env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  });
await step("opened: macOS asks first", async () => {
  openApp();
  // The app's process is there at once, and macOS holds it until its question is answered.
  const asks = async () =>
    (await windowsShown().catch(() => [])).find(({ owner }) => owner === "CoreServicesUIAgent");
  await until("macOS's question", 60, asks);
  const agent = "name:CoreServicesUIAgent";
  // Before it asks, it checks the app, in a window of the same program.
  const checks = async () => (await read(agent)).some(({ text }) => text.startsWith("Verifying"));
  await until("the end of macOS's check", 120, async () => ((await checks()) ? undefined : true));
  log("macOS has checked the app");
  await sleep(1500);
  await picture("macos-asks");
  log(`macOS says:\n      ${shown(await read(agent))}`);
  for (let tries = 1; tries <= 3; tries += 1) {
    const question = await asks();
    if (question === undefined) return;
    if (tries === 1) log(`press "Open": ${await ui(agent, "press", "Open")}`);
    else {
      // Where "Open" stands in it, on macOS 15 and 26 alike.
      const { X, Y, Width, Height } = question.bounds;
      const [x, y] = [Math.round(X + Width * 0.726), Math.round(Y + Height * 0.888)];
      const click = join(import.meta.dirname, "click.js");
      const said = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", click, `${x}`, `${y}`], {
        encoding: "utf8",
        timeout: 15_000,
      });
      log(`a click at ${x}, ${y}: ${(said.stdout + said.stderr).trim()}`);
    }
    await sleep(2500);
  }
  if ((await asks()) === undefined) return;
  // As after a yes: the mark says a person agreed. Everything else about a downloaded app stays.
  log("macOS's question couldn't be answered; opened again as after a yes");
  await ui(agent, "key", "53");
  const held = appProcess();
  if (held) process.kill(held.pid, "SIGKILL");
  await sleep(1500);
  marked(0x0040);
  openApp();
  await until("the app's process", 60, async () => appProcess());
});
log(`it runs from: ${appProcess()?.path ?? "nowhere"}`);
log(
  `that place: ${spawnSync("/sbin/mount", { encoding: "utf8" })
    .stdout.split("\n")
    .filter((line) => line.includes("AppTranslocation"))
    .join("; ")}`,
);
const started = await step("its first screen", async () => {
  await says(/^(Where your bots live|What your bots run on)$/, 60);
});
// Nothing after it can go.
if (!started) await finish();
await step("Use this Mac", async () => {
  await press("Use this Mac");
  await says(/^What your bots run on$/, 30);
});

// ---------------------------------------------------------------- Claude Code

const program = join(homedir(), ".local/bin/claude");
log(`Claude Code before: ${existsSync(program) ? "there" : "not there"}`);
await step("Set up Claude Code, until Installed", async () => {
  await says(/Not on this Mac\./, 60);
  await press("Set up");
  let last = "";
  await until("Installed", 420, async () => {
    const lines = await read(app());
    const now = shown(lines.filter(({ role }) => role !== "AXWindow"));
    if (now !== last) log(`the app says:\n      ${(last = now)}`);
    return lines.some(({ text }) => /^(Installed|Sign in on .*)$/.test(text)) ? true : undefined;
  });
});
await step("Sign in opens the browser", async () => {
  await press("Sign in");
  await sleep(12_000);
  log(`the app says:\n      ${shown(await read(app()))}`);
  log(`Safari says:\n      ${shown((await read("name:Safari")).slice(0, 40))}`);
});
await step("back to the app, and Cancel", async () => {
  await focusApp();
  await sleep(1000);
  await picture("waiting-for-the-sign-in");
  await press("Cancel");
  await says(/^Check again$/, 40);
});

// From here on nobody's account: the stand-in says it is signed in, and answers.
const address = await standInApi(log);
if (existsSync(program)) {
  const real = realpathSync(program);
  renameSync(program, `${program}-real`);
  writeFileSync(program, standInProgram(real, address), { mode: 0o755 });
  log(
    `the stand-in is in place, over ${spawnSync(real, ["--version"], { encoding: "utf8" }).stdout.trim()}`,
  );
}
await step("Check again, until Ready", async () => {
  await press("Check again");
  await says(/^Ready$/, 90);
});

// ---------------------------------------------------------------- the first bot

await step("Start", async () => {
  await press("Start");
  await says(/^(Make your first bot|New bot)$/, 30);
});
await step("Create bot", async () => {
  await press("Create bot");
  await says(/^Send a message to start$/, 60);
});
await step("the first message, until the whole answer", async () => {
  await focusApp();
  log(`the message field: ${await ui(app(), "field", "Message")}`);
  await ui(app(), "type", "Hi! What can you do for me?");
  await sleep(500);
  await ui(app(), "key", "36");
  log("sent");
  let last = "";
  await until("the answer", 180, async () => {
    const lines = await read(app());
    const now = shown(lines.slice(-25));
    if (now !== last) log(`the app says:\n      ${(last = now)}`);
    return lines.some(({ text }) => text.includes(ANSWER.slice(0, 30))) ? true : undefined;
  });
  await sleep(6000);
  log(`the app says:\n      ${shown(await read(app()))}`);
});

// ---------------------------------------------------------------- a phone

await step("Settings, Computers", async () => {
  await press("Settings");
  await says(/^Computers$/, 20, true);
  await press("Computers");
  await says(/^Your iPhone/, 20);
});
await step("Your iPhone", async () => {
  await press("Your iPhone*");
  await says(/^(A phone needs a way to reach this Mac\.|Scan this with Clawtrate.*)$/, 30);
});
await step("Turn on, until the code", async () => {
  await press("Turn on*");
  await says(/^Scan this with Clawtrate/, 60);
});
await step("the TestFlight code", async () => {
  await press("Show TestFlight code");
  await says(/TestFlight\.$/, 15);
  await press("Show setup code").catch(() => {});
});
await step("the sheet closed", async () => {
  await press("Close");
  await sleep(1500);
  log(`the app says:\n      ${shown(await read(app()))}`);
});

// ---------------------------------------------------------------- a second Mac

await step("Add computer", async () => {
  await press("Back to Computers");
  await sleep(1000);
  await press("Add computer");
  await sleep(1500);
  log(`the app says:\n      ${shown(await read(app()))}`);
});
await step("Add computer, by the name a person gives a Mac", async () => {
  await press("Set up over SSH*").catch((error: unknown) => log(String(error)));
  await sleep(1500);
  log(`the field: ${await ui(app(), "field", "")}`);
  await ui(app(), "type", "Sam's MacBook Air");
  await sleep(500);
  await press("Add");
  await sleep(4000);
  log(`the app says:\n      ${shown(await read(app()))}`);
});
await step("Have a setup code", async () => {
  await press("Have a setup code?");
  await sleep(1500);
  await press("Where do I get one?");
  await sleep(1500);
  log(`the app says:\n      ${shown(await read(app()))}`);
});

// ---------------------------------------------------------------- updates

await step("Settings, Updates", async () => {
  // Each Close goes back to what was under it.
  for (let sheets = 0; sheets < 3; sheets += 1) {
    if (!(await read(app())).some(({ text }) => text === "Close")) break;
    await press("Close");
    await sleep(1500);
  }
  await press("Updates*");
  await sleep(4000);
  log(`the app says:\n      ${shown(await read(app()))}`);
});

// ---------------------------------------------------------------- the end

await step("the window closed: the app stays", async () => {
  await ui(app(), "key", "53");
  await ui(app(), "key", "53");
  await sleep(500);
  log(`macOS's own list of what may open at sign-in: ${(await onScreen()).join(" | ")}`);
});
log(`it ran from: ${appProcess()?.path ?? "nowhere"}`);
const sizes = spawnSync("/usr/bin/du", ["-sh", program, join(homedir(), ".local/share/claude")], {
  encoding: "utf8",
});
log(`Claude Code on the disk: ${sizes.stdout.trim().replaceAll("\n", "; ")}`);
await finish();
