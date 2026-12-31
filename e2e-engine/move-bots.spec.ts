// Moving a bot from this computer to the one it joined, from Settings › Computers, over two real
// engines of this process: this computer's, served to the page, and "office", which it joined through
// a door the check holds. While the door says office is older, office's welcome leaves out that it
// keeps a routine's files, as an engine from before those does.

import { mkdtempSync, rmSync } from "node:fs";
import { connect as dial, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { joinHome, readWork, setWork } from "../packages/engine/src/work.ts";
import { startComputer } from "./joined-engines.ts";
import { settingsPage } from "./settings-page.ts";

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
    const office = await startComputer(dir, "office", stops);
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
    const here = await startComputer(dir, "studio", stops, work);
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

    await page.goto(await here.serve());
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

    // The refusal names the destination. The bot, routine and file stay here.
    await expect(sheet.getByRole("alert")).toHaveText(
      "The Clawtrate engine on office can't take a file this bot's routine needs.",
      { timeout: 30_000 },
    );
    await expect(sheet.getByTestId("move-bot")).toContainText("Didn't move");
    expect(office.owner.state.bots).toEqual([]);
    expect(here.owner.state.bots.map((bot) => bot.name)).toEqual(["Wren"]);
    await kept();

    // Office is updated: the same bot goes, once a person there allows it.
    door.older = false;
    await sheet.getByRole("button", { name: "Move again" }).click();
    await expect(sheet).toContainText("The move continues once someone approves it on office.", {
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
