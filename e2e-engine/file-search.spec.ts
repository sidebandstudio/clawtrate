// The search palette's Files group on the engine (F-033), where the engine reads one folder a
// connection at a time. The web host's own process, on its engine, runs the desktop app's machines
// runtime over a test profile (kept-check.ts); the machine searched is a real engine in this
// process, paired by a setup code, behind a proxy here that sees each folder read the app sends it
// and can hold the engine's answer to one. Every address is loopback; every name is made up.
import { expect, test, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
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
import { TEMP_PREFIX } from "../e2e/run-record.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { command } from "./seed.ts";

const SECRET = "owner-secret-file-search-check-3b9e";
const NAMES = ["Clover", "Daisy", "Maple", "Pine", "Rowan", "Sage"];

type Read = { id: string; kind: string; payload: Record<string, unknown> };

/** The first whole frame of `buffer` and its text, unmasked; null until it has all come. */
function takeFrame(buffer: Buffer): { length: number; text: string | null } | null {
  if (buffer.length < 2) return null;
  const masked = (buffer[1]! & 0x80) !== 0;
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
  const mask = at;
  if (masked) at += 4;
  if (buffer.length < at + size) return null;
  const payload = Buffer.from(buffer.subarray(at, at + size));
  if (masked) for (let i = 0; i < payload.length; i += 1) payload[i]! ^= buffer[mask + (i % 4)]!;
  return { length: at + size, text: (buffer[0]! & 0x0f) === 1 ? payload.toString("utf8") : null };
}

const parsed = (text: string | null): Record<string, unknown> | null => {
  if (text === null) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/**
 * A proxy in front of the engine at `port`, as the network between: it keeps each read the app
 * sends, and each answer; an answer to a read `hold` takes waits until `release`.
 */
async function watchedProxy(port: number) {
  const reads: Read[] = [];
  const refused: string[] = [];
  let holding: ((read: Read) => boolean) | null = null;
  let held: (() => void)[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = dial(port, "127.0.0.1");
    sockets.add(client).add(upstream);
    client.on("close", () => upstream.destroy()).on("error", () => client.destroy());
    upstream.on("close", () => client.destroy()).on("error", () => upstream.destroy());
    let head: Buffer | null = Buffer.alloc(0);
    let sent = Buffer.alloc(0);
    client.on("data", (chunk: Buffer) => {
      if (head !== null) {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        // To the engine's own address, which it answers alone, and with no compression.
        const lines = head
          .subarray(0, end)
          .toString("latin1")
          .split("\r\n")
          .filter((line) => !/^sec-websocket-extensions:/i.test(line))
          .map((line) => (/^host:/i.test(line) ? `Host: 127.0.0.1:${port}` : line));
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`, "latin1");
        chunk = head.subarray(end + 4);
        head = null;
      }
      if (chunk.length === 0) return;
      upstream.write(chunk);
      sent = Buffer.concat([sent, chunk]);
      for (let frame = takeFrame(sent); frame !== null; frame = takeFrame(sent)) {
        sent = sent.subarray(frame.length);
        const read = parsed(frame.text);
        if (read?.t === "read") reads.push(read as unknown as Read);
      }
    });
    let answer: Buffer | null = Buffer.alloc(0);
    upstream.on("data", (chunk: Buffer) => {
      if (answer === null) answer = chunk;
      else {
        answer = Buffer.concat([answer, chunk]);
        const end = answer.indexOf("\r\n\r\n");
        if (end < 0) return;
        client.write(answer.subarray(0, end + 4));
        answer = answer.subarray(end + 4);
        // Frames from here on.
        const rest = answer;
        answer = null;
        if (rest.length === 0) return;
        chunk = rest;
        pending = Buffer.alloc(0);
      }
      pending = Buffer.concat([pending, chunk]);
      answer = null;
      for (let frame = takeFrame(pending); frame !== null; frame = takeFrame(pending)) {
        const bytes = pending.subarray(0, frame.length);
        pending = pending.subarray(frame.length);
        const given = parsed(frame.text);
        const read = given?.t === "answer" ? reads.find((each) => each.id === given.id) : undefined;
        if (read !== undefined && given?.ok === false) refused.push(String(given.reason));
        const pass = () => void (client.destroyed || client.write(bytes));
        if (read !== undefined && holding?.(read)) held.push(pass);
        else pass();
      }
    });
    let pending = Buffer.alloc(0);
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  return {
    port: (server.address() as AddressInfo).port,
    reads,
    /** What the engine refused, of the reads it was sent. */
    refused,
    /** From now on, each answer to a read `when` takes waits. */
    hold(when: (read: Read) => boolean) {
      holding = when;
    },
    held: () => held.length,
    /** Every answer held goes on, and none is held after. */
    release() {
      holding = null;
      const now = held;
      held = [];
      for (const pass of now) pass();
    },
    /** The network drops: every connection through it ends, and it takes new ones. */
    drop() {
      holding = null;
      held = [];
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((closed) => server.close(() => closed()));
    },
  };
}

/** The machine searched: its engine, its bots, and a garden and an orchard file in each folder. */
async function machine(dir: string) {
  const home = join(dir, "orchard-house");
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: scriptedAgents(),
    env: {},
    computer: { host: "orchard-house", os: "macOS 26.1", arch: "arm64" },
  });
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => owner.state.connection.status, { timeout: 20_000 }).toBe("connected");
  const session = createEngineSession(owner);
  const ids: Record<string, string> = {};
  for (const name of NAMES) {
    const { botId } = await session.apply({
      type: "createBot",
      name,
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Looks after the garden.",
      stamp: { gatewayId: owner.state.connection.gatewayId, target: owner.state.connection.target },
    });
    const folder = join(home, "bots", botId);
    writeFileSync(join(folder, `garden-${name.toLowerCase()}.txt`), "Beds.\n");
    writeFileSync(join(folder, `orchard-${name.toLowerCase()}.txt`), "Trees.\n");
    ids[name] = botId;
  }
  const { code } = (await owner.call("device.code.create", {})) as { code: string };
  return {
    port: engine.port,
    code,
    ids,
    async close() {
      session.dispose();
      owner.stop();
      await engine.close();
    },
  };
}

/** Ends `child`, as a quit does, and waits until it has. */
const quit = (child: ChildProcess) =>
  new Promise<void>((ended) => {
    if (child.exitCode !== null) return ended();
    child.once("exit", () => ended());
    child.kill("SIGTERM");
  });

let record: ReturnType<typeof engineRecord>;
let house: Awaited<ReturnType<typeof machine>>;
let proxy: Awaited<ReturnType<typeof watchedProxy>>;
let host: { child: ChildProcess; url: string };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  record = engineRecord(randomBytes(4).toString("hex"));
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dir);
  house = await machine(dir);
  proxy = await watchedProxy(house.port);
  host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!, {
    env: {
      CLAWTRATE_KEPT_CHECK: join(dir, "profile"),
      CLAWTRATE_KEPT_LINK: engineLink(`127.0.0.1:${proxy.port}`, house.code),
    },
  });
});

test.afterAll(async () => {
  if (host) await quit(host.child);
  await proxy?.close();
  await house?.close();
  if (record) cleanUpEngine(record);
});

const palette = (page: Page) => page.getByTestId("search-palette");
const fileRows = (page: Page) =>
  palette(page).getByTestId("search-group-files").locator('[role="option"][data-kind="file"]');

/** Every file row of the group, once `count` were found: past the first five, behind "Show all". */
async function allFiles(page: Page, count: number) {
  const more = palette(page).getByRole("option", { name: `Show all ${count} files` });
  await expect(more).toBeVisible({ timeout: 20_000 });
  await more.click();
  await expect(fileRows(page)).toHaveCount(count);
  return fileRows(page);
}

/** The searches of folders the machine was sent for `query`, from the `from`th read on. */
const searchesFor = (query: string, from = 0) =>
  proxy.reads
    .slice(from)
    .filter((read) => read.kind === "bot.workspace.search" && read.payload.query === query);

/** The app on the machine, every bot listed, and the palette open with `text` in its field. */
async function searchFor(page: Page, text: string) {
  await page.goto(host.url);
  const list = page.getByTestId("bot-list");
  for (const name of NAMES)
    await expect(list.getByRole("button", { name: new RegExp(`^${name}(,|$)`) })).toBeVisible({
      timeout: 20_000,
    });
  await page.keyboard.press("ControlOrMeta+K");
  await palette(page).getByRole("combobox", { name: "Search" }).fill(text);
}

test("F-033: one search finds every bot's file on the machine, and nothing is refused", async ({
  page,
}) => {
  const from = proxy.reads.length;
  await searchFor(page, "garden");
  const rows = await allFiles(page, NAMES.length);
  for (const name of NAMES)
    await expect(rows.filter({ hasText: `garden-${name.toLowerCase()}.txt` })).toContainText(name);
  await expect(palette(page)).not.toContainText("refused the search");
  expect(searchesFor("garden", from)).toHaveLength(NAMES.length);
  expect(proxy.refused).toEqual([]);
});

test("F-033: a search waits for another view's Files tab on the same connection, then finds every file", async ({
  page,
}) => {
  const from = proxy.reads.length;
  await page.goto(host.url);
  await expect(
    page.getByTestId("bot-list").getByRole("button", { name: /^Sage(,|$)/ }),
  ).toBeVisible({
    timeout: 20_000,
  });
  // Another view's Files tab reads Sage's folder; its answer is held, so the read is still out.
  proxy.hold((read) => read.kind === "bot.workspace");
  const tab = command<{ entries: { name: string }[] }>(host.url, () => ({
    type: "listWorkspace",
    botId: house.ids.Sage,
    path: "",
    offset: 0,
  }));
  await expect.poll(() => proxy.held(), { timeout: 20_000 }).toBe(1);

  await searchFor(page, "orchard");
  await page.waitForTimeout(1_500);
  // While the tab's read is out, no search went: each waits its turn instead of being refused.
  expect(searchesFor("orchard", from)).toEqual([]);
  proxy.release();

  await allFiles(page, NAMES.length);
  expect((await tab).entries.map((entry) => entry.name)).toContain("orchard-sage.txt");
  await expect(palette(page)).not.toContainText("refused the search");
  expect(searchesFor("orchard", from)).toHaveLength(NAMES.length);
  expect(proxy.refused).toEqual([]);
});

test("F-033: a changed query drops the old one's waiting searches, and only the new results show", async ({
  page,
}) => {
  const from = proxy.reads.length;
  proxy.hold((read) => read.kind === "bot.workspace.search" && read.payload.query === "garden");
  await searchFor(page, "garden");
  await expect.poll(() => proxy.held(), { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(1_000);
  // One search at a time: the rest of the batch waits in the palette.
  expect(searchesFor("garden", from)).toHaveLength(1);

  await palette(page).getByRole("combobox", { name: "Search" }).fill("orchard");
  await page.waitForTimeout(1_000);
  proxy.release();

  const rows = await allFiles(page, NAMES.length);
  await expect(rows.filter({ hasText: "garden-" })).toHaveCount(0);
  for (const row of await rows.all()) await expect(row).toContainText("orchard-");
  expect(searchesFor("garden", from)).toHaveLength(1);
  expect(searchesFor("orchard", from)).toHaveLength(NAMES.length);
  expect(proxy.refused).toEqual([]);
});

test("F-033: a palette closed mid-search sends the machine nothing more", async ({ page }) => {
  const from = proxy.reads.length;
  proxy.hold((read) => read.kind === "bot.workspace.search");
  await searchFor(page, "garden");
  await expect.poll(() => proxy.held(), { timeout: 20_000 }).toBe(1);
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  proxy.release();
  await page.waitForTimeout(1_500);
  expect(searchesFor("garden", from)).toHaveLength(1);
});

test("F-033: a connection lost mid-search drops the old queue, and the search runs again once it is back", async ({
  page,
}) => {
  const from = proxy.reads.length;
  proxy.hold((read) => read.kind === "bot.workspace.search");
  await searchFor(page, "orchard");
  await expect.poll(() => proxy.held(), { timeout: 20_000 }).toBe(1);
  const before = searchesFor("orchard", from).length;
  // The machine is lost with one search out and the rest waiting in the palette.
  proxy.drop();
  const rows = await allFiles(page, NAMES.length);
  for (const name of NAMES)
    await expect(rows.filter({ hasText: `orchard-${name.toLowerCase()}.txt` })).toContainText(name);
  // The searches that waited across the drop never went: only the one out (which the client sends
  // again once, as it does any read lost on its way), then the search again.
  expect(before).toBe(1);
  const asked = new Set(searchesFor("orchard", from).map((read) => read.id));
  expect(asked.size).toBe(1 + NAMES.length);
  await expect(palette(page)).not.toContainText("refused the search");
  expect(proxy.refused).toEqual([]);
});
