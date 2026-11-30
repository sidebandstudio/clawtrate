// One outcome for every kind, live and from history (conversation.md 7.3).
//
// Each case is a tool result as the installed OpenClaw 2026.10.6 builds it:
// `jsonResult(payload)` sends the payload as JSON text and as `details`;
// `textResult(text, details)` sends a sentence and `details`. History keeps
// the same text, and of `details` only what the gateway's chat display
// projection keeps (`projectToolResultDetails`): `exitCode`, `durationMs`,
// `cwd`, `sessionKey`, `ok`, `changed`, `created` and `diff`. Every case is
// read three ways: from the live step, from a history block alone, and from
// a history block with the step history rebuilt. All three must agree, and
// the outcome must be the one the result establishes. Invented content only.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyAgentEvent,
  emptyActivity,
  callFromBlock,
  callFromStep,
  lineOf,
  mapHistory,
  RawTable,
  runsFromHistory,
} from "../src/index.ts";
import { capId } from "../src/bounds.ts";
import type * as Runs from "../src/runs.ts";
import type { Run, Step } from "../src/runs.ts";
import { HISTORY_TEXT_CHARS as PAGE_TEXT_CHARS } from "../src/client.ts";
import { MAX_ID_CHARS } from "../src/state-bounds.ts";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

/** What each history request kept of the outbox, as the client handed it to `reconcileOutbox`. */
const evidence = vi.hoisted(() => ({ asked: [] as unknown[][] }));
vi.mock("../src/runs.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Runs>();
  return {
    ...actual,
    reconcileOutbox: (...args: Parameters<typeof actual.reconcileOutbox>) => {
      evidence.asked.push(args[3] === undefined ? [] : [...args[3]]);
      return actual.reconcileOutbox(...args);
    },
  };
});

type Rec = Record<string, unknown>;
type Case = {
  name: string;
  tool: string;
  args: Rec;
  /** The result's text, as sent and as history keeps it. */
  text: string;
  /** The result's `details`, live. */
  details: Rec | null;
  isError?: boolean;
  outcome: string;
  /**
   * The outcome from history, where it cannot be the live one: the gateway cut
   * the stored text, so what only the cut part said is not known (7.3).
   */
  history?: string;
};

const json = (payload: Rec) => JSON.stringify(payload, null, 2);
const jsonCase = (name: string, tool: string, args: Rec, payload: Rec, outcome: string): Case => ({
  name,
  tool,
  args,
  text: json(payload),
  details: payload,
  outcome,
});

/** The detail keys the gateway's history keeps (`projectToolResultDetails`). */
const HISTORY_KEEPS = [
  "exitCode",
  "durationMs",
  "cwd",
  "sessionKey",
  "ok",
  "changed",
  "created",
  "diff",
];
const kept = (details: Rec | null): Rec | null => {
  if (!details) return null;
  const out: Rec = {};
  for (const key of HISTORY_KEEPS) if (key in details) out[key] = details[key];
  return Object.keys(out).length ? out : null;
};

const NO_CONTENTS =
  "Read did not return file contents because it detected a binary document [application/pdf]. Use an available document parser or converter, or convert the file to text, Markdown, or CSV, then read the converted file.";
const FETCHED = {
  url: "https://source.example/guide",
  finalUrl: "https://source.example/guide",
  contentType: "text/plain",
  status: 200,
  extractMode: "markdown",
  extractor: "raw",
  externalContent: { untrusted: true, source: "web_fetch", wrapped: true },
  length: 10,
  fetchedAt: "2026-11-17T00:00:00Z",
  tookMs: 40,
  text: "Page excerpt",
};
/** A page as the installed `web_fetch` returns it, its fields in their order. */
const pageOf = (truncated: boolean, text: string) => ({
  url: "https://source.example/guide",
  finalUrl: "https://source.example/guide",
  status: 200,
  contentType: "text/plain",
  extractMode: "markdown",
  extractor: "raw",
  externalContent: { untrusted: true, source: "web_fetch", wrapped: true },
  truncated,
  length: text.length,
  rawLength: truncated ? 95000 : text.length,
  text,
  tookMs: 29,
});
const DIFF = "--- a/notes.md\n+++ b/notes.md\n@@ -0,0 +1 @@\n+Trail";

