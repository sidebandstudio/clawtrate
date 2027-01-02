// The engine's first-run page after an install whose check didn't finish: what its row says and
// offers, dark, at 1440 and at phone width.
import { test } from "@playwright/test";
import { contextFor, expect, SIZES } from "./fixture.ts";
import { agentRow, agents, calls, firstRun, picture, release, row } from "./first-run-helpers.ts";

const stamp = expect.objectContaining({ target: expect.any(Number), hello: expect.any(Number) });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run, an install that wasn't checked, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#7222: an unfinished check after installation offers Check again and Get help before sign-in", async ({
      page,
    }) => {
      const claude = row("claude", "not-found");
      await firstRun(page, [claude, row("codex", "not-found")]);
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Set up" }).click();
      await agents(page, [claude, row("codex", "not-found", { installStep: "check" })]);
      await agents(page, [
        claude,
        row("codex", "unchecked", {
          checkFailed: "timed-out",
          canInstall: false,
          canSignIn: false,
        }),
      ]);
      await release(page, "installAgent", { result: "installed" });
      await expect(codex).toContainText("Couldn't check Codex. It took too long to answer.");
      await expect(codex.getByRole("button")).toHaveText(["Check again", "Get help"]);
      await picture(page, "install-unchecked", size.name);
      await codex.getByRole("button", { name: "Check again" }).click();
      await agents(page, [claude, row("codex", "not-signed-in")]);
      await expect(codex.getByRole("button", { name: "Sign in" })).toBeVisible();
      expect(await calls(page)).toEqual([
        { type: "installAgent", agent: "codex", stamp },
        { type: "refreshAccounts", fresh: true },
      ]);
    });
  });
}
