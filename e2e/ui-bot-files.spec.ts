// A file a bot attaches that isn't a picture, in the conversation (F-115), on
// this run's own development gateway. The scripted bot writes a PDF and a text
// note and ends its answer with a `MEDIA:` line for each (`#attach`). The
// gateway stages both and gives the reply an `attachment` block for each in its
// history. The rows show as soon as the reply arrives, Save gives exactly the
// PDF's bytes under its name, and the rows are still there when the task is
// opened again.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { handedFileList } from "../packages/core/src/index.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import {
  ATTACH_NOTE,
  ATTACH_TEXT,
  reviewsDraftPdf,
} from "../tools/dev-gateway/src/scripted-files.ts";
import { devGateway, listInstances } from "./global-setup.ts";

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
    // The row opens the bot's main conversation; on a phone, Back shows its tasks under it.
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
const TASK = `Files from the end-to-end run ${RUN}`;
const KEY = `agent:pip:e2e-attach-${RUN}`;

test("F-115: a PDF the bot attaches shows under its message as it arrives, Save gives its exact bytes, and it is still there when the task is opened again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gatewayCall("sessions.create", { key: KEY, agentId: "pip", label: TASK });
  const gatewayPort = String(listInstances().find((row) => row.name === INSTANCE)!.gatewayPort);
  const toGateway: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === gatewayPort) toGateway.push(request.url());
  });
  await openShell(page);
  await openTask(page, "Pip", TASK);

  // Sent as a person's message from another client while the task is open here.
  await gatewayCall("chat.send", {
    sessionKey: KEY,
    message: "#attach",
    idempotencyKey: `e2e-attach-${RUN}`,
  });
  const turn = page.getByTestId("transcript-turn").filter({ hasText: ATTACH_TEXT });
  const pdf = turn.getByTestId("bot-file").filter({ hasText: "reviews-draft.pdf" });
  await expect(pdf).toBeVisible({ timeout: 60_000 });
  // Its kind in words, then its size; never its media type (#1370).
  await expect(pdf).toContainText(/PDF · \d+ (B|KB)/);
  await expect(pdf).not.toContainText("application/");
  await expect(turn.getByTestId("bot-file").locator(".bot-file-name")).toHaveText([
    "reviews-draft.pdf",
    "reviews.txt",
  ]);
  // The MEDIA: lines are not in the text.
  await expect(turn).not.toContainText("MEDIA:");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    pdf.getByRole("button", { name: "Save reviews-draft.pdf" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("reviews-draft.pdf");
  expect(readFileSync((await download.path())!, "latin1")).toBe(reviewsDraftPdf());
  await expect(pdf.getByRole("status")).toHaveText("Handed to your browser's downloads.");
  // The page itself asks the gateway for nothing: the host read the file.
  expect(toGateway).toEqual([]);

  // Opened again in a new page: the rows come from the gateway's history.
  await page.reload();
  await openShell(page);
  await openTask(page, "Pip", TASK);
  await expect(
    page
      .getByTestId("transcript-turn")
      .filter({ hasText: ATTACH_TEXT })
      .getByTestId("bot-file")
      .locator(".bot-file-name"),
  ).toHaveText(["reviews-draft.pdf", "reviews.txt"], { timeout: 30_000 });

  // Dark is the default; light and the phone width show it too, within the screen.
  const again = page
    .getByTestId("transcript-turn")
    .filter({ hasText: ATTACH_TEXT })
    .getByTestId("bot-file")
    .first();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(again).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await again.scrollIntoViewIfNeeded();
  const box = (await again.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.emulateMedia({ colorScheme: null });
});

test("F-115 F-307: choosing a PDF or a text file the bot handed over opens it in the Work pane, Download there gives its exact bytes, and the page fetches nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const key = `${KEY}-pane`;
  const task = `${TASK} in the pane`;
  await gatewayCall("sessions.create", { key, agentId: "pip", label: task });
  const own = new URL(process.env.CLAWTRATE_E2E_URL!).origin;
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== own)
      elsewhere.push(request.url());
  });
  await openShell(page);
  await openTask(page, "Pip", task);
  await gatewayCall("chat.send", {
    sessionKey: key,
    message: "#attach",
    idempotencyKey: `e2e-attach-pane-${RUN}`,
  });
  const turn = page.getByTestId("transcript-turn").filter({ hasText: ATTACH_TEXT });
  const opener = (name: string) =>
    turn.getByRole("button", {
      name: new RegExp(`^${name.replace(".", "\\.")}, .*Open in the Work pane\\.$`),
    });
  await expect(opener("reviews-draft.pdf")).toBeVisible({ timeout: 60_000 });

  // The PDF: its pages, drawn on this device, one under another.
  await opener("reviews-draft.pdf").click();
  const pane = page.getByTestId("work-panel");
  const reader = pane.getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "pdf", { timeout: 30_000 });
  await expect(reader.getByRole("heading", { name: "reviews-draft.pdf" })).toBeVisible();
  await reader.getByRole("button", { name: "About reviews-draft.pdf" }).click();
  await expect(reader.locator(".info-tip-card")).toContainText("By Pip");
  await expect(reader.locator(".pdf-page")).toHaveCount(2);
  await expect(reader.getByTestId("pdf-page-input")).toHaveValue("1");
  await expect(reader.locator(".pdf-page").first()).toHaveAttribute("aria-label", "Page 1 of 2");
  await expect
    .poll(() =>
      reader
        .locator(".pdf-canvas")
        .first()
        .evaluate((c) => (c as HTMLCanvasElement).width),
    )
    .toBeGreaterThan(0);
  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Download reviews-draft.pdf" }).click(),
  ]);
  expect(pdfDownload.suggestedFilename()).toBe("reviews-draft.pdf");
  expect(readFileSync((await pdfDownload.path())!, "latin1")).toBe(reviewsDraftPdf());

  // The whole window, and Escape gives it back.
  await reader.getByRole("button", { name: "Show in the whole window" }).click();
  await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
  await expect(page.getByTestId("bot-list")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
  await expect(reader.getByRole("button", { name: "Show in the whole window" })).toBeFocused();

  // The text file: the code view with its lines, and its bytes as they came.
  await opener("reviews.txt").click();
  await expect(reader).toHaveAttribute("data-body", "code", { timeout: 30_000 });
  await expect(reader.locator(".code-line .lc")).toHaveText(ATTACH_NOTE.trimEnd().split("\n"));
  const [textDownload] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Download reviews.txt" }).click(),
  ]);
  expect(readFileSync((await textDownload.path())!, "utf8")).toBe(ATTACH_NOTE);

  // Nothing the page drew reached for any address but its own host.
  expect(elsewhere).toEqual([]);
});