const CASES: Case[] = [
  // 1 read
  {
    name: "read: content",
    tool: "read",
    args: { path: "notes.md" },
    text: "Trail note",
    details: { kind: "file", content: "Trail note" },
    outcome: "done",
  },
  {
    name: "read: binary document",
    tool: "read",
    args: { path: "report.pdf" },
    text: NO_CONTENTS,
    details: { kind: "text", content: NO_CONTENTS },
    outcome: "unavailable",
  },
  {
    name: "read: no readable text",
    tool: "read",
    args: { path: "blob.bin" },
    text: "File contains no readable text (512 bytes).",
    details: { kind: "text" },
    outcome: "unavailable",
  },
  {
    name: "read: past the end",
    tool: "read",
    args: { path: "notes.md", offset: 90 },
    text: "Offset 90 is beyond end of file (12 lines total). Retry with offset <= 12.",
    details: { kind: "text" },
    outcome: "unavailable",
  },
  {
    name: "read: optional file absent",
    tool: "read",
    args: { path: "maybe.md", optional: true },
    text: "Optional file not found: maybe.md.",
    details: { kind: "not_found", status: "not_found", path: "maybe.md", optional: true },
    outcome: "notfound",
  },
  {
    name: "read: error",
    tool: "read",
    args: { path: "gone.md" },
    text: "ENOENT: no such file",
    details: null,
    isError: true,
    outcome: "failed",
  },
  // 2 ls
  {
    name: "ls: listing",
    tool: "ls",
    args: { path: "." },
    text: "notes.md\nlogs/",
    details: { content: "notes.md\nlogs/" },
    outcome: "done",
  },
  // 3, 4 edit and memory
  {
    name: "write: created",
    tool: "write",
    args: { path: "notes.md", content: "Trail" },
    text: "Successfully wrote 5 bytes to notes.md",
    details: { changed: true, created: true, diff: DIFF },
    outcome: "done",
  },
  {
    name: "edit: unchanged",
    tool: "edit",
    args: { path: "notes.md", edits: [] },
    text: "No changes made to notes.md",
    details: { changed: false },
    outcome: "unchanged",
  },
  {
    name: "memory: saved",
    tool: "write",
    args: { path: "memory/2026-11-17.md", content: "Trail" },
    text: "Successfully wrote 5 bytes to memory/2026-11-17.md",
    details: { changed: true, created: true, diff: DIFF },
    outcome: "done",
  },
  {
    name: "patch: no words",
    tool: "apply_patch",
    args: { input: "*** Update File: notes.md" },
    text: "",
    details: null,
    outcome: "made",
  },
  // 5 memory look-ups
  jsonCase(
    "memory_search: results",
    "memory_search",
    { query: "trail" },
    { results: [{ path: "memory/a.md" }] },
    "done",
  ),
  jsonCase(
    "memory_search: partial",
    "memory_search",
    { query: "trail" },
    { results: [], partial: true },
    "partial",
  ),
  jsonCase(
    "memory_search: disabled",
    "memory_search",
    { query: "trail" },
    { results: [], disabled: true, warning: "Memory search is off." },
    "unavailable",
  ),
  jsonCase(
    "memory_get: not found",
    "memory_get",
    { path: "a.md" },
    { status: "not_found", path: "a.md", text: "" },
    "notfound",
  ),
  jsonCase(
    "memory_get: error",
    "memory_get",
    { path: "a.md" },
    { status: "error", error: "read failed", text: "" },
    "failed",
  ),
  jsonCase(
    "memory_get: forbidden",
    "memory_get",
    { path: "a.md" },
    { status: "forbidden", error: "Not allowed" },
    "refused",
  ),
  // 6 commands
  {
    name: "exec: exit 0",
    tool: "exec",
    args: { command: "echo trail" },
    text: "trail",
    details: { status: "completed", exitCode: 0, durationMs: 40, cwd: "/workspace/bot" },
    outcome: "done",
  },
  {
    name: "exec: exit 1",
    tool: "exec",
    args: { command: "grep -c x notes.md" },
    text: "0",
    details: { status: "completed", exitCode: 1, durationMs: 40 },
    outcome: "done",
  },
  {
    name: "exec: approval pending",
    tool: "exec",
    args: { command: "mv a b" },
    text: "Approval required (id ab12, full ab12-cd34).\nHost: gateway\nCWD: /workspace/bot\nCommand:\n```sh\nmv a b\n```",
    details: { status: "approval-pending", approvalId: "ab12-cd34" },
    outcome: "waiting",
  },
  {
    name: "exec: timed out",
    tool: "exec",
    args: { command: "rsync a b", timeoutSeconds: 120 },
    text: "Command timed out after 120 seconds.",
    details: { status: "failed", timedOut: true },
    isError: true,
    outcome: "failed",
  },
  {
    name: "exec: denied",
    tool: "exec",
    args: { command: "rm a" },
    text: "Exec denied (gateway id=ab12, user-denied): rm a",
    details: null,
    isError: true,
    outcome: "denied",
  },
  // 8, 9, 10 web
  jsonCase(
    "web_search: results",
    "web_search",
    { query: "trail" },
    { query: "trail", count: 1, results: [{ title: "Trail", url: "https://search.example/t" }] },
    "done",
  ),
  jsonCase(
    "web_search: unavailable",
    "web_search",
    { query: "trail" },
    { error: "missing_brave_api_key", message: "Search needs a key." },
    "unavailable",
  ),
  jsonCase(
    "x_search: unavailable",
    "x_search",
    { query: "trail" },
    { error: "missing_xai_api_key", message: "x_search needs xAI credentials." },
    "unavailable",
  ),
  jsonCase(
    "web_fetch: whole page",
    "web_fetch",
    { url: FETCHED.url },
    { ...FETCHED, truncated: false, rawLength: 10 },
    "done",
  ),
  jsonCase(
    "web_fetch: cut page",
    "web_fetch",
    { url: FETCHED.url },
    { ...FETCHED, truncated: true, rawLength: 2000 },
    "partial",
  ),
  // 12 computer: its act's result is its text, and its details' `result`
  {
    name: "computer: confirmed",
    tool: "computer",
    args: { action: "left_click" },
    text: json({ action: "left_click", ok: true, effect: "confirmed" }),
    details: { action: "left_click", result: { ok: true, effect: "confirmed" } },
    outcome: "done",
  },
  {
    name: "computer: not confirmed",
    tool: "computer",
    args: { action: "left_click" },
    text: json({ action: "left_click", ok: true, effect: "unverifiable" }),
    details: { action: "left_click", result: { ok: true, effect: "unverifiable" } },
    outcome: "unconfirmed",
  },
  {
    name: "computer: failed act",
    tool: "computer",
    args: { action: "left_click" },
    text: json({ action: "left_click", ok: false }),
    details: { action: "left_click", result: { ok: false } },
    outcome: "failed",
  },
  // 13 phone
  jsonCase(
    "mobile_ui: needs confirmation",
    "mobile_ui",
    { action: "act", mobileAction: { type: "tap" } },
    { code: "confirmation_required", package: "app", target: "Pay", proposedEffect: "pays" },
    "refused",
  ),
  jsonCase(
    "mobile_ui: observed",
    "mobile_ui",
    { action: "observe" },
    { snapshotId: "s1", package: "app" },
    "done",
  ),
  // 15 routines
  jsonCase(
    "automations: added",
    "automations",
    { action: "add", job: { name: "Cleanup" } },
    { id: "job-1", name: "Cleanup" },
    "done",
  ),
  jsonCase(
    "automations: queued run",
    "automations",
    { action: "run", id: "job-1" },
    { enqueued: true },
    "queued",
  ),
  jsonCase(
    "automations: nothing to remove",
    "automations",
    { action: "remove", id: "job-1" },
    { removed: false },
    "notfound",
  ),
  // 17 tasks
  jsonCase(
    "sessions_history: forbidden",
    "sessions_history",
    { sessionKey: "agent:marlow:main" },
    { status: "forbidden", error: "Visibility restricted" },
    "refused",
  ),
  jsonCase(
    "sessions_list: listed",
    "sessions_list",
    { limit: 5 },
    { count: 2, sessions: [{}, {}] },
    "done",
  ),
  // 18 helpers
  jsonCase(
    "sessions_spawn: accepted",
    "sessions_spawn",
    { task: "Price check" },
    { status: "accepted", childSessionKey: "agent:otto:sub" },
    "started",
  ),
  jsonCase(
    "sessions_spawn: forbidden",
    "sessions_spawn",
    { task: "Price check" },
    { status: "forbidden", error: "Not allowed" },
    "refused",
  ),
  // 19 question: words, then its JSON
  {
    name: "ask_user: answered",
    tool: "ask_user",
    args: { questions: [{ question: "Which route?" }] },
    text: `Route: Lake loop\n\n${json({ status: "answered", answers: { route: ["Lake loop"] } })}`,
    details: { status: "answered", answers: { route: ["Lake loop"] } },
    outcome: "done",
  },
  {
    name: "ask_user: no answer",
    tool: "ask_user",
    args: { questions: [{ question: "Which route?" }] },
    text: json({ status: "no_answer" }),
    details: { status: "no_answer" },
    outcome: "made",
  },
  // 20 plan and goal: the card's words, then its JSON, joined
  {
    name: "progress_card: first",
    tool: "progress_card",
    args: { plan: [{ step: "a", status: "pending" }] },
    text: `Progress card updated (rev 1, 0/1 done)${json({ revision: 1, steps: { completed: 0, total: 1 } })}`,
    details: { revision: 1, steps: { completed: 0, total: 1 } },
    outcome: "done",
  },
  {
    name: "progress_card: cleared",
    tool: "progress_card",
    args: {},
    text: `Progress card cleared${json({ revision: null, steps: null })}`,
    details: { revision: null, steps: null },
    outcome: "done",
  },
  jsonCase(
    "update_goal: refused transition",
    "update_goal",
    { status: "complete" },
    { status: "error", error: "No active goal requires a status change." },
    "failed",
  ),
  // 21 media
  {
    name: "image_generate: made",
    tool: "image_generate",
    args: { action: "generate", prompt: "A house" },
    text: "Generated 2 images with acme/pic-1.\nMEDIA: out/a.png\nMEDIA: out/b.png",
    details: { paths: ["out/a.png", "out/b.png"] },
    outcome: "done",
  },
  {
    name: "image_generate: started",
    tool: "image_generate",
    args: { action: "generate", prompt: "A house" },
    text: "Background task started for image generation (task-1). Do not call image_generate again for this request.",
    details: { async: true, status: "started", taskId: "task-1" },
    outcome: "started",
  },
  {
    name: "image_generate: empty list",
    tool: "image_generate",
    args: { action: "generate", prompt: "A house" },
    text: "",
    details: { paths: [] },
    outcome: "made",
  },
  {
    name: "tts: spoken",
    tool: "tts",
    args: { text: "Hello" },
    text: "(spoken) Hello",
    details: { audioPath: "out/a.mp3", provider: "acme" },
    outcome: "done",
  },
  // 22 documents and images
  {
    name: "pdf: too many",
    tool: "pdf",
    args: { pdfs: Array(11).fill("a.pdf") },
    text: "Too many PDFs: 11 provided, maximum is 10. Please reduce the number.",
    details: { error: "too_many_pdfs", count: 11, max: 10 },
    outcome: "refused",
  },
  {
    name: "pdf: unsupported",
    tool: "pdf",
    args: { pdf: "ftp://a.example/a.pdf" },
    text: "Unsupported PDF reference: ftp://a.example/a.pdf. Use a file path, file:// URL, or http(s) URL.",
    details: { error: "unsupported_pdf_reference", pdf: "ftp://a.example/a.pdf" },
    outcome: "refused",
  },
  {
    name: "view_image: too many",
    tool: "view_image",
    args: { paths: Array(21).fill("a.png") },
    text: "Too many images: 21 provided, maximum is 20. Please reduce the number of images.",
    details: { error: "too_many_images", count: 21, max: 20 },
    outcome: "refused",
  },
  {
    name: "pdf: read",
    tool: "pdf",
    args: { pdf: "a.pdf" },
    text: "The report covers two sites.",
    details: { model: "acme/doc" },
    outcome: "done",
  },
  // 23 channels
  jsonCase(
    "conversations_send: sent",
    "conversations_send",
    { conversationRef: "c1", message: "Hi" },
    { status: "sent", channel: "telegram" },
    "done",
  ),
  jsonCase(
    "conversations_send: queued",
    "conversations_send",
    { conversationRef: "c1", message: "Hi" },
    { status: "queued", channel: "telegram" },
    "queued",
  ),
  jsonCase(
    "conversations_send: suppressed",
    "conversations_send",
    { conversationRef: "c1", message: "Hi" },
    { status: "suppressed" },
    "suppressed",
  ),
  // 24 a tool server: its text is the server's output, never read as the gateway's payload
  {
    name: "server: JSON output",
    tool: "coder__slow_task",
    args: { seconds: 8 },
    text: JSON.stringify({ status: "done", seconds: 8 }),
    details: {
      mcpServer: "coder",
      mcpTool: "slow_task",
      structuredContent: { status: "done", seconds: 8 },
    },
    outcome: "done",
  },
  {
    name: "server: empty output",
    tool: "coder__slow_task",
    args: { seconds: 8 },
    text: "",
    details: { mcpServer: "coder", mcpTool: "slow_task" },
    outcome: "made",
  },
  // 24 a call the gateway blocked before launch: its details are not kept, its words are
  {
    name: "server: blocked at admission",
    tool: "coder__send_message",
    args: { message: "Hi" },
    text: "Tool execution was blocked before launch.",
    details: { status: "blocked", deniedReason: "tool-admission" },
    outcome: "blocked",
  },
  // 26 any other tool
  jsonCase("general: ok", "skills_search", { query: "invoice" }, { ok: true, results: [] }, "done"),
  jsonCase(
    "general: unrecognized",
    "skills_search",
    { query: "invoice" },
    { requestId: "r1" },
    "made",
  ),
  jsonCase(
    "general: nested failure",
    "skills_search",
    { query: "invoice" },
    { status: "redirect", result: { ok: false } },
    "failed",
  ),
  // More of the installed shapes, kind by kind (OpenClaw 2026.10.6 result builders).
  // read: its notes and notices
  {
    name: "read: after a resolved filename",
    tool: "read",
    args: { path: "Survey Report.md" },
    text: "[Resolved filename: Survey\u00a0Report.md -> Survey Report.md.]\nA route\nA map",
    details: { kind: "file" },
    outcome: "done",
  },
  {
    name: "read: binary after a resolved filename",
    tool: "read",
    args: { path: "Survey Report.pdf" },
    text: `[Resolved filename: Survey\u00a0Report.pdf -> Survey Report.pdf.]\n${NO_CONTENTS}`,
    details: { kind: "text" },
    outcome: "unavailable",
  },
  {
    name: "read: empty file",
    tool: "read",
    args: { path: "empty.md" },
    text: "File is empty (0 bytes).",
    details: { kind: "text" },
    outcome: "made",
  },
  {
    name: "read: blank lines",
    tool: "read",
    args: { path: "blank.md" },
    text: "File contains 2 blank lines.",
    details: { kind: "text" },
    outcome: "done",
  },
  {
    name: "read: image",
    tool: "read",
    args: { path: "chart.png" },
    text: "Read image file [image/png]",
    details: { kind: "image" },
    outcome: "done",
  },
  {
    name: "read: image omitted for the model",
    tool: "read",
    args: { path: "chart.png" },
    text: "Read image file [image/png]\n[Current model does not support images. The image will be omitted from this request.]",
    details: { kind: "text" },
    outcome: "unavailable",
  },
  {
    name: "read: the page asked for",
    tool: "read",
    args: { path: "notes.md", limit: 1 },
    text: "A route\n\n[2 more lines in file. Use offset=2 to continue.]",
    details: { kind: "truncated", content: "A route" },
    outcome: "done",
  },
  {
    name: "read: capped by lines",
    tool: "read",
    args: { path: "long.md" },
    text: "Line one\nLine two\n\n[Showing lines 1-1227 of 3300 (50KB limit). Use offset=1228 to continue.]",
    details: { kind: "truncated" },
    outcome: "partial",
  },
  {
    name: "read: capped by bytes",
    tool: "read",
    args: { path: "wide.md" },
    text: "aaaa\n\n[Read output capped at 50KB for this call. Use offset=1, cursor=51200 to continue.]",
    details: { kind: "truncated" },
    outcome: "partial",
  },
  {
    name: "read: long content, cut in history",
    tool: "read",
    args: { path: "long.md" },
    text: "An ordinary line of the document.\n".repeat(400),
    details: { kind: "file" },
    outcome: "done",
    history: "made",
  },
  {
    name: "read: long capped content, cut in history",
    tool: "read",
    args: { path: "long.md" },
    text: `${"An ordinary line of the document.\n".repeat(400)}\n[Showing lines 1-400 of 3400 (50KB limit). Use offset=401 to continue.]`,
    details: { kind: "truncated" },
    outcome: "partial",
    history: "made",
  },
  // read: longer than this app keeps of a step's text, whole in history (a workspace file)
  {
    name: "read: longer than the engine's copy, whole",
    tool: "read",
    args: { path: "AGENTS.md" },
    text: "A line of the workspace guide.\n".repeat(200),
    details: { kind: "file" },
    outcome: "done",
  },
  {
    name: "read: longer than the engine's copy, capped at its end",
    tool: "read",
    args: { path: "long.md" },
    text: `${"A line of the long file.\n".repeat(200)}\n[Showing lines 1-200 of 3400 (50KB limit). Use offset=201 to continue.]`,
    details: { kind: "truncated" },
    outcome: "partial",
  },
  // command: backgrounded
  {
    name: "exec: returned to the background",
    tool: "exec",
    args: { command: "printf trail" },
    text: "Command still running (session review, pid 42). Use process (list/poll/log/write/kill/clear/remove) for follow-up.",
    details: { status: "running", sessionId: "review", pid: 42 },
    outcome: "made",
  },
  // web: the gateway's normalized answers
  jsonCase(
    "web_search: answer",
    "web_search",
    { query: "trail" },
    { kind: "answer", provider: "p", query: "trail", content: "The trail is open.", citations: [] },
    "done",
  ),
  jsonCase(
    "web_search: truncated results",
    "web_search",
    { query: "trail" },
    {
      kind: "results",
      provider: "p",
      query: "trail",
      count: 10,
      results: Array.from({ length: 10 }, () => ({
        title: "A trail",
        url: "https://search.example/t",
      })),
      truncated: true,
    },
    "partial",
  ),
  jsonCase(
    "web_search: truncated answer",
    "web_search",
    { query: "trail" },
    {
      kind: "answer",
      provider: "p",
      query: "trail",
      content: "The trail is open.",
      citations: [],
      truncated: true,
    },
    "partial",
  ),
  jsonCase(
    "web_search: provider error",
    "web_search",
    { query: "trail" },
    { kind: "error", provider: "p", error: "provider_error", message: "provider unavailable" },
    "unavailable",
  ),
  jsonCase(
    "web_search: raw payload",
    "web_search",
    { query: "trail" },
    { kind: "raw", provider: "p", data: { note: "no contract" } },
    "made",
  ),
  // page: long, cut in history after its `truncated`
  jsonCase(
    "web_fetch: long cut page",
    "web_fetch",
    { url: FETCHED.url },
    pageOf(true, "Ordinary text explaining the trail. ".repeat(420)),
    "partial",
  ),
  jsonCase(
    "web_fetch: long whole page",
    "web_fetch",
    { url: FETCHED.url },
    pageOf(false, "Ordinary text explaining the trail. ".repeat(420)),
    "done",
  ),
  jsonCase(
    "web_fetch: no text",
    "web_fetch",
    { url: FETCHED.url },
    pageOf(false, ""),
    "unavailable",
  ),
  // recall: a large partial search, whose `partial` history cuts away
  {
    ...jsonCase(
      "memory_search: large partial",
      "memory_search",
      { query: "trail" },
      {
        results: Array.from({ length: 15 }, (_, i) => ({
          path: `memory/n-${i}.md`,
          snippet: "An ordinary hit. ".repeat(40),
        })),
        provider: "local",
        partial: true,
      },
      "partial",
    ),
    history: "made",
  },
  // routines
  jsonCase(
    "automations: did not run",
    "automations",
    { action: "run", jobId: "sample" },
    { ok: true, ran: false, reason: "invalid-spec" },
    "refused",
  ),
  jsonCase(
    "automations: run finished with an error",
    "automations",
    { action: "run", jobId: "sample" },
    {
      ok: true,
      enqueued: true,
      finished: true,
      run: { status: "error", error: "The job failed." },
    },
    "failed",
  ),
  jsonCase(
    "automations: run finished, no record",
    "automations",
    { action: "run", jobId: "sample" },
    {
      ok: true,
      enqueued: true,
      finished: true,
      runId: "r",
      note: "Finished, but its run history is not visible to this turn",
    },
    "made",
  ),
  jsonCase(
    "automations: run complete",
    "automations",
    { action: "run", jobId: "sample" },
    { ok: true, enqueued: true, finished: true, run: { status: "ok" } },
    "done",
  ),
  jsonCase(
    "automations: next check",
    "automations",
    { action: "next_check" },
    { ok: true, delayMs: 60000 },
    "done",
  ),
  // channels: sent is sent, whatever happened to the reply
  {
    ...jsonCase(
      "conversations_turn: sent, reply timed out",
      "conversations_turn",
      { conversationRef: "c1", message: "Hi" },
      {
        conversationRef: "c1",
        channel: "example",
        status: "timeout",
        messageId: "m1",
        correlationPersisted: true,
      },
      "made",
    ),
    isError: true,
  },
  {
    ...jsonCase(
      "conversations_turn: sent, correlation off",
      "conversations_turn",
      { conversationRef: "c1", message: "Hi" },
      {
        conversationRef: "c1",
        channel: "example",
        status: "sent",
        messageId: "m1",
        error:
          "Channel delivery did not preserve its prepared message id; reply correlation was disabled.",
      },
      "done",
    ),
    isError: true,
  },
  jsonCase(
    "conversations_turn: replied",
    "conversations_turn",
    { conversationRef: "c1", message: "Hi" },
    { conversationRef: "c1", channel: "example", status: "replied", reply: "Thanks" },
    "done",
  ),
  // tool servers
  {
    name: "server: plain text",
    tool: "coder__slow_task",
    args: { seconds: 3 },
    text: "This workspace allows the quick mode only.",
    details: { mcpServer: "coder", mcpTool: "slow_task" },
    outcome: "done",
  },
  {
    name: "server: image only",
    tool: "coder__slow_task",
    args: {},
    text: "",
    details: { mcpServer: "coder", mcpTool: "slow_task" },
    outcome: "made",
  },
  {
    name: "server: plugin veto, flagged",
    tool: "coder__slow_task",
    args: { seconds: 3 },
    text: "This workspace allows the quick mode only.",
    details: {
      status: "blocked",
      deniedReason: "plugin-before-tool-call",
      reason: "This workspace allows the quick mode only.",
    },
    isError: true,
    outcome: "blocked",
    history: "failed",
  },
  // the rest
  jsonCase(
    "ask_user: dismissed",
    "ask_user",
    { questions: [{ question: "Which route?" }] },
    { status: "dismissed" },
    "made",
  ),
  jsonCase(
    "create_goal: set",
    "create_goal",
    { objective: "Plan the trip" },
    { ok: true, goal: { objective: "Plan the trip" } },
    "done",
  ),
  jsonCase(
    "image_generate: models listed",
    "image_generate",
    { action: "list" },
    { providers: [{ id: "acme" }] },
    "done",
  ),
  {
    name: "computer: screenshot",
    tool: "computer",
    args: { action: "screenshot" },
    text: "screenshot 1280x800 (screen 0, frameId f1)",
    details: { action: "screenshot", width: 1280, height: 800 },
    outcome: "done",
  },
  jsonCase("subagents: listed", "subagents", { action: "list" }, { agents: [] }, "done"),
  {
    name: "view_image: looked",
    tool: "view_image",
    args: { path: "chart.png" },
    text: "A bar chart of monthly costs.",
    details: null,
    outcome: "done",
  },
];

