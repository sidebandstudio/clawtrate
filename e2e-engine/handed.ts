// What a bot hands over on the engine, for the specs that watch it arrive: the files its agent
// made, written into the bot's own folder as an agent writes them, and the message that has the
// web host's scripted agent hand each one over with the engine's `send_file` tool
// (apps/desktop/src/engine/scripted-agents.ts).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { solidPng } from "../packages/core/test/sent-attachments-rows.ts";
import {
  applyStatePatch,
  type BridgeServerMessage,
  type ClawtrateState,
  type HandedFileList,
} from "../packages/core/src/index.ts";
import { botsRoot } from "./bot-folder.ts";

import { HANDED_OVER } from "../apps/desktop/src/engine/scripted-agents.ts";

export { HANDED_OVER };

/** Choose files through the composer's own input in the web and packaged apps. */
export async function attachFiles(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("composer").getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles(files);
}

/** The one file change waiting in the chat, answered on its own card. */
export async function answerFileChange(page: Page, choice: "Allow" | "Don't allow") {
  const card = page.getByTestId("approval-card");
  await card.getByRole("button", { name: choice, exact: true }).click();
}

/** A picture larger than the window, so the viewer opens it fitted below its actual size. */
export const MEADOW = Buffer.from(solidPng(1600, 1000, [64, 140, 90]));

/** A note in plain text. */
export const NOTE = "Lake loop: easy, 6 km.\nRidge path: steep start, 11 km.\n";

/**
 * A page with a script that marks the page if it runs and a link to an outside address: a page
 * drawn safely runs the one and follows the other never.
 */
export const RIDGE_PAGE =
  "<!doctype html>\n<html>\n<head><style>h1 { color: teal; }</style></head>\n<body>\n" +
  "<h1>Ridge loop</h1>\n" +
  '<p>See the <a href="https://trails.example/ridge-loop">trail\'s own page</a>.</p>\n' +
  '<script>document.body.dataset.ran = "yes";</script>\n</body>\n</html>\n';

/** The loop's legs, as JSON longer than the lines a block under a message shows. */
export const LEGS = `${JSON.stringify(
  {
    legs: [
      { name: "Lake", km: 6, climb: 40 },
      { name: "Ridge", km: 11, climb: 420 },
      { name: "Pines", km: 4, climb: 90 },
      { name: "Falls", km: 3, climb: 150 },
    ],
  },
  null,
  2,
)}\n`;

/** A table with a quoted field, as a person's spreadsheet writes one. */
export const STOPS = 'stop,km,note\nLake,0,Start\nRidge,6,"Best view, ""windy"""\nFalls,14,\n';

/**
 * A two-page PDF with one line of text on each page, written out with its cross-reference
 * offsets, so a reader opens it.
 */
export function twoPagePdf(): Buffer {
  const page = (content: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents ${content} 0 R >>`;
  const stream = (text: string) => {
    const body = `BT /F1 14 Tf 24 120 Td (${text}) Tj ET`;
    return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page(5),
    page(6),
    stream("Lake loop review"),
    stream("Ridge path review"),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** The files the bot's agent made, each at its path inside the bot's folder. */
export function madeByBot(botId: string, files: Record<string, Buffer | string>): void {
  for (const [path, bytes] of Object.entries(files)) {
    const at = join(botsRoot(), botId, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, bytes);
  }
}

/** The same address, its page opened with Show commands on: a run's rows drawn (#3888). */
export function withCommands(url: string): string {
  const shown = new URL(url);
  shown.searchParams.set("commands", "show");
  return shown.toString();
}

/** Opens the bot's task named `task` from the rail. */
export async function openTask(page: Page, url: string, bot: string, task: string): Promise<void> {
  await page.goto(url);
  await selectTask(page, bot, task);
}

/** Check the page restored by the reload without navigating away from it. */
export async function reloadTask(page: Page, bot: string, task: string): Promise<void> {
  await page.reload();
  await selectTask(page, bot, task);
}

async function selectTask(page: Page, bot: string, task: string): Promise<void> {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: task })
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

/**
 * Asks the bot to hand over the files at `paths`, and waits for its last words, which it says
 * only once every call has ended.
 */
export async function handOver(page: Page, paths: readonly string[]): Promise<void> {
  const field = page.getByTestId("composer-input");
  await field.fill(`Please hand over ${paths.join(" ")}`);
  await field.press("Enter");
  await expect(page.getByTestId("transcript").getByText(HANDED_OVER)).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * The task's files as the engine lists what its bot handed over: read by a
 * viewer of the host's own, which holds the task open to look at it, as Search's preview does.
 */
export function handedList(url: string, key: string): Promise<HandedFileList> {
  const { host, search } = new URL(url);
  const socket = new WebSocket(`ws://${host}/bridge${search}`);
  let stamp: { gatewayId: string | null; target: number } | null = null;
  let latest: ClawtrateState | null = null;
  const send = (id: string, command: object) =>
    socket.send(JSON.stringify({ type: "command", id, command }));
  return new Promise<HandedFileList>((resolve, reject) => {
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as BridgeServerMessage;
      if (message.type !== "result") {
        // Sent once the host's client is on its engine, which a host just started may not be yet.
        if (message.type === "patch") {
          if (latest === null) return;
          latest = applyStatePatch(latest, message.patch);
        } else {
          latest = message.state;
        }
        const { connection } = latest;
        if (stamp !== null || connection.status !== "connected") return;
        stamp = { gatewayId: connection.gatewayId, target: connection.target };
        send("open", { type: "openSession", key, preview: true });
      } else if (!message.ok) reject(new Error(message.error));
      else if (message.id === "open") send("list", { type: "listHandedFiles", key, stamp });
      else if (message.id === "list") resolve(message.value as HandedFileList);
    };
    socket.onerror = () => reject(new Error("the host's bridge refused the socket"));
  }).finally(() => socket.close());
}
