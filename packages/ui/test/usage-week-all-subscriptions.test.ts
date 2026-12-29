// A bot's weekly count and limit are of all its subscriptions, whichever Usage is filtered to.
import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { setUpRailWorld } from "./rail-harness.ts";
import { openUsage, subscription, used } from "./usage-page-harness.ts";

vi.mock("../src/bots/Dialog.tsx", async (actual) => ({
  ...(await actual<object>()),
  Dialog: ({ testId, children }: { testId: string; children: ReactNode }) =>
    createElement("dialog", { "data-testid": testId }, children),
}));
setUpRailWorld();

it("#6735: filtered to one subscription, a bot's week and its limit say they are of all of them, before Save too", async () => {
  const page = await openUsage({
    accounts: [subscription("codex"), subscription("shop", "Shop")],
    bots: { Wren: "codex:shop" },
    rows: [used("Wren", "codex:codex"), used("Wren", "codex:shop")],
    week: { used: 2_500, counted: 2 },
  });
  const total = () => page.says("usage-figure-total");
  expect(total()).toContain("2.5K");
  const shared = () => {
    const rows = page.says("week-limit-rows");
    expect(rows).toContain(
      "Choose how many tokens Wren can use in a week across all its subscriptions.",
    );
    expect(rows).toMatch(/Current weekAcross all its subscriptions · Resets .*2,500 tokens/u);
  };
  for (const name of ["Codex", "Codex\u00a0·\u00a0Shop"]) {
    await page.press(`Filter to ${name}`);
    await page.press(`Wren, ${name}, 1.3K. Open its usage.`);
    // Its own use is of the one chosen; the week beside it is the same for both.
    expect(total()).toContain("1.3K");
    shared();
    await page.press("Back to Usage");
    await page.press("Show all providers");
  }

  await page.press("Set limit for Wren");
  expect(page.says("week-limit-says")).toContain(
    "Choose how many tokens Wren can use in a week across all its subscriptions.",
  );
  await page.type("2,600");
  expect(page.says("week-limit-says")).toContain(
    "Wren can use up to 2,600 tokens across all its subscriptions.",
  );
  expect(page.asked.map(({ type }) => type)).not.toContain("setBotWeekLimit");
});

it("#6735: a limit already set is the same one under each filter, beside each subscription's own total", async () => {
  const page = await openUsage({
    accounts: [subscription("codex"), subscription("shop", "Shop")],
    bots: { Wren: "codex:shop" },
    rows: [used("Wren", "codex:codex"), used("Wren", "codex:shop")],
    week: { used: 2_500, counted: 2 },
    weekLimit: { tokens: 2_600, pause: true, held: true },
  });
  for (const name of ["Codex", "Codex\u00a0·\u00a0Shop"]) {
    await page.press(`Filter to ${name}`);
    await page.press(`Wren, ${name}, 1.3K. Open its usage.`);
    expect(page.says("usage-figure-total")).toContain("1.3K");
    expect(page.says("week-limit-rows")).toContain(
      "2.5K of 2.6K tokens across all its subscriptions · Pause new work",
    );
    await page.press("Back to Usage");
    await page.press("Show all providers");
  }
});
