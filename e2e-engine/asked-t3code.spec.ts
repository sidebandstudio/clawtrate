// A bot turns T3 Code on and off when its owner asks in the chat (#9096), through the app on an
// engine with scripted agents (asked-in-chat.ts). T3 Code is the engine tests' stand-in, in a folder
// of the check's own: no T3 Code is looked for or run.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { T3_WORDS, type T3CodeReach } from "../packages/engine/src/tools/t3code.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";

const STAND_IN = join(import.meta.dirname, "../packages/engine/test/t3-stand-in.mjs");

/** T3 Code on the engine's computer once `there.is`, with no threads. */
function t3Code() {
  const home = mkdtempSync(join(tmpdir(), "t3-person-"));
  const threads = { environment: "env-here", projects: [], threads: [] };
  writeFileSync(join(home, "t3-stand-in.json"), JSON.stringify(threads));
  const there = { is: true };
  const found = { kind: "app", executable: process.execPath, entry: STAND_IN } as const;
  const reach: T3CodeReach = {
    find: async () => (there.is ? found : undefined),
    env: { HOME: home, PATH: process.env.PATH },
    cwd: home,
  };
  return { there, reach, remove: () => rmSync(home, { recursive: true, force: true }) };
}

const TURN = (on: boolean) => ["set_t3_code", { on }] as const;
const OFF = "Pip turned T3 Code off for your bots.";
const BACK = "T3 Code is on again for your bots.";

for (const phone of [false, true])
  test(`#9096: one press turns T3 Code on, off has a line with Undo, and no Settings page opens${phone ? ", at phone width" : ""}`, async ({
    page,
  }) => {
    const t3 = t3Code();
    const engine = await startAccountsEngine({ claude: true, codex: false }, { t3Code: t3.reach });
    try {
      const { ask, card, allow, said, undone } = await askingPip(page, engine);
      if (phone) await page.setViewportSize({ width: 390, height: 844 });
      const isOn = () => engine.owner.state.t3Code === true;
      await ask(TURN(true));
      await expect(card.getByRole("button")).toHaveText(["Allow", "Not now"]);
      expect(isOn()).toBe(false);
      await allow("Let your bots use T3 Code on ");
      await expect(said(/^T3 Code is on for your bots on .+\.$/)).toHaveCount(1);
      await expect.poll(isOn).toBe(true);

      await ask(TURN(true));
      await expect(said("T3 Code is already on for your bots on ")).toHaveCount(1);
      await expect(card).toHaveCount(0);

      await ask(TURN(false));
      await expect.poll(isOn).toBe(false);
      await expect(card).toHaveCount(0);
      await undone(OFF, BACK);
      await expect.poll(isOn).toBe(true);
      await expect(card).toHaveCount(0);
      await expect(page.getByTestId("settings")).toHaveCount(0);
    } finally {
      await engine.remove();
      t3.remove();
    }
  });

test("#9096: where T3 Code isn't there the chat has the link to get it, and the same message works once it is", async ({
  page,
}) => {
  const t3 = t3Code();
  t3.there.is = false;
  const engine = await startAccountsEngine({ claude: true, codex: false }, { t3Code: t3.reach });
  try {
    const { ask, card, allow, said, transcript } = await askingPip(page, engine);
    await ask(TURN(true), ["list_t3_threads", {}]);
    await expect(said("Once it's installed there, ask again.")).toHaveCount(2);
    await expect(transcript.getByRole("link", { name: "Get T3 Code" }).first()).toHaveAttribute(
      "href",
      "https://t3.codes/",
    );
    await expect(card).toHaveCount(0);
    t3.there.is = true;
    await ask(TURN(true));
    await allow("Let your bots use T3 Code on ");
    await expect(said(/^T3 Code is on for your bots on .+\.$/)).toHaveCount(1);
  } finally {
    await engine.remove();
    t3.remove();
  }
});

test("#9096: a device that isn't marked as the owner's gets no card, and a button to where it is marked", async ({
  page,
}) => {
  const t3 = t3Code();
  const engine = await startAccountsEngine({ claude: true, codex: false }, { t3Code: t3.reach });
  try {
    const { ask, card, said, transcript } = await askingPip(page, engine, { paired: true });
    await ask(TURN(true));
    await expect(said(T3_WORDS.notMarked())).toHaveCount(1);
    await expect(transcript.getByText("Couldn't turn T3 Code on", { exact: true })).toBeVisible();
    await expect(card).toHaveCount(0);
    expect(engine.owner.state.t3Code ?? false).toBe(false);
    await transcript.getByRole("button", { name: "Open this computer" }).click();
    // The page with Mark as yours, which only the desktop app's own process offers.
    await expect(page.getByTestId("machine-page")).toBeVisible();
    await expect(page.getByRole("heading", { name: /^studio/ })).toBeVisible();
  } finally {
    await engine.remove();
    t3.remove();
  }
});
