// Moving a bot from this computer to the one it joined, from Settings › Computers, over two real
// engines of this process: this computer's, served to the page, and "office", which it joined through
// a door the check holds. While the door says office is older, office's welcome leaves out that it
// keeps a routine's files, as an engine from before those does.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { connect as dial, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  createEngineClient,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine, type Engine } from "../packages/engine/src/index.ts";
import { joinHome, readWork, setWork } from "../packages/engine/src/work.ts";
import { settingsPage } from "./settings-page.ts";

/** The scripted agents, each found on its computer and signed in. */
const agents = new Map(
  [...scriptedAgents()].map(([kind, adapter]) => [
    kind,
    { ...adapter, look: async () => ({ found: true as const, signedIn: true }) },
  ]),
);

/** Both engines' owner, made up for this run. */
const SECRET = randomBytes(32).toString("base64url");

/** The engine's owner, once it is let in. */
async function ownerOf(engine: Engine): Promise<EngineClient> {
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => owner.state.connection.status).toBe("connected");
  return owner;
}

/**
 * A port in front of the engine at `port`, for the computer that joins it. `older` hides that the
 * engine keeps a routine's files: its welcome names something else of the same length, so every
 * frame stays whole.
 */
async function doorTo(port: number) {
  const open = new Set<Socket>();
  const door = { address: "", older: true, close: async () => {} };
  const server = createServer((near) => {
    const far = dial(port, "127.0.0.1");
    const end = () => {
      near.destroy();
      far.destroy();
    };
    for (const socket of [near, far]) {
      open.add(socket);
      socket.on("error", end).on("close", () => {
        open.delete(socket);
        end();
      });
    }
    // The engine answers only to its own address: the first request names it.
    near.once("data", (first) => {
      const asked = (first as Buffer)
        .toString("latin1")
        .replace(door.address.slice(5), `127.0.0.1:${port}`);
      far.write(Buffer.from(asked, "latin1"));
      near.pipe(far);
    });
    far.on("data", (chunk) => {
      const said = (chunk as Buffer)
        .toString("latin1")
        .replace('"routineFiles":true', '"notKnownHere":true');
      near.write(door.older ? Buffer.from(said, "latin1") : chunk);
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  door.address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  door.close = () =>
    new Promise<void>((closed) => {
      for (const socket of open) socket.destroy();
      server.close(() => closed());
    });
  return door;
}

/** The bot's routines as the engine has them, each whole, with the files it keeps. */
async function routinesOf(owner: EngineClient, botId: string): Promise<unknown[]> {
  const { checkIns } = (await owner.read("checkins.list", { botId, limit: 200 })) as {
    checkIns: { id: string }[];
  };
  return Promise.all(checkIns.map(({ id }) => owner.read("checkin.get", { checkInId: id })));
}

test("#7347: a bot whose routine needs a file stays here, routine and file with it, while the computer it would move to is too old for the file, and moves once that one is updated", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), "move-bots-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const start = async (name: string, more: { workHome?: string } = {}) => {
      const engine = await startEngine({
        home: join(dir, name),
        ownerSecret: SECRET,
        agents,
        env: {},
        remoteTurns: true,
        computer: { host: name, os: "test", arch: "arm64" },
        ...more,
      });
      stops.unshift(() => engine.close());
      const owner = await ownerOf(engine);
      stops.unshift(async () => owner.stop());
      return { engine, owner };
    };
    const office = await start("office");
    const door = await doorTo(office.engine.port);
    stops.unshift(() => door.close());
    // This computer joins office with a code made there, as `clawtrate-engine work join` does.
    const work = join(dir, "work");
    setWork(work, { on: true });
    const { code } = (await office.owner.call("machine.code.create", {})) as { code: string };
    const { engineId } = office.engine;
    await joinHome(work, { address: door.address, engineId }, code, "studio");
    const machineId = readWork(work).home!.id;

    // Here: Wren, with a routine that reads a file the person gave it.
    const here = await start("studio", { workHome: work });
    const made = await here.owner.command("bot.create", {
      name: "Wren",
      job: "Plans the day.",
      agent: "codex",
    });
    const wren = made.made[0]!;
    await expect.poll(() => here.owner.state.bots.map((bot) => bot.id)).toEqual([wren]);
    const mainOf = () => here.owner.state.tasksByBot[wren]?.find((task) => task.isMain)?.key;
    await expect.poll(mainOf).toBeDefined();
    const plan = Buffer.from("Water the beds first.\n");
    const { uploadId } = (await here.owner.call("file.put.begin", {
      taskId: mainOf(),
      name: "plan.txt",
      size: plan.length,
      type: "text/plain",
      routine: true,
    })) as { uploadId: string };
    const bytes = plan.toString("base64");
    await here.owner.call("file.put.piece", { uploadId, offset: 0, bytes });
    const { fileId } = (await here.owner.call("file.put.end", { uploadId })) as { fileId: string };
    await here.owner.command("checkin.create", {
      botId: wren,
      name: "Morning",
      text: "Plan the day from the file.",
      schedule: { kind: "cron", expression: "30 7 1 * *", timeZone: "UTC" },
      files: [fileId],
    });
    const file = { name: "plan.txt", type: "text/plain", size: plan.length };
    const kept = async () =>
      expect(await routinesOf(here.owner, wren)).toMatchObject([
        { name: "Morning", enabled: true, files: [file] },
      ]);
    await kept();

    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: {
        port: here.engine.port,
        ownerSecret: SECRET,
        engineId: here.engine.engineId,
        dropped() {},
      },
    })) as EngineHostRuntime;
    stops.unshift(() => runtime.stop());
    const accessToken = createAccessToken();
    const host = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const { port } = host.server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/?token=${accessToken}`);
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Wren(,|$)/ }),
    ).toBeVisible();

    // Settings › Computers › this computer › Move bots.
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();
    await settings.locator('[data-machine="here"] .mh-open').click();
    await settings.getByRole("button", { name: /^Move bots/ }).click();
    const sheet = page.getByTestId("move-bots");
    await expect(sheet.getByTestId("move-choose")).toHaveText(["Wren"]);
    await sheet.getByRole("button", { name: "Move 1 bot" }).click();

    // Refused before anything goes, with what to do about it.
    await expect(sheet.getByRole("alert")).toHaveText(
      "A routine needs a file. Update Clawtrate on office before moving this bot.",
      { timeout: 30_000 },
    );
    await expect(sheet.getByTestId("move-bot")).toContainText("Didn't move");
    expect(office.owner.state.bots).toEqual([]);
    expect(here.owner.state.bots.map((bot) => bot.name)).toEqual(["Wren"]);
    await kept();

    // Office is updated: the same bot goes, once a person there allows it.
    door.older = false;
    await sheet.getByRole("button", { name: "Move again" }).click();
    await expect(sheet).toContainText("Allow it on office, in its Settings › Computers.", {
      timeout: 30_000,
    });
    await office.owner.call("machine.move.allow", { machineId, bots: 1 });
    await expect(sheet).toContainText("1 bot is on office", { timeout: 30_000 });
    await expect.poll(() => office.owner.state.bots.map((bot) => bot.name)).toEqual(["Wren"]);
    // Its routine there names the file as missing, so it waits for it instead of running without.
    expect(await routinesOf(office.owner, office.owner.state.bots[0]!.id)).toMatchObject([
      { name: "Morning", files: [{ name: "plan.txt", lost: true }] },
    ]);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});
