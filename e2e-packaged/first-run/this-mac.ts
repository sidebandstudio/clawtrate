// The packaged walk's last phase (`FIRST_RUN_THIS_MAC=1`, first-run.yml's this-mac job): after the
// first bot replied, the packaged app gives that bot this Mac, as a person would, and the runner
// shows what it can of it. Clawtrate's window is moved to the left half and a test window
// (e2e-packaged/computer/test-window.swift) sits on the right half, recording what reaches it.
//
// - The Computer row says Not set up; its press and Continue pair the node with the gateway the
//   app set up, and the row says Awake with the runner's own grants.
// - A scripted bot's click and typing land in the test window (`#computer`).
// - During a drag held across turns (`#computer-hold`), the real pill window is up: it is absent
//   from the picture the bot was sent, the bot's press on it is refused, and a real click on its
//   Stop ends the use: the button is let go.
// - The helper killed during a held drag takes the pill down, and the button is let go.
// - Quitting the app during a held drag lets go of the button.
//
// Only fixed check names and booleans go to the public result; pictures and the bot's image stay
// on the runner. The two macOS prompts can't be seen here: the runner grants its job's processes
// both permissions itself.

import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/** What the walk lends this phase. */
export type ThisMacDriver = {
  appPid: number;
  /** The scripted provider's address, whose last-image route says what the model was sent. */
  providerUrl: string;
  testWindowLog: string;
  testWindowPid: number;
  raw: string;
  press(name: string): Promise<void>;
  read(): Promise<{ role: string; text: string }[]>;
  focus(): Promise<void>;
  /** Focuses the composer ("Message …"). */
  compose(): Promise<void>;
  type(text: string): Promise<void>;
  enter(): Promise<void>;
  conversation(): Promise<string>;
  alive(): boolean;
};

export type ThisMacFinding = { check: string; ok: boolean };

/** The test window's place, in thousandths of the screen, and where the bot works in it. */
export const TEST_WINDOW = [620, 300, 940, 560] as const;
const POINTS = "700 400 860 480";

type Screen = { width: number; height: number };
type Box = { X: number; Y: number; Width: number; Height: number };

async function windows(): Promise<{ pid: number; layer: number; bounds: Box }[]> {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    join(import.meta.dirname, "window-server.js"),
  ]);
  return JSON.parse(stdout) as { pid: number; layer: number; bounds: Box }[];
}

async function screenSize(): Promise<Screen> {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("AppKit"); const f = $.NSScreen.mainScreen.frame; JSON.stringify({ width: f.size.width, height: f.size.height })',
  ]);
  return JSON.parse(stdout) as Screen;
}

/** The test window's lines since `from`. */
function windowLog(path: string, from = 0): { kind: string; text?: string }[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .slice(from)
    .map((line) => JSON.parse(line) as { kind: string; text?: string });
}

/** Pixels in a BMP that `sips` wrote, as rows of [r, g, b], top first. */
function bmpPixels(bytes: Buffer): {
  width: number;
  height: number;
  at(x: number, y: number): number[];
} {
  const offset = bytes.readUInt32LE(10);
  const width = bytes.readInt32LE(18);
  const signed = bytes.readInt32LE(22);
  const height = Math.abs(signed);
  const bytesPer = bytes.readUInt16LE(28) / 8;
  const stride = Math.ceil((width * bytesPer) / 4) * 4;
  return {
    width,
    height,
    at: (x, y) => {
      const row = signed > 0 ? height - 1 - y : y;
      const i = offset + row * stride + x * bytesPer;
      return [bytes[i + 2]!, bytes[i + 1]!, bytes[i]!];
    },
  };
}

/** How many pixels of the pill's red Stop are in a box of an image file, scaled to its size. */
async function redIn(file: string, box: Box, screen: Screen, dir: string): Promise<number> {
  const bmp = join(dir, `${file.split("/").at(-1)}.bmp`);
  await run("/usr/bin/sips", ["-s", "format", "bmp", file, "--out", bmp]);
  const image = bmpPixels(readFileSync(bmp));
  const sx = image.width / screen.width;
  const sy = image.height / screen.height;
  let red = 0;
  for (let y = Math.floor(box.Y * sy); y < Math.min(image.height, (box.Y + box.Height) * sy); y++)
    for (let x = Math.floor(box.X * sx); x < Math.min(image.width, (box.X + box.Width) * sx); x++) {
      const [r, g, b] = image.at(x, y);
      if (r! > 170 && g! < 120 && b! < 120) red += 1;
    }
  return red;
}

