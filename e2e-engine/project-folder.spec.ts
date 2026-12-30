// The web host takes the path as on another computer. Only the scripted engine looks there.
import { expect, test } from "@playwright/test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";

test("#8115: preview a project, undo the choice and create once with the reviewed words even after the file changes", async ({
  page,
}) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "project-bot-")));
  const project = join(root, "Garden");
  const home = join(root, "engine");
  const stops: (() => Promise<unknown>)[] = [];
  try {
    mkdirSync(project);
    const file = join(project, "AGENTS.md");
    writeFileSync(file, "Check the forecast.\n@~/other\u200b");
    writeFileSync(join(project, "README.md"), "Plan what to plant.");
    const agents = new Map(
      [...scriptedAgents()].map(([kind, agent]) => [
        kind,
        { ...agent, look: async () => ({ found: true as const, signedIn: true }) },
      ]),
    );
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { home, agents, env: {}, importFrom: { home: root, env: {} } },
    })) as EngineHostRuntime;
    stops.push(() => runtime.stop());
    const accessToken = createAccessToken();
    const host = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "localhost",
      port: 0,
      accessToken,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const { port } = host.server.address() as AddressInfo;
    await page.goto(`http://localhost:${port}/?token=${accessToken}`);
    await page
      .getByTestId("first-run")
      .getByRole("button", { name: "Set up your first bot" })
      .click();
    const dialog = page.getByTestId("new-bot");
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const job = dialog.getByRole("textbox", { name: "What is it for?" });
    const instructions = dialog.getByRole("textbox", { name: "Instructions" });
    const choose = async () => {
      await dialog.getByRole("button", { name: "From a folder" }).click();
      const path = dialog.getByRole("textbox", { name: /Folder path on/ });
      await path.fill(project);
      await path.press("Enter");
      await expect(instructions).toBeVisible();
    };
    await choose();
    await expect(name).toHaveValue("Garden");
    await expect(job).toHaveValue("Plan what to plant.");
    await expect(instructions).toHaveValue(/Check the forecast\.\n`@~\/other`/);
    await dialog.getByRole("button", { name: "Undo folder choice" }).click();
    await expect(instructions).toHaveCount(0);
    await expect(job).toHaveValue("");
    await name.fill("Fern");
    await choose();
    await expect(name).toHaveValue("Fern");
    const reviewed = (await instructions.inputValue()) + "\nCheck the soil.";
    await instructions.fill(reviewed);
    expect(readdirSync(join(home, "bots"))).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("Check the forecast.\n@~/other\u200b");
    writeFileSync(file, "Changed after review.");
    await dialog.getByRole("radio", { name: /^Codex(,|$)/ }).click();
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    const bots = readdirSync(join(home, "bots"));
    expect(bots).toHaveLength(1);
    const made = join(home, "bots", bots[0]!);
    expect(readFileSync(join(made, "AGENTS.md"), "utf8")).toBe(reviewed);
    expect(readFileSync(join(made, "SOUL.md"), "utf8").trim()).toBe("Plan what to plant.");
    expect(readFileSync(file, "utf8")).toBe("Changed after review.");
    expect(readdirSync(project).sort()).toEqual(["AGENTS.md", "README.md"]);
  } finally {
    for (const stop of stops) await stop();
    rmSync(root, { recursive: true, force: true });
  }
});
