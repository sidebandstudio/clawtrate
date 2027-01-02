// The background update check (e2e-packaged/background-update/). The check itself runs only on
// GitHub-hosted Macs: these cases run its decisions and its summary, and its second device against
// an engine in a folder of its own, with its stand-in agent.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { SANDBOX_MARKERS } from "../apps/desktop/src/setup/world.ts";
import {
  askStatus,
  chatChanges,
  makeChat,
  openSession,
  otherDevices,
  pairSecond,
  REPLY,
  SAID,
  sayYes,
} from "../e2e-packaged/background-update/engine.ts";
import {
  appProcesses,
  appWindow,
  asksWhere,
  AUTOMATED,
  failedIn,
  mainProcesses,
  notChecked,
  offerIn,
  ownEngines,
  panelIn,
  problems,
  questionsIn,
  readScreen,
  REHEARSED,
  showed,
  SKIP,
  summarize,
  systemQuestions,
  towardOffer,
  WELCOME,
  welcomeIn,
  WHERE,
  type Seen,
} from "../e2e-packaged/background-update/verdict.ts";
import { CodexAdapter } from "../packages/agents/src/index.ts";
import { askControl } from "../packages/engine/src/control.ts";
import { ENGINE_PROTOCOL, startEngine } from "../packages/engine/src/index.ts";
import type { ThisMacUpdate } from "../packages/core/src/this-mac-update.ts";
import { connect, type Frame } from "../packages/engine/test/socket.ts";
import { BACKGROUND_WORDS } from "../packages/ui/src/background-engine.ts";
import { JOIN_WORDS, LET_IN_WORDS } from "../packages/ui/src/join-words.ts";
import { FIRST_RUN_WORDS } from "../packages/ui/src/setup/first-run-words.ts";
import { MACHINE_WORDS } from "../packages/ui/src/setup/machine-words.ts";
import { partsOf, thisMacWords } from "../packages/ui/src/this-mac-update.ts";
import { tempDir } from "./temp-dir.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FOLDER = join(ROOT, "e2e-packaged/background-update");
const workflow = readFileSync(join(ROOT, ".github/workflows/background-update.yml"), "utf8");

const engineIs = { pid: 40, start: "a", engineId: "e", version: "1.0.0" };
/** What a round sees when everything is as it should be. */
const good: Seen = {
  to: "1.0.1",
  installed: "1.0.1",
  signature: true,
  runsInstalled: true,
  windowBefore: true,
  windowAfter: true,
  mains: 1,
  leftOver: 0,
  stayedOpen: true,
  engineBefore: engineIs,
  engineAfter: engineIs,
  engineTo: null,
  readable: true,
  questions: [],
  chatChanges: [],
  joined: {
    device: "d",
    devicesAfter: [{ id: "d", connected: true }],
    ownEngines: 0,
    botShown: true,
    chatShown: true,
  },
};

/** The welcome page, as the check read it on GitHub's Mac. */
const WELCOME_READ = [
  "AXWindow\tAXStandardWindow\tClawtrate",
  "AXWebArea\t\tClawtrate",
  "AXGroup\tAXApplicationDialog\tWelcome to Clawtrate",
  "AXHeading\t\tWelcome to Clawtrate",
  "AXStaticText\t\tWelcome to Clawtrate",
  "AXStaticText\t\tYour bots work on a computer you choose, on your own Claude or ChatGPT plan.",
  "AXHeading\t\tWhere your bots live",
  "AXStaticText\t\tWhere your bots live",
  "AXStaticText\t\tYou can add more later.",
  "AXStaticText\t\tThis Mac",
  "AXStaticText\t\tReady now. Bots work while Clawtrate is open and this Mac is awake.",
  "AXButton\t\tUse this Mac",
  "AXButton\t\tAnother computer A server or another computer, over SSH or with a setup code",
  "AXButton\t\tSkip for now",
  "AXButton\tAXCloseButton\t",
  "AXButton\tAXFullScreenButton\t",
  "AXButton\tAXMinimizeButton\t",
  "",
].join("\n");