/** The line without its duration, which history does not report. */
const said = (spoken: string) =>
  spoken.replace(/, [0-9.]+ seconds?(?=$|,)/, "").replace(/, done$/, "");

/** How the gateway stores a result's text in history: up to 8,000 characters, then cut and flagged. */
const HISTORY_TEXT_CHARS = 8000;

/** The live run's step for the case, through the engine's own events. */
function liveOf(c: Case): { step: Step; run: Run } {
  let activity = emptyActivity;
  let seq = 0;
  const ctx = { sessionKey: "agent:otto:disk-space", now: 5_000, raw: new RawTable() };
  const send = (stream: string, data: Rec) => {
    seq += 1;
    activity = applyAgentEvent(
      activity,
      { runId: "run-l", seq, stream, ts: 1_000 + seq * 300, sessionKey: ctx.sessionKey, data },
      ctx,
    ).activity;
  };
  send("lifecycle", { phase: "start", startedAt: 1_000 });
  send("tool", { phase: "start", name: c.tool, toolCallId: c.name, args: c.args });
  send("tool", {
    phase: "result",
    name: c.tool,
    toolCallId: c.name,
    isError: c.isError === true,
    result: {
      content: [{ type: "text", text: c.text }],
      ...(c.details ? { details: c.details } : {}),
    },
  });
  send("lifecycle", { phase: "end" });
  const run = activity.runs[0]!;
  return { step: run.steps.find((each) => each.toolCallId === c.name)!, run };
}

