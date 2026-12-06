// A bot's computer tool on a development gateway, end to end through the app's own set-up of this
// Mac (packages/core/src/this-mac.ts): the row says Not set up; its press gets a node-only setup
// code from an admin connection, the node pairs on a key of its own and declares the Computer Use
// pair, and the row says Awake. A seeded bot's scripted `#computer` run then takes a screenshot,
// clicks, types, scrolls and drags through OpenClaw's own `computer` tool, the pill is shown with
// its name, and the row says Working. A second run is stopped in the middle of its drag by the
// pill's Stop, which ends the use and the task; and with `--own-pid` a third finds the test window
// counted as Clawtrate's own, as the pill is, and is refused.
//
//   node e2e-packaged/computer/check.ts --instance <name> --hands double
//   node e2e-packaged/computer/check.ts --instance <name> --hands <launcher> --helper <proof build>
//     --shipping <shipping build> --window-log <file> --own-pid <pid>
//
// The instance is started first with `--with-computer`. `double` captures, clicks and types
// nothing: its screenshot is a blank JPEG of the asked size and its posts are recorded. A launcher
// (launcher.c, signed ad hoc with the app's identifier) starts the helper's proof build as the app
// does, which drives this computer for real; the test window (test-window.swift) records what
// reached it. The shipping build, and the proof build started by anything but the launcher, are
// checked to refuse. Only on a GitHub-hosted Mac, never on a person's own.

import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Display, HandEvent, Hands } from "../../packages/core/src/computer-node.ts";
import type { KeyValueStore, WebSocketLike } from "../../packages/core/src/host.ts";
import { helperHands, storedKeySigner } from "../../packages/core/src/node/index.ts";
import { noThisMac, ThisMac, type ThisMacPane } from "../../packages/core/src/this-mac.ts";
import { openInstance, openOperator, readDevConnection } from "../../tools/dev-gateway/src/cli.ts";
import { COMPUTER_TEXT } from "../../tools/dev-gateway/src/scenarios.ts";

const { values } = parseArgs({
  options: {
    instance: { type: "string" },
    hands: { type: "string" },
    helper: { type: "string" },
    shipping: { type: "string" },
    "window-log": { type: "string" },
    // The test window's process, counted as Clawtrate's own for the last run.
    "own-pid": { type: "string" },
    // Thousandths of the screenshot: the test window's own spot, and where the drag ends.
    points: { type: "string", default: "300 400 500 450" },
  },
});
if (!values.instance || !values.hands) throw new Error("--instance and --hands are required");
// The helper drives the computer it runs on for real: only a GitHub-hosted runner, as first-run's.
if (
  values.hands !== "double" &&
  (process.platform !== "darwin" ||
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.RUNNER_ENVIRONMENT !== "github-hosted")
)
  throw new Error("the native helper is driven only on a GitHub-hosted Mac; use --hands double");

type Finding = { check: string; ok: boolean; detail?: unknown };
const findings: Finding[] = [];
const note = (check: string, ok: boolean, detail?: unknown) => {
  findings.push({ check, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(
    `${ok ? "ok  " : "FAIL"} ${check}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`,
  );
};
const rec = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/**
 * A blank grey picture as a real baseline JPEG of the asked size, written here so the double needs
 * no image tool and runs on any system. One grey channel at the middle level makes every 8×8 block
 * a zero DC difference and an end of block, each the one one-bit code of its table.
 */
function blankJpeg(width: number, height: number): string {
  const segment = (marker: number, body: number[]) =>
    Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body]);
  const bits = Math.ceil(width / 8) * Math.ceil(height / 8) * 2;
  const scan = Buffer.alloc(Math.ceil(bits / 8));
  // Zero bits for every block, and the last byte padded with ones.
  if (bits % 8) scan[scan.length - 1] = (1 << (8 - (bits % 8))) - 1;
  const oneCode = [1, ...Array<number>(15).fill(0), 0];
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xdb, [0, ...Array<number>(64).fill(1)]),
    segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    segment(0xc4, [0x00, ...oneCode]),
    segment(0xc4, [0x10, ...oneCode]),
    segment(0xda, [1, 1, 0x00, 0, 63, 0]),
    scan,
    Buffer.from([0xff, 0xd9]),
  ]).toString("base64");
}