/** The top of the window of an app that updates in steps, and of one that updates with one press. */
const IN_STEPS = [
  "AXWindow\tAXStandardWindow\tClawtrate",
  "AXWebArea\t\tClawtrate",
  "AXButton\t\tUpdate available: Clawtrate 1.0.1",
  "AXButton\t\tSettings",
].join("\n");
const ONE_PRESS = [
  "AXWindow\tAXStandardWindow\tClawtrate",
  "AXWebArea\t\tClawtrate",
  "AXButton\t\tUpdate available",
  "AXButton\t\tSettings",
].join("\n");
/** The second one with its panel open (visual/baselines/linux/9097-ready-light-1440.aria.yml). */
const PANEL = [
  "AXWindow\tAXStandardWindow\tClawtrate",
  "AXWebArea\t\tClawtrate",
  "AXButton\t\tUpdate available",
  "AXGroup\tAXApplicationDialog\tAn update is ready",
  "AXHeading\t\tAn update is ready",
  "AXStaticText\t\tAn update is ready",
  "AXStaticText\t\tClawtrate 1.0.1",
  "AXStaticText\t\tThis Mac",
  "AXStaticText\t\tApp and engine",
  "AXStaticText\t\tClawtrate restarts, then opens this chat again with your draft.",
  "AXHeading\t\tWhat's new",
  "AXStaticText\t\tClawtrate 1.0.0 had this already",
  "AXButton\t\tUpdate",
  "AXButton\t\tSettings",
].join("\n");

describe("the welcome page", () => {
  const welcome = readScreen(WELCOME_READ);
  const heading = "AXHeading\t\tWhere your bots live";

  it("#4124: a rehearsal skips the welcome page to get to the update, and the other rounds stop at it at once", () => {
    expect(welcomeIn(welcome)).toBe(true);
    expect(welcome.filter(({ role, text }) => role === "AXButton" && text === SKIP)).toHaveLength(
      1,
    );
    expect(towardOffer(welcome, "rehearse")).toBe("skip");
    expect(towardOffer(welcome, "first")).toBe("no bots");
    expect(towardOffer(welcome, "let-in")).toBe("no bots");
    const past = readScreen(
      "AXHeading\t\tSet up your first bot\nAXButton\t\tUpdate available: Clawtrate 0.2.215\n",
    );
    expect(towardOffer(past, "rehearse")).toMatchObject({ step: "download", version: "0.2.215" });
    expect(towardOffer(past, "first")).toMatchObject({ version: "0.2.215" });
    expect(towardOffer(readScreen("AXButton\t\tSettings\n"), "rehearse")).toBeNull();
  });

  it("#4124: the welcome page counts as a question after the update", () => {
    expect(questionsIn(welcome)).toEqual([WELCOME]);
  });

  it("#4124: only the page of an app on an engine of its own asks where the bots live", () => {
    expect(asksWhere(welcome)).toBe(true);
    // An app beside a background engine with no bots yet has the page's other form.
    const other = readScreen(WELCOME_READ.replace(heading, "AXHeading\t\tWhat your bots run on"));
    expect(welcomeIn(other)).toBe(true);
    expect(asksWhere(other)).toBe(false);
    expect(asksWhere(readScreen(heading))).toBe(false);
  });

  it("#4124: the check's words for the page are the app's own", () => {
    expect([MACHINE_WORDS.welcome, FIRST_RUN_WORDS.welcome]).toEqual([WELCOME, WELCOME]);
    expect([MACHINE_WORDS.skip, FIRST_RUN_WORDS.skip]).toEqual([SKIP, SKIP]);
    expect(MACHINE_WORDS.part).toBe(WHERE);
  });

  it("#4124: a wait that ends says what the window showed: the app's headings and buttons, nothing of the chat", () => {
    expect(showed(welcome)).toBe(
      'the window showed "Welcome to Clawtrate", "Where your bots live", "Use this Mac", "Another computer A server or another com…", "Skip for now"',
    );
    const chat = [
      "AXHeading\t\tPlan the garden",
      "AXStaticText\t\tWhat grows in the shade?",
      "AXButton\t\tAda, 2 tasks",
      "AXButton\t\tPlan the garden, unread",
      "AXButton\t\tSettings",
    ].join("\n");
    expect(showed(readScreen(chat))).toBe('the window showed "Settings"');
    expect(showed(readScreen("AXWebArea\t\tClawtrate"))).toBe(
      "the window showed no heading or button",
    );
    expect(showed(null)).toBe("the window couldn't be read");
  });
});