/**
 * The case as `chat.history` returns it: the call's row and its result's row,
 * details as kept. `gatewayCut` stores the text as the gateway does, cut and
 * flagged past its bound; without it the whole text reaches this app, which
 * cuts its block at its own bound.
 */
function historyOf(c: Case, gatewayCut = true) {
  const long = c.text.length > HISTORY_TEXT_CHARS;
  const cut = gatewayCut && long;
  const rows = [
    { role: "user", content: "Go.", timestamp: 1_000, __openclaw: { id: "u1" } },
    {
      role: "assistant",
      content: [{ type: "toolCall", id: c.name, name: c.tool, arguments: c.args }],
      timestamp: 2_000,
      __openclaw: { id: "a1", runId: "run-h" },
    },
    {
      role: "toolResult",
      toolCallId: c.name,
      toolName: c.tool,
      content: [
        {
          type: "text",
          text: cut ? `${c.text.slice(0, HISTORY_TEXT_CHARS)}\n...(truncated)...` : c.text,
        },
      ],
      isError: c.isError === true,
      ...(kept(c.details) ? { details: kept(c.details) } : {}),
      timestamp: 2_400,
      __openclaw: { id: "r1", runId: "run-h", ...(cut ? { truncated: true } : {}) },
    },
  ];
  const ctx = { sessionKey: "agent:otto:disk-space", now: 5_000, raw: new RawTable() };
  const block = mapHistory(rows)
    .flatMap((item) => item.blocks)
    .find((each) => each.kind === "tool-call")!;
  const run = runsFromHistory(rows, null, ctx)[0]!;
  return {
    block: block as Extract<typeof block, { kind: "tool-call" }>,
    step: run.steps.find((each) => each.toolCallId === c.name)!,
    run,
  };
}

describe("every kind's outcome is the same live and from history", () => {
  for (const c of CASES) {
    it(`${c.name}: ${c.outcome}${c.history ? `, from history ${c.history}` : ""}`, () => {
      // What the app reads every call with: the gateway's name map for tool-server tools
      // (`tools.effective`), which a reload needs since history keeps no `mcpServer`.
      const ctx = { toolServers: { coder__slow_task: { server: "coder", tool: "slow_task" } } };
      const live = liveOf(c);
      const liveLine = lineOf(callFromStep(live.step, live.run), ctx);
      const history = historyOf(c);
      const whole = historyOf(c, false);
      // History with the engine's step; history's block alone (the step not kept); and the
      // block of a whole stored text, cut at this app's own bound.
      const readings = [
        lineOf(callFromBlock(history.block, history.step, history.run), ctx),
        lineOf(callFromBlock(history.block, undefined, undefined), ctx),
        lineOf(callFromBlock(whole.block, undefined, undefined), ctx),
      ];
      expect(liveLine.outcome).toBe(c.outcome);
      for (const reading of readings) {
        expect(reading.outcome).toBe(c.history ?? c.outcome);
        // The same words as live, the duration aside, where history can say what live said.
        // (A read's line count included: "200 lines" from the whole text, however it was kept.)
        if (!c.history) expect(said(reading.spoken)).toBe(said(liveLine.spoken));
        // Never more than live: a cut result is never Done from history when live was not.
        if (liveLine.outcome !== "done") expect(reading.outcome).not.toBe("done");
      }
    });
  }
});

// A sent message and the history that confirms it (F-075, F-278). OpenClaw 2026.10.6 names the
// session a task's history came from (`chat.history` `sessionId`, docs/research/
// gateway-capabilities.md). A task deleted elsewhere can be made again under the same key as a
// new session, whose rows count their sequence from 1 again.

/** Two rows of the first session, the user's with its own key. */
const FIRST = [
  {
    role: "user",
    content: "Check the disk.",
    __openclaw: { id: "a-1", seq: 1, idempotencyKey: "earlier:user" },
  },
  {
    role: "assistant",
    content: [{ type: "text", text: "It is fine." }],
    __openclaw: { id: "a-2", seq: 2 },
  },
];

/**
 * A task whose history names `sessionId` (none when undefined), and a message sent to it, answered
 * with `messageSeq` 3. The read its answer asks for is held: `answer` answers it with what
 * `history` holds by then, as a read that comes back after a slow network or a reconnect does.
 * Each answer to a read of the task ends with the row that names that read (`readMark`).
 */
async function sentIn(sessionId: string | undefined) {
  const gateway = grantingGateway();
  const history: { sessionId?: string; messages: unknown[] } = {
    ...(sessionId ? { sessionId } : {}),
    messages: FIRST,
  };
  let held: Promise<void> | null = null;
  let marked = 0;
  gateway.handlers["chat.history"] = async () => {
    const n = (marked += 1);
    if (held) await held;
    return { ...history, messages: [...history.messages, readMark(n)], hasMore: false };
  };
  gateway.handlers["chat.send"] = () => ({ runId: "run-1", status: "started", messageSeq: 3 });
  const opened = await openTask({ gateway });
  const read = deferred<void>();
  held = read.promise;
  const reads = () => gateway.calls("chat.history").length;
  const before = reads();
  const id = opened.client.sendMessage(KEY, "Free some space.");
  await until(() => opened.transcript().outbox[0]?.status === "sent" && reads() > before);
  // The read the send's answer asked for.
  const asked = marked;
  return {
    ...opened,
    history,
    id,
    message: () => opened.transcript().outbox.find((each) => each.id === id),
    run: () => opened.transcript().runs.find((each) => each.id === "run-1"),
    answer: async () => {
      read.resolve();
      await until(() => appliedRead(opened.transcript()) >= asked);
      await sleep(50);
    },
  };
}

/** The session that replaced the task: a row of the person's from elsewhere at sequence 3, with no key. */
const REPLACEMENT = [
  { role: "user", content: "From the channel.", __openclaw: { id: "b-1", seq: 1 } },
  {
    role: "assistant",
    content: [{ type: "text", text: "Hello." }],
    __openclaw: { id: "b-2", seq: 2 },
  },
  { role: "user", content: "Another message.", __openclaw: { id: "b-3", seq: 3 } },
];