test("F-635: the gateway's own list of the task's files, read with read access alone, names the files the conversation shows; Sent in chat lists them and opens each in the reader", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const key = `${KEY}-sent`;
  const task = `${TASK} sent in chat`;
  await gatewayCall("sessions.create", { key, agentId: "pip", label: task });
  await openShell(page);
  await openTask(page, "Pip", task);
  await gatewayCall("chat.send", {
    sessionKey: key,
    message: "#attach",
    idempotencyKey: `e2e-attach-sent-${RUN}`,
  });
  const turn = page.getByTestId("transcript-turn").filter({ hasText: ATTACH_TEXT });
  await expect(turn.getByTestId("bot-file")).toHaveCount(2, { timeout: 60_000 });

  // The list as this gateway answers it, to a device paired with read access and nothing more.
  const reader = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate read-only check",
    ["operator.read"],
    [],
  );
  try {
    // The gateway writes the files into the reply's row just after the run: read until they are.
    let listed = handedFileList(null);
    await expect
      .poll(
        async () => {
          listed = handedFileList(
            await reader.request("artifacts.list", { sessionKey: key, messageRole: "assistant" }),
          );
          return listed.files.map((file) => file.name);
        },
        { timeout: 30_000 },
      )
      .toEqual(["reviews-draft.pdf", "reviews.txt"]);
    const history = await gatewayCall<{ messages: Array<{ content?: unknown }> }>("chat.history", {
      sessionKey: key,
    });
    const ids = history.messages.flatMap((message) =>
      (Array.isArray(message.content) ? message.content : []).flatMap((block) => {
        const id = (block as { attachment?: { artifactId?: unknown } }).attachment?.artifactId;
        return typeof id === "string" ? [id] : [];
      }),
    );
    // The same ids the conversation's rows read the files by.
    expect(listed.files.map((file) => file.artifactId)).toEqual(ids);
    expect(listed.files.map((file) => file.mimeType)).toEqual(["application/pdf", "text/plain"]);
  } finally {
    await reader.close();
  }

  // Sent in chat, the first group of Files, and a row opens the reader; Back comes back to it.
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Files" }).click();
  const group = page.getByTestId("sent-in-chat");
  await expect(group.locator(".file-name")).toHaveText(["reviews-draft.pdf", "reviews.txt"]);
  await group.getByRole("button", { name: /^reviews\.txt, / }).click();
  const pane = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(pane).toHaveAttribute("data-body", "code", { timeout: 30_000 });
  await expect(pane.locator(".code-line .lc")).toHaveText(ATTACH_NOTE.trimEnd().split("\n"));
  await pane.getByRole("button", { name: "Back to this task's files" }).click();
  await expect(group.getByRole("button", { name: /^reviews\.txt, / })).toBeFocused();
});