function doubleHands(): Hands {
  const display: Display = {
    id: 1,
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    sourceWidth: 2880,
    sourceHeight: 1800,
  };
  const pictures = new Map<string, string>();
  const stopped = new Set<string>();
  return {
    status: async () => ({
      screen: true,
      accessibility: true,
      postEvent: true,
      desktop: "unlocked",
    }),
    displays: async () => [display],
    capture: async ({ width, height }) => {
      const key = `${width}x${height}`;
      if (!pictures.has(key)) pictures.set(key, blankJpeg(width, height));
      return { base64: pictures.get(key)! };
    },
    cursor: async () => ({ x: 0, y: 0 }),
    post: async (_event, { use }) => ({ refused: stopped.has(use) ? "stopped" : null }),
    release: async () => {},
    stop: async (use) => void stopped.add(use),
  };
}

function memoryStore(): KeyValueStore {
  const data = new Map<string, string>();
  return {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
  };
}

const inst = openInstance(values.instance);
const connection = readDevConnection(inst.connectionFile);
if (!connection) throw new Error(`instance ${values.instance} is not running`);
const admin = await openOperator(
  inst,
  "Clawtrate computer check",
  ["operator.admin", "operator.read", "operator.write", "operator.pairing"],
  ["tool-events"],
);

const double = values.hands === "double" ? doubleHands() : null;
const helper = double ? null : helperHands(values.hands, [values.helper ?? ""]);
const base: Hands = double ?? helper!;
/** Every post, release and stop, in order, with whether a post went through. */
const trace: {
  kind: "post" | "release" | "stop";
  event?: HandEvent;
  events?: HandEvent[];
  refused?: string | null;
}[] = [];
// The second run is stopped once this many of its drag events have been posted, as the pill's Stop would.
let stopAtDrag: number | null = null;
let drags = 0;
const hands: Hands = {
  ...base,
  post: async (event, guard) => {
    const done = await base.post(event, guard);
    trace.push({ kind: "post", event, refused: done.refused });
    if (event.type === "drag" && !done.refused && stopAtDrag !== null && ++drags === stopAtDrag) {
      stopAtDrag = null;
      trace.push({ kind: "stop" });
      // The pill's Stop.
      stopping = mac.stop();
    }
    return done;
  },
  release: async (events) => {
    trace.push({ kind: "release", events });
    await base.release(events);
  },
};
const own = [process.pid];
/** The task the check's bot is running now: the app's own list of tasks running a computer step. */
let running: { key: string; bot: string } | null = null;
let stopping: Promise<string | null> | null = null;
let pane: ThisMacPane = noThisMac;
const panes: string[] = [];
const pills: (string | null)[] = [];
const storage = memoryStore();
const signer = storedKeySigner(storage, "deviceToken:this-mac:node:key");
const mac = new ThisMac({
  host: {
    hands: () => ({
      ...hands,
      ask: async () => ({ screen: true }),
      close: () => {},
    }),
    ownPids: () => own,
    accessibility: () => true,
    openSettings: () => {},
    signer,
    onUse: (use) => void pills.push(use ? (use.bot ?? "a bot") : null),
    version: "0.0.0",
  },
  storage,
  gatewayHere: () => connection.url,
  createSocket: () => (url) => new WebSocket(url) as unknown as WebSocketLike,
  canAdmin: () => true,
  pairingWaits: () => false,
  // As the client asks it, on the app's own admin connection.
  nodeCode: async (url) => {
    const answer = rec(
      await admin.request("device.pair.setupCode", {
        bootstrapProfile: "node",
        includeQr: false,
        publicUrl: url,
      }),
    );
    return typeof answer.setupCode === "string" ? answer.setupCode : null;
  },
  // The check knows which task it started: that is its tie. The app ties a use to its task by
  // the node the gateway's tool names (tiedTaskOf); a test of that is in this-mac.test.ts.
  tiedTask: () => running,
  stopTask: async (key) => void (await admin.request("chat.abort", { sessionKey: key })),
  get: () => pane,
  set: (next) => {
    pane = next;
    if (panes.at(-1) !== next.status) panes.push(next.status);
  },
});
const settled = async (status: string, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200)))
    if (pane.status === status) return true;
  return false;
};
const posted = (from: number) =>
  trace.slice(from).flatMap((t) => (t.kind === "post" && !t.refused ? [t.event!] : []));
