// A bot's computer tool on a development gateway, end to end through this computer's node
// (packages/core/src/computer-node.ts): an admin connection asks the gateway for a node-only setup
// code, the node pairs on a key of its own and declares the Computer Use pair, and a seeded bot's
// scripted `#computer` run takes a screenshot, clicks, types, scrolls and drags through OpenClaw's
// own `computer` tool. A second run is stopped in the middle of its drag, as the pill's Stop does,
// and with `--own-pid` a third finds the test window counted as Clawtrate's own and is refused.
//
//   node e2e-packaged/computer/check.ts --instance <name> --hands double
//   node e2e-packaged/computer/check.ts --instance <name> --hands <helper> --window-log <file> --own-pid <pid>
//
// The instance is started first with `--with-computer`. `double` captures, clicks and types
// nothing: its screenshot is a blank JPEG of the asked size and its posts are recorded. A helper
// path drives this computer for real, and the test window (test-window.swift) records what reached
// it: only on a GitHub-hosted Mac, never on a person's own.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import {
  startComputerNode,
  ThisComputer,
  type Display,
  type HandEvent,
  type Hands,
} from "../../packages/core/src/computer-node.ts";
import type { KeyValueStore, WebSocketLike } from "../../packages/core/src/host.ts";
import {
  createPemSigner,
  helperHands,
  newDeviceKeyPem,
} from "../../packages/core/src/node/index.ts";
import { openInstance, openOperator, readDevConnection } from "../../tools/dev-gateway/src/cli.ts";
import { COMPUTER_TEXT } from "../../tools/dev-gateway/src/scenarios.ts";

const { values } = parseArgs({
  options: {
    instance: { type: "string" },
    hands: { type: "string" },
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

/** A blank picture as a real JPEG of the asked size, made by `sips`: nothing on screen is read. */
function blankJpeg(width: number, height: number, dir: string): string {
  const row = Buffer.alloc(1 + width * 3, 0x60);
  row[0] = 0;
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const input = join(dir, `${width}x${height}.png`);
  const output = join(dir, `${width}x${height}.jpg`);
  writeFileSync(input, png);
  execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", input, "--out", output], {
    stdio: "ignore",
  });
  return readFileSync(output).toString("base64");
}

function doubleHands(dir: string): Hands {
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
      if (!pictures.has(key)) pictures.set(key, blankJpeg(width, height, dir));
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

const scratch = mkdtempSync(join(tmpdir(), "clawtrate-computer-check-"));
const inst = openInstance(values.instance);
const connection = readDevConnection(inst.connectionFile);
if (!connection) throw new Error(`instance ${values.instance} is not running`);
const admin = await openOperator(
  inst,
  "Clawtrate computer check",
  ["operator.admin", "operator.read", "operator.write", "operator.pairing"],
  ["tool-events"],
);

const double = values.hands === "double" ? doubleHands(scratch) : null;
const helper = double ? null : helperHands(values.hands);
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
      void computer.stop();
    }
    return done;
  },
  release: async (events) => {
    trace.push({ kind: "release", events });
    await base.release(events);
  },
};
const own = [process.pid];
const computer = new ThisComputer({ hands, ownPids: () => own });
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

let node: { stop(): void } | null = null;
try {
  const code = rec(
    await admin.request("device.pair.setupCode", {
      bootstrapProfile: "node",
      includeQr: false,
      publicUrl: connection.url,
    }),
  );
  note("an admin connection gets a node-only setup code", typeof code.setupCode === "string", {
    access: code.access,
  });
  const pem = newDeviceKeyPem();
  const signer = createPemSigner(async () => pem);
  const connected = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the node did not connect in 30 s")), 30_000);
    node = startComputerNode({
      url: connection.url,
      createSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
      signer,
      storage: memoryStore(),
      displayName: "Clawtrate computer check",
      version: "0.0.0",
      computer,
      generation: randomUUID(),
      setupCode: String(code.setupCode),
      onState: (state) => {
        if (state === "connected") {
          clearTimeout(timer);
          resolve();
        }
        if (state === "pairing-refused") reject(new Error("the gateway refused the node"));
      },
    });
  });
  await connected;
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

  const run = async (label: string) => {
    const key = `agent:marlow:computer-check-${label}-${Date.now()}`;
    const sent = rec(await admin.send(key, `#computer ${values.points}`));
    const end = await admin.terminal(String(sent.runId), 180_000);
    const text = JSON.stringify(end.message ?? end).slice(0, 400);
    return { state: end.state, text };
  };

  const first = await run("use");
  note(
    "the bot's run ends with every computer call answered",
    /Used the computer: \d+ calls/.test(first.text),
    first,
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
  note(
    "Stop ends the use: the run's later calls are refused as stopped",
    /COMPUTER_EXECUTION_CLOSED/.test(second.text),
    second,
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
  (node as { stop(): void } | null)?.stop();
  helper?.close();
  await admin.close();
  rmSync(scratch, { recursive: true, force: true });
}
const failed = findings.filter((f) => !f.ok);
console.log(
  failed.length ? `${failed.length} check(s) failed` : `all ${findings.length} checks passed`,
);
process.exit(failed.length ? 1 : 0);
