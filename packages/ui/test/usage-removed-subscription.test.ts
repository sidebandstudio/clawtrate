// A removed subscription and a new one with its name, told apart everywhere in Usage.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { UsageHistoryRow } from "@clawtrate/core";
import { setUpRailWorld } from "./rail-harness.ts";
import { openUsage, subscription, textOf, used } from "./usage-page-harness.ts";

setUpRailWorld();

const NOW = "Codex\u00a0·\u00a0Shop";
const REMOVED = `${NOW} (removed)`;
const ACCOUNTS = [subscription("codex"), subscription("shop-2", "Shop")];
const costed = (usd: number): Partial<UsageHistoryRow> => ({
  costed: { usd, tokens: { read: 1_250, reread: 0, written: 0 } },
});
/** The engine gives a removed one by its bare id, with its last name. */
const onRemoved = (botId: string, more: Partial<UsageHistoryRow> = {}) =>
  used(botId, "shop-1", { accountName: "Shop", ...more });

it("#8131: Usage shows each subscription's own sign-in and remaining allowance", async () => {
  const page = await openUsage({
    accounts: [
      { ...subscription("codex"), status: "missing" },
      { ...subscription("shop", "Shop"), status: "missing", ownSignIn: "ready" },
      { ...subscription("older", "Older"), status: "missing" },
      {
        ...subscription("away", "Away"),
        status: "missing",
        ownSignIn: "not-signed-in",
        ownSignedOutBecause: "unreachable",
      },
    ],
    bots: { Wren: "codex:shop" },
    rows: [used("Wren", "codex:shop")],
  });
  const plans = (kind: string) =>
    page
      .all((node) => node.props["data-testid"] === kind)
      .map((node) => node.props["data-account"]);
  expect(plans("limit")).toEqual(["codex:shop", "codex:older", "codex:away"]);
  expect(plans("limit-silent")).toEqual(["codex:codex"]);
  expect(page.says("limits")).toContain(`${NOW}60%`);
  const signedIn = await openUsage({
    accounts: [
      subscription("codex"),
      { ...subscription("home", "Home"), ownSignIn: "not-signed-in" },
    ],
    bots: { Wren: "codex:codex" },
    rows: [used("Wren", "codex:codex")],
  });
  expect(signedIn.says("limit-silent")).toContain("Signed out of ChatGPT");
});

it("#5684: Usage says that a plan's program can't be started, where a launcher of it is there", async () => {
  const says = async (more: object) =>
    (
      await openUsage({
        accounts: [{ ...subscription("shop", "Shop"), status: "not-found", ...more }],
        bots: { Wren: "codex:shop" },
        rows: [used("Wren", "codex:shop")],
      })
    ).says("limit-silent");
  expect(await says({ launcherRefused: true })).toMatch(
    /Clawtrate can't start Codex on .+, so its limits can't be read\./u,
  );
  expect(await says({})).toMatch(/Codex isn't on .+, so its limits can't be read\./u);
});

it("#6724: a removed subscription is marked in the list, the filter, the chart and a bot's usage, and a new one of its name isn't", async () => {
  const page = await openUsage({
    accounts: ACCOUNTS,
    bots: { Wren: "codex:codex", Robin: "codex:shop-2" },
    rows: [onRemoved("Wren", costed(0.3)), used("Robin", "codex:shop-2", costed(0.1))],
  });
  await page.press("All providers");
  const choices = page.all((node) => node.type === "label" && node.props.children !== undefined);
  expect(choices.map(textOf)).toEqual(expect.arrayContaining(["Codex", NOW, REMOVED]));
  expect(page.buttons()).toEqual(
    expect.arrayContaining([`Filter to ${REMOVED}`, `Filter to ${NOW}`]),
  );

  await page.press("View data");
  for (const [name, bot, other, cost] of [
    [REMOVED, "Wren", "Robin", "$0.30"],
    [NOW, "Robin", "Wren", "$0.10"],
  ] as const) {
    await page.press(`Filter to ${name}`);
    expect(page.says("usage-accounts")).toBe(name);
    const [chart] = page.all((node) => node.type === "input" && node.props.type === "range");
    expect(chart!.props["aria-valuetext"]).toContain(`, ${name} 1,250`);
    expect(page.says("usage-figure-cost")).toContain(cost);
    expect(page.says("usage-bots")).not.toContain(other);
    expect(page.says("usage-table")).toContain(`Date${name}`);
    await page.press(`${bot}, ${name}, 1.3K. Open its usage.`);
    expect(page.says("usage-bot-accounts")).toBe(name);
    expect(page.says("usage-figure-cost")).toContain(cost);
    await page.press("Back to Usage");
    await page.press("Show all providers");
  }
  // Only the subscriptions there are now have a plan's limit.
  const plans = page.all((node) => node.props["data-testid"] === "limit").map(textOf);
  expect(plans).toHaveLength(2);
  expect(plans[1]).toContain(`${NOW}60%`);
  expect(page.says("limits")).not.toContain("removed");
});