describe("what a round passes on", () => {
  it("#4124: a round passes only when the app came back as the same device, on an engine that never stopped, with no question", () => {
    expect(problems(good)).toEqual([]);
    const joined = good.joined!;
    const wrong: [Partial<Seen>, string][] = [
      [{ installed: "1.0.0" }, "the app is v1.0.0, not v1.0.1"],
      [{ signature: false }, "signature"],
      [{ runsInstalled: false }, "isn't the one that was installed"],
      [{ windowBefore: false }, "window wasn't open before"],
      [{ windowAfter: false }, "window wasn't open after"],
      [{ mains: 2 }, "2 copies"],
      [{ mains: 0 }, "0 copies"],
      [{ leftOver: 3 }, "3 of the app's processes"],
      [{ stayedOpen: false }, "didn't stay open"],
      [{ readable: false }, "couldn't be read"],
      [{ questions: ["Connect?"] }, "a question was on the screen: Connect?"],
      [{ chatChanges: ["the bot is gone"] }, "the bot is gone"],
      [{ engineAfter: null }, "didn't answer"],
      [{ engineAfter: { ...engineIs, pid: 41 } }, "process stopped"],
      [{ engineAfter: { ...engineIs, start: "b" } }, "process stopped"],
      [{ engineBefore: { ...engineIs, pid: null } }, "process stopped"],
      [{ engineAfter: { ...engineIs, version: "1.0.1" } }, "not v1.0.0 as before"],
      [{ engineAfter: { ...engineIs, engineId: "f" } }, "another engine"],
      [{ joined: { ...joined, devicesAfter: [] } }, "device is gone"],
      [{ joined: { ...joined, devicesAfter: [{ id: "x", connected: true }] } }, "another device"],
      [{ joined: { ...joined, devicesAfter: [{ id: "d", connected: false }] } }, "isn't connected"],
      [
        {
          joined: {
            ...joined,
            devicesAfter: [...joined.devicesAfter, { id: "x", connected: false }],
          },
        },
        "2 devices",
      ],
      [{ joined: { ...joined, ownEngines: 1 } }, "engine of its own"],
      [{ joined: { ...joined, botShown: false } }, "the bot isn't in"],
      [{ joined: { ...joined, chatShown: false } }, "the chat's words aren't in"],
    ];
    for (const [change, words] of wrong) {
      const said = problems({ ...good, ...change });
      expect(said, words).toHaveLength(1);
      expect(said[0]).toContain(words);
    }
  });

  it("#9359: after an update with one press, the engine has to be itself on the new version", () => {
    const moved = { ...engineIs, pid: 41, start: "b", version: "1.0.1" };
    const both: Seen = { ...good, engineTo: "1.0.1", engineAfter: moved };
    expect(problems(both)).toEqual([]);
    for (const [engineAfter, words] of [
      [engineIs, "the engine is v1.0.0, not v1.0.1 like the app"],
      [{ ...moved, engineId: "f" }, "another engine"],
      [{ ...moved, pid: null }, "doesn't run as its service"],
      [null, "didn't answer"],
    ] as const) {
      const said = problems({ ...both, engineAfter });
      expect(said, words).toHaveLength(1);
      expect(said[0]).toContain(words);
    }
    // In steps, the same engine would have stopped.
    expect(problems({ ...both, engineTo: null })).toHaveLength(2);
  });

  it("#4124: every screen that asks about the background engine, or stands in place of its bots, counts as a question", () => {
    const W = BACKGROUND_WORDS;
    const titles = [
      ...[W.loading, W.noAnswer, W.stopped, W.held, W.tooOld, W.tooNew, W.gone, W.offer],
      ...[JOIN_WORDS.waiting, JOIN_WORDS.nobody.here("this Mac", true).title, LET_IN_WORDS.title],
    ];
    for (const title of titles) {
      const screen = readScreen(`AXHeading\t\t${title}\n`);
      expect(questionsIn(screen)).toEqual([title]);
      expect(questionsIn(screen, false)).toEqual([]);
    }
    const ordinary =
      "AXWindow\tAXStandardWindow\tClawtrate\nAXButton\t\tThis Mac, running.\nAXButton\t\tUpdate Clawtrate\nAXButton\t\tUpdate Devbox\n";
    expect(questionsIn(readScreen(ordinary))).toEqual([]);
    expect(
      questionsIn(readScreen("AXGroup\tAXApplicationDialog\tRestart to update?"), false),
    ).toEqual(["Restart to update?"]);
    expect(questionsIn(readScreen("AXSheet\t\t"))).toEqual(["a dialog"]);
  });

  it("#4124: the window server's list tells the app's window from its small panels, and macOS's own questions", () => {
    const bounds = { Width: 1200, Height: 800 };
    const window = { pid: 7, owner: "Clawtrate", layer: 0, bounds };
    expect(appWindow([window], 7)).toBe(true);
    expect(appWindow([window], 8)).toBe(false);
    expect(appWindow([{ ...window, layer: 25 }], 7)).toBe(false);
    expect(appWindow([{ ...window, bounds: { Width: 200, Height: 60 } }], 7)).toBe(false);
    expect(systemQuestions([window])).toEqual([]);
    expect(systemQuestions([{ ...window, owner: "SecurityAgent" }])).toHaveLength(1);
  });

  it("#4124: the app's processes are told from another app's, its main one from its helpers", () => {
    const app = "/Applications/Clawtrate.app";
    const helper = `${app}/Contents/Frameworks/Clawtrate Helper.app/Contents/MacOS/Clawtrate Helper`;
    const ps = [
      `  10     1 ${app}/Contents/MacOS/Clawtrate --force-renderer-accessibility`,
      `  11    10 ${helper} --type=renderer`,
      `  12    10 ${helper} --type=utility --utility-sub-type=node.mojom.NodeService`,
      "  13     1 /Applications/Other.app/Contents/MacOS/Clawtrate",
      "",
    ].join("\n");
    const all = appProcesses(ps, app);
    expect(all.map(({ pid }) => pid)).toEqual([10, 11, 12]);
    expect(mainProcesses(all, app).map(({ pid }) => pid)).toEqual([10]);
    expect(ownEngines(all).map(({ pid }) => pid)).toEqual([12]);
  });

  it("#4124: the Update button's name gives the offered version and what a press does", () => {
    const named = (text: string) => offerIn(readScreen(`AXButton\t\t${text}`));
    expect(named("Update available: Clawtrate 1.0.1-beta.2")).toMatchObject({
      step: "download",
      version: "1.0.1-beta.2",
    });
    expect(named("Restart to Update: Clawtrate 1.0.1")).toMatchObject({ step: "restart" });
    expect(named("Downloading 40%: Clawtrate 1.0.1. Open Updates")).toBeNull();
    // The same button for the engine's own update, here or on another computer.
    for (const engine of ["Update Clawtrate", "Update Devbox"]) expect(named(engine)).toBeNull();
    // The words read aloud for the same offer are no button to press.
    expect(offerIn(readScreen("AXStaticText\t\tRestart to Update: Clawtrate 1.0.1"))).toBeNull();
  });

  it("#9359: an app that updates in steps and one that updates with one press are told apart, each with its version", () => {
    expect(towardOffer(readScreen(IN_STEPS), "first")).toMatchObject({
      step: "download",
      version: "1.0.1",
    });
    expect(panelIn(readScreen(IN_STEPS))).toBeNull();
    expect(towardOffer(readScreen(ONE_PRESS), "first")).toEqual({
      step: "panel",
      name: "Update available",
    });
    // Closed, the panel has nothing to read or press yet.
    expect(panelIn(readScreen(ONE_PRESS))).toBeNull();
    expect(panelIn(readScreen(PANEL))).toEqual({ version: "1.0.1", engine: true, press: "Update" });
    const changed = (from: string, to: string) => panelIn(readScreen(PANEL.replace(from, to)));
    expect(changed("App and engine", "App")).toMatchObject({ engine: false });
    expect(changed("AXButton\t\tUpdate\n", "AXButton\t\tUpdate this Mac\n")).toMatchObject({
      press: "Update this Mac",
    });
    // Once it goes, and when it can't be installed, there is no such button.
    expect(changed("AXButton\t\tUpdate\n", "AXButton\t\tUpdating…\n")).toBeNull();
    expect(changed("AXButton\t\tUpdate\n", "AXButton\t\tOpen Updates\n")).toBeNull();
    expect(failedIn(readScreen(PANEL))).toBe(false);
    expect(failedIn(readScreen("AXHeading\t\tCouldn't update"))).toBe(true);
  });

  it("#9359: the check's words for the panel are the app's own", () => {
    const update: ThisMacUpdate = {
      revision: 1,
      running: { app: "1.0.0", engine: "1.0.0" },
      ready: {
        ...{ id: "1.0.1", version: "1.0.1", app: "1.0.1", engine: "1.0.1" },
        ...{ downloaded: false, blocked: null },
      },
      working: [],
      step: { kind: "idle" },
      last: null,
    };
    expect(PANEL).toContain(`AXApplicationDialog\t${thisMacWords(update).title}\n`);
    expect(PANEL).toContain(`AXStaticText\t\t${partsOf(update)}\n`);
    expect(partsOf({ ...update, ready: { ...update.ready!, engine: null } })).toBe("App");
    const failed = {
      ...{ kind: "failed" as const, at: "download" as const, version: "1.0.1", reason: "failed" },
      ...{ engineUpdated: null, again: true },
    };
    const title = thisMacWords({ ...update, last: failed }).title;
    expect(failedIn(readScreen(`AXHeading\t\t${title}`))).toBe(true);
    const shown = readFileSync(
      join(ROOT, "visual/baselines/linux/9097-ready-light-1440.aria.yml"),
      "utf8",
    );
    for (const line of [
      'button "Update available"\n',
      'dialog "An update is ready":\n',
      "paragraph: Clawtrate 0.2.0\n",
      "text: This Mac App and engine\n",
      'button "Update"\n',
    ])
      expect(shown).toContain(`- ${line}`);
  });

  it("#4124: the app is never opened as an automated launch: every variable that makes it one is looked for", () => {
    expect([...AUTOMATED].sort()).toEqual([...SANDBOX_MARKERS].sort());
  });
});

