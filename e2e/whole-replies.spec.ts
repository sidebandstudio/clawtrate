// #1257: a bot's reply of about 10,000 characters, longer than the 8,000 the gateway sends of a
// row of history by default, is whole in the conversation once its run has ended and after a
// reload: the history page asks for as much as a text block keeps. Against the run's own
// development gateway and its scripted model, on OpenClaw 2026.10.6 and 2026.11.10.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { instanceForm, openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { scriptedFinalText } from "../tools/dev-gateway/src/scenario-check.ts";
import { devGateway } from "./global-setup.ts";

/** This run's own development gateway instance, created by global setup. */
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

/** A reply streamed for about 80 s: some 10,000 characters, ending "Done.". */
const LONG = "#stream 78";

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

const taskRow = async (page: Page, title: string) =>
  (await ottoTasks(page)).getByTestId("task").filter({ hasText: title }).first();

/** Make the task on the gateway; open it, with the composer there to send from, when asked. */
async function makeTask(page: Page, key: string, title: string, open: boolean) {
  await gatewayCall("sessions.create", { key, agentId: "otto", label: title });
  await expect
    .poll(
      async () => (await ottoTasks(page)).getByTestId("task").filter({ hasText: title }).count(),
      {
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(0);
  if (!open) return;
  await (await taskRow(page, title)).click();
  await expect(
    page.getByRole("button", { name: new RegExp(`^otto, ${title}\\. Show details\\.$`, "i") }),
  ).toBeVisible();
  const asking = page
    .getByRole("region", { name: "Access" })
    .getByRole("button", { name: /^Request (access|again)$/ });
  if ((await asking.count()) > 0) {
    await asking.click();
    await approve();
  }
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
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

/** The gateway's row of the task, once its turn has ended. */
async function ended(key: string): Promise<boolean> {
  const described = await gatewayCall<{ session?: { hasActiveRun?: boolean; status?: string } }>(
    "sessions.describe",
    { key },
  );
  const row = described.session ?? {};
  return row.hasActiveRun !== true && row.status !== "running";
}

test("#1257: a reply of about 10,000 characters is whole after its run ends and after a reload", async ({
  page,
}) => {
  test.setTimeout(420_000);
  const reply = scriptedFinalText(LONG, "otto");
  expect(reply.length).toBeGreaterThan(9_500);
  expect(reply.length).toBeLessThan(16_000);
  // Its last piece, which the gateway's 8,000 would have left out.
  const last = "Still writing, part 312 of 312.";
  expect(reply).toContain(last);
  const suffix = randomBytes(4).toString("hex");
  const key = `agent:otto:check-long-${suffix}`;
  const title = `Long reply ${suffix}`;
  const form = instanceForm(openInstance(INSTANCE));
  test.info().annotations.push({ type: "openclaw", description: form.version });
  await openShell(page);
  try {
    await makeTask(page, key, title, true);
    const transcript = page.getByTestId("transcript");
    await page.getByTestId("composer-input").fill(LONG);
    await page.keyboard.press("Enter");
    await expect.poll(() => ended(key), { timeout: 240_000, intervals: [2000] }).toBe(true);
    // History's row has taken the live reply's place: all of it, its last words too.
    const answer = transcript
      .getByTestId("transcript-turn")
      .and(page.locator('[data-role="assistant"]'))
      .filter({ hasText: "Here is a long answer, streamed slowly." });
    await expect(page.getByTestId("live-turn")).toHaveCount(0, { timeout: 30_000 });
    await expect(answer).toHaveCount(1);
    await expect(answer).toContainText(last);
    await expect(answer).toContainText(/Done\.\s*$/);
    await expect(transcript.getByTestId("cut-notice")).toHaveCount(0);
    expect((await answer.locator(".bubble").innerText()).length).toBeGreaterThan(9_000);
    // A reload rebuilds it from the gateway alone: whole again.
    await page.reload();
    await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
    await (await taskRow(page, title)).click();
    await expect(answer).toHaveCount(1, { timeout: 30_000 });
    await expect(answer).toContainText(last);
    await expect(answer).toContainText(/Done\.\s*$/);
    await expect(transcript.getByTestId("cut-notice")).toHaveCount(0);
  } finally {
    await removeTask(key);
  }
});
