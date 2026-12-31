// Usage with bots on more than one computer: it counts the one the app is connected to.
import type { BotHome } from "@clawtrate/core";
import { expect, it } from "vitest";
import { setUpRailWorld } from "./rail-harness.ts";
import { openUsage, subscription, used } from "./usage-page-harness.ts";

setUpRailWorld();

const home = (id: string, name: string, current: boolean) =>
  ({ id, name, kind: id === "here" ? "here" : "ssh", current, bots: [] }) as unknown as BotHome;

it("#8865: another computer's Usage opens on all of its providers, not on the one chosen before", async () => {
  const page = await openUsage({
    accounts: [subscription("codex"), subscription("shop", "Shop")],
    bots: { Wren: "codex:shop" },
    rows: [used("Wren", "codex:shop")],
  });
  await page.press("Filter to Codex\u00a0·\u00a0Shop");
  expect(page.says("usage-accounts")).toBe("Codex\u00a0·\u00a0Shop");
  // The same computer again, as after a dropped connection.
  await page.connectTo("gw", [subscription("codex"), subscription("shop", "Shop")]);
  expect(page.says("usage-accounts")).toBe("Codex\u00a0·\u00a0Shop");
  await page.connectTo("gw-2", [subscription("codex"), subscription("lab", "Lab")]);
  expect(page.says("usage-accounts")).toBe("All providers");
});

it("#8866: Usage says which computer it counts where the sidebar lists bots of others", async () => {
  const hint = async (botHomes?: BotHome[]) =>
    (
      await openUsage({
        accounts: [subscription("codex")],
        bots: { Wren: "codex:codex" },
        rows: [used("Wren", "codex:codex")],
        botHomes,
      })
    ).says("usage-hint");
  const here = (current: boolean) => home("here", "This Mac", current);
  const studio = (current: boolean) => home("studio", "Studio", current);
  expect(await hint([here(true), studio(false)])).toBe(
    "Only activity recorded by Clawtrate on this Mac is included. The API equivalent isn't a bill.",
  );
  expect(await hint([here(false), studio(true)])).toBe(
    "Only activity recorded by Clawtrate on Studio is included. The API equivalent isn't a bill.",
  );
  for (const alone of [undefined, [here(true)]])
    expect(await hint(alone)).toBe(
      "Only activity recorded by Clawtrate is included. The API equivalent isn't a bill.",
    );
});
