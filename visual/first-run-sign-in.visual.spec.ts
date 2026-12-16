// The engine's first-run page as a sign-in goes, dark, at 1440 and at phone width: what stays in
// view while one waits, where Check again goes, and a start the connection cut off. Its checks name
// parity rows, so each runs at every width this file registers, and none is skipped.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, SIZES } from "./fixture.ts";
import {
  agentRow,
  agents,
  calls,
  drop,
  engineStamp,
  firstRun,
  row,
  welcome,
} from "./first-run-sign-in.ts";

/**
 * Lose the start's answer, then lose the next connection before its stop can go out.
 */
async function cutOffNextStart(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      agentCut: (() => void) | undefined;
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    const cuts = ["signInAgent", "stopAgentSignIn"];
    host.clawtrateFixture.invoke = (command) => {
      if (command.type !== cuts[0]) return invoke(command);
      cuts.shift();
      // Through the held answer, so the call is kept as the others are.
      void invoke(command);
      return new Promise((_resolve, reject) => {
        host.agentCut = () => {
          if (command.type === "stopAgentSignIn")
            return reject(new Error("Not connected to the engine."));
          const error = new Error("The engine didn't confirm it.");
          error.name = "OutcomeUnknownError";
          reject(error);
        };
      });
    };
  });
}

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

    test("F-474: a Codex sign-in waits through two drops until the same engine confirms a stop", async ({
      page,
    }) => {
      const shown = await firstRun(
        page,
        [row("claude", "ready"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await cutOffNextStart(page);
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Sign in" }).click();
      await drop(page);
      await page.evaluate(() => (window as unknown as { agentCut(): void }).agentCut());
      // No end and no Try again: the row waits for the connection, with nothing to press.
      await expect(shown).toContainText("Reconnecting to studio");
      await expect(codex).toContainText("Sign in with a code on OpenAI's page.");
      await expect(codex).not.toContainText("Sign-in didn't finish.");
      await expect(codex.getByRole("button", { name: "Try again" })).toHaveCount(0);
      const stamp = await engineStamp(page);
      const start = { type: "signInAgent", agent: "codex", away: true, stamp };
      const stop = { type: "stopAgentSignIn", agent: "codex", away: true, stamp };
      expect(await calls(page)).toEqual([start]);
      await welcome(page, ["read", "operate", "manage"], "studio");
      await expect.poll(() => calls(page)).toEqual([start, stop]);
      await drop(page);
      await page.evaluate(() => (window as unknown as { agentCut(): void }).agentCut());
      await expect(shown).toContainText("Reconnecting to studio");
      await expect(codex.getByRole("button", { name: "Sign in" })).toBeDisabled();
      await expect(codex.locator("code")).toHaveCount(0);
      expect(await calls(page)).toEqual([start, stop]);
      await welcome(page, ["read", "operate", "manage"], "studio");
      await expect.poll(() => calls(page)).toEqual([start, stop, stop, start]);
      await page.evaluate(
        (expiresAt) =>
          (window as unknown as { agentHeld: Record<string, (answer: unknown) => void> }).agentHeld
            .signInAgent!({
            result: "started",
            id: "made-up-attempt-2",
            way: "device",
            url: "https://auth.example.test/codex/device-made-up-page-5e1",
            code: "MADE-UP-7Q2K",
            expiresAt,
          }),
        NOW.getTime() + 10 * 60_000,
      );
      await expect(codex.locator("code")).toHaveText("MADE-UP-7Q2K");
      await expect(codex.getByRole("link", { name: "Open the page" })).toBeInViewport({
        ratio: 1,
      });
    });
  });
}