export async function thisMacPhase(d: ThisMacDriver): Promise<ThisMacFinding[]> {
  const findings: ThisMacFinding[] = [];
  const note = (check: string, ok: boolean) => {
    findings.push({ check, ok });
    console.log(`this-mac: ${ok ? "ok  " : "FAIL"} ${check}`);
    return ok;
  };
  const until = async (ready: () => boolean | Promise<boolean>, seconds: number) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500))
      if (await ready()) return true;
    return false;
  };
  const words = async () => (await d.read()).map(({ text }) => text);
  const screen = await screenSize();

  // Clawtrate on the left half, the test window on the right: no input meant for the test window
  // can land on Clawtrate's own window.
  await run("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to tell (first process whose unix id is ${d.appPid})
      set position of front window to {0, 25}
      set size of front window to {${Math.round(screen.width * 0.58)}, ${Math.round(screen.height - 60)}}
    end tell`,
  ]);

  // The Computer row: Not set up, then its press and Continue, then Awake.
  await d.press("Computer");
  const row = async () =>
    (await d.read()).find(({ role, text }) => role === "AXButton" && /, not set up$/.test(text));
  if (!note("the Computer row says Not set up", await until(async () => !!(await row()), 30)))
    return findings;
  await d.press((await row())!.text);
  await d.press("Continue");
  const awake = await until(async () => (await words()).includes("Awake"), 90);
  if (!note("the row's press pairs the node and the row says Awake", awake)) {
    const said = (await words()).find((text) => /^(?:Needs|Setting up|Couldn't set up)/.test(text));
    console.log(`this-mac: the row said ${JSON.stringify(said ?? null)}`);
    return findings;
  }

  const send = async (message: string) => {
    await d.focus();
    await d.compose();
    await d.type(message);
    await d.enter();
  };
  const reply = async (pattern: RegExp, seconds: number) =>
    until(async () => pattern.test(await d.conversation().catch(() => "")), seconds);

  // A click and typing land in the test window.
  let from = windowLog(d.testWindowLog).length;
  await send(`#computer ${POINTS}`);
  await reply(/Used the computer: \d+ calls|The computer refused/, 120);
  const used = windowLog(d.testWindowLog, from);
  note(
    "the bot's click landed in the test window",
    used.some((e) => e.kind === "click"),
  );
  note(
    "the bot's typing landed in the test window",
    used
      .filter((e) => e.kind === "text")
      .map((e) => e.text)
      .join("") === "typed by the bot",
  );

  // During a held drag: the pill is up, absent from the bot's picture, and its Stop ends the use.
  const pillOf = async () =>
    (await windows()).find(
      (w) => w.pid === d.appPid && w.bounds.Width === 300 && w.bounds.Height === 40,
    )?.bounds ?? null;
  const held = async (label: string, act: (pill: Box) => Promise<void>) => {
    from = windowLog(d.testWindowLog).length;
    await send(`#computer-hold ${POINTS}`);
    const dragging = await until(
      () => windowLog(d.testWindowLog, from).some((e) => e.kind === "drag"),
      90,
    );
    const pill = dragging ? await pillOf() : null;
    note(`${label}: the pill is up during the held drag`, pill !== null);
    if (pill) await act(pill);
    const letGo = await until(
      () => windowLog(d.testWindowLog, from).some((e) => e.kind === "up"),
      30,
    );
    note(`${label}: the button is let go`, letGo);
    return pill;
  };

  const shown = await held("Stop", async (pill) => {
    // What the model was sent with the pill up: the wait's own screenshot comes after it.
    await sleep(4000);
    const shot = join(d.raw, "this-mac-desktop.png");
    await run("/usr/sbin/screencapture", ["-x", shot]);
    const answer = (await (await fetch(`${d.providerUrl}/scripted/last-image`)).json()) as {
      image: string | null;
    };
    const seen = join(d.raw, "this-mac-bot-saw.jpg");
    if (answer.image) writeFileSync(seen, Buffer.from(answer.image.split(",")[1]!, "base64"));
    const onScreen = await redIn(shot, pill, screen, d.raw);
    const sent = answer.image ? await redIn(seen, pill, screen, d.raw) : -1;
    note("the pill is on the screen", onScreen > 50);
    note("the pill is absent from the picture the bot was sent", sent === 0);
    // A real click on the pill's Stop, near its right end.
    await run("/usr/bin/osascript", [
      "-e",
      `tell application "System Events" to click at {${Math.round(pill.X + pill.Width - 30)}, ${Math.round(pill.Y + pill.Height / 2)}}`,
    ]);
    note("Stop takes the pill down", await until(async () => (await pillOf()) === null, 10));
  });

  // The bot's own press on the pill is refused: the pill is one of Clawtrate's windows. Its run
  // takes the computer with a screenshot, which brings the pill up where it was during the drag
  // (the window server's place for it), then clicks its middle.
  const middle = shown
    ? `${Math.round(((shown.X + shown.Width / 2) / screen.width) * 1000)} ${Math.round(((shown.Y + shown.Height / 2) / screen.height) * 1000)}`
    : null;
  from = windowLog(d.testWindowLog).length;
  if (middle) await send(`#computer ${middle} ${middle}`);
  note(
    "the bot's press on the pill is refused",
    middle !== null && (await reply(/that point is on Clawtrate's own window/, 120)),
  );
  note(
    "and nothing reached the test window",
    windowLog(d.testWindowLog, from).every((e) => e.kind !== "click" && e.kind !== "text"),
  );

  // The helper ended during a held drag takes the pill down, and the button is let go.
  await held("the helper ends", async () => {
    const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,comm="]);
    const helper = stdout
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find(
        ([, ppid, comm]) =>
          Number(ppid) === d.appPid && comm?.endsWith("/Contents/Helpers/ClawtrateComputer"),
      );
    note("the app's helper is found among its own children", !!helper);
    // The app's own child, by the pid ps gave for that exact path under this app: nothing else.
    if (helper) process.kill(Number(helper[0]), "SIGKILL");
    note(
      "the helper's end takes the pill down",
      await until(async () => (await pillOf()) === null, 10),
    );
  });

  // Quitting during a held drag lets go of the button.
  await held("quitting", async () => {
    await d.focus();
    await run("/usr/bin/osascript", [
      "-e",
      'tell application "System Events" to keystroke "q" using command down',
    ]);
    note("the app quits", await until(() => !d.alive(), 30));
  });
  return findings;
}