describe("the run's answer", () => {
  const passed = { verdict: "passed" as const, why: "Fine.", system: "15.7" };
  const rehearsed = { verdict: "rehearsed" as const, why: REHEARSED, system: "15.7" };

  it("#4124: a run passes only when both rounds passed, and a rehearsal never does", () => {
    const run = (rehearsal: boolean, results: Parameters<typeof summarize>[3]) => {
      const { verdict, passed: ok } = summarize("1.0.0", "1.0.1", rehearsal, results);
      return [verdict, ok];
    };
    expect(run(false, { first: passed, "let-in": passed })).toEqual(["passed", true]);
    expect(run(false, { first: passed })).toEqual(["failed", false]);
    expect(run(false, { first: passed, "let-in": null })).toEqual(["failed", false]);
    expect(run(false, { first: passed, "let-in": rehearsed })).toEqual(["failed", false]);
    expect(run(true, { rehearse: rehearsed })).toEqual(["rehearsed", false]);
    expect(run(true, { rehearse: passed })).toEqual(["failed", false]);
    expect(run(true, { first: passed, "let-in": passed })).toEqual(["failed", false]);
  });

  it("#4124: the summary names each round's macOS, says when a round wasn't checked, and says a rehearsal checked nothing else", () => {
    const summary = (env: Record<string, string>) => {
      const cwd = tempDir("background-update-");
      const ran = spawnSync(process.execPath, [join(FOLDER, "summary.ts")], {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH, FROM: "1.0.0", TO: "1.0.1", ...env },
      });
      const file = readFileSync(join(cwd, "background-update-summary.json"), "utf8");
      return { code: ran.status, out: ran.stdout, file: JSON.parse(file) };
    };
    const whole = summary({ FIRST: JSON.stringify(passed), LET_IN: JSON.stringify(passed) });
    expect(whole).toMatchObject({ code: 0, file: { verdict: "passed", passed: true } });
    expect(whole.out).toContain("- first (macOS 15.7): passed. Fine.");
    const second = { verdict: "failed", why: notChecked("let-in", "1.0.0"), system: "15.7" };
    const half = summary({ FIRST: JSON.stringify(passed), LET_IN: JSON.stringify(second) });
    expect(half.code).toBe(1);
    expect(half.out).toContain("The second round wasn't checked with v1.0.0.");
    const lost = summary({ FIRST: JSON.stringify(passed), LET_IN: "" });
    expect(lost.code).toBe(1);
    expect(lost.out).toContain("- let-in (macOS unknown): failed. The round left no result.");
    const tried = summary({ REHEARSE: "true", REHEARSAL: JSON.stringify(rehearsed) });
    expect(tried).toMatchObject({ code: 0, file: { verdict: "rehearsed", passed: false } });
    expect(tried.out).toMatch(/^Rehearsal of the background update/);
    expect(tried.out).toContain("::notice::Only the update was tried. Nothing else was checked.");
    expect(tried.out).not.toMatch(/passed/i);
  });

  it("#4124: the workflow is started by hand alone, with no secret, no write permission and no git credential left", () => {
    const triggers = workflow.slice(
      workflow.indexOf("\non:\n"),
      workflow.indexOf("\npermissions:"),
    );
    expect(triggers.match(/^ {2}\w+:/gm)).toEqual(["  workflow_dispatch:"]);
    expect(workflow).toContain("\npermissions:\n  contents: read\n");
    expect(workflow.match(/permissions:/g)).toHaveLength(1);
    expect(workflow).not.toContain("secrets.");
    expect(workflow.match(/persist-credentials: false/g)).toHaveLength(
      workflow.match(/actions\/checkout@/g)!.length,
    );
    expect(workflow).toContain("run: node .github/scripts/test-keychain.ts");
  });
});