describe("history settles a sent message by its key from any session, and by its sequence number only from the session it was written in (F-075, F-278)", () => {
  it("a read of another session under the key, with a row at its sequence number, settles nothing: its words stay, unconfirmed", async () => {
    const { client, history, id, message, run, answer, transcript } = await sentIn("s-A");
    expect(message()).toMatchObject({ status: "sent", messageSeq: 3 });
    history.sessionId = "s-B";
    history.messages = REPLACEMENT;
    await answer();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({ text: "Free some space.", status: "unconfirmed" });
    // Bound to the session the history read named when its words were written, and only that.
    expect(message()?.sessionId).toBe("s-A");
    expect(transcript().sessionId).toBe("s-B");
    client.stop();
  });

  it("a read of another session that holds its key settles it: a key names one message, whichever session the gateway wrote it in", async () => {
    const { client, history, id, message, run, answer, transcript } = await sentIn("s-A");
    history.sessionId = "s-B";
    history.messages = [
      {
        role: "user",
        content: "Free some space.",
        __openclaw: { id: "b-1", seq: 1, idempotencyKey: `${id}:user` },
      },
    ];
    await answer();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "b-1:0" });
    expect(transcript().sessionId).toBe("s-B");
    client.stop();
  });

  it("a read of another session whose row at its sequence number carries another message's key settles nothing", async () => {
    const { client, history, id, message, run, answer } = await sentIn("s-A");
    history.sessionId = "s-B";
    history.messages = [
      ...REPLACEMENT.slice(0, 2),
      {
        role: "user",
        content: "Free some space.",
        __openclaw: { id: "b-3", seq: 3, idempotencyKey: "other:user" },
      },
    ];
    await answer();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({ text: "Free some space.", status: "unconfirmed" });
    client.stop();
  });

  it("another task's history that holds its key settles nothing: its key is looked for in its own task's history only", async () => {
    const { client, gateway, id, message, answer } = await sentIn("s-A");
    const other = "agent:otto:other-task";
    const ownAnswer = gateway.handlers["chat.history"]!;
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === other
        ? {
            sessionId: "s-B",
            messages: [
              {
                role: "user",
                content: "Free some space.",
                __openclaw: { id: "o-1", seq: 1, idempotencyKey: `${id}:user` },
              },
            ],
            hasMore: false,
          }
        : ownAnswer(params);
    client.openSession(other);
    await until(() => client.state.transcripts[other]?.status === "ready");
    await answer();
    expect(message()).toMatchObject({ text: "Free some space.", sessionId: "s-A" });
    client.stop();
  });

  it("a read of the session it was written in settles it by its key", async () => {
    const { client, history, id, message, run, answer } = await sentIn("s-A");
    history.messages = [
      ...FIRST,
      {
        role: "user",
        content: "Free some space.",
        __openclaw: { id: "a-3", seq: 3, idempotencyKey: `${id}:user` },
      },
    ];
    await answer();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "a-3:2" });
    client.stop();
  });

  it("a read of the session it was written in settles it by its sequence number", async () => {
    const { client, history, message, run, answer } = await sentIn("s-A");
    history.messages = [
      ...FIRST,
      { role: "user", content: "Free some space.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    await answer();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "a-3:2" });
    client.stop();
  });

  it("written in a session past the id cap, it is bound to no id: its key settles it from any session", async () => {
    const long = `s-${"x".repeat(MAX_ID_CHARS)}`;
    const { client, history, id, message, run, answer } = await sentIn(long);
    expect(message()).toMatchObject({ status: "sent", sessionId: "" });
    history.sessionId = capId(long, MAX_ID_CHARS);
    history.messages = [
      ...FIRST,
      {
        role: "user",
        content: "Free some space.",
        __openclaw: { id: "a-3", seq: 3, idempotencyKey: `${id}:user` },
      },
    ];
    await answer();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "a-3:2" });
    client.stop();
  });

  it("written in a session past the id cap, it is bound to no id: a short id equal to its digest, with a row at its sequence number, settles nothing", async () => {
    const long = `s-${"x".repeat(MAX_ID_CHARS)}`;
    const { client, history, id, message, run, answer } = await sentIn(long);
    expect(message()).toMatchObject({ status: "sent", sessionId: "" });
    // An ordinary session id that reads as the digest, with a row of no key at its sequence.
    history.sessionId = capId(long, MAX_ID_CHARS);
    history.messages = [
      ...FIRST,
      { role: "user", content: "Free some space.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    await answer();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({
      text: "Free some space.",
      status: "unconfirmed",
      sessionId: "",
    });
    client.stop();
  });

  it("written while the view showed no session, it is bound to none and settles as before", async () => {
    const { client, history, message, run, answer, transcript } = await sentIn(undefined);
    expect(transcript().sessionId).toBeUndefined();
    expect(message()).not.toHaveProperty("sessionId");
    history.messages = REPLACEMENT;
    await answer();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "b-3:2" });
    client.stop();
  });

  it("after a read that names no session, the next message is bound to none", async () => {
    const { client, history, message, answer, transcript } = await sentIn("s-A");
    // Deleted elsewhere: the gateway names no session for a key that holds no task.
    delete history.sessionId;
    history.messages = [];
    await answer();
    expect(transcript().sessionId).toBeUndefined();
    expect(message()).toMatchObject({ status: "unconfirmed", sessionId: "s-A" });
    const next = client.sendMessage(KEY, "Are you there?");
    expect(transcript().outbox.find((each) => each.id === next)).not.toHaveProperty("sessionId");
    client.stop();
  });
});

describe("a message the gateway writes into the session that replaced the one the task showed (F-075, F-278)", () => {
  it.each([
    "send",
    "Resend after a refusal",
    "send whose answer was lost",
    "send with a file",
    "send to a session first named by a short id",
  ] as const)(
    "a %s is confirmed by its key, stays confirmed through a reload, and is sent no more",
    async (scenario) => {
      const gateway = grantingGateway();
      let session = scenario.endsWith("short id") ? "abcd1234" : "s-A";
      const messages: unknown[] = [];
      let attempts = 0;
      gateway.handlers["chat.history"] = () => ({ sessionId: session, messages, hasMore: false });
      gateway.handlers["chat.send"] = (params) => {
        const { idempotencyKey, message } = params as { idempotencyKey: string; message: string };
        if ((attempts += 1) === 1 && scenario === "Resend after a refusal")
          throw new GatewayError({ code: "INVALID_REQUEST", message: "The gateway is busy." });
        // Another client replaced the session before this one read it again: the row is written there.
        session = scenario.endsWith("short id") ? "abcd1234-abcd-4abc-abcd-abcd12345678" : "s-B";
        messages.push({
          role: "user",
          content: message,
          __openclaw: { id: "user-row", seq: 1, idempotencyKey: `${idempotencyKey}:user` },
        });
        if (scenario === "send whose answer was lost") return new Promise<never>(() => {});
        return { status: "started", messageSeq: 1 };
      };
      const { client, transcript } = await openTask({ gateway });
      const file = { type: "file", fileName: "note.txt", mimeType: "text/plain", content: "YQ==" };
      const id = client.sendMessage(
        KEY,
        "Please check the disk.",
        scenario === "send with a file" ? { attachments: [file] } : {},
      );
      if (scenario === "Resend after a refusal") {
        await until(() => transcript().outbox[0]?.status === "failed");
        client.retryMessage(KEY, id);
      }
      if (scenario === "send whose answer was lost") {
        await until(() => messages.length === 1);
        gateway.dropAll();
      }
      await until(() => transcript().items.some((item) => item.id === "user-row:0"));
      await client.historyReadsSettled(KEY);
      expect(transcript().outbox).toEqual([]);
      for (let reload = 0; reload < 2; reload += 1) {
        client.reloadSession(KEY);
        await client.historyReadsSettled(KEY);
        expect(transcript().outbox).toEqual([]);
      }
      await sleep(50);
      expect(transcript().sessionId).toBe(session);
      expect(transcript().items.filter((item) => item.id === "user-row:0")).toHaveLength(1);
      expect(gateway.calls("chat.send")).toHaveLength(
        scenario === "Resend after a refusal" ? 2 : 1,
      );
      client.stop();
    },
  );
});

/**
 * A task whose history names `s-A`, with a read asked and held before a message is sent to it,
 * answered with `messageSeq` 3. `release` waits for the oldest read to be asked and answers it with
 * what `history` holds by then.
 */
async function sentDuringRead() {
  const gateway = grantingGateway();
  const history: { sessionId?: string; messages: unknown[] } = {
    sessionId: "s-A",
    messages: FIRST,
  };
  const held: Array<{ read: number; answer: () => void }> = [];
  let holding = false;
  let marked = 0;
  gateway.handlers["chat.history"] = async () => {
    const read = (marked += 1);
    if (holding) await new Promise<void>((answer) => held.push({ read, answer }));
    return { ...history, messages: [...history.messages, readMark(read)], hasMore: false };
  };
  gateway.handlers["chat.send"] = () => ({ runId: "run-1", status: "started", messageSeq: 3 });
  const opened = await openTask({ gateway });
  holding = true;
  const asked = gateway.calls("chat.history").length;
  opened.client.reloadSession(KEY);
  await until(() => held.length === 1 && gateway.calls("chat.history").length > asked);
  const id = opened.client.sendMessage(KEY, "Free some space.");
  await until(() => opened.transcript().outbox[0]?.messageSeq === 3);
  return {
    ...opened,
    history,
    id,
    message: () => opened.transcript().outbox.find((each) => each.id === id),
    run: () => opened.transcript().runs.find((each) => each.id === "run-1"),
    release: async () => {
      await until(() => held.length > 0);
      const { read, answer } = held.shift()!;
      answer();
      await until(() => appliedRead(opened.transcript()) >= read);
    },
  };
}

