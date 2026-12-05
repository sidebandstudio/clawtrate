// A page and a script a bot hands over, on this run's own development gateway (#1370,
// slice 2). The scripted bot writes a page with a script and an outside link, and the loop's
// legs as JSON, then ends its answer with a `MEDIA:` line for each (`#attach-page`). The page is
// drawn under its message in its fenced frame, its script never runs and its link reaches
// nothing; the script shows with its colours; "Open in the pane" opens the page there, with
// Source beside it. Nothing the page drew reaches for any address but the app's own.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { ATTACH_CODE, ATTACH_PAGE_TEXT } from "../tools/dev-gateway/src/scripted-files.ts";
import { devGateway } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

async function openclaw(args: string[]): Promise<string> {
  const result = await openInstance(INSTANCE).runner.run(args);
  if (result.status !== 0) {
    throw new Error(`openclaw ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout;
}

const gatewayCall = async <T>(method: string, params: unknown): Promise<T> =>
  parseJsonOutput<T>(
    await openclaw(["gateway", "call", method, "--params", JSON.stringify(params), "--json"]),
  );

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

async function openTask(page: Page, bot: string, task: string) {
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible()) await back.click();
  const row = page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}\\b`) });
  if ((await row.getAttribute("aria-expanded")) !== "true") {
    await row.click();
    if (await back.isVisible()) await back.click();
  }
  const list = page.getByRole("list", { name: `${bot}'s tasks` });
  const all = list.getByRole("button", { name: /^Show all/ });
  if (await all.isVisible()) await all.click();
  await list.getByTestId("task").filter({ hasText: task }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${bot}, ${task}\\.`) })).toBeVisible();
}

// A task of each run's own, so a repeated or retried run never meets an earlier one's messages.
const RUN = `${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;

test("#1370: a page the bot hands over is drawn in its fence under its message and in the pane, and its script is shown coloured", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const key = `agent:pip:e2e-attach-page-${RUN}`;
  const task = `A page from the end-to-end run ${RUN}`;
  await gatewayCall("sessions.create", { key, agentId: "pip", label: task });
  const own = new URL(process.env.CLAWTRATE_E2E_URL!).origin;
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== own)
      elsewhere.push(request.url());
  });
  let windows = 0;
  page.context().on("page", () => windows++);
  await openShell(page);
  await openTask(page, "Pip", task);
  await gatewayCall("chat.send", {
    sessionKey: key,
    message: "#attach-page",
    idempotencyKey: `e2e-attach-page-${RUN}`,
  });
  const turn = page.getByTestId("transcript-turn").filter({ hasText: ATTACH_PAGE_TEXT });

  // The page, under its message: drawn in a frame that allows nothing, its script not run.
  const block = turn.getByTestId("handed-page");
  await expect(block).toBeVisible({ timeout: 60_000 });
  await block.scrollIntoViewIfNeeded();
  await expect(block).toHaveAttribute("data-state", "drawn", { timeout: 30_000 });
  const frame = block.getByTitle("Page: ridge-loop.html");
  await expect(frame).toHaveAttribute("sandbox", "");
  const drawn = page.frameLocator('iframe[title="Page: ridge-loop.html"]').first();
  await expect(drawn.getByRole("heading", { name: "Ridge loop" })).toBeVisible();
  expect(await drawn.locator("body").getAttribute("data-ran")).toBeNull();
  // Its link keeps its words and goes nowhere.
  await drawn.getByText("trail's own page").click();
  await page.waitForTimeout(500);
  expect(windows).toBe(0);

  // The legs, as JSON: coloured, cut at 15 lines, and Copy names it.
  const code = turn.getByTestId("handed-code");
  await code.scrollIntoViewIfNeeded();
  await expect(code).toHaveAttribute("data-state", "shown", { timeout: 30_000 });
  await expect(code.locator(".hljs-attr").first()).toBeVisible();
  await expect(code.locator(".code-line")).toHaveCount(15);
  const total = ATTACH_CODE.trimEnd().split("\n").length;
  await code.getByRole("button", { name: `Show all ${total} lines` }).click();
  await expect(code.locator(".code-line")).toHaveCount(total);

  // In the pane: Preview in the same fence, Source beside it.
  await block.getByRole("button", { name: "Open ridge-loop.html in the Work pane" }).click();
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "html", { timeout: 30_000 });
  await expect(reader.getByTitle("Page: ridge-loop.html")).toHaveAttribute("sandbox", "");
  await expect(
    page.frameLocator(".artifact-page iframe").getByRole("heading", { name: "Ridge loop" }),
  ).toBeVisible();
  await reader.getByRole("tab", { name: "Source" }).click();
  await expect(reader.locator(".code-view")).toContainText("trails.example/ridge-loop");

  expect(windows).toBe(0);
  expect(elsewhere).toEqual([]);
});
