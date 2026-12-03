// F-616 (#1244): what the conversation shows under a steer the run took in, in the app against
// this run's development gateway: answered, its reply under it; answered with the silent token
// alone, "Otto finished without replying." under it on OpenClaw 2026.11.10 and later, which end
// such a turn with no message, and the answer to the gateway's second ask on 2026.10.6.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { programVersion } from "../tools/dev-gateway/src/pinned.ts";
import { NO_REPLY_WRITTEN } from "../tools/dev-gateway/src/scripts.ts";
import { PINNED_OPENCLAW, shapeOf } from "../tools/dev-gateway/src/versions.ts";
import { devGateway } from "./global-setup.ts";

/** The forms of the run's gateway: `OPENCLAW_BIN`'s version, else the pin. */
const SHAPE = shapeOf(
  process.env.OPENCLAW_BIN
    ? (programVersion(resolve(process.env.OPENCLAW_BIN)) ?? "")
    : PINNED_OPENCLAW,
);

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  const result = await openInstance(INSTANCE).runner.run([
    ...["gateway", "call", method, "--params", JSON.stringify(params), "--json"],
  ]);
  if (result.status !== 0) throw new Error(`${method} failed:\n${result.stdout}${result.stderr}`);
  return parseJsonOutput<T>(result.stdout);
}

async function approve() {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

async function openShell(page: Page) {
  await page.goto(process.env.CLAWTRATE_E2E_URL!);
  const connect = page.getByRole("button", { name: "Use the development gateway" });
  const bots = page.getByTestId("bot");
  await expect
    .poll(async () => (await connect.isVisible()) || (await bots.count()) >= 4, { timeout: 30_000 })
    .toBe(true);
  if (await connect.isVisible()) {
    await connect.click();
    await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
      timeout: 20_000,
    });
    await approve();
  }
  await expect(bots).toHaveCount(4, { timeout: 30_000 });
}

async function ottoTasks(page: Page) {
  const list = page.getByRole("list", { name: /^otto's tasks$/i });
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^otto\b/i });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const showAll = list.getByRole("button", { name: /^Show all/ });
  if ((await showAll.count()) > 0) await showAll.click();
  return list;
}

async function openNewTask(page: Page, key: string, title: string) {
  await gatewayCall("sessions.create", { key, agentId: "otto", label: title });
  const row = async () =>
    (await ottoTasks(page)).getByTestId("task").filter({ hasText: title }).first();
  await expect.poll(async () => (await row()).count(), { timeout: 30_000 }).toBeGreaterThan(0);
  await (await row()).click();
  const asking = page
    .getByRole("region", { name: "Access" })
    .getByRole("button", { name: /^Request (access|again)$/ });
  if ((await asking.count()) > 0) {
    await asking.click();
    await approve();
  }
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
}

async function send(page: Page, text: string) {
  const input = page.getByTestId("composer-input");
  await input.fill(text);
  await input.press("Enter");
}

async function idle(key: string): Promise<boolean> {
  const history = await gatewayCall<{
    inFlightRun?: unknown;
    pendingInputs?: { items?: Array<{ state?: string }> };
  }>("chat.history", { sessionKey: key, limit: 1 });
  return (
    !history.inFlightRun &&
    (history.pendingInputs?.items ?? []).every((item) => item.state === "cancelled")
  );
}

/** Where an element's top edge is on the page. */
const top = async (locator: Locator) => (await locator.boundingBox())!.y;

const FIRST = "Back up the photos.";
const STEER = "Only the photos from this year.";

/**
 * A run busy with a slow tool, a steer sent while the tool runs, and the transcript once the
 * gateway is idle and history holds the steer: the steer's history row, captioned "Steer".
 */
async function steered(page: Page, tag: string, scenario: string) {
  test.setTimeout(240_000);
  await openShell(page);
  const key = `agent:otto:e2e-steer-${tag}-${randomBytes(3).toString("hex")}`;
  const title = `Steer ${tag} ${randomBytes(2).toString("hex")}`;
  await openNewTask(page, key, title);
  await send(page, `${FIRST} #slow-tool 6`);
  await expect(page.getByTestId("status-line")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(2_000);
  await send(page, `${STEER} ${scenario}`);
  await expect.poll(() => idle(key), { timeout: 120_000, intervals: [1000] }).toBe(true);
  await expect(page.getByTestId("status-line")).toHaveCount(0, { timeout: 30_000 });
  const steer = page.getByTestId("transcript-turn").filter({ hasText: STEER });
  await expect(steer).toHaveCount(1, { timeout: 30_000 });
  await expect(steer.locator(".msg-caption")).toHaveText("Steer");
  return { steer, title };
}

/** The page loaded again, the same task open: the host keeps its engine. */
async function reopen(page: Page, title: string) {
  await page.reload();
  await openShell(page);
  await (await ottoTasks(page)).getByTestId("task").filter({ hasText: title }).first().click();
  await expect(page.getByTestId("transcript")).toContainText(STEER, { timeout: 30_000 });
}

test("F-616: a steer answered with the silent token alone: the line under it, above the run's line", async ({
  page,
}) => {
  const { steer, title } = await steered(page, "silent", "#say-nothing");
  const line = page.getByTestId("no-reply");
  if (!SHAPE.silentReplyEndsTurn) {
    // OpenClaw 2026.10.6 asks the model again for a visible answer: that answer is under the steer.
    const answer = page.getByTestId("transcript-turn").filter({ hasText: NO_REPLY_WRITTEN });
    await expect(answer).toHaveCount(1, { timeout: 30_000 });
    expect(await top(answer)).toBeGreaterThan(await top(steer));
    await expect(line).toHaveCount(0);
    return;
  }
  await expect(line).toHaveText("Otto finished without replying.", { timeout: 30_000 });
  expect(await top(line)).toBeGreaterThan(await top(steer));
  const runLine = page.getByTestId("run-line");
  await expect(runLine).toHaveCount(1);
  expect(await top(runLine)).toBeGreaterThan(await top(line));
  await reopen(page, title);
  await expect(line).toHaveText("Otto finished without replying.", { timeout: 30_000 });
  await expect(steer.locator(".msg-caption")).toHaveText("Steer");
});

test("F-616: a steer answered: the reply under it, and no line", async ({ page }) => {
  const { steer } = await steered(page, "answered", "#text");
  const reply = page
    .getByTestId("transcript-turn")
    .filter({ hasText: "Here is a plain reply, streamed in small pieces" });
  await expect(reply).toHaveCount(1, { timeout: 30_000 });
  expect(await top(reply)).toBeGreaterThan(await top(steer));
  await expect(page.getByTestId("no-reply")).toHaveCount(0);
});
