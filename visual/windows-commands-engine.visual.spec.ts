// Claude Code and Codex missing on a Windows PC (#8988), and programs too old there (#8992), against approved
// baselines, dark, at 1440 and at phone width: the one command that helps stands open in the row.
import { test } from "@playwright/test";
import type { EngineAgent } from "../packages/core/src/index.ts";
import { contextFor, expect, SIZES } from "./fixture.ts";
import {
  agentRow,
  agents,
  answers,
  calls,
  firstRun,
  picture,
  release,
  row,
} from "./first-run-helpers.ts";

const PC = "this PC";
const LINES = {
  claude: "irm https://claude.ai/install.ps1 | iex",
  codex: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
  opencode: "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1",
};
const onPc = (
  agent: keyof typeof LINES,
  state: EngineAgent["state"],
  more: Partial<EngineAgent> = {},
): EngineAgent =>
  row(agent, state, {
    ...{ canInstall: false, canSignIn: false, installCommand: LINES[agent] },
    ...more,
  });
const STILL =
  "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.";
const FROM_WINGET = {
  programNeeds: "runs",
  updateCommand: "winget upgrade Anthropic.ClaudeCode",
} as const;
/** How it came can't be told, so no command is given. */
const UNTOLD = { programNeeds: "runs" } as const;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Agents on Windows, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#8988: missing, each row leads with its command and says which program it is, with no Get", async ({
      page,
    }) => {
      await firstRun(page, [onPc("claude", "not-found"), onPc("codex", "not-found")], PC);
      for (const [agent, name, app] of [
        ["claude", "Claude Code", "Claude"],
        ["codex", "Codex", "ChatGPT"],
      ] as const) {
        const shown = agentRow(page, agent);
        await expect(shown).toContainText(`Install ${name}`);
        await expect(shown).toContainText(
          `Clawtrate uses ${name}, not the ${app} desktop app. Run this in PowerShell, then press Check again.`,
        );
        await expect(shown.locator("code")).toBeVisible();
        await expect(shown.locator("code")).toHaveText(LINES[agent]);
        await expect(shown.getByRole("button")).toHaveText(["Copy", "Check again"]);
      }
      await picture(page, "missing-on-windows", size.name);
    });

    test("#8992: too old, the command that updates this copy stands open; where it can't be told, Get does; an old copy found again is named", async ({
      page,
    }) => {
      const old = (more: Partial<EngineAgent> = {}) => [
        onPc("claude", "ready", { ...FROM_WINGET, ...more }),
        onPc("opencode", "ready", { ...UNTOLD, ...more }),
      ];
      await firstRun(page, old(), PC);
      const claude = agentRow(page, "claude");
      const openCode = agentRow(page, "opencode");
      await expect(claude).toContainText(
        "Run this in PowerShell to update it, then press Check again.",
      );
      await expect(claude.locator("code")).toBeVisible();
      await expect(claude.locator("code")).toHaveText(FROM_WINGET.updateCommand);
      await expect(claude.getByRole("button")).toHaveText(["Copy", "Check again"]);
      await expect(openCode.locator("code")).toHaveCount(0);
      await expect(openCode.getByRole("button")).toHaveText(["Get OpenCode", "Check again"]);
      await picture(page, "too-old-on-windows", size.name);

      // As the engine does it: each row says it looks until the look is over.
      await answers(page, { refreshAccounts: "hold" });
      for (const [index, shown] of [claude, openCode].entries()) {
        await expect(shown.getByText(STILL)).toHaveCount(0);
        await shown.getByRole("button", { name: "Check again" }).click();
        await agents(page, old({ state: "looking" }), PC);
        await release(page, "refreshAccounts", undefined);
        await agents(page, old({ sameCopy: true }), PC);
        await expect(shown).toContainText(STILL);
        expect(await calls(page)).toHaveLength(index + 1);
      }
      await picture(page, "still-old-on-windows", size.name);
    });
  });
}
