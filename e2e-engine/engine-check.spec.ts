// The desktop app checks it reached the engine it was paired with before it sends its code or its
// sign-in: a setup link, and the computer it saved over two more starts of the app. The web host's
// own process runs the desktop app's machines runtime over a test profile (kept-check.ts); each
// engine is a real one in this process, at a made-up address that leads to a road here, which a test
// turns to another engine. Every address is loopback; every name is made up.
import { expect, test } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { connect as dial, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { TEMP_PREFIX } from "../e2e/run-record.ts";
import {
  createEngineClient,
  createEngineSession,
  engineLink,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

const SECRET = "owner-secret-e2e-engine-check-made-up-2f80";
const HOST = "studio.example";

/** An engine with a key of its own and one bot, and its owner there. */
async function engineIn(home: string, bot: string) {
  const engine = await startEngine({
    home,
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
  await expect.poll(() => owner.state.connection.status).toBe("connected");
  const session = createEngineSession(owner);
  const { gatewayId, target } = owner.state.connection;
  await session.apply({
    type: "createBot",
    name: bot,
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps the studio's photos.",
    stamp: { gatewayId, target },
  });
  return {
    port: engine.port,
    owner,
    async close() {
      session.dispose();
      owner.stop();
      await engine.close();
    },
  };
}

/** What `HOST` leads to: `to` is the port there now, and `asked` the page of each connection. */
async function roadTo(to: number) {
  const road = { to, asked: [] as string[] };
  const sockets = new Set<Socket>();
  const server = createServer((near) => {
    const far = dial(road.to, "127.0.0.1");
    near.once("data", (first) => road.asked.push(String(first).split(" ")[1]!));
    for (const [one, other] of [
      [near, far],
      [far, near],
    ] as const) {
      sockets.add(one);
      one.on("error", () => one.destroy()).on("close", () => other.destroy());
      one.pipe(other);
    }
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  return Object.assign(road, {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((closed) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => closed());
      }),
  });
}

/** Ends `child`, as a quit does, and waits until it has. */
const quit = (child: ChildProcess) =>
  new Promise<void>((ended) => {
    if (child.exitCode !== null) return ended();
    child.once("exit", () => ended());
    child.kill("SIGTERM");
  });

test("#4551: a setup link and the computer it saved go only to the engine that shows its key, and a computer that shows another stays with its bots until it shows its own", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const record = engineRecord(randomBytes(4).toString("hex"));
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dir);
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  const studio = await engineIn(join(dir, "studio"), "Ada");
  const another = await engineIn(join(dir, "another"), "Bea");
  const road = await roadTo(studio.port);
  const env = {
    CLAWTRATE_KEPT_CHECK: join(dir, "profile"),
    CLAWTRATE_KEPT_ROAD: String(road.port),
  };
  let child: ChildProcess | null = null;
  try {
    const { code } = (await studio.owner.call("device.code.create", { host: HOST })) as {
      code: string;
    };
    const link = engineLink(HOST, code, undefined, studio.owner.engineKey!);
    const first = await startEngineHost(record, staticDir, {
      env: { ...env, CLAWTRATE_KEPT_LINK: link },
    });
    child = first.child;
    await page.goto(first.url);
    const ada = page.getByRole("button", { name: /^Ada\b/ }).first();
    await expect(ada).toBeVisible();
    expect(new Set(road.asked)).toEqual(new Set(["/key"]));
    await page.goto("about:blank");
    await quit(first.child);

    // Another engine at its address, as the app starts.
    // An engine answers at an address only once a code was made for it.
    await another.owner.call("device.code.create", { host: HOST });
    road.to = another.port;
    road.asked.length = 0;
    const second = await startEngineHost(record, staticDir, { env });
    child = second.child;
    await page.goto(second.url);
    await expect(page.getByText("studio shows a new key").first()).toBeVisible();
    await expect(ada).toBeVisible();
    expect(new Set(road.asked)).toEqual(new Set(["/key"]));
    expect(await another.owner.read("devices.list", {})).toEqual([]);
    // What to do is on its page, which the line over the chat opens.
    await page.getByRole("button", { name: "Open computer settings" }).click();
    await expect(page.getByTestId("machine-page")).toContainText("studio shows a new key");
    await page.goto(second.url);
    await expect(page.getByText("studio shows a new key").first()).toBeVisible();

    // Its own again: the app connects by itself, with the session it kept.
    road.to = studio.port;
    await expect(page.getByText("studio shows a new key")).toHaveCount(0, { timeout: 45_000 });
    await expect(ada).toBeVisible();
    expect(await studio.owner.read("devices.list", {})).toHaveLength(1);
  } finally {
    if (child) await quit(child);
    await road.close();
    await studio.close();
    await another.close();
    cleanUpEngine(record);
  }
});
