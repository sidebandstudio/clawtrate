// A thread dragged into another bot's chat, on this run's own development gateway: Pip's thread,
// dragged from the list onto Marlow's chat, goes with the person's words as its link
// (`withThreadLinks`, packages/core/src/thread-link.ts), and Marlow's scripted turn reads that
// thread through the gateway's own `sessions_history`, by the key in the link's last part, and
// answers from it. The development gateway lets Marlow and Pip read each other's threads.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { instancePorts, openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { SYSTEM_PROMPT_PATH } from "../tools/dev-gateway/src/fake-provider.ts";
import { devGateway } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const RUN = `${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
const LINKED = `Linked thread ${RUN}`;
const LINKED_KEY = `agent:pip:e2e-linked-${RUN}`;
const READER = `Reads a thread ${RUN}`;
const READER_KEY = `agent:marlow:e2e-reader-${RUN}`;
const ANSWER = "Here is a plain reply, streamed in small pieces with no reasoning first.";

async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  const result = await openInstance(INSTANCE).runner.run([
    "gateway",
    "call",
    method,
    "--params",
    JSON.stringify(params),
    "--json",
  ]);
  if (result.status !== 0) throw new Error(`${method} failed:\n${result.stdout}${result.stderr}`);
  return parseJsonOutput<T>(result.stdout);
}

/** The model's copy of the latest user message in a session. */
async function modelCopy(key: string): Promise<string | null> {
  const provider = `http://127.0.0.1:${instancePorts(openInstance(INSTANCE)).providerPort}`;
  const answer = (await (
    await fetch(`${provider}${SYSTEM_PROMPT_PATH}?session=${encodeURIComponent(key)}`)
  ).json()) as { user: string | null };
  return answer.user;
}

async function openShell(page: Page) {
  await page.goto(process.env.CLAWTRATE_E2E_URL!);
  const connect = page.getByRole("button", { name: "Use the development gateway" });
  const bots = page.getByTestId("bot");
  await expect
    .poll(async () => (await connect.isVisible()) || (await bots.count()) === 4, {
      timeout: 20_000,
    })
    .toBe(true);
  if (await connect.isVisible()) {
    await connect.click();
    await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible();
    devGateway(INSTANCE, "approve");
  }
  await expect(bots).toHaveCount(4, { timeout: 20_000 });
}

/** A bot's listed task, its list shown. */
async function taskRow(page: Page, bot: string, title: string) {
  // The toggle shows the list without opening the bot's chat; it shows while its row is hovered.
  if ((await page.getByRole("button", { name: `Hide ${bot}'s tasks` }).count()) === 0) {
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${bot}\\b`) })
      .hover();
    await page.getByRole("button", { name: `Show ${bot}'s tasks` }).click();
  }
  const list = page.getByRole("list", { name: `${bot}'s tasks` });
  const all = list.getByRole("button", { name: /^Show all/ });
  if (await all.isVisible()) await all.click();
  return list.getByTestId("task").filter({ hasText: title });
}

test("F-649: a task dragged into another bot's chat is read by that bot through the gateway's own tool, and a drop for a task the list doesn't hold adds nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Pip's thread, with an answer in it.
  await gatewayCall("sessions.create", { key: LINKED_KEY, agentId: "pip", label: LINKED });
  await gatewayCall("chat.send", {
    sessionKey: LINKED_KEY,
    message: "#text",
    idempotencyKey: `e2e-linked-${RUN}`,
  });
  // Its answer stored before the reader is asked about it.
  await expect
    .poll(
      async () =>
        JSON.stringify(
          await gatewayCall<unknown>("chat.history", { sessionKey: LINKED_KEY, limit: 5 }),
        ).includes(ANSWER),
      { timeout: 60_000, intervals: [500] },
    )
    .toBe(true);
  await gatewayCall("sessions.create", { key: READER_KEY, agentId: "marlow", label: READER });
  await openShell(page);
  await (await taskRow(page, "Marlow", READER)).click();
  await expect(
    page.getByRole("button", { name: new RegExp(`^Marlow, ${READER}\\.`) }),
  ).toBeVisible();
  const field = page.getByTestId("composer-input");
  if (!(await field.isVisible())) {
    await page
      .getByRole("region", { name: "Access" })
      .getByRole("button", { name: "Request access" })
      .click();
    await expect
      .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
      .toMatch(/^Approved /m);
  }
  await expect(field).toBeVisible({ timeout: 30_000 });

  // Pip's thread, dragged from the list onto Marlow's chat.
  await (await taskRow(page, "Pip", LINKED)).dragTo(page.locator(".composer-box"));
  await expect(page.getByTestId("thread-chip")).toHaveText(LINKED);
  await field.fill("#read-thread What happened in it?");
  await field.press("Enter");
  await expect(page.getByTestId("thread-chip")).toHaveCount(0);

  // The words, then the thread's link, whose last part is Pip's key.
  await expect
    .poll(() => modelCopy(READER_KEY), { timeout: 60_000 })
    .toMatch(
      new RegExp(
        `#read-thread What happened in it\\?\\n\\n\\[${LINKED}\\]\\(clawtrate://thread/[0-9a-f]{64}/${LINKED_KEY}\\)`,
      ),
    );
  const gateway = /clawtrate:\/\/thread\/([0-9a-f]{64})\//.exec(
    (await modelCopy(READER_KEY))!,
  )![1]!;
  // Marlow read Pip's thread with the gateway's own tool and answered from it.
  await expect(
    page.getByTestId("transcript-turn").filter({ hasText: `That thread's last answer: ${ANSWER}` }),
  ).toBeVisible({ timeout: 60_000 });
  // The person's message shows the thread, never its address.
  const mine = page
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ hasText: "What happened in it?" });
  await expect(mine.locator(".thread-link")).toHaveText(LINKED);
  await expect(mine).not.toContainText("clawtrate://");

  // A drop for a task the list doesn't hold, under the app's own drag type: no chip, nothing sent.
  const sent = await page.locator('[data-testid="transcript-turn"][data-role="user"]').count();
  await page.evaluate((data) => {
    const transfer = new DataTransfer();
    transfer.setData("application/x-clawtrate-thread", data);
    const box = document.querySelector(".composer-box")!;
    for (const name of ["dragover", "drop"])
      box.dispatchEvent(
        new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
  }, `[Not listed](clawtrate://thread/${gateway}/agent:pip:not-listed-${RUN})`);
  await expect(page.getByTestId("thread-chip")).toHaveCount(0);
  await field.press("Enter");
  await expect(page.locator('[data-testid="transcript-turn"][data-role="user"]')).toHaveCount(sent);
});