describe("the workflow's own steps", () => {
  /** Runs the `run:` script of the step that holds `mark`, and gives what it wrote as outputs. */
  const step = (mark: string, env: Record<string, string>) => {
    const at = workflow.indexOf(mark);
    expect(at).toBeGreaterThan(-1);
    const rest = workflow.slice(workflow.indexOf("        run: ", at) + "        run: ".length);
    const [first = "", ...more] = rest.split("\n");
    const end = more.findIndex((line) => line !== "" && !line.startsWith("          "));
    const script = first === "|" ? more.slice(0, end).join("\n") : first;
    const output = join(tempDir("background-update-"), "output");
    writeFileSync(output, "");
    const ran = spawnSync("bash", ["-c", script], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env },
      encoding: "utf8",
    });
    return { code: ran.status, said: readFileSync(output, "utf8") };
  };

  it("#4124: a rehearsal runs one round of its own, and anything but two versions is refused", () => {
    const pick = (FROM: string, TO: string, REHEARSE = "false") =>
      step("- id: pick\n", { FROM, TO, REHEARSE });
    expect(pick("v1.0.0", "1.0.1").said).toBe('from=1.0.0\nto=1.0.1\nrounds=["first","let-in"]\n');
    expect(pick("1.0.0", "1.0.1", "true").said).toContain('rounds=["rehearse"]\n');
    for (const [from, to] of [
      ["1.0.0", "1.0.0"],
      ["1.0.0", "$(id)"],
      ["", "1.0.1"],
    ] as const)
      expect(pick(from, to)).toMatchObject({ code: 1, said: "" });
  });
});