it("#6724: a bot that used both has each apart on its page, its work too", async () => {
  const went = (account: string, taskTitle: string) => ({
    ...{ botId: "Wren", routineId: null, source: "person" as const, runs: 1 },
    use: {
      ...{ taskKey: taskTitle, taskTitle, account, counted: 1, partly: 0, unreported: 0 },
      tokens: { read: 1_250, reread: 0, written: 0 },
    },
  });
  const page = await openUsage({
    accounts: ACCOUNTS,
    bots: { Wren: "codex:shop-2" },
    rows: [onRemoved("Wren"), used("Wren", "codex:shop-2")],
    work: [went("shop-1", "Old plan"), went("codex:shop-2", "New plan")],
  });
  await page.press("Wren, 2 accounts, 2.5K. Open its usage.");
  const cards = page.all((node) => node.props["data-testid"] === "usage-work").map(textOf);
  expect(cards).toEqual([`${NOW}New plan1 run100%`, `${REMOVED}Old plan1 run100%`]);
  const rows = page.all((node) => node.props["data-testid"] === "usage-bot-accounts");
  expect(rows.map(textOf)).toEqual([expect.stringContaining(REMOVED)]);
  // The one there is now opens its own page; the removed one has none.
  const opens = page.all(({ type, props }) => type === "button" && props.className !== "u-key");
  expect(opens.map(textOf).filter((name) => name.includes("Shop"))).toEqual([NOW]);
});

it("#6724: one removed while Usage is open is marked before its name is read, and an agent's own never is", async () => {
  const page = await openUsage({
    accounts: [subscription("shop-2", "Shop")],
    bots: { Wren: "codex:shop-2" },
    rows: [used("Wren", "codex:shop-1"), used("Wren", "codex")],
  });
  expect(page.buttons()).toEqual(
    expect.arrayContaining(["Filter to Codex (removed)", "Filter to Codex"]),
  );
});

it("#6921: a removed subscription keeps its name and mark in a period without work, alone and among others", async () => {
  const page = await openUsage({
    accounts: ACCOUNTS,
    bots: { Wren: "codex:codex", Robin: "codex:shop-2" },
    rows: [onRemoved("Wren"), used("Robin", "codex:shop-2")],
    rowsIn: { "24h": [], "7d": [used("Robin", "codex:shop-2")] },
  });
  await page.press(`Filter to ${REMOVED}`);
  for (const period of ["24h", "7d", "90d", "24h", "30d", "7d"]) {
    await page.press(period);
    expect(page.says("usage-accounts"), period).toBe(REMOVED);
  }
  // Its own name in the list too, beside the new one's.
  await page.press(REMOVED);
  const choices = () => page.all(({ type }) => type === "label").map(textOf);
  expect(choices()).toEqual(expect.arrayContaining(["Codex", NOW, REMOVED]));
  expect(choices()).not.toContain("A removed provider");
});

it("#6921: one that Usage showed by its agent alone keeps that, with its mark", async () => {
  const page = await openUsage({
    accounts: ACCOUNTS,
    bots: { Wren: "codex:codex" },
    rows: [used("Wren", "codex:shop-1")],
    rowsIn: { "24h": [] },
  });
  await page.press("Filter to Codex (removed)");
  await page.press("24h");
  expect(page.says("usage-accounts")).toBe("Codex (removed)");
});

it("#6921: a removed subscription Usage never had the name of is still a removed provider", async () => {
  const page = await openUsage({
    accounts: ACCOUNTS,
    bots: { Wren: "codex:codex" },
    rows: [onRemoved("Wren")],
    rowsIn: { "24h": [] },
    asks: "codex:gone-1",
  });
  for (const period of ["30d", "24h", "7d"]) {
    await page.press(period);
    expect(page.says("usage-accounts"), period).toBe("A removed provider");
  }
});

// The screen test measures it and presses each period: settings-page-usage.visual.spec.ts.
it("#6724: a long name puts the periods on a row of their own inside the page, at any width", () => {
  const css = readFileSync(new URL("../src/settings/usage-page.css", import.meta.url), "utf8");
  // Outside every width's own rules: a narrow window beside the sidebar needs it as a phone does.
  const rules = (selector: string) =>
    css
      .split(`\n${selector} {`)
      .slice(1)
      .map((rest) => rest.slice(0, rest.indexOf("}")))
      .join("");
  // Without it, the row is never narrower than the whole name beside the periods.
  expect(rules(".sp-title-action:has(> .u-top)")).toContain("min-width: 0;");
  expect(rules(".u-top")).toContain("flex-wrap: wrap;");
});