const windowLog = () =>
  existsSync(values["window-log"] ?? "")
    ? readFileSync(values["window-log"]!, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => rec(JSON.parse(l)))
    : [];

try {
  if (!double) {
    // The helper serves only the app that started it: never the shipping build for an ad-hoc
    // stand-in, and never the proof build for anything but that stand-in.
    const refused = async (path: string, args: string[]) => {
      const other = helperHands(path, args);
      try {
        await other.status();
        return false;
      } catch (error) {
        return error instanceof Error && error.message === "caller-refused";
      } finally {
        other.close();
      }
    };
    note(
      "the shipping helper refuses a caller that is not the signed app",
      await refused(values.hands, [values.shipping ?? ""]),
    );
    note(
      "the proof helper refuses a caller that is not the app's stand-in",
      await refused(values.helper ?? "", []),
    );
  }
  await mac.refresh();
  note("the row says Not set up before its press", pane.status === "off", pane);
  await mac.press();
  note("the row's press pairs the node and the row says Awake", await settled("awake"), panes);
  const { deviceId } = await signer.loadIdentity();
  const listed = (rec(await admin.request("node.list", {})).nodes as unknown[])
    .map(rec)
    .find((n) => n.nodeId === deviceId);
  note(
    "the gateway lists the node, connected, with the Computer Use pair and its descriptor",
    Boolean(
      listed?.connected === true &&
      (listed.commands as string[]).includes("computer.act") &&
      (listed.commands as string[]).includes("screen.snapshot") &&
      rec(listed.computerUse).contractVersion === 2,
    ),
    { commands: listed?.commands, caps: listed?.caps, platform: listed?.platform },
  );

  const run = async (label: string, directive = "#computer") => {
    const key = `agent:marlow:computer-check-${label}-${Date.now()}`;
    running = { key, bot: "Marlow" };
    const sent = rec(await admin.send(key, `${directive} ${values.points}`));
    const end = await admin.terminal(String(sent.runId), 180_000).finally(() => (running = null));
    const text = JSON.stringify(end.message ?? end).slice(0, 400);
    return { state: end.state, text };
  };

  const first = await run("use");
  note(
    "the bot's run ends with every computer call answered",
    /Used the computer: \d+ calls/.test(first.text),
    first,
  );
  note(
    "while it used the computer, the row said Working and the pill named the bot",
    panes.includes("working") && pills.includes("Marlow"),
    { panes, pills },
  );
  const all = posted(0);
  note(
    "a click went down and up",
    all.some((e) => e.type === "down") && all.some((e) => e.type === "up"),
  );
  const typed = all.flatMap((e) => (e.type === "text" && !e.up ? [e.text] : [])).join("");
  note("the computer text was typed", typed === COMPUTER_TEXT, typed);
  note(
    "a scroll went down",
    all.some((e) => e.type === "scroll" && e.dy < 0),
  );
  const fullDrag = all.filter((e) => e.type === "drag").length;
  note("a drag moved with the button down", fullDrag >= 20, fullDrag);
  if (!double) {
    const log = windowLog();
    note(
      "the test window was clicked",
      log.some((e) => e.kind === "click"),
    );
    note(
      "the test window received the typed text",
      log
        .filter((e) => e.kind === "text")
        .map((e) => e.text)
        .join("") === COMPUTER_TEXT,
    );
    note(
      "the test window was scrolled",
      log.some((e) => e.kind === "scroll"),
    );
    note(
      "the test window saw the drag, and its release",
      log.some((e) => e.kind === "drag") && log.at(-1)?.kind === "up",
    );
  }

  // Stop in the middle of a long post: the drag, after five of its moves.
  const from = trace.length;
  const logFrom = windowLog().length;
  stopAtDrag = 5;
  drags = 0;
  const second = await run("stop");
  const stoppedTask = await stopping;
  note(
    "the pill's Stop ends the use and stops the task",
    second.state === "aborted" && String(stoppedTask).includes("computer-check-stop"),
    { ...second, stoppedTask },
  );
  const stopAt = trace.findIndex((t, i) => i >= from && t.kind === "stop");
  const afterStop = trace.slice(stopAt + 1);
  note(
    "the drag ended where Stop came: nothing was posted after it",
    stopAt >= 0 && afterStop.every((t) => t.kind !== "post" || t.refused),
    afterStop.map((t) => t.kind),
  );
  note(
    "what the drag held was let go",
    afterStop.some((t) => t.kind === "release" && t.events!.some((e) => e.type === "up")),
  );
  if (!double) {
    const log = windowLog().slice(logFrom);
    const dragged = log.filter((e) => e.kind === "drag").length;
    note(
      "the test window saw the drag stop part way, then the button let go",
      dragged > 0 && dragged < fullDrag && log.at(-1)?.kind === "up",
      { dragged, of: fullDrag },
    );
  }

  // A drag held across turns (`#computer-hold`): the pill's Stop during its wait lets go of it.
  const holdFrom = trace.length;
  stopAtDrag = 1;
  drags = 0;
  const held = await run("hold", "#computer-hold");
  const heldStop = await stopping;
  const afterHold = trace.slice(holdFrom);
  const stoppedAt = afterHold.findIndex((t) => t.kind === "stop");
  note(
    "Stop during a drag held across turns ends the use and the task, and lets go of the button",
    held.state === "aborted" &&
      String(heldStop).includes("computer-check-hold") &&
      afterHold
        .slice(stoppedAt + 1)
        .some((t) => t.kind === "release" && t.events!.some((e) => e.type === "up")),
    { state: held.state, stoppedTask: heldStop },
  );

  if (!double) {
    // A key is let go only where its press went. The test window is in front, its last click the
    // bot's: a key pressed and let go through one helper reaches it, down and up. Then a key is
    // pressed, that helper ends, and a new one is asked to let it go: it never pressed that key,
    // so it posts its release nowhere, and the window in front sees no release.
    const pause = () => new Promise<void>((done) => setTimeout(done, 1000));
    const guard = { use: "44444444-4444-4444-8444-444444444444", exclude: [process.pid] };
    const from = windowLog().length;
    await base.post({ type: "keydown", key: 11 }, guard);
    await base.release([{ type: "keyup", key: 11 }]);
    await pause();
    const both = windowLog().slice(from);
    note(
      "a key pressed and let go through one helper reaches the window in front, down and up",
      both.some((e) => e.kind === "text") && both.some((e) => e.kind === "key-up"),
      both.map((e) => e.kind),
    );
    const pressed = windowLog().length;
    await base.post({ type: "keydown", key: 0 }, guard);
    await pause();
    const down = windowLog().slice(pressed);
    helper!.close();
    const after = windowLog().length;
    await base.release([{ type: "keyup", key: 0 }]);
    await pause();
    const later = windowLog().slice(after);
    note(
      "a new helper lets go of no key it never pressed: the window in front sees no release",
      down.some((e) => e.kind === "text") && later.every((e) => e.kind !== "key-up"),
      { down: down.map((e) => e.kind), later: later.map((e) => e.kind) },
    );
  }

  if (!double && values["own-pid"]) {
    // The helper's own check, for real: the test window counted as Clawtrate's.
    own.push(Number(values["own-pid"]));
    const logBefore = windowLog().length;
    const third = await run("own");
    note(
      "a click on a window counted as Clawtrate's own is refused by the helper",
      /COMPUTER_REFUSED: that point is on Clawtrate's own window/.test(third.text),
      third,
    );
    note(
      "and nothing reached that window",
      windowLog()
        .slice(logBefore)
        .every((e) => e.kind !== "click" && e.kind !== "text"),
    );
  }
} finally {
  await mac.close();
  helper?.close();
  await admin.close();
}
const failed = findings.filter((f) => !f.ok);
console.log(
  failed.length ? `${failed.length} check(s) failed` : `all ${findings.length} checks passed`,
);
process.exit(failed.length ? 1 : 0);