/** An engine as a service runs it, in a folder of the test's own, whose only `codex` is the stand-in. */
async function engine() {
  const run = tempDir("bu-");
  const home = join(run, "h");
  const bin = join(run, "bin");
  mkdirSync(bin);
  const standIn = join(FOLDER, "stand-in-codex.mjs");
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${standIn}" "$@"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const { port, close } = await startEngine({
    home,
    ownerSecret: "owner-secret-2b7d-4c1e-8f3a-90aa",
    agents: new Map([["codex", new CodexAdapter({ version: "0.0.0" })]]),
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: run, CODEX_HOME: join(run, "codex") },
    control: { platform: process.platform },
    waitForYes: "after-here",
  });
  onTestFinished(() => close());
  const code = async () => {
    const made = await askControl(home, { request: "code", host: null }, process.platform);
    if (!made.ok) throw new Error(made.reason);
    return made.code as string;
  };
  /** The app, as it joins with a code of its own Mac's: `first`, what the engine answers. */
  const app = async () => {
    const peer = await connect(port);
    const pair = { code: await code(), name: "Studio" };
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair, waits: true, here: true });
    return { peer, first: await peer.next() };
  };
  return { home, port, code, app };
}
const deviceOf = (welcome: Frame) => welcome.device as { id: string; token: string };

