// The app quit and started again, in a fresh process, on a machine it kept the last view of. The
// web host's own process, on its engine, runs the desktop app's machines runtime over a test profile
// (kept-check.ts, the web host's entry only); the other machine is a real engine in this process,
// paired by a setup code, behind a proxy here that holds its answers. The host is stopped and a new
// one started on the same profile and port while the machine is held, then its bot list and the
// chat come one after the other. Every address is loopback; every name is made up.
import { expect, test, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { connect as dial, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import {
  createEngineClient,
  createEngineSession,
  engineLink,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { TEMP_PREFIX } from "../e2e/run-record.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

const SECRET = "owner-secret-kept-view-check-71ac";
const DRAFT = "Can you draft those four?";
const READ_AT = 3;

const until = (state: () => ClawtrateState, pick: (state: ClawtrateState) => boolean) =>
  expect.poll(() => pick(state()), { timeout: 20_000 }).toBe(true);

/** A gate that holds until released. */
const gate = () => {
  const held = Promise.withResolvers<void>();
  return { open: held.promise, release: () => held.resolve() };
};

/** The next whole frame the engine sent, and the kind its text names; null until it has come. */
function nextFrame(buffer: Buffer): { length: number; kind: string } | null {
  if (buffer.length < 2) return null;
  let size = buffer[1]! & 0x7f;
  let at = 2;
  if (size === 126) {
    if (buffer.length < 4) return null;
    size = buffer.readUInt16BE(2);
    at = 4;
  } else if (size === 127) {
    if (buffer.length < 10) return null;
    size = Number(buffer.readBigUInt64BE(2));
    at = 10;
  }
  if (buffer.length < at + size) return null;
  let kind = "";
  if ((buffer[0]! & 0x0f) === 1)
    try {
      kind =
        (JSON.parse(buffer.subarray(at, at + size).toString("utf8")) as { t?: string }).t ?? "";
    } catch {
      // Not a frame of the engine's: passed as it is.
    }
  return { length: at + size, kind };
}

/**
 * A proxy in front of the engine at `port`, as the network between: while held, a connection is
 * taken and nothing more (no answer comes); then the engine's bot list waits for `bots`, and a
 * chat's history for `history`, each frame in its order.
 */
async function heldProxy(port: number) {
  let gates = { ssh: gate(), bots: gate(), history: gate() };
  const openAll = () => Object.values(gates).forEach((each) => each.release());
  openAll();
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const { ssh, bots, history } = gates;
    sockets.add(client);
    const early: Buffer[] = [];
    const hold = (chunk: Buffer) => void early.push(chunk);
    client.on("data", hold).on("error", () => client.destroy());
    void ssh.open.then(() => {
      if (client.destroyed) return;
      const upstream = dial(port, "127.0.0.1");
      sockets.add(upstream);
      client.off("data", hold);
      // The request as a forward delivers it: to the engine's own address, which it answers alone.
      let request = Buffer.concat(early);
      let sent = false;
      const toEngine = (chunk: Buffer) => {
        if (sent) return void upstream.write(chunk);
        request = Buffer.concat([request, chunk]);
        const end = request.indexOf("\r\n\r\n");
        if (end < 0) return;
        sent = true;
        const head = request
          .subarray(0, end)
          .toString("latin1")
          .replace(/^host:.*$/im, `Host: 127.0.0.1:${port}`);
        upstream.write(Buffer.concat([Buffer.from(head, "latin1"), request.subarray(end)]));
      };
      toEngine(Buffer.alloc(0));
      client.on("data", toEngine).on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy()).on("error", () => client.destroy());
      let buffer = Buffer.alloc(0);
      let answered = false;
      let order = Promise.resolve();
      const pass = (bytes: Buffer, after: Promise<void>) =>
        (order = order
          .then(() => after)
          .then(() => void (client.destroyed || client.write(bytes))));
      upstream.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (!answered) {
          const end = buffer.indexOf("\r\n\r\n");
          if (end < 0) return;
          answered = true;
          pass(buffer.subarray(0, end + 4), Promise.resolve());
          buffer = buffer.subarray(end + 4);
        }
        for (let frame = nextFrame(buffer); frame !== null; frame = nextFrame(buffer)) {
          const bytes = buffer.subarray(0, frame.length);
          buffer = buffer.subarray(frame.length);
          pass(
            bytes,
            frame.kind === "shell"
              ? bots.open
              : frame.kind.startsWith("task.")
                ? history.open
                : Promise.resolve(),
          );
        }
      });
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  return {
    port: (server.address() as AddressInfo).port,
    /** From now on: nothing answers until each gate is released. */
    hold() {
      gates = { ssh: gate(), bots: gate(), history: gate() };
      return gates;
    },
    close() {
      openAll();
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((closed) => server.close(() => closed()));
    },
  };
}

/** The other machine: its engine, Ada, and a chat long enough to read part way. */
async function studio(dir: string) {
  const engine = await startEngine({
    home: join(dir, "studio"),
    ownerSecret: SECRET,
    agents: scriptedAgents(),
    env: {},
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
  });
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(
    () => owner.state,
    (state) => state.connection.status === "connected",
  );
  const session = createEngineSession(owner);
  const stamp = () => ({
    gatewayId: owner.state.connection.gatewayId,
    target: owner.state.connection.target,
  });
  const { botId } = await session.apply({
    type: "createBot",
    name: "Ada",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps the studio's photos.",
    stamp: stamp(),
  });
  const line = (at: number) =>
    `Photo set ${at}: ${"the light was soft and the frames are sharp enough to print. ".repeat(6)}`;
  const { key } = await session.apply({
    type: "createTask",
    botId,
    text: line(0),
    label: "Spring gallery",
  });
  for (let at = 1; at < 8; at++) {
    await until(
      () => owner.state,
      (state) =>
        (state.transcripts[key]?.items.filter((item) => item.role === "assistant").length ?? 0) >=
          at && !state.transcripts[key]!.runs.some((run) => run.state === "running"),
    );
    await session.apply({
      type: "sendMessage",
      key,
      text: line(at),
      mode: "auto",
      attachmentIds: [],
    });
  }
  await until(
    () => owner.state,
    (state) =>
      (state.transcripts[key]?.items.filter((item) => item.role === "assistant").length ?? 0) >= 8,
  );
  const { code } = (await owner.call("device.code.create", {})) as { code: string };
  return {
    port: engine.port,
    code,
    async close() {
      session.dispose();
      owner.stop();
      await engine.close();
    },
  };
}

/** Where the turn `item` is drawn from the transcript's reading line, and whether it is in view. */
const place = (page: Page, item: string) =>
  page.evaluate((item) => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
    const turn = scroller.querySelector(`[data-item="${CSS.escape(item)}"]`);
    if (turn === null) return null;
    const box = scroller.getBoundingClientRect();
    const inner = scroller.firstElementChild!;
    const line = box.top + (Number.parseFloat(getComputedStyle(inner).paddingTop) || 0);
    const top = turn.getBoundingClientRect().top;
    return { offset: Math.round(top - line), inView: top >= box.top && top < box.bottom };
  }, item);

/** Ends `child`, as a quit does, and waits until it has. */
const quit = (child: ChildProcess) =>
  new Promise<void>((ended) => {
    if (child.exitCode !== null) return ended();
    child.once("exit", () => ended());
    child.kill("SIGTERM");
  });

test("F-003 F-104: a fresh process reopens the kept chat where it was read, held, then live", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const run = randomBytes(4).toString("hex");
  const record = engineRecord(run);
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dir);
  const profile = join(dir, "profile");
  const machine = await studio(dir);
  const proxy = await heldProxy(machine.port);
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  const children: ChildProcess[] = [];
  try {
    // The first start: paired by the setup code, the chat opened and read part way.
    const first = await startEngineHost(record, staticDir, {
      env: {
        CLAWTRATE_KEPT_CHECK: profile,
        CLAWTRATE_KEPT_LINK: engineLink(`127.0.0.1:${proxy.port}`, machine.code),
      },
    });
    children.push(first.child);
    const port = Number(new URL(first.url).port);
    await page.goto(first.url);
    await page.getByRole("button", { name: /^Spring gallery/ }).click();
    const turns = page.getByTestId("transcript-turn");
    await expect(turns).toHaveCount(16);
    const item = (await turns.nth(READ_AT * 2).getAttribute("data-item"))!;
    await page.evaluate((item) => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const turn = scroller.querySelector(`[data-item="${CSS.escape(item)}"]`)!;
      const inner = scroller.firstElementChild!;
      const line =
        scroller.getBoundingClientRect().top +
        (Number.parseFloat(getComputedStyle(inner).paddingTop) || 0);
      scroller.scrollTop += turn.getBoundingClientRect().top - line - 30;
    }, item);
    const read = (await place(page, item))!;
    expect(read.inView).toBe(true);
    // Its place goes to the host when the reader stops; the host keeps it a moment later.
    await page.waitForTimeout(2_500);
    await page.goto("about:blank");
    await quit(first.child);

    // The machine held. A fresh process on the same profile and port: a window opened at once.
    const gates = proxy.hold();
    await page.addInitScript(() => {
      const seen = new Set<string>();
      (window as unknown as { covers: Set<string> }).covers = seen;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="other-screen"]')) seen.add("loader");
        if (document.querySelector('[aria-label="Loading conversation"]')) seen.add("skeleton");
        // The calm wait over the kept chat is no cover: a warning is.
        const strip = document.querySelector(".status-strip:not([data-scene])");
        if (strip) seen.add(`strip: ${strip.textContent}`);
        if (document.body?.textContent?.includes("Loading your bots")) seen.add("loader");
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    const started = performance.now();
    const second = await startEngineHost(record, staticDir, {
      env: { CLAWTRATE_KEPT_CHECK: profile },
      port,
    });
    children.push(second.child);
    await page.goto(second.url);
    const field = page.getByTestId("composer-input");
    await expect(field).toBeEditable();
    await expect(page.locator(`[data-item="${item}"]`)).toBeVisible();
    const usable = Math.round(performance.now() - started);
    const reopened = (await place(page, item))!;
    expect(reopened.inView).toBe(true);
    expect(Math.abs(reopened.offset - read.offset)).toBeLessThanOrEqual(2);
    // While the machine is held, the rail's foot says the strip's wait.
    await expect(
      page.getByRole("button", { name: /^studio, (still )?connecting to studio\./ }),
    ).toBeVisible();
    await field.pressSequentially(DRAFT);
    await expect(page.getByTestId("send")).toBeDisabled();

    // The machine answers, then its bot list, then the chat: each a moment after the last.
    const answered = performance.now();
    gates.ssh.release();
    await page.waitForTimeout(1_000);
    gates.bots.release();
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId("send")).toBeDisabled();
    gates.history.release();
    await expect(page.getByRole("button", { name: /^studio, running\./ })).toBeVisible();
    const live = Math.round(performance.now() - started);
    const fromAnswer = Math.round(performance.now() - answered);
    await expect(field).toHaveValue(DRAFT);
    await expect(field).toBeFocused();
    await expect(page.getByTestId("send")).toBeEnabled();
    const after = (await place(page, item))!;
    expect(after.inView).toBe(true);
    expect(Math.abs(after.offset - read.offset)).toBeLessThanOrEqual(2);
    expect([
      ...(await page.evaluate(() => [...(window as unknown as { covers: Set<string> }).covers])),
    ]).toEqual([]);
    console.log(
      `fresh process, machine held: usable chat ${usable} ms after the process started; live answer ${live} ms after it (${fromAnswer} ms after the machine answered, the list and chat each held 1 s)`,
    );
  } finally {
    for (const child of children) await quit(child);
    await proxy.close();
    await machine.close();
    cleanUpEngine(record);
  }
});