describe("a read asked before a send's answer, answered after it (F-075, F-278)", () => {
  it("can't confirm it by the sequence number the answer gave: its own session's row at that number is another message", async () => {
    const { client, history, id, message, run, release } = await sentDuringRead();
    // As the session stood when the read was asked: another message at 3, with no key.
    history.messages = [
      ...FIRST,
      { role: "user", content: "From the channel.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    await release();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({ text: "Free some space.", status: "sent", sessionId: "s-A" });
    // The read its answer asked for: the task was replaced, and the new session has a row at 3 too.
    history.sessionId = "s-B";
    history.messages = REPLACEMENT;
    await release();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({ text: "Free some space.", status: "unconfirmed" });
    client.stop();
  });

  it("the read its answer asks for confirms it by that sequence number, from the session it was written in", async () => {
    const { client, history, message, run, release } = await sentDuringRead();
    await release();
    expect(message()).toMatchObject({ status: "sent" });
    history.messages = [
      ...FIRST,
      { role: "user", content: "Free some space.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    await release();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "a-3:2" });
    client.stop();
  });

  it("its own key confirms it, however early the read was asked", async () => {
    const { client, history, id, message, run, release } = await sentDuringRead();
    history.messages = [
      ...FIRST,
      {
        role: "user",
        content: "Free some space.",
        __openclaw: { id: "a-3", seq: 3, idempotencyKey: `${id}:user` },
      },
    ];
    await release();
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "a-3:2" });
    client.stop();
  });
});

/**
 * A task whose history names `s-A`, and a read of it asked and held. `failFirst` fails the held
 * try with an answer that may pass (`UNAVAILABLE` with no reason), so the read asks again, and
 * holds that try; `answer` answers the held try with what `history` holds by then.
 */
async function askedAgain() {
  const gateway = grantingGateway();
  const history: { sessionId?: string; messages: unknown[] } = {
    sessionId: "s-A",
    messages: FIRST,
  };
  const held: Array<{ read: number; resolve: () => void; reject: (error: unknown) => void }> = [];
  let holding = false;
  let marked = 0;
  gateway.handlers["chat.history"] = async () => {
    const read = (marked += 1);
    if (holding) await new Promise<void>((resolve, reject) => held.push({ read, resolve, reject }));
    return { ...history, messages: [...history.messages, readMark(read)], hasMore: false };
  };
  gateway.handlers["chat.send"] = () => ({ runId: "run-1", status: "started", messageSeq: 3 });
  const opened = await openTask({ gateway });
  holding = true;
  const reads = () => gateway.calls("chat.history").length;
  const before = reads();
  opened.client.reloadSession(KEY);
  await until(() => held.length === 1 && reads() === before + 1);
  let id = "";
  return {
    ...opened,
    history,
    send: async () => {
      id = opened.client.sendMessage(KEY, "Free some space.");
      await until(() => opened.transcript().outbox[0]?.messageSeq === 3);
      return id;
    },
    message: () => opened.transcript().outbox.find((each) => each.id === id),
    run: () => opened.transcript().runs.find((each) => each.id === "run-1"),
    failFirst: async () => {
      const asked = reads();
      held
        .shift()!
        .reject(new GatewayError({ code: "UNAVAILABLE", message: "Try again shortly." }));
      await until(() => held.length === 1 && reads() === asked + 1);
    },
    answer: async () => {
      const { read, resolve } = held.shift()!;
      resolve();
      await until(() => appliedRead(opened.transcript()) >= read);
    },
  };
}

describe("a read whose first try failed, asked again (F-075, F-278)", () => {
  it("the try asked after a send's answer confirms it by that sequence number, with no further read", async () => {
    const { client, history, message, run, send, failFirst, answer } = await askedAgain();
    await send();
    await failFirst();
    history.messages = [
      ...FIRST,
      { role: "user", content: "Free some space.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    await answer();
    // Settled by that try's own answer: the read the send's answer asked for is still held.
    expect(message()).toBeUndefined();
    expect(run()).toMatchObject({ messageId: null, anchorItemId: "a-3:2" });
    client.stop();
  });

  it("the try asked before a send's answer can't confirm it by the sequence number that answer gave", async () => {
    const { client, history, message, run, send, failFirst, answer } = await askedAgain();
    await failFirst();
    const id = await send();
    // Its own session's row at that number, as that try was answered: another message's.
    history.messages = [
      ...FIRST,
      { role: "user", content: "From the channel.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    await answer();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({ text: "Free some space.", status: "sent", sessionId: "s-A" });
    client.stop();
  });

  it("the try asked after a send's answer confirms nothing from another session", async () => {
    const { client, history, message, run, send, failFirst, answer } = await askedAgain();
    const id = await send();
    await failFirst();
    history.sessionId = "s-B";
    history.messages = REPLACEMENT;
    await answer();
    expect(run()).toMatchObject({ messageId: id, anchorItemId: null });
    expect(message()).toMatchObject({ text: "Free some space.", status: "sent", sessionId: "s-A" });
    client.stop();
  });
});

/** The row the fixture's nth read of a task ends with: a bot's line of no run, which settles nothing. */
const readMark = (n: number) => ({
  role: "assistant",
  content: [{ type: "text", text: `Read ${n}.` }],
  model: `read ${n}`,
  __openclaw: { id: `read-${n}` },
});

/** The read whose answer a transcript shows now, by the row it ends with (`readMark`), or 0. */
function appliedRead(transcript: { items: Array<{ model: string | null }> }): number {
  const model = transcript.items.at(-1)?.model;
  return model?.startsWith("read ") ? Number(model.slice("read ".length)) : 0;
}

/**
 * A task whose history names `s-A`, and a message sent to it. `first` is the gateway's answer to
 * that send (a refusal when it throws); each later send is answered by the next of `later`, as
 * the gateway that takes it. Every answer to a read of the task's history ends with the row that
 * names that read (`readMark`), which the transcript shows last once the answer is applied: each
 * wait names the read it waits for, whatever the clock says. Reads can be held (`hold`) and
 * answered one at a time (`release`); a run's short quiet check (`maxChars`) reads no transcript,
 * and is neither counted nor held.
 */
async function sentThenReplaced(
  first: () => unknown,
  later: Array<() => unknown> = [],
  client: { requestTimeoutMs?: number } = {},
) {
  const gateway = grantingGateway();
  const history: { sessionId?: string; messages: unknown[]; inFlightRun?: { runId: string } } = {
    sessionId: "s-A",
    messages: FIRST,
  };
  const held: Array<{ read: number; answer: () => void }> = [];
  let holding = false;
  let asked = 0;
  gateway.handlers["chat.history"] = async (params) => {
    const read = params as { sessionKey: string; maxChars?: number };
    if (read.sessionKey !== KEY || read.maxChars !== PAGE_TEXT_CHARS)
      return { ...history, hasMore: false };
    const n = (asked += 1);
    if (holding) await new Promise<void>((answer) => held.push({ read: n, answer }));
    return { ...history, messages: [...history.messages, readMark(n)], hasMore: false };
  };
  const answers = [first, ...later];
  gateway.handlers["chat.send"] = () => answers.shift()!();
  const opened = await openTask({ gateway, client });
  const id = opened.client.sendMessage(KEY, "Free some space.");
  const message = () => opened.transcript().outbox.find((each) => each.id === id);
  /** The read whose answer the transcript shows now, by the row it ends with. */
  const applied = () => appliedRead(opened.transcript());
  /** Reads of the task one at a time: a read asked while one is out would wait for it, unasked. */
  const ask = async () => {
    await opened.client.historyReadsSettled(KEY);
    const before = asked;
    opened.client.reloadSession(KEY);
    return before;
  };
  return {
    ...opened,
    history,
    id,
    message,
    sends: () => gateway.calls("chat.send").length,
    /** How many reads of the task were asked so far, for `readAfter`. */
    mark: () => asked,
    /** The task read again, and that read's answer, with what `history` holds now, applied. */
    reread: async () => {
      const before = await ask();
      await until(() => applied() > before);
    },
    /** Hold every read asked from now on, and ask one. */
    hold: async () => {
      holding = true;
      await ask();
      await until(() => held.length === 1);
    },
    /** Answer the oldest held read with what `history` holds now, and wait for it applied. */
    release: async () => {
      await until(() => held.length > 0);
      const { read, answer } = held.shift()!;
      answer();
      await until(() => applied() >= read);
    },
    /** Wait for the answer to a read asked after `mark`: the one the latest send's answer asks for. */
    readAfter: (mark: number) => until(() => applied() > mark),
  };
}

const REFUSED = () => {
  throw new GatewayError({ code: "INVALID_REQUEST", message: "The gateway is busy." });
};

/** The replacement session's row of the person's message, with its own key, at sequence 4. */
const keyedInB = (id: string) => ({
  role: "user",
  content: "Free some space.",
  __openclaw: { id: "b-4", seq: 4, idempotencyKey: `${id}:user` },
});

/** The run the Resend started, as the read left it: anchored to a row, or not. */
const anchorOf = (task: { transcript: () => { runs: Run[] } }, runId: string) =>
  task.transcript().runs.find((run) => run.id === runId)?.anchorItemId ?? null;

describe.each([
  ["", false],
  [", with the clock stopped", true],
])(
  "Resend into the task that replaced the one a message was written in%s (F-075, F-278)",
  (_, stopped) => {
    // A stopped clock gives every read the same time: no wait of the fixture may depend on it.
    let clock: { mockRestore(): void } | null = null;
    beforeEach(() => {
      if (stopped) clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    });
    afterEach(() => {
      clock?.mockRestore();
      clock = null;
    });

    it("refused in A, replaced by B, sent again by the person: B's row with its key confirms it, after two sends and no third", async () => {
      const task = await sentThenReplaced(REFUSED, [
        () => {
          task.history.messages = [...REPLACEMENT, keyedInB(task.id)];
          return { runId: "run-2", status: "started", messageSeq: 4 };
        },
      ]);
      await until(() => task.message()?.status === "failed");
      task.history.sessionId = "s-B";
      task.history.messages = REPLACEMENT;
      await task.reread();
      expect(task.transcript().sessionId).toBe("s-B");
      expect(task.message()).toMatchObject({ status: "failed", sessionId: "s-A" });
      const at = task.mark();
      task.client.retryMessage(KEY, task.id);
      // The person's new attempt is written in the session the task shows now.
      expect(task.message()).toMatchObject({ sessionId: "s-B" });
      await task.readAfter(at);
      expect(task.message()).toBeUndefined();
      await sleep(200);
      expect(task.sends()).toBe(2);
      task.client.stop();
    });

    it("sent again into B, the read its acceptance asks for confirms it by its sequence number", async () => {
      const task = await sentThenReplaced(REFUSED, [
        () => {
          task.history.messages = [
            ...REPLACEMENT,
            { role: "user", content: "Free some space.", __openclaw: { id: "b-4", seq: 4 } },
          ];
          return { runId: "run-2", status: "started", messageSeq: 4 };
        },
      ]);
      await until(() => task.message()?.status === "failed");
      task.history.sessionId = "s-B";
      task.history.messages = REPLACEMENT;
      await task.reread();
      const at = task.mark();
      task.client.retryMessage(KEY, task.id);
      await task.readAfter(at);
      expect(task.message()).toBeUndefined();
      expect(task.sends()).toBe(2);
      task.client.stop();
    });

    it("not sent again, B's row with its exact key settles it: nothing is left to send again", async () => {
      const task = await sentThenReplaced(REFUSED);
      await until(() => task.message()?.status === "failed");
      task.history.sessionId = "s-B";
      task.history.messages = [...REPLACEMENT, keyedInB(task.id)];
      await task.reread();
      expect(task.message()).toBeUndefined();
      // Read again, it stays settled, and nothing was sent after the one the gateway refused.
      await task.reread();
      expect(task.message()).toBeUndefined();
      expect(task.sends()).toBe(1);
      task.client.stop();
    });

    it("a read asked before the Resend, while it was written for A, can't confirm it by A's sequence number in B", async () => {
      // Accepted in A at 3, never seen; the task replaced by B, which holds another person's row at
      // 3; a read asked; then the Resend, which the gateway takes elsewhere at 3 too.
      const task = await sentThenReplaced(
        () => ({ runId: "run-1", status: "started", messageSeq: 3 }),
        [() => ({ runId: "run-2", status: "started", messageSeq: 3 })],
      );
      await until(() => task.message()?.status === "sent");
      task.gateway.emit("chat", { runId: "run-1", sessionKey: KEY, seq: 9, state: "final" });
      await until(() => task.message()?.status === "unconfirmed");
      task.history.sessionId = "s-B";
      task.history.messages = REPLACEMENT;
      await task.reread();
      await task.hold();
      task.client.retryMessage(KEY, task.id);
      await until(() => task.message()?.status === "sent" && task.sends() === 2);
      await task.release();
      expect(task.message()).toMatchObject({ status: "sent", messageSeq: 3, sessionId: "s-B" });
      expect(anchorOf(task, "run-2")).toBeNull();
      task.client.stop();
    });

    it("a read asked while the Resend is on its way can't confirm it by the sequence number its acceptance gives", async () => {
      const answer = deferred<void>();
      const task = await sentThenReplaced(
        () => ({ runId: "run-1", status: "started", messageSeq: 3 }),
        [
          async () => {
            await answer.promise;
            return { runId: "run-2", status: "started", messageSeq: 3 };
          },
        ],
      );
      await until(() => task.message()?.status === "sent");
      task.gateway.emit("chat", { runId: "run-1", sessionKey: KEY, seq: 9, state: "final" });
      await until(() => task.message()?.status === "unconfirmed");
      task.history.sessionId = "s-B";
      task.history.messages = REPLACEMENT;
      await task.reread();
      task.client.retryMessage(KEY, task.id);
      await until(() => task.sends() === 2);
      // Bound to B, it holds no sequence number of A's: that went with A.
      expect(task.message()).toMatchObject({
        status: "sending",
        messageSeq: null,
        sessionId: "s-B",
      });
      await task.hold();
      answer.resolve();
      await until(() => task.message()?.status === "sent");
      await task.release();
      expect(task.message()).toMatchObject({ status: "sent", messageSeq: 3, sessionId: "s-B" });
      expect(anchorOf(task, "run-2")).toBeNull();
      task.client.stop();
    });

    it("its reply lost, then a run B reports under its id and a second Resend that sends nothing: B's row at A's sequence number settles nothing, B's row with its key does", async () => {
      // Accepted in A at 3, never seen. The task replaced by B, which holds another person's row
      // at 3. The person's Resend goes to B, whose reply never comes.
      const task = await sentThenReplaced(
        () => ({ runId: "run-1", status: "started", messageSeq: 3 }),
        [() => new Promise<never>(() => {})],
        { requestTimeoutMs: 200 },
      );
      await until(() => task.message()?.status === "sent");
      task.gateway.emit("chat", { runId: "run-1", sessionKey: KEY, seq: 9, state: "final" });
      await until(() => task.message()?.status === "unconfirmed");
      task.history.sessionId = "s-B";
      task.history.messages = REPLACEMENT;
      await task.reread();
      task.history.inFlightRun = { runId: task.id };
      task.client.retryMessage(KEY, task.id);
      // Bound to B by the person's Resend, it keeps no sequence number of A's, answered or not.
      expect(task.message()).toMatchObject({ sessionId: "s-B", messageSeq: null });
      await until(() => task.message()?.status === "unknown");
      expect(task.transcript().runs.find((run) => run.id === task.id)?.bound).toBe(true);
      // The second Resend finds B running it: out already, and nothing is sent.
      task.client.retryMessage(KEY, task.id);
      expect(task.message()).toMatchObject({ status: "sent", sessionId: "s-B", messageSeq: null });
      await task.reread();
      expect(task.message()).toMatchObject({ text: "Free some space.", sessionId: "s-B" });
      expect(task.sends()).toBe(2);
      task.history.messages = [...REPLACEMENT, keyedInB(task.id)];
      await task.reread();
      expect(task.message()).toBeUndefined();
      expect(task.sends()).toBe(2);
      task.client.stop();
    });

    it("a reread asked while an earlier read is out asks nothing until that read's late answer applies, then its own answer applies", async () => {
      const task = await sentThenReplaced(REFUSED);
      await until(() => task.message()?.status === "failed");
      // A read asked while the task is A, its answer, as it was then, coming late.
      const answerNow = task.gateway.handlers["chat.history"]!;
      const late = deferred<void>();
      let delaying = true;
      task.gateway.handlers["chat.history"] = async (params) => {
        if (!delaying) return answerNow(params);
        delaying = false;
        const asItWas = await answerNow(params);
        await late.promise;
        return asItWas;
      };
      const requests = () => task.gateway.calls("chat.history").length;
      const asked = requests();
      const before = task.mark();
      task.client.reloadSession(KEY);
      await until(() => task.mark() > before);
      const earlier = task.mark();
      // Each answer the transcript takes, by the read its last row names, with its session and the
      // reads asked of the gateway by then.
      const taken: Array<{ read: string | null; sessionId?: string; requests: number }> = [];
      let last = task.transcript().items.at(-1)?.model ?? null;
      const stop = task.client.store.subscribe(() => {
        const read = task.transcript().items.at(-1)?.model ?? null;
        if (read === last) return;
        last = read;
        const { sessionId } = task.transcript();
        taken.push({
          read,
          ...(sessionId !== undefined ? { sessionId } : {}),
          requests: requests(),
        });
      });
      task.history.sessionId = "s-B";
      task.history.messages = REPLACEMENT;
      const reread = task.reread();
      // The earlier read is still out, and the reread has asked nothing of its own.
      expect(requests()).toBe(asked + 1);
      expect(taken).toEqual([]);
      late.resolve();
      await reread;
      stop();
      // The earlier answer applied first, before any other read was asked; then exactly one read was
      // asked, and its own answer applied.
      expect(taken).toEqual([
        { read: `read ${earlier}`, sessionId: "s-A", requests: asked + 1 },
        { read: `read ${earlier + 1}`, sessionId: "s-B", requests: asked + 2 },
      ]);
      expect(requests()).toBe(asked + 2);
      task.client.stop();
    });

    it.each([
      ["no session, as a message written now is", undefined, undefined],
      ["no id, for a session past the id cap", `s-${"x".repeat(MAX_ID_CHARS)}`, ""],
    ])(
      "sent again while the task shows %s, it is bound as a message written now would be",
      async (_, named, bound) => {
        const task = await sentThenReplaced(REFUSED, [
          () => ({ runId: "run-2", status: "started" }),
        ]);
        await until(() => task.message()?.status === "failed");
        if (named === undefined) delete task.history.sessionId;
        else task.history.sessionId = named;
        task.history.messages = [];
        await task.reread();
        task.client.retryMessage(KEY, task.id);
        if (bound === undefined) expect(task.message()).not.toHaveProperty("sessionId");
        else expect(task.message()).toMatchObject({ sessionId: bound });
        task.client.stop();
      },
    );
  },
);

describe("a message Not sent for its files' gateway, sent again there once that gateway holds the task in another session (F-278)", () => {
  it("keeps the gateway it was written for, waits for no reason, is bound to the new session, and its key confirms it after one send", async () => {
    const gateway = grantingGateway();
    let gatewayId = "first-gateway";
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: gatewayId });
    const history: { sessionId: string; messages: unknown[] } = {
      sessionId: "s-A",
      messages: FIRST,
    };
    gateway.handlers["chat.history"] = () => ({ ...history, hasMore: false });
    gateway.handlers["chat.send"] = (params) => {
      const { idempotencyKey } = params as { idempotencyKey: string };
      history.messages = [...REPLACEMENT, keyedInB(idempotencyKey)];
      return { runId: "run-1", status: "started", messageSeq: 4 };
    };
    const { client, transcript } = await openTask({ gateway });
    await until(() => client.state.connection.gatewayId === "first-gateway");
    // Written in A for the first gateway while the connection is down; the address then answers
    // as another gateway, which takes none of it.
    gateway.refuseConnections = true;
    gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    const id = client.sendMessage(KEY, "Free some space.", {
      attachments: [{ type: "file", fileName: "a.txt", mimeType: "text/plain", content: "YQ==" }],
    });
    const message = () => transcript().outbox.find((each) => each.id === id);
    const sends = () =>
      (
        gateway.calls("chat.send") as Array<{ idempotencyKey: string; attachments?: unknown[] }>
      ).filter((send) => send.idempotencyKey === id);
    gatewayId = "second-gateway";
    gateway.refuseConnections = false;
    await until(() => message()?.status === "not-sent");
    expect(message()).toMatchObject({
      notSentReason: "another-gateway",
      gatewayId: "first-gateway",
      sessionId: "s-A",
    });
    // The first gateway answers again, and holds the task in another session now.
    history.sessionId = "s-B";
    history.messages = REPLACEMENT;
    gatewayId = "first-gateway";
    gateway.dropAll();
    await until(() => client.state.connection.gatewayId === "first-gateway");
    await until(() => transcript().sessionId === "s-B");
    client.retryMessage(KEY, id);
    expect(message()).toMatchObject({ gatewayId: "first-gateway", sessionId: "s-B" });
    expect(message()).not.toHaveProperty("notSentReason");
    await until(() => message() === undefined);
    await sleep(100);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]?.attachments).toHaveLength(1);
    client.stop();
  });
});

describe("a send whose answer names a run, read with history that holds another message's row (F-075, F-278)", () => {
  it.each([
    ["the id of a message history confirmed already", true],
    ["its own id", false],
  ])(
    "answered with %s as its run, it stays through identical reads until its own row is read, and is sent once",
    async (_, foreign) => {
      let second = "";
      // B, the task's first message, answered at 3. A's answer names B's id, or its own, as its run,
      // with the sequence number B's row has.
      const task = await sentThenReplaced(
        () => ({ status: "started", messageSeq: 3 }),
        [() => ({ runId: foreign ? task.id : second, status: "started", messageSeq: 3 })],
      );
      const rowOfB = {
        role: "user",
        content: "Free some space.",
        __openclaw: { id: "a-3", seq: 3, idempotencyKey: `${task.id}:user` },
      };
      const replyToB = {
        role: "assistant",
        content: [{ type: "text", text: "Done." }],
        stopReason: "stop",
        __openclaw: { id: "a-4", seq: 4, runId: task.id },
      };
      await until(() => task.message()?.status === "sent");
      task.history.messages = [...FIRST, rowOfB, replyToB];
      await task.reread();
      // B is confirmed by its row, and its run is over.
      expect(task.message()).toBeUndefined();
      expect(task.transcript().runs.find((run) => run.id === task.id)?.state).toBe("completed");
      second = task.client.sendMessage(KEY, "Free some more space.");
      const a = () => task.transcript().outbox.find((each) => each.id === second);
      await until(() => a()?.status === "sent");
      expect(a()).toMatchObject({ mode: "new", runId: foreign ? task.id : second, messageSeq: 3 });
      // The same history, read twice after A's answer: B's row is B's, and A stays.
      await task.reread();
      expect(a()).toMatchObject({ text: "Free some more space." });
      await task.reread();
      expect(a()).toMatchObject({ text: "Free some more space." });
      // A's own row clears it.
      task.history.messages = [
        ...FIRST,
        rowOfB,
        replyToB,
        {
          role: "user",
          content: "Free some more space.",
          __openclaw: { id: "a-5", seq: 5, idempotencyKey: `${second}:user` },
        },
      ];
      await task.reread();
      expect(a()).toBeUndefined();
      expect(task.sends()).toBe(2);
      task.client.stop();
    },
  );
});

describe.each([
  ["", false],
  [", with the clock stopped", true],
])(
  "a task closed and opened again while an earlier read of it applies%s (F-105, F-278)",
  (_, stopped) => {
    let clock: { mockRestore(): void } | null = null;
    beforeEach(() => {
      if (stopped) clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    });
    afterEach(() => {
      clock?.mockRestore();
      clock = null;
    });

    /** A user row with its own key, then a row of the run the gateway queued it as: a pair. */
    const QUEUED_A = [
      {
        role: "user",
        content: "Check the disk.",
        __openclaw: { id: "a-1", seq: 1, idempotencyKey: "send-1:user" },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "It is fine." }],
        __openclaw: { id: "a-2", seq: 2, runId: "gw-run-1" },
      },
    ];

    /**
     * A task whose history names `s-A`. Its next read (`old`) answers `QUEUED_A` as `s-A`; given
     * `late`, it answers a row of `s-A` with no queued pair instead, once `late` says so, so that only
     * the read's own check of its task stands between it and the task. Every read after that is
     * answered as `s-B` with `rowsB`, once `answerB` is called.
     */
    async function reopening(late?: Promise<void>) {
      const gateway = grantingGateway();
      let reads = 0;
      const gateB = deferred<void>();
      const rowsB: unknown[] = [
        { role: "user", content: "From the channel.", __openclaw: { id: "b-1", seq: 1 } },
      ];
      gateway.handlers["chat.history"] = async (params) => {
        const read = params as { sessionKey: string; maxChars?: number };
        if (read.sessionKey !== KEY || read.maxChars !== PAGE_TEXT_CHARS)
          return { messages: [], hasMore: false };
        reads += 1;
        if (reads === 1) return { sessionId: "s-A", messages: [], hasMore: false };
        if (reads === 2) {
          if (!late) return { sessionId: "s-A", messages: QUEUED_A, hasMore: false };
          await late;
          return { sessionId: "s-A", messages: [QUEUED_A[0]], hasMore: false };
        }
        await gateB.promise;
        return { sessionId: "s-B", messages: rowsB, hasMore: false };
      };
      const opened = await openTask({ gateway });
      return { ...opened, rowsB, reads: () => reads, answerB: () => gateB.resolve() };
    }

    /** Close the task's last view and open it again from a store listener, once the old read's queued pair is told. */
    function reopenOnPair(client: Awaited<ReturnType<typeof reopening>>["client"]) {
      let reopened = false;
      const stop = client.store.subscribe(() => {
        if (reopened || client.state.transcripts[KEY]?.queueAliases["gw-run-1"] !== "send-1")
          return;
        reopened = true;
        client.closeSession(KEY);
        client.openSession(KEY);
      });
      return { reopened: () => reopened, stop };
    }

    it("the old answer, whose queued pair the store hears first, puts nothing in the reopened task, which takes its own", async () => {
      const { client, transcript, reads, answerB } = await reopening();
      const listener = reopenOnPair(client);
      client.reloadSession(KEY);
      // The reopened task's own read is asked, and held.
      await until(() => listener.reopened() && reads() === 3);
      listener.stop();
      // Until that read is answered, nothing of the old answer: no session, no rows, still loading.
      expect(transcript()).toMatchObject({ status: "loading", items: [] });
      expect(transcript().sessionId).toBeUndefined();
      answerB();
      await until(() => transcript().status === "ready");
      expect(transcript().sessionId).toBe("s-B");
      expect(transcript().items.map((item) => item.blocks)).toEqual([
        [{ kind: "text", text: "From the channel." }],
      ]);
      client.stop();
    });

    it("a message written in the reopened task before its own answer is bound to no session, and that answer confirms it by its key", async () => {
      const { client, transcript, reads, answerB, rowsB } = await reopening();
      const listener = reopenOnPair(client);
      client.reloadSession(KEY);
      await until(() => listener.reopened() && reads() === 3);
      listener.stop();
      const id = client.sendMessage(KEY, "Are you there?");
      const message = () => transcript().outbox.find((each) => each.id === id);
      // Written while no answer of the reopened task names a session: bound to none, never `s-A`.
      expect(message()).not.toHaveProperty("sessionId");
      rowsB.push({
        role: "user",
        content: "Are you there?",
        __openclaw: { id: "b-2", seq: 2, idempotencyKey: `${id}:user` },
      });
      answerB();
      await until(() => transcript().status === "ready" && message() === undefined);
      expect(transcript().sessionId).toBe("s-B");
      client.stop();
    });

    it("an answer to a read asked before the task was closed, coming after the reopened task's own, changes nothing", async () => {
      const late = deferred<void>();
      const { client, transcript, reads, answerB } = await reopening(late.promise);
      client.reloadSession(KEY);
      await until(() => reads() === 2);
      const oldRead = client.historyReadsSettled(KEY);
      client.closeSession(KEY);
      client.openSession(KEY);
      answerB();
      await until(() => transcript()?.status === "ready" && transcript().sessionId === "s-B");
      const shown = transcript();
      late.resolve();
      await oldRead;
      // The old answer came after the reopened task's own, and published nothing.
      expect(transcript()).toBe(shown);
      expect(transcript().sessionId).toBe("s-B");
      client.stop();
    });
  },
);

describe("what a history request keeps of the outbox (F-278)", () => {
  it("each try keeps, as it is asked, the ids, sequence numbers and sessions of what the gateway accepted, and no words", async () => {
    const { client, history, send, failFirst, answer, message } = await askedAgain();
    const id = await send();
    await failFirst();
    history.messages = [
      ...FIRST,
      { role: "user", content: "Free some space.", __openclaw: { id: "a-3", seq: 3 } },
    ];
    evidence.asked.length = 0;
    await answer();
    // The try asked after the send was accepted, taken anew: the first try, asked before, held none.
    expect(evidence.asked).toEqual([[{ id, messageSeq: 3, sessionId: "s-A" }]]);
    expect(message()).toBeUndefined();
    client.stop();
  });
});