// The engine's control socket is a file on a Mac, which is where the check runs.
const onMac = process.platform === "win32" ? [] : ["a Mac"];
describe.each(onMac)("the check's second device, on %s", () => {
  it("#4124: it makes a bot and a chat the stand-in agent answers in, and sees when the record changes", async () => {
    const { home, port, code } = await engine();
    // Making a code nobody uses is what turns sharing on.
    expect(await askStatus(home)).toMatchObject({ sharing: false, devices: 0 });
    await code();
    const status = await askStatus(home);
    expect(status).toMatchObject({ port, sharing: true, devices: 0, start: expect.any(String) });
    const { id, session } = await pairSecond(port, await code());
    onTestFinished(() => session.close());
    expect(await otherDevices(session, id)).toEqual([]);
    const chat = await makeChat(session);
    expect(chat.messages.map(({ role, text }) => [role, text])).toEqual([
      ["person", SAID],
      ["bot", REPLY],
    ]);
    expect(await chatChanges(session, chat)).toEqual([]);
    expect(await chatChanges(session, { ...chat, botId: "gone" })).toHaveLength(1);
    await session.command("message.send", { taskId: chat.taskId, text: "And in the sun?" });
    expect(await chatChanges(session, chat)).toEqual([
      "the chat's words in the engine's record changed",
    ]);
  });

  it("#4124: it ends the app's connection, and lets the app back in as a new device once it waits", async () => {
    const { port, app } = await engine();
    const before = await app();
    expect(before.first).toMatchObject({ t: "welcome" });
    const device = deviceOf(before.first);
    const peer = await openSession(port, { credential: device.token });
    await peer.call("device.here", { here: true });
    const made = (await peer.call("device.code.create", {})) as { code: string };
    const { id, session } = await pairSecond(port, made.code);
    onTestFinished(() => session.close());
    expect(await otherDevices(session, id)).toMatchObject([{ id: device.id, connected: true }]);

    await session.call("device.revoke", { deviceId: device.id });
    await expect(peer.until("nothing", 10_000, () => undefined)).rejects.toThrow("before nothing");
    expect(await otherDevices(session, id)).toEqual([]);
    const again = await app();
    expect(again.first).toMatchObject({ t: "join.waiting" });
    expect(await sayYes(session, 10_000)).toMatchObject({ name: "Studio" });
    let welcome = await again.peer.next();
    while (welcome.t !== "welcome") welcome = await again.peer.next();
    expect(await otherDevices(session, id)).toMatchObject([{ id: deviceOf(welcome).id }]);
    expect(deviceOf(welcome).id).not.toBe(device.id);
  });

  it("#4124: every wait ends, and says what it waited for", async () => {
    const { home, port, code } = await engine();
    const { session } = await pairSecond(port, await code());
    onTestFinished(() => session.close());
    await expect(sayYes(session, 50)).rejects.toThrow(
      "timed out waiting for a device to wait for a yes (0.05 s)",
    );
    await expect(openSession(port, { credential: "nobody's" })).rejects.toThrow("refused");
    expect(await askStatus(join(home, "nowhere"))).toBeNull();
  });
});
