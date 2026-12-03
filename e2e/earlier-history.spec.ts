// #1670: a run of more than a page of history after a person's message, against a real
// development gateway. The gateway's latest page then begins inside the run; read again, the
// conversation reads the rows before it (by `olderCursor` on 2026.11.10, by `offset` on 2026.10.6)
// and shows the person's message with the run's one line under it.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { instanceForm, openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { devGateway } from "./global-setup.ts";

/** This run's own development gateway instance, created by global setup. */
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

/** The person's message: 18 sets of six file reads, 108 actions, over 200 rows of history. */
const ASK = `Please look through the trail notes. ${"#read-six ".repeat(18)}`.trim();

/** A gateway method, called with the instance's own operator credentials. */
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

/** The shared preview host, paired, with the access to send. */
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

/** Otto's row in the rail, expanded, every task of his shown. 2026.11.10 names him by his id. */
async function ottoTasks(page: Page) {
  const list = page.getByRole("list", { name: /^otto's tasks$/i });
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^otto\b/i });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const showAll = list.getByRole("button", { name: /^Show all/ });
  if ((await showAll.count()) > 0) await showAll.click();
  return list;
}

async function openTaskRow(page: Page, title: string) {
  await expect
    .poll(
      async () => (await ottoTasks(page)).getByTestId("task").filter({ hasText: title }).count(),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await (await ottoTasks(page)).getByTestId("task").filter({ hasText: title }).first().click();
  await expect(
    page.getByRole("button", { name: new RegExp(`^otto, ${title}\\. Show details\\.$`, "i") }),
  ).toBeVisible();
}

/** Archive, then delete the check's task with its transcript, so Otto keeps his seeded tasks. */
async function removeTask(key: string): Promise<void> {
  const row = await gatewayCall<{ session?: { sessionId?: string } }>("sessions.describe", { key })
    .then((result) => result.session)
    .catch(() => undefined);
  if (!row?.sessionId) return;
  await gatewayCall("chat.abort", { sessionKey: key }).catch(() => {});
  await gatewayCall("sessions.patch", { key, archived: true, expectedSessionId: row.sessionId });
  await gatewayCall("sessions.delete", {
    key,
    archivedOnly: true,
    deleteTranscript: true,
    expectedSessionId: row.sessionId,
  });
}

type LatestPage = {
  messages?: Array<{ role?: string }>;
  hasMore?: boolean;
  olderCursor?: string;
  nextOffset?: number;
};

test("#1670: read again, a run of more than a page shows the person's message with its one line under it", async ({
  page,
}) => {
  test.setTimeout(600_000);
  const suffix = randomBytes(4).toString("hex");
  const key = `agent:otto:check-earlier-${suffix}`;
  const title = `Trail notes ${suffix}`;
  const form = instanceForm(openInstance(INSTANCE));
  test.info().annotations.push({ type: "openclaw", description: form.version });
  await openShell(page);
  try {
    await gatewayCall("sessions.create", { key, agentId: "otto", label: title });
    await openTaskRow(page, title);
    const asking = page
      .getByRole("region", { name: "Access" })
      .getByRole("button", { name: /^Request (access|again)$/ });
    if ((await asking.count()) > 0) {
      await asking.click();
      await approve();
    }
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("composer-input").fill(ASK);
    await page.keyboard.press("Enter");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByTestId("run-line")).toHaveCount(1, { timeout: 300_000 });

    // What the gateway gives: its latest page begins inside the run, and says there is more.
    const latest = await gatewayCall<LatestPage>("chat.history", { sessionKey: key, limit: 200 });
    expect(latest.hasMore).toBe(true);
    expect(latest.messages?.[0]?.role).not.toBe("user");
    expect(typeof latest.olderCursor === "string" || typeof latest.nextOffset === "number").toBe(
      true,
    );

    // Read again, from the gateway alone.
    await page.reload();
    await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
    await openTaskRow(page, title);
    const message = transcript.locator('.msg[data-role="user"] .bubble', {
      hasText: "Please look through the trail notes.",
    });
    await expect(message).toHaveCount(1, { timeout: 30_000 });
    const line = transcript.getByTestId("run-line");
    await expect(line).toHaveCount(1);
    await expect(transcript.getByTestId("earlier-not-shown")).toHaveCount(0);
    // The run's line is under the message that started it.
    const [above, below] = [await message.boundingBox(), await line.boundingBox()];
    expect(above !== null && below !== null && below.y > above.y).toBe(true);
  } finally {
    await removeTask(key);
  }
});
