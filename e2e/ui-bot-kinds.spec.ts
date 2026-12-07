// More kinds of file a bot hands over, on this run's own development gateway (#1370, slice 3).
// `#attach-page` hands over the loop's legs as JSON: the pane lays it out, with Source beside it.
// `#attach-table` hands over a table with quoted fields and an SVG with a script: the table opens
// as a table, the gateway refuses the SVG (OpenClaw has no kind for `image/svg+xml`), and nothing
// drawn reaches any address but the app's own.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import {
  ATTACH_CODE,
  ATTACH_PAGE_TEXT,
  ATTACH_TABLE_TEXT,
} from "../tools/dev-gateway/src/scripted-files.ts";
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

const reader = (page: Page) => page.getByTestId("work-panel").getByTestId("artifact-reader");

async function handOver(page: Page, scenario: string, text: string) {
  const key = `agent:pip:e2e-${scenario}-${RUN}`;
  const task = `Files from the end-to-end run ${scenario} ${RUN}`;
  await gatewayCall("sessions.create", { key, agentId: "pip", label: task });
  await openShell(page);
  await openTask(page, "Pip", task);
  await gatewayCall("chat.send", {
    sessionKey: key,
    message: `#${scenario}`,
    idempotencyKey: `e2e-${scenario}-${RUN}`,
  });
  const turn = page.getByTestId("transcript-turn").filter({ hasText: text });
  await expect(turn.getByTestId("bot-file").first()).toBeVisible({ timeout: 60_000 });
  return { key, turn };
}

function watchElsewhere(page: Page) {
  const own = new URL(process.env.CLAWTRATE_E2E_URL!).origin;
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== own)
      elsewhere.push(request.url());
  });
  return elsewhere;
}

test("#1370: the JSON a bot hands over opens laid out and coloured, with Source giving it as it came", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const elsewhere = watchElsewhere(page);
  const { turn } = await handOver(page, "attach-page", ATTACH_PAGE_TEXT);
  await turn
    .getByRole("button", { name: /^legs\.json, JSON, .* Open in the Work pane\.$/ })
    .click();
  await expect(reader(page)).toHaveAttribute("data-body", "json", { timeout: 30_000 });
  await expect(reader(page).getByRole("tab", { name: "Preview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
  const lines = ATTACH_CODE.trimEnd().split("\n");
  await expect(reader(page).locator(".code-line")).toHaveCount(lines.length);
  await reader(page).getByRole("tab", { name: "Source" }).click();
  await expect(reader(page).locator(".code-line .lc").nth(1)).toHaveText(lines[1]!);
  expect(elsewhere).toEqual([]);
});

test("#1370: a table a bot hands over opens as a table; the SVG beside it is one the gateway didn't hand over; nothing reaches outside", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const elsewhere = watchElsewhere(page);
  const { key, turn } = await handOver(page, "attach-table", ATTACH_TABLE_TEXT);
  // What the gateway made of each line, for the report.
  const history = await gatewayCall<{ messages: { content?: unknown }[] }>("chat.history", {
    sessionKey: key,
  });
  console.log(
    "HANDED",
    JSON.stringify(
      (history.messages.at(-1)?.content as Record<string, unknown>[] | undefined)?.map((block) => ({
        type: block.type,
        ...(typeof block.attachment === "object" ? (block.attachment as object) : {}),
        fileName: block.fileName,
        mimeType: block.mimeType,
        sizeBytes: block.sizeBytes,
        url: undefined,
        openUrl: undefined,
      })),
    ),
  );
  await expect(turn.getByTestId("bot-file")).toHaveCount(2, { timeout: 30_000 });
  console.log("ROWS", JSON.stringify(await turn.getByTestId("bot-file").allInnerTexts()));
  await expect(turn.getByTestId("bot-file").filter({ hasText: "loop-map.svg" })).toContainText(
    "The gateway didn't hand this file over, so it can't be saved.",
  );

  await turn
    .getByRole("button", { name: /^loop-stops\.csv, CSV, .* Open in the Work pane\.$/ })
    .click();
  await expect(reader(page)).toHaveAttribute("data-body", "table", { timeout: 30_000 });
  await expect(reader(page).locator("thead th")).toHaveText(["stop", "km", "note"]);
  await expect(reader(page).locator("tbody tr").nth(2).locator("td").nth(2)).toHaveText(
    'Best view, "windy"',
  );
  await expect(reader(page).locator("tbody tr").nth(1).locator("td").nth(2)).toHaveText(
    "Muddy;\nboots advised",
  );
  await expect(reader(page).locator("tbody tr").nth(3).locator("td").nth(2)).toHaveText("");
  expect(elsewhere).toEqual([]);
});
