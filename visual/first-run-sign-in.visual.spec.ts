// The engine's first-run page as a sign-in goes, dark, at 1440 and at phone width: what stays in
// view while one waits, and where Check again goes. Its checks name parity rows, so each runs at
// every width this file registers, and none is skipped.
import { test } from "@playwright/test";
import { contextFor, expect, SIZES } from "./fixture.ts";
import { agentRow, agents, calls, engineStamp, firstRun, row } from "./first-run-sign-in.ts";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-474: waiting on this PC keeps Cancel beside Claude Code and a separate Codex sign-in", async ({
      page,
    }) => {
      const codex = row("codex", "not-signed-in");
      await firstRun(page, [row("claude", "not-signed-in"), codex], "this PC");
      const claude = agentRow(page, "claude");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await agents(page, [row("claude", "not-signed-in", { signingIn: true }), codex], "this PC");
      await expect(claude).toContainText("Installed");
      await expect(claude).toContainText("Waiting for Claude Code");
      const cancel = claude.getByRole("button", { name: "Cancel" });
      await expect(cancel).toBeInViewport({ ratio: 1 });
      await expect(agentRow(page, "codex").getByRole("button", { name: "Sign in" })).toBeInViewport(
        { ratio: 1 },
      );
      await cancel.click();
      const stamp = await engineStamp(page);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", stamp },
        { type: "stopAgentSignIn", agent: "claude", stamp },
      ]);
    });

    test("F-753 F-757: Check again targets each manual setup row on the selected engine", async ({
      page,
    }) => {
      const manual = { canSignIn: false, canInstall: false };
      const shown = await firstRun(
        page,
        [
          row("claude", "ready"),
          row("codex", "not-signed-in"),
          row("opencode", "not-signed-in", { ...manual, signInCommand: "opencode auth login" }),
          row("kiro", "not-found", manual),
          row("copilot", "not-found", manual),
        ],
        "studio",
        false,
      );
      await expect(agentRow(page, "opencode")).toContainText("opencode auth login");
      await expect(agentRow(page, "kiro")).toHaveCount(0);
      await shown.getByRole("button", { name: "More agents" }).click();
      const stamp = await engineStamp(page);
      const manualAgents = ["opencode", "kiro", "copilot"];
      for (const agent of manualAgents)
        await agentRow(page, agent).getByRole("button", { name: "Check again" }).click();
      expect(await calls(page)).toEqual(
        manualAgents.map((again) => ({ type: "refreshAccounts", again, stamp })),
      );
    });
  });
}
