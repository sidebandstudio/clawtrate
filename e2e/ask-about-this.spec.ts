// "Ask about this" (#1370), on this run's own development gateway: a line selected in a text file
// the bot handed over, open in the Work pane, is quoted in the message field with one press and
// sent with the person's words. The bot's turn receives it in the form Clawtrate sends a quote
// in (`quotedMessage`, packages/core/src/quotes.ts): a quoted block naming the file and its line,
// then the words. The conversation shows it above the words once history has the message.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { instancePorts, openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { SYSTEM_PROMPT_PATH } from "../tools/dev-gateway/src/fake-provider.ts";
import { ATTACH_TEXT } from "../tools/dev-gateway/src/scripted-files.ts";
import { devGateway } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const RUN = `${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
const TASK = `Ask about this ${RUN}`;
const KEY = `agent:pip:e2e-ask-${RUN}`;
const WORDS = `Which of the two is shorter, ${RUN}?`;
/** What the bot receives: the passage as a quoted block naming the file and its line, then the words. */
const SENT = `> Quoting "reviews.txt", line 2:\n> Ridge path: steep start, 11 km.\n\n${WORDS}`;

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

/** The model's copy of the latest user message in the spec's task. */
async function modelCopy(): Promise<string | null> {
  const provider = `http://127.0.0.1:${instancePorts(openInstance(INSTANCE)).providerPort}`;
  const answer = (await (
    await fetch(`${provider}${SYSTEM_PROMPT_PATH}?session=${encodeURIComponent(KEY)}`)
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

async function openTask(page: Page) {
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^Pip\b/ });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const list = page.getByRole("list", { name: "Pip's tasks" });
  const all = list.getByRole("button", { name: /^Show all/ });
  if (await all.isVisible()) await all.click();
  await list.getByTestId("task").filter({ hasText: TASK }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^Pip, ${TASK}\\.`) })).toBeVisible();
}

test("#1370: a line quoted with Ask about this reaches the bot's turn as a quoted block above the words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gatewayCall("sessions.create", { key: KEY, agentId: "pip", label: TASK });
  await openShell(page);
  await openTask(page);
  // The action is offered only where there is a message field: access to send, asked as the
  // person asks it, in the access bar.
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
  await gatewayCall("chat.send", {
    sessionKey: KEY,
    message: "#attach",
    idempotencyKey: `e2e-ask-${RUN}`,
  });
  const turn = page.getByTestId("transcript-turn").filter({ hasText: ATTACH_TEXT });
  const opener = turn.getByRole("button", { name: /^reviews\.txt, .*Open in the Work pane\.$/ });
  await expect(opener).toBeVisible({ timeout: 60_000 });
  await opener.click();
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "code", { timeout: 30_000 });

  // The second line, as a drag over it selects it.
  await page.evaluate(() => {
    const line = document.querySelectorAll(".artifact-reader .code-line")[1]!;
    const range = document.createRange();
    range.setStart(line, 0);
    const text = line.querySelector(".lc")!;
    range.setEnd(text, text.childNodes.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.getByTestId("ask-about-this").click();
  await expect(page.getByTestId("quote-chip")).toHaveText(
    "reviews.txtline 2Ridge path: steep start, 11 km.",
  );
  await expect(field).toBeFocused();
  await field.fill(WORDS);
  await field.press("Enter");
  await expect(page.getByTestId("quote-chip")).toHaveCount(0);

  await expect.poll(modelCopy, { timeout: 60_000 }).toContain(SENT);
  // Once history has it, the conversation shows the passage above the words.
  // The person's own turn: the scripted bot's reply repeats the words.
  const mine = page
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ hasText: WORDS });
  await expect(mine.getByTestId("sent-quote")).toHaveText(
    "reviews.txt · line 2Ridge path: steep start, 11 km.",
    { timeout: 30_000 },
  );
  await expect(mine.locator(".bubble")).toHaveText(WORDS);
});
