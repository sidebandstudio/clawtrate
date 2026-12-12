// Pure mapping from gateway payloads to view models. Inputs are treated as
// untrusted `unknown` values: a field with the wrong type is ignored rather than
// trusted, so a newer gateway adding or changing fields cannot crash the UI.

import { cutText, jsonTextLength } from "./bounds.ts";
import { utf8Length } from "./encoding.ts";
import {
  channelChatTitle,
  externalChannelOf,
  isMainSession,
  stripChannelMetadata,
} from "./channels.ts";
import { isOtherToolSession } from "./origins.ts";
import { previewWithoutMarker, titleWithoutMarker } from "./send-marker.ts";
import { isSessionNoticeText, SESSION_NOTICE_SOURCE } from "./session-notices.ts";
import { skillNoteOf, type SkillNote } from "./skill-notes.ts";
import { taskFastOf } from "./fast-mode.ts";
import {
  gatewayPreviewOf,
  LIST_PREVIEW_MAX_CHARS,
  listPreviewCut,
  rowIdempotencyKey,
  UPDATE_NOTICE_KEY_PREFIX,
  updateNoticeLine,
  updateNoticeRunId,
  updateNoticeText,
  type UpdateNoticeScope,
} from "./update-notice.ts";
import type {
  Bot,
  QuietEnd,
  QuietTail,
  Task,
  TaskContext,
  TaskStarter,
  TaskStatus,
  ToolResult,
  TranscriptBlock,
  TranscriptItem,
  Transcript,
  ChatFile,
  ChatPicture,
  SentAttachment,
} from "./types.ts";

export type RawRecord = Record<string, unknown>;

export function asRecord(value: unknown): RawRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RawRecord)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Only image data URIs and https URLs are rendered; anything else could leak a credential or fail. */
export function safeAvatarUrl(value: unknown): string | null {
  const url = str(value);
  if (!url) return null;
  if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(url)) return url;
  if (/^https:\/\//i.test(url)) return url;
  return null;
}

/** `agents.list` result to bots, default bot first, system agents hidden. */
export function mapAgents(result: unknown): Bot[] {
  const record = asRecord(result);
  if (!record) return [];
  const defaultId = str(record.defaultId);
  // With no owner the gateway still names a `defaultId`: only its first bot (F-562).
  const ownerless = record.selectionRequired === true;
  const bots: Bot[] = [];
  for (const entry of arr(record.agents)) {
    const agent = asRecord(entry);
    const id = str(agent?.id);
    if (!agent || !id || agent.kind === "system") continue;
    const identity = asRecord(agent.identity) ?? {};
    const model = asRecord(agent.model);
    bots.push({
      id,
      name: str(identity.name) ?? str(agent.name) ?? id,
      emoji: str(identity.emoji),
      avatarUrl: safeAvatarUrl(identity.avatarUrl),
      theme: str(identity.theme),
      model: str(model?.primary) ?? (typeof agent.model === "string" ? agent.model : null),
      isDefault: id === defaultId,
      ...(ownerless && id === defaultId ? { ownerless: true } : {}),
      ...(Number.isSafeInteger(agent.createdAt) && (agent.createdAt as number) >= 0
        ? { createdAt: agent.createdAt as number }
        : {}),
    });
  }
  return bots.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/**
 * The run id the gateway gives a bot's turn that reports on a task it started, or on a follow-up
 * it sent there: `announce:v1:<task key>:<that task's run id>` (OpenClaw 2026.10.6).
 */
export const REPORT_RUN_PREFIX = "announce:v1:";

/** `agent:<id>:<rest>` keys carry their agent; other keys fall back to the row's agentId. */
export function botIdFromSessionKey(key: string): string | null {
  const match = /^agent:([^:]+):/.exec(key);
  return match ? match[1]! : null;
}

export function sessionRowKey(row: RawRecord): string | null {
  return str(row.key) ?? str(row.sessionKey);
}

/** Merge a delta into a cached row: present fields replace, `null` clears, omitted fields stay. */
export function mergeSessionRow(base: RawRecord | undefined, patch: RawRecord): RawRecord {
  const merged = { ...base, ...patch };
  // A row that reports whether a run is active reports the task's run state whole: a status or
  // a last run error it leaves out is unset, not unchanged. The `session` row of a
  // `sessions.changed` (OpenClaw 2026.10.6 and 2026.11.10) leaves `lastRunError` out once a later
  // run succeeded, and `status` out after a message the gateway failed before running it (#664).
  // So is the mark on a failure not to show (`suppressErrorNotice`, 2026.11.10; #680).
  if ("hasActiveRun" in patch) {
    for (const field of RUN_STATE_FIELDS) if (!(field in patch)) delete merged[field];
  }
  return merged;
}

/** The fields of a session row that say how its latest run went. */
const RUN_STATE_FIELDS = ["status", "lastRunError", "suppressErrorNotice"] as const;

/**
 * The row carried by a `sessions.changed` event. Newer gateways nest the full
 * row under `session`; the flat payload carries the same fields for older readers.
 */
export function sessionChangeRow(payload: unknown): RawRecord | null {
  const record = asRecord(payload);
  if (!record) return null;
  const nested = asRecord(record.session);
  const row = nested ? { ...nested } : { ...record };
  delete row.session;
  // Normalize to `key`, the field `sessions.list` rows use.
  const key = str(row.key) ?? str(row.sessionKey) ?? str(record.sessionKey) ?? str(record.key);
  if (key) row.key = key;
  if (!str(row.agentId) && str(record.agentId)) row.agentId = record.agentId;
  return row;
}

export function isSessionRemoval(payload: unknown): boolean {
  const record = asRecord(payload);
  const reason = str(record?.reason);
  return reason === "delete" || reason === "deleted" || record?.deleted === true;
}

/**
 * A title the gateway made from a task's first message: a sentence of the model's copy of it, or
 * a model's name for the task from that copy, which ends with the marker a message from Clawtrate
 * carries. The marker comes off, and a title of nothing else is none.
 */
function derivedTitle(value: unknown): string | null {
  const title = str(value);
  return title === null ? null : str(titleWithoutMarker(title));
}

/**
 * Gateway previews are the start of the last message, often markdown, and for
 * a channel turn wrapped in what the gateway wrote around it. Reduce them to
 * readable plain text for a two-line list preview.
 */
export function plainPreview(text: string | null): string | null {
  if (!text) return null;
  const plain = stripChannelMetadata(text)
    .split("\n")
    .filter((line) => !/^\s*\|?\s*:?-{3,}/.test(line)) // table separator rows
    .join(" ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images
    .replace(/[*_~`]+/g, "") // emphasis and code marks
    .replace(/(^|\s)(#{1,6}|>|[-+]|\d+\.)\s+/g, "$1") // headings, quotes, list markers
    .replace(/\s*\|\s*/g, " · ") // table cells
    .replace(/(\s*·\s*)+/g, " · ")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // A person's message from Clawtrate is listed with the marker the gateway keeps after its words,
  // and cut, as any preview, to 240 characters with "..." (`gatewayPreviewOf`).
  const atLimit =
    text.length >= LIST_PREVIEW_MAX_CHARS - 1 && text.length <= LIST_PREVIEW_MAX_CHARS;
  return previewWithoutMarker(plain, atLimit) || null;
}

/**
 * The gateway failed a task's first message because the task was still being set up: a write of
 * its own to the new task landed while that message was dispatched, and the check it makes then
 * fails (OpenClaw 2026.11.11 and 2026.11.12, `sessions.create`'s first turn of a task a bot
 * started under another bot; #1314). Known only by the creation's own phrase at the start of the
 * reason, after the error's class name the gateway puts in front of it, from the run's error or the
 * row's `lastRunError`. The class alone is not enough: the gateway also throws it for a change
 * during an ordinary `chat.send` ("session changed before chat.send"), which is not this.
 */
export function stillSettingUp(error: unknown): boolean {
  return (
    typeof error === "string" &&
    /^(?:SessionMutationAuthorizationChangedError:\s*)?session changed before sessions\.create(?:[;:,.]|\s|$)/.test(
      error.trim(),
    )
  );
}

/**
 * The run a session row (a task's row, or `chat.history`'s `sessionInfo`) says failed because its
 * task was still being set up (`stillSettingUp`); null when the row says it is active, or anything
 * else.
 */
export function settingUpRun(row: unknown): string | null {
  const record = asRecord(row);
  const run = record ? str(record.lastRunId) : null;
  return record && run && taskStatus(record) === "failed" && stillSettingUp(record.lastRunError)
    ? run
    : null;
}

/** The run the row says failed because its task was still being set up (`settingUpRun`). */
function settingUpOf(row: RawRecord): { stillSettingUp?: string } {
  const run = settingUpRun(row);
  return run ? { stillSettingUp: run } : {};
}

/** The row says its latest run failed (`status`, or a `lastRunError` with nothing active). */
export function rowSaysFailed(row: unknown): boolean {
  const record = asRecord(row);
  return record !== null && taskStatus(record) === "failed";
}

function taskStatus(row: RawRecord): TaskStatus {
  const status = str(row.status);
  if (status === "running") return "running";
  if (status === "queued") return row.hasActiveRun === true ? "running" : "queued";
  if (row.hasActiveRun === true) return "running";
  if (status === "failed" || status === "error" || status === "timeout" || str(row.lastRunError))
    return "failed";
  if (status === "interrupted" || status === "killed") return "stopped";
  if (status === "done") return "done";
  return "idle";
}

/**
 * A title for a row that names none: a bot's main task is "Main", and a task
 * made empty from the rail ("New task", `agent:<bot>:dashboard:<id>`) is
 * "New task" until it is renamed or its first message gives it a title.
 */
function fallbackTitle(key: string): string {
  const rest = key.split(":").slice(2).join(":") || key;
  if (rest === "main") return "Main";
  if (/^dashboard:[0-9a-f-]{8,}$/i.test(rest)) return "New task";
  return rest;
}

/**
 * The gateway's placeholder name for a task: one of its adjectives and one of its crustaceans
 * (OpenClaw 2026.10.6 and 2026.11.10, `src/agents/session-slug.ts`, the same lists in both).
 */
const PLACEHOLDER_NAME =
  /^(?:amber|briny|brisk|calm|clear|cool|crisp|dawn|delta|ember|faint|fast|fresh|gentle|glow|good|grand|keen|kind|lucky|marine|mellow|mild|neat|nimble|nova|oceanic|plaid|quick|quiet|rapid|salty|sharp|swift|tender|tidal|tidy|tide|vivid|warm|wild|young)-(?:barnacle|claw|crab|crayfish|krill|langoustine|lobster|prawn|shrimp|shell)$/u;

/**
 * Whether a row's `displayName` is the name the gateway gives a task when its model makes it no
 * title (`createCrustaceanSlug`, written by `maybeGenerateSessionTitle` on both versions), not a
 * name anyone chose. Nothing the gateway sends says so: the placeholder and a model's title go to
 * the same field through the same code. So only where nothing else could have put it: a task the
 * gateway titles itself (`dashboard:`, `ios-`, `node-` keys), with no `label` (a rename, a bot's
 * name for it, a label given at creation), and a display name that is exactly one adjective and
 * one crustacean from the gateway's own lists, as it always writes them there.
 */
export function isPlaceholderName(row: RawRecord, key: string): boolean {
  if (str(row.label) || !titledByGateway(key)) return false;
  return typeof row.displayName === "string" && PLACEHOLDER_NAME.test(row.displayName);
}

/** Whether the gateway titles this key's task itself (`isAutoTitleSessionKey`, both versions). */
export function titledByGateway(key: string): boolean {
  const rest = /^agent:[^:]+:(.*)$/u.exec(key)?.[1] ?? "";
  return /^(?:dashboard:|ios-|node-)/u.test(rest);
}

/** Names of a task the gateway's row doesn't carry, which the client knows. */
export type TaskTitleNames = {
  /** A name a model wrote for the task, when the client has one the row doesn't carry. */
  generated?: string | null;
  /** The floor: the name made from the task's first message (`firstMessageTitles`, `plainTaskName`). */
  firstMessage?: string | null;
};

/**
 * A task's title: the one place it is decided, the strongest that exists, in this order.
 * 1. A name someone chose: the session's `label`, which the app never writes over. A person's
 *    rename and a label given at creation are one; so is a bot's name for a task it started
 *    (`sessions_spawn`): the gateway keeps them in the same field.
 * 2. A generated name: `names.generated`, else the one a small model wrote, which the row carries
 *    in `autoLabel` on a task Clawtrate made (`generatedName`, `task-names.ts`, #750).
 * 3. A real title the gateway supplied: its derived title, else its display name, each without
 *    the marker on a message from Clawtrate; never its placeholder (`isPlaceholderName`), which
 *    its derived title then repeats.
 * 4. The floor: the name the task's first message makes with no model (`plainTaskName`), when
 *    the client knows that message, on a task the gateway titles itself. It is made when the row
 *    is drawn and stored nowhere.
 * 5. The key's own: Main, New task.
 */
export function taskTitle(row: RawRecord, key: string, names: TaskTitleNames = {}): string {
  const placeholder = isPlaceholderName(row, key);
  const supplied = (value: unknown) =>
    placeholder && value === row.displayName ? null : derivedTitle(value);
  return (
    str(row.label) ??
    str(names.generated) ??
    generatedName(row, key) ??
    supplied(row.derivedTitle) ??
    supplied(row.displayName) ??
    // Only where the key's own name would be "New task" or the gateway's: elsewhere the key names it.
    (titledByGateway(key) ? str(names.firstMessage) : null) ??
    fallbackTitle(key)
  );
}

/**
 * Whether a session belongs in the task list. Mirrors the gateway's own
 * `excludeCron` and `excludeSubagents` filters (2026.10.6), so rows that arrive
 * through `sessions.changed` follow the same rules as the initial snapshot.
 * Only the key and fields present on the row are consulted.
 */
export function isTaskSession(row: RawRecord): boolean {
  const key = sessionRowKey(row);
  if (!key) return false;
  if (row.archived === true) return false;
  const lower = key.toLowerCase();
  if (/^(?:cron:|agent::*[^:]+:+cron:+[^:])/u.test(lower)) return false;
  const rest = /^agent:[^:]+:(.*)$/u.exec(lower)?.[1] ?? "";
  if (lower.startsWith("subagent:") || rest.startsWith("subagent:")) return false;
  if (str(row.spawnedBy) && !rest.startsWith("dashboard:") && !str(row.category)) return false;
  return true;
}

/** Whether a key alone rules a session out, before any row data is known. */
export function isExcludedSessionKey(key: string): boolean {
  return !isTaskSession({ key });
}

/**
 * The name a small model wrote for a task Clawtrate made (`autoLabel`, `task-names.ts`, #750): after
 * a name the person or the bot gave (`label`), before the gateway's own title. Only on the keys the
 * gateway gives a task Clawtrate creates (`dashboard:`): elsewhere `autoLabel` is a device's name,
 * which the gateway already shows below its own title.
 */
export function generatedName(row: RawRecord, key: string): string | null {
  return namedInAutoLabel(key) ? str(row.autoLabel) : null;
}

/** Whether a task's `autoLabel` is its name (`generatedName`): only then does Clawtrate write it. */
export function namedInAutoLabel(key: string): boolean {
  return /^agent:[^:]+:dashboard:/u.test(key);
}

/** The bot a session row belongs to: its own `agentId`, else the one its key names. */
export function rowBotOf(key: string, row: RawRecord): string | null {
  return str(row.agentId) ?? botIdFromSessionKey(key);
}

/**
 * One session row to a task, or null for rows the sidebar should not show. `names` are the
 * task's names the client knows beyond the row (`taskTitle`).
 */
export function mapSessionRow(row: RawRecord, names: TaskTitleNames = {}): Task | null {
  const key = sessionRowKey(row);
  if (!key || !isTaskSession(row)) return null;
  const botId = rowBotOf(key, row);
  if (!botId) return null;
  const channel = externalChannelOf(row);
  const lastInteractionAt = num(row.lastInteractionAt);
  const runStartedAt = num(row.startedAt);
  const model = str(row.model);
  const provider = str(row.modelProvider);
  const modelRef = model && provider ? `${provider}/${model}` : null;
  return {
    key,
    botId,
    sessionId: str(row.sessionId),
    title: channel ? channelChatTitle(row, channel) : taskTitle(row, key, names),
    preview: plainPreview(str(row.lastMessagePreview)),
    updatedAt: num(row.updatedAt) ?? num(row.lastActivityAt) ?? num(row.createdAt),
    ...(lastInteractionAt !== null ? { lastInteractionAt } : {}),
    ...(runStartedAt !== null ? { runStartedAt } : {}),
    status: taskStatus(row),
    ...settingUpOf(row),
    unread: row.unread === true,
    // The gateway's own word first (`isMain`, `classification: "main"`), then the key, as
    // `isMainSession` decides for channels: a bot's main conversation is never one of its tasks.
    ...(isMainSession(row) ? { isMain: true } : {}),
    ...(row.pinned === true ? { pinned: true } : {}),
    ...(row.markedUnreadAt !== undefined ? { unreadMarker: num(row.markedUnreadAt) } : {}),
    ...contextOf(row),
    ...(modelRef
      ? str(row.modelOverrideSource)
        ? { modelOverride: modelRef }
        : { inheritedModel: modelRef }
      : {}),
    ...(str(row.thinkingLevel) ? { effort: str(row.thinkingLevel)! } : {}),
    ...taskFastOf(row),
    ...(isOtherToolSession(row) ? { otherTool: true as const } : {}),
    ...(channel ? { channel } : {}),
    ...startedByOf(row),
  };
}

/**
 * Who started a task a bot started with `sessions_spawn`, only from the gateway's own fields:
 * `createdVia: "spawn"`, and `spawnedBy`, the task it was started from, whose bot started it
 * (the gateway's `createdActor` names the same bot). Nothing the bot wrote, its label or brief,
 * counts.
 */
function startedByOf(row: RawRecord): { startedBy: TaskStarter } | Record<string, never> {
  if (row.createdVia !== "spawn") return {};
  const fromKey = str(row.spawnedBy);
  const botId = fromKey ? botIdFromSessionKey(fromKey) : null;
  return fromKey && botId ? { startedBy: { botId, fromKey } } : {};
}

/**
 * When a bot started the task in `chat.history`'s `sessionInfo`, the time the gateway created it
 * (`createdAt`), so `mapHistory` can find the brief; null for any other task, and when the
 * history read does not reach the task's first row (`hasMore`).
 */
export function startedTaskSince(history: unknown): number | null {
  const record = asRecord(history);
  const info = asRecord(record?.sessionInfo);
  if (!info || info.createdVia !== "spawn" || record?.hasMore === true) return null;
  return num(info.createdAt);
}

/**
 * Context use from a session row: `totalTokens` (the latest run's context, as
 * the gateway counts it) out of `contextTokens` (the model's context window).
 */
function contextOf(row: RawRecord): { context: TaskContext } | Record<string, never> {
  const used = num(row.totalTokens);
  const window = num(row.contextTokens);
  if (used === null || window === null || window <= 0) return {};
  return { context: { used, window, fresh: row.totalTokensFresh !== false } };
}

/** Rows from a `sessions.list` result, keyed by session key. */
export function sessionRowsFromList(result: unknown): RawRecord[] {
  const record = asRecord(result);
  return arr(record?.sessions).flatMap((entry) => {
    const row = asRecord(entry);
    return row && sessionRowKey(row) ? [row] : [];
  });
}

/**
 * Group tasks under their bot: pinned first, then newest first. Chats from an
 * external channel are left out unless `showChannelChats`, and sessions another
 * tool opened unless `showOtherToolSessions`, so nothing derived from the list
 * (a bot's preview, unread, recency, the badge) counts them. `firstMessageTitle` gives the
 * title the client made from a task's first message, when it knows it.
 */
export function groupTasks(
  rows: Iterable<RawRecord>,
  options: {
    showChannelChats?: boolean;
    showOtherToolSessions?: boolean;
    firstMessageTitle?: (key: string) => string | null;
  } = {},
): Record<string, Task[]> {
  const grouped: Record<string, Task[]> = {};
  for (const row of rows) {
    const key = sessionRowKey(row);
    const task = mapSessionRow(row, {
      firstMessage: key ? (options.firstMessageTitle?.(key) ?? null) : null,
    });
    if (!task || (task.channel && options.showChannelChats !== true)) continue;
    if (task.otherTool && options.showOtherToolSessions !== true) continue;
    (grouped[task.botId] ??= []).push(task);
  }
  for (const tasks of Object.values(grouped)) {
    tasks.sort(
      (a, b) =>
        Number(b.pinned === true) - Number(a.pinned === true) ||
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0) ||
        a.key.localeCompare(b.key),
    );
  }
  return grouped;
}

const MAX_TOOL_RESULT_CHARS = 8000;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return arr(content)
    .map((part) => {
      const block = asRecord(part);
      return block && block.type === "text" && typeof block.text === "string" ? block.text : "";
    })
    .join("");
}

function prettyArguments(value: unknown): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value === undefined ? null : value, null, 2);
}

/**
 * The gateway's label of a picture a bot only looked at (F-682), the one kind known: the file name
 * OpenClaw's Codex plugin gives a picture a Codex tool returned (`codex-tool-output-image-…`,
 * 2026.11.10 and later), which the gateway hands over as the block's `alt`. A picture Codex made
 * (`codex-image-generation-…`), one with no label, and one with any other label are drawn as
 * before.
 */
const LOOKED_AT_PREFIX = "codex-tool-output-image";

/** Whether a picture's `alt` is the gateway's label of a picture the bot only looked at. */
export function isLookedAtPicture(alt: string | null): boolean {
  return alt !== null && alt.startsWith(LOOKED_AT_PREFIX);
}

/**
 * The pictures a bot's message hands over: its `image` blocks that the gateway
 * holds as artifacts. The address a block names is never kept, so never used.
 */
function assistantPictures(content: unknown): ChatPicture[] {
  const size = (value: unknown) => {
    const n = num(value);
    return n !== null && Number.isInteger(n) && n > 0 ? n : null;
  };
  return arr(content).flatMap((part) => {
    const block = asRecord(part);
    const artifactId = block?.type === "image" ? str(block.artifactId) : null;
    if (!block || !artifactId) return [];
    const alt = str(block.alt);
    return [
      {
        artifactId,
        alt,
        ...(isLookedAtPicture(alt) ? { lookedAt: true as const } : {}),
        prompt: null,
        mimeType: str(block.mimeType),
        width: size(block.width),
        height: size(block.height),
        sizeBytes: size(block.sizeBytes),
      },
    ];
  });
}

/** The longest file name shown or offered for saving, in UTF-8 bytes: what macOS, Linux and Windows file systems all take. */
export const MAX_FILE_NAME_BYTES = 255;

/** As much of `text` as fits in `bytes` UTF-8 bytes, cut between characters. */
function fitBytes(text: string, bytes: number): string {
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = utf8Length(char);
    if (used + size > bytes) break;
    out += char;
    used += size;
  }
  return out;
}

/** Control, format and separator characters and lone surrogates: never part of a name. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * The most characters of a name a gateway gave that are read: a longer one is cut to this many
 * first, then read, so no step runs over more.
 */
export const MAX_RAW_FILE_NAME_CHARS = 8_192;

/** Schemes read as links whatever their slashes (`https:host/…` included), as the URL standard does. */
const RECOGNISED = "|http|https|ftp|ws|wss|file|";

/** The scheme `text` starts with, lower-cased (`https`, `s3`, `c`), or null. */
function schemeOf(text: string): string | null {
  const colon = text.indexOf(":");
  if (colon < 1 || colon > 32) return null;
  const scheme = text.slice(0, colon);
  return /^[a-z][a-z\d+.-]*$/i.test(scheme) ? scheme.toLowerCase() : null;
}

/** How a name is read: the cases of `cleanFileName`, in its order. */
function shapeOf(text: string): "network" | "drive" | "link" | "plain" {
  if (text.startsWith("\\\\")) return "network";
  const scheme = schemeOf(text);
  if (scheme?.length === 1) return "drive";
  if (scheme && RECOGNISED.includes(`|${scheme}|`)) return "link";
  const after = scheme ? text[scheme.length + 1] : undefined;
  if (after === "/" || after === "\\") return "link";
  if (text.startsWith("//")) return "link";
  return "plain";
}

/** The last segment of a path, split on `/` and `\`. */
const lastSegment = (path: string) => path.split(/[/\\]/).at(-1) ?? "";

/**
 * A link's file name, as the URL standard parses the link: "" when it doesn't parse, names no file,
 * or names an address. An embedded link, in its path or in what its last segment decodes to,
 * gives its own file name, read once more the same way, or "".
 */
function linkFileName(link: string, nested: boolean): string {
  let url: URL;
  try {
    url = link.startsWith("//") ? new URL(link, "https://link.invalid") : new URL(link);
  } catch {
    return "";
  }
  const segments = url.pathname.split(/[/\\]/);
  // An embedded link in the path, found while the whole path is there: its own file name, or none.
  for (let at = 0; at < segments.length - 1; at += 1) {
    if (!segments[at]!.endsWith(":")) continue;
    const embedded = segments.slice(at).join("/");
    if (shapeOf(embedded) === "link") return nested ? "" : linkFileName(embedded, true);
  }
  const raw = segments.at(-1) ?? "";
  if (!raw) return "";
  // A user part before a host (`user:pass@host`), written as it is in the path: an address.
  const at = raw.indexOf("@");
  const colon = raw.indexOf(":");
  if (at > 0 && colon >= 0 && colon < at) return "";
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Kept as it came.
  }
  // What decoding gives, read by the same test: a link gives its own file name, or none.
  if (decoded !== raw && shapeOf(decoded) === "link")
    return nested ? "" : linkFileName(decoded, true);
  return /[/\\]/.test(decoded) ? raw : decoded;
}

/**
 * A file name a gateway gave, safe to show and to offer for saving. Its first
 * `MAX_RAW_FILE_NAME_CHARS` characters are read, with control, format (zero-width,
 * direction, soft hyphen, tag) and separator characters and lone surrogates taken out,
 * and then by the first of these that fits:
 *
 * (a) A network path (`\\server\share\budget#final.pdf`): its last segment, split on `\`
 *     and `/`, as it is: `budget#final.pdf`.
 * (b) A drive path, a one-letter scheme (`C:\notes\plan.txt`, `C:/notes/plan.txt`,
 *     `C:plan.txt`): its last segment the same way: `plan.txt`, `plan.txt`, `C:plan.txt`.
 * (c) A link with a recognised scheme (`http`, `https`, `ftp`, `ws`, `wss`, `file`, any
 *     letter case), with any slashes or none (`https:host/a.pdf?t=x`): parsed.
 * (d) Another scheme of two or more characters, `:` and a `/` or `\` (`s3://bucket/a.txt`):
 *     parsed.
 * (e) A leading `//` (`//host/a.txt`): parsed.
 * (f) Any other name: its last segment, split on `/` and `\`, as it is (`what? notes.txt`,
 *     `notes: draft.txt`, a name with an at sign, `trail%20report.pdf` keep every character).
 *
 * Parsed, (c) to (e) give an embedded link's own file name, or "File" when it has none;
 * else the path's last segment, decoded unless that makes a `/` or `\` (`Report%3A%20drafts.pdf`
 * gives `Report: drafts.pdf`); "File" when the link doesn't parse, its last segment is
 * empty, or that segment is a user part before a host. Never the host, a user part, a query
 * or a fragment. At most `MAX_FILE_NAME_BYTES` UTF-8 bytes, cut between characters with its
 * extension kept, so the name shown is the name saved; "File" when nothing is left.
 */
export function cleanFileName(raw: unknown): string {
  const text = (typeof raw === "string" ? raw.slice(0, MAX_RAW_FILE_NAME_CHARS) : "")
    .replace(HIDDEN, "")
    .trim();
  const last = shapeOf(text) === "link" ? linkFileName(text, false) : lastSegment(text);
  const name = last.replace(HIDDEN, "").trim().replace(/^\.+$/, "");
  if (!name) return "File";
  if (utf8Length(name) <= MAX_FILE_NAME_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
  const room = MAX_FILE_NAME_BYTES - utf8Length("…") - utf8Length(extension);
  return `${fitBytes(name.slice(0, name.length - extension.length), room)}…${extension}`;
}

/** A media type as the gateway names it, lower-cased, or null for anything else. */
const mediaType = (value: unknown): string | null => {
  const type = str(value);
  return type && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(type) ? type.toLowerCase() : null;
};

/** Blocks the gateway hands a file over in (OpenClaw 2026.10.6, `buildManagedMediaBlock`). */
const KNOWN_FILES = new Set(["attachment", "audio", "video"]);

/** Blocks of a bot's message that are never a file it hands over. */
const NOT_FILES = new Set([
  "text",
  "thinking",
  "redacted_thinking",
  "toolCall",
  "tool_use",
  "image",
]);

/**
 * The files that aren't pictures a bot's message hands over (F-115), in its
 * order: `attachment` blocks (documents), `audio` and `video` blocks, any other
 * block that names an artifact, and `attachment_error` blocks, which name a
 * file the gateway couldn't hand over. A block missing a field still gives a
 * file, from what it has. The address a block names is never kept, so never used.
 */
function assistantFiles(content: unknown): ChatFile[] {
  return arr(content).flatMap((part) => {
    const block = asRecord(part);
    const type = str(block?.type);
    if (!block || !type || NOT_FILES.has(type)) return [];
    const failed = type === "attachment_error";
    const fact = type === "attachment" || failed ? (asRecord(block.attachment) ?? {}) : block;
    const artifactId = failed ? null : str(fact.artifactId);
    // A block of a kind the gateway names files with is a row even without an id; another needs one.
    if (!failed && !KNOWN_FILES.has(type) && !artifactId) return [];
    const size = num(fact.sizeBytes);
    return [
      {
        artifactId,
        name: cleanFileName(str(fact.label) ?? str(fact.fileName) ?? str(fact.title)),
        mimeType: mediaType(fact.mimeType),
        sizeBytes: size !== null && Number.isInteger(size) && size >= 0 ? size : null,
      },
    ];
  });
}

/** Most files one message may carry (`chat.send`'s own limit, as `attachments.ts` keeps it). */
const MAX_SENT_ATTACHMENTS = 20;
const MAX_SENT_NAME_CHARS = 255;

/** A person's row's `__openclaw.media` entries, in order: the same list for its files and their references. */
const sentFacts = (info: RawRecord): RawRecord[] =>
  arr(info.media)
    .slice(0, MAX_SENT_ATTACHMENTS)
    .flatMap((entry) => {
      const fact = asRecord(entry);
      return fact ? [fact] : [];
    });

/**
 * The files a person's row carried: the gateway's `__openclaw.media` entries, in
 * their order, by name, type and size. The `media://inbound` reference an entry
 * names stays in the host (`sentSources`), never in the view.
 */
function sentAttachments(info: RawRecord): SentAttachment[] {
  return sentFacts(info).flatMap((fact) => {
    // An entry with no name is still a file the message carried.
    const name = str(fact.fileName) ?? (fact.kind === "image" ? "Picture" : "File");
    const size = num(fact.sizeBytes);
    const type = str(fact.contentType);
    return [
      {
        fileName:
          name.length > MAX_SENT_NAME_CHARS ? `${name.slice(0, MAX_SENT_NAME_CHARS - 1)}…` : name,
        mimeType: type && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(type) ? type.toLowerCase() : null,
        sizeBytes: size !== null && Number.isInteger(size) && size >= 0 ? size : null,
      },
    ];
  });
}

/** The longest reference kept, and the most kept for one task: as many as its history shows files. */
export const MAX_INBOUND_REF_CHARS = 512;
export const MAX_SENT_SOURCES = 40;

/**
 * A person's attachment as their row names it (`__openclaw.media[].url`), exactly
 * `media://inbound/<id>`: one segment that isn't `.` or `..`, with no `/`, `\`, `?`, `#`, `%`,
 * space or control character, so nothing is decoded and nothing else is named. Null otherwise;
 * an entry's `path`, or any other address, is never one.
 */
export function inboundRef(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_INBOUND_REF_CHARS) return null;
  // eslint-disable-next-line no-control-regex
  const match = /^media:\/\/inbound\/([^/\\?#%\s\u0000-\u001f\u007f]+)$/.exec(value);
  return match && match[1] !== "." && match[1] !== ".." ? value : null;
}

/**
 * Each file's reference on a person's own rows (`inboundRef`), by the key a row is asked for
 * under (its idempotency key, or else its id) and the file's place among the row's files:
 * `${rowKey}\u0000${index}`. Never a bot's or the gateway's row, and never an entry without a
 * reference in that exact form. The newest `MAX_SENT_SOURCES` are kept, as the state keeps the
 * newest files. The host keeps these (`readSentPicture`); the view never has them.
 */
export function sentSources(messages: unknown): Map<string, string> {
  const sources = new Map<string, string>();
  const rows = new Set<string>();
  for (const entry of [...arr(messages)].reverse()) {
    const message = asRecord(entry);
    if (message?.role !== "user" || gatewayTurn(message, false)) continue;
    const info = meta(message);
    const rowKey = str(info.idempotencyKey) ?? str(message.idempotencyKey) ?? str(info.id);
    // The first row of a key, newest first, is the one its message shows.
    if (!rowKey || rowKey.length > MAX_INBOUND_REF_CHARS || rows.has(rowKey)) continue;
    rows.add(rowKey);
    const facts = sentFacts(info);
    for (let index = facts.length - 1; index >= 0; index -= 1) {
      if (sources.size >= MAX_SENT_SOURCES) return sources;
      const ref = inboundRef(facts[index]!.url);
      if (ref) sources.set(`${rowKey}\u0000${index}`, ref);
    }
  }
  return sources;
}

/**
 * What the gateway puts after a text it cut to `maxChars` (OpenClaw 2026.10.6 and 2026.11.10,
 * `truncateChatHistoryText`), on a row it flags `truncated`.
 */
export const GATEWAY_CUT_NOTE = "\n...(truncated)...";

/**
 * Mark the text blocks of a row the gateway cut that are the cut ones (#1257): those that end
 * with its note, or every one when it left the row out as too large (`reason: "oversized"`).
 */
function markClipped(blocks: TranscriptBlock[], info: RawRecord | null): void {
  if (info?.truncated !== true) return;
  const placeholder = info.reason === "oversized";
  for (const block of blocks)
    if (block.kind === "text" && (placeholder || block.text.endsWith(GATEWAY_CUT_NOTE)))
      block.clipped = true;
}

function assistantBlocks(content: unknown): TranscriptBlock[] {
  if (typeof content === "string") return content.trim() ? [{ kind: "text", text: content }] : [];
  const blocks: TranscriptBlock[] = [];
  for (const part of arr(content)) {
    const block = asRecord(part);
    if (!block) continue;
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      blocks.push({ kind: "text", text: block.text });
    } else if (
      block.type === "thinking" &&
      typeof block.thinking === "string" &&
      block.thinking.trim()
    ) {
      blocks.push({ kind: "reasoning", text: block.thinking });
    } else if (block.type === "toolCall" || block.type === "tool_use") {
      blocks.push({
        kind: "tool-call",
        callId: str(block.id) ?? "",
        name: str(block.name) ?? "tool",
        // Absent arguments are said to be absent; an explicit null stays null.
        ...("arguments" in block || "input" in block
          ? { argumentsText: prettyArguments("arguments" in block ? block.arguments : block.input) }
          : { argumentsText: "", argumentsAbsent: true }),
        result: null,
      });
    }
  }
  return blocks;
}

/**
 * The description an earlier `image_generate` call asked for, when `delivery` is the
 * gateway's delivery of that call's background task (`image_generate:<taskId>:ok:…`,
 * `pictureDelivery`): the call whose result named the task.
 */
function imagePrompt(delivery: string | null, items: TranscriptItem[]): string | null {
  const task = delivery
    ? /^image_generate:(tool:image_generate:[^:\s]+):ok:/.exec(delivery)?.[1]
    : null;
  if (!task) return null;
  for (const item of [...items].reverse())
    for (const block of item.blocks)
      if (
        block.kind === "tool-call" &&
        block.name === "image_generate" &&
        block.result?.text.includes(`(${task})`)
      ) {
        try {
          const prompt = asRecord(JSON.parse(block.argumentsText))?.prompt;
          return typeof prompt === "string" && prompt.trim() ? prompt.trim() : null;
        } catch {
          return null;
        }
      }
  return null;
}

/**
 * The delivery a row with pictures names, for `imagePrompt`. On OpenClaw 2026.10.6 it is the row's
 * run: the turn the gateway runs by itself to deliver the picture. On 2026.11.10 the gateway
 * writes the picture into the task as a row of its own, with no run and `model: "delivery-mirror"`,
 * under that delivery's key with `:generated-media-host-transcript` after it
 * (`persistQueuedGeneratedMedia`). A bot's message tool send can give its copy any key, but the
 * copy in the bot's own task names the bot's run, so it is never read as a delivery.
 */
function pictureDelivery(message: RawRecord, runId: string | null): string | null {
  if (runId !== null) return runId;
  if (message.model !== "delivery-mirror") return null;
  const key = rowIdempotencyKey(message);
  const delivery = key
    ? /^(image_generate:tool:image_generate:[^:\s]+:ok:agent-loop)(?::attempt:\d+)?:generated-media-host-transcript$/.exec(
        key,
      )
    : null;
  return delivery?.[1] ?? null;
}

function meta(message: RawRecord): RawRecord {
  return asRecord(message.__openclaw) ?? {};
}

/** OpenClaw stores a turn's terminal error under its own key, even without `errorMessage`. */
export function storedTerminalError(message: RawRecord, runId: string | null): boolean {
  return (
    runId !== null &&
    message.role === "assistant" &&
    message.stopReason === "error" &&
    rowIdempotencyKey(message) === `${runId}:terminal-error`
  );
}

/**
 * The run a message from another session started, when the row is that message: `provenance.kind:
 * "inter_session"` on a row that isn't a user row and, like a user row, the key `${runId}:user` of
 * the run it started. OpenClaw 2026.10.6 names no run on that row. 2026.11.10 names the run it
 * started there too when the bot's runtime mirrors its rows (`mirrorOrigin: "codex-app-server"`),
 * so the row is told by its key, never by naming no run: read as a row of that run, the run's
 * whole turn, its reply too, joins the message's own item, where the "Message from" card is drawn
 * in its place and the reply is never shown. Null for any other row, and for a row that names
 * another run than its key does.
 */
export function interSessionStart(message: RawRecord): string | null {
  if (message.role === "user") return null;
  const info = meta(message);
  const provenance = asRecord(message.provenance) ?? asRecord(info.provenance);
  if (provenance?.kind !== "inter_session") return null;
  const key = rowIdempotencyKey(message);
  if (!key?.endsWith(":user")) return null;
  const started = key.slice(0, -":user".length);
  const named = str(info.runId);
  return started && (named === null || named === started) ? started : null;
}

/**
 * Whether an item in the person's place is the person's own message: not one a routine or another
 * bot sent, which the engine marks (`TranscriptItem.sender`), and not one from another session,
 * which `interSession` lists by the item's id (the gateway's mark). Every lookup of the person's
 * own message reads it from here, so none takes those words as theirs.
 */
export function isPersonsOwn(
  item: Pick<TranscriptItem, "id" | "role" | "sender">,
  interSession: Transcript["interSession"],
): boolean {
  return (
    item.role === "user" &&
    item.sender === undefined &&
    !interSession.some((message) => message.itemId === item.id)
  );
}

const SYSTEM_ROW_TEXT: Record<string, string> = {
  compaction: "Earlier messages were compacted",
  reset: "Session was reset",
};

/**
 * The system item of a compaction: the gateway compacts a session's earlier messages when its
 * context fills, during a run as well as between runs, so it starts no turn of its own. A reset's
 * item and a turn the gateway started itself do.
 */
export function compactionItem(item: TranscriptItem): boolean {
  if (item.role !== "system") return false;
  const first = item.blocks[0];
  return first?.kind === "text" && first.text === SYSTEM_ROW_TEXT.compaction;
}

/**
 * The `customType` of the row the gateway keeps in history for a message it failed before any run
 * of it started (OpenClaw 2026.10.6 and 2026.11.10): `content` says so, with the reason on
 * 2026.10.6; 2026.11.10 also sends it as `openclawRunError.summary`, often without the reason.
 * 2026.11.10 also writes it for a run that failed after a steer joined it (#1244).
 */
export const RUN_FAILED_BEFORE_REPLY = "run-failed-before-reply";

/** The system line and disclosure copy for a turn the gateway started. */
export const GATEWAY_EVENT_WORDS = {
  started: "The gateway started a turn by itself",
  resumed: "The gateway resumed an earlier turn by itself",
  label: "Text that came with it",
  attribution:
    "Written by whatever started this turn (a command, a bot or another app), not by the gateway or Clawtrate.",
  /** The note over the text of the gateway's own notice that a task changed (`sessionNotice`). */
  notice: "OpenClaw's own notice to the bot that another task changed.",
} as const;

/**
 * A turn the gateway wrote itself: a user row whose `provenance.kind` is
 * `internal_system` (OpenClaw 2026.10.6 and 2026.11.10, `input-provenance`). It shows
 * as a line saying what the gateway did. The restart recovery's prompt names a
 * restart the gateway believes happened; the line says only that it resumed a turn.
 * On 2026.11.10 that recovery is a session event of its own, `source: "restart"`, whose
 * text is the gateway's prompt to the bot (`session-restart-resume.ts`); on 2026.10.6 a
 * `restart` event is the restart sentinel's queued message, which keeps today's line.
 * `event` is the row's text when it is a system event the gateway woke the task with
 * (`mapHistory`'s `gatewayEvents`, `isSessionEventRow`), not its own prompt to the bot.
 */
function gatewayTurn(
  message: RawRecord,
  events: boolean,
): { line: string; event: string | null; notice: boolean } | null {
  const provenance = asRecord(message.provenance) ?? asRecord(meta(message).provenance);
  if (provenance?.kind !== "internal_system") return null;
  const source = str(provenance.sourceTool)?.toLowerCase();
  if (source === "main_session_restart_recovery" || (events && source === "restart"))
    return { line: GATEWAY_EVENT_WORDS.resumed, event: null, notice: false };
  const notice = events ? null : sessionNoticeOf(message, provenance);
  return {
    line: GATEWAY_EVENT_WORDS.started,
    event:
      notice ?? (events && isSessionEventRow(message) ? eventText(textOf(message.content)) : null),
    notice: notice !== null,
  };
}

/**
 * On OpenClaw 2026.10.6, the gateway's notice that a task the bot watches changed
 * (`session-notices.ts`), when the row is that notice: its text. Every one of these holds: the
 * gateway ran it from a session event of the source only that notice uses
 * (`provenance.sourceTool: "session"`, the `InputProvenance` its session event handoff gives the
 * turn), it names the event's occurrence as its delivery (`__openclaw.transport.messageId`) and no
 * person as its sender (no `__openclaw.senderId`), and its text is the notice's exact form,
 * unchanged by the clean-up an event's text gets (`eventText`). A person's message in the same
 * words has none of the fields, and a row a client marks through `agent` has a sender and no
 * delivery. 2026.11.10 also gives a client's `wake` that source, so a client with write access can
 * write the same row there: on a gateway that writes its events (`gatewayEvents`) it stays the
 * event line it is.
 */
function sessionNoticeOf(message: RawRecord, provenance: RawRecord): string | null {
  const info = meta(message);
  if (
    provenance.sourceTool !== SESSION_NOTICE_SOURCE ||
    !str(asRecord(info.transport)?.messageId) ||
    (info.senderId !== undefined && info.senderId !== null)
  )
    return null;
  const text = textOf(message.content);
  return isSessionNoticeText(text) && eventText(text) === text ? text : null;
}

/**
 * The row the gateway's own session event path writes (OpenClaw 2026.11.10,
 * `session-event-context.ts`): its delivery names the event's occurrence
 * (`__openclaw.transport.messageId`), the key it is stored under, and no person sent it
 * (no `__openclaw.senderId`). The provenance alone is not enough: a client with
 * `operator.write` can have `agent` write it on a row of its own, which the gateway stores
 * under `<its key>:user`, with no such delivery and the client's person as its sender.
 */
function isSessionEventRow(message: RawRecord): boolean {
  const info = meta(message);
  const key = str(message.idempotencyKey);
  return (
    key !== null &&
    str(info.idempotencyKey) === key &&
    str(asRecord(info.transport)?.messageId) === key &&
    (info.senderId === undefined || info.senderId === null)
  );
}

/** The most of a system event's text kept, in JSON characters as the state counts them: within one block's bound. */
export const MAX_EVENT_TEXT_CHARS = 2_000;

/**
 * A system event's text as content from elsewhere: a command's output, a scheduled event's
 * words, what a bot or a plugin woke the task with. Control and format characters go, line
 * breaks stay (at most one blank line in a row), cut to `MAX_EVENT_TEXT_CHARS` with "…".
 * Null when nothing is left.
 */
export function eventText(raw: string): string | null {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/(?:(?![\n\t])[\p{Cc}\p{Cs}\u2028\u2029]|(?!\p{Join_Control})\p{Cf})+/gu, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return null;
  if (jsonTextLength(text) <= MAX_EVENT_TEXT_CHARS) return text;
  return `${cutText(text, MAX_EVENT_TEXT_CHARS - 1).trimEnd()}…`;
}

/** The row's own time (`timestamp`, kept as written when a row is copied) is at or after `since`. */
function isWrittenSince(message: RawRecord, since: number | null): boolean {
  const written = num(message.timestamp);
  return since !== null && written !== null && written >= since;
}

/**
 * How soon after the gateway created a task its brief is stored: it writes the brief as it
 * creates the task (30 to 332 ms on OpenClaw 2026.10.6). A first row stored later is not the
 * brief: a transcript the gateway started over by itself (a daily or idle reset) keeps the task's
 * creation time, and its first row is the person's.
 */
export const BRIEF_WINDOW_MS = 30_000;

/**
 * `chat.history` messages to display items. Consecutive assistant messages of
 * one run (tool rounds) become a single assistant turn, and each tool result is
 * attached to the call that produced it.
 */
export function mapHistory(
  messages: unknown,
  options: {
    /**
     * In a task a bot started, when the gateway created it (`startedTaskSince`). The first row
     * it stored from then on, of any role, is the bot's brief when it is a user row, a turn's own
     * input (`<run>:user`), stored within `BRIEF_WINDOW_MS` of then: the gateway writes the brief
     * as the task's first turn, and a forked task's copied rows keep the earlier times they were
     * written. A reset's row, stored after the task was made, or a row with no time ends the
     * search: nothing after it is the brief.
     */
    startedAt?: number | null;
    /**
     * The gateway writes a system event it wakes a task with as the text of its own user row
     * (OpenClaw 2026.11.10, which has no heartbeat): that row's line then carries the event's
     * text. On 2026.10.6 the same row holds the gateway's heartbeat or completion prompt, so it
     * stays the line alone. Only the gateway's reported version tells them apart.
     */
    gatewayEvents?: boolean;
    /**
     * The gateway marks its skill notes (`openclawDeliveryMirror`, OpenClaw 2026.11.10 and newer,
     * by its reported version): a row without the mark is then never the note (`skillNoteOf`).
     */
    skillNotesMarked?: boolean;
    /**
     * Whether the gateway's list of skill changes confirms a skill note (`skillNoteOf`'s
     * `confirmed`). Left out, none is confirmed: a row in the note's form is a message.
     */
    skillNoteConfirmed?: (note: SkillNote, text: string) => boolean;
  } = {},
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const startedAt = options.startedAt ?? null;
  let briefSought = startedAt !== null;
  let currentRun: string | null = null;
  // The user rows between two assistant rows can all join at the same tool boundary.
  let precedingRun: string | null = null;
  const pendingUsers: TranscriptItem[] = [];
  const pendingCalls = new Map<string, Extract<TranscriptBlock, { kind: "tool-call" }>>();
  /** The item each pending call is in, so a cut result marks it. */
  const callItems = new Map<string, TranscriptItem>();
  /** The update notice keys rows were stored under so far: only the first can be the notice. */
  const noticeKeys = new Set<string>();
  /** The latest time of any row so far, for what a notice comes after. */
  let latestAt: number | null = null;
  /** A row so far had no time: what a later notice comes after is not known. */
  let timeUnknown = false;

  arr(messages).forEach((entry, index) => {
    const message = asRecord(entry);
    if (!message) return;
    const info = meta(message);
    const id = `${str(info.id) ?? `row-${index}`}:${index}`;
    const timestamp = num(message.timestamp) ?? num(info.recordTimestampMs);
    const before = timeUnknown ? null : latestAt;
    if (timestamp === null) timeUnknown = true;
    else if (latestAt === null || timestamp > latestAt) latestAt = timestamp;
    const kind = str(info.kind);
    const storedKey = rowIdempotencyKey(message);
    const firstOfKey =
      storedKey?.startsWith(UPDATE_NOTICE_KEY_PREFIX) === true && !noticeKeys.has(storedKey);
    if (firstOfKey) noticeKeys.add(storedKey!);
    // The gateway cut this row to its display length.
    const cutByGateway = info.truncated === true;
    // The first row the task stored itself, of any role (a reset's row too), ends the search for
    // the brief; so does a row with no time, which could be the task's own or a copied one.
    let first = false;
    if (briefSought && num(message.timestamp) === null) briefSought = false;
    else if (briefSought && isWrittenSince(message, startedAt)) {
      briefSought = false;
      first = message.role === "user";
    }

    if (kind && SYSTEM_ROW_TEXT[kind]) {
      precedingRun = null;
      pendingUsers.length = 0;
      items.push({
        id,
        role: "system",
        timestamp,
        blocks: [{ kind: "text", text: SYSTEM_ROW_TEXT[kind] }],
        model: null,
      });
      currentRun = null;
      return;
    }

    switch (message.role) {
      case "user": {
        const text = textOf(message.content);
        currentRun = null;
        const turn = gatewayTurn(message, options.gatewayEvents === true);
        if (turn) {
          precedingRun = null;
          pendingUsers.length = 0;
          items.push({
            id,
            role: "system",
            timestamp,
            blocks: [
              { kind: "text", text: turn.line },
              ...(turn.event ? [{ kind: "text" as const, text: turn.event }] : []),
            ],
            model: null,
            ...(turn.event ? { gatewayEvent: true as const } : {}),
            ...(turn.notice ? { sessionNotice: true as const } : {}),
            ...(turn.notice && before !== null ? { sessionNoticeAfter: before } : {}),
          });
          return;
        }
        const attachments = sentAttachments(info);
        // A message that is only files still shows: its files are what it said.
        if (!text.trim() && attachments.length === 0) return;
        const messageId = str(info.id);
        const replyTo = replyReference(info);
        const idempotencyKey = str(info.idempotencyKey) ?? str(message.idempotencyKey);
        const brief =
          first &&
          idempotencyKey?.endsWith(":user") === true &&
          num(message.timestamp)! - startedAt! <= BRIEF_WINDOW_MS;
        const userBlocks: TranscriptBlock[] = text.trim() ? [{ kind: "text", text }] : [];
        markClipped(userBlocks, info);
        const user: TranscriptItem = {
          id,
          role: "user",
          timestamp,
          blocks: userBlocks,
          model: null,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(cutByGateway ? { truncated: true } : {}),
          ...(messageId ? { messageId } : {}),
          ...(replyTo ? { replyTo } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          ...(info.senderIsOwner === true ? { owner: true as const } : {}),
          ...(brief ? { brief: true as const } : {}),
        };
        items.push(user);
        if (precedingRun !== null) pendingUsers.push(user);
        return;
      }
      case "assistant": {
        const blocks = assistantBlocks(message.content);
        markClipped(blocks, info);
        for (const block of blocks) {
          if (block.kind === "tool-call" && block.callId) pendingCalls.set(block.callId, block);
        }
        // A message from another session that started a run is that run's start, never one of
        // its rows, whether or not the gateway names the run on it (`interSessionStart`).
        const runId = interSessionStart(message) === null ? str(info.runId) : null;
        const pictures = assistantPictures(message.content);
        const files = assistantFiles(message.content);
        const prompt =
          pictures.length > 0 ? imagePrompt(pictureDelivery(message, runId), items) : null;
        for (const picture of pictures) picture.prompt = prompt;
        if (runId !== null && runId === precedingRun) {
          for (const user of pendingUsers) user.steered = true;
        }
        pendingUsers.length = 0;
        precedingRun = runId;
        const previous = items.at(-1);
        let item: TranscriptItem;
        if (
          previous?.role === "assistant" &&
          runId !== null &&
          runId === currentRun &&
          !storedTerminalError(message, runId)
        ) {
          previous.blocks.push(...blocks);
          item = previous;
        } else {
          // An empty row starts no turn: a later row of its run gets one of its own, never the last.
          if (blocks.length === 0 && pictures.length === 0 && files.length === 0) return;
          currentRun = runId;
          item = { id, role: "assistant", timestamp, blocks, model: str(message.model) };
          if (runId !== null) item.runId = runId;
          if (runId?.startsWith(REPORT_RUN_PREFIX)) item.reportRunId = runId;
          // A row that names no run, not even as a reply kept after an abort, is no run's reply.
          if (runId === null && str(asRecord(message.openclawAbort)?.runId) === null) {
            item.runless = true;
          }
          // Perhaps the gateway's skill note, folded into the line of the run it follows.
          const skillNote = skillNoteOf(
            message,
            options.skillNotesMarked === true,
            options.skillNoteConfirmed ?? (() => false),
          );
          if (skillNote)
            item.skillNote = before !== null ? { ...skillNote, after: before } : skillNote;
          // Perhaps the gateway's update notice: the first row with its key, never a later one.
          const updateRunId = firstOfKey ? updateNoticeRunId(message) : null;
          if (updateRunId) {
            item.updateRunId = updateRunId;
            // Unknown when an earlier row had no time: then no read is proof of reading it.
            if (before !== null) item.updateNoticeAfter = before;
            // The row's own time, never the store's: what the line's rule compares.
            const written = num(message.timestamp);
            if (written !== null) item.updateNoticeWrittenAt = written;
          }
          items.push(item);
        }
        // A reaction or a reply names the row whose text a bubble shows: each bubble its own row.
        const rowId = str(info.id);
        // The same picture twice in one turn is drawn once, where it first came.
        const held = new Set((item.pictures ?? []).map((picture) => picture.artifactId));
        const added = pictures.filter((picture) => {
          if (held.has(picture.artifactId)) return false;
          held.add(picture.artifactId);
          if (rowId) picture.messageId = rowId;
          if (timestamp !== null) picture.sentAt = timestamp;
          return true;
        });
        if (added.length > 0) item.pictures = [...(item.pictures ?? []), ...added];
        // Files likewise: once each, where it first came; one the gateway couldn't hand over has no id.
        const handed = new Set((item.files ?? []).map((file) => file.artifactId));
        const more = files.filter((file) => {
          if (file.artifactId !== null && handed.has(file.artifactId)) return false;
          handed.add(file.artifactId);
          if (rowId) file.messageId = rowId;
          if (timestamp !== null) file.sentAt = timestamp;
          return true;
        });
        if (more.length > 0) item.files = [...(item.files ?? []), ...more];
        if (cutByGateway) item.truncated = true;
        if (rowId) {
          for (const block of blocks)
            if (block.kind === "text" && block.text.trim()) {
              block.messageId = rowId;
              item.messageId = rowId;
            }
        }
        // An answer the gateway delivered as a reply names what it answers on its own row
        // (`openclawDelivery.replyToId`), so only that row's bubbles join the thread.
        const answers = str(asRecord(message.openclawDelivery)?.replyToId);
        if (answers) {
          for (const block of blocks)
            if (block.kind === "text" && block.text.trim()) block.replyToId = answers;
        }
        // A row the gateway wrote itself, never a model's streamed message (`replyRow`).
        if (message.provider === "openclaw") {
          for (const block of blocks) if (block.kind === "text") block.gatewayRow = true;
        }
        // Text after a call in its own row is that message's, not a later one's (`replyRow`).
        let called = false;
        for (const block of blocks) {
          if (block.kind === "tool-call") called = true;
          else if (block.kind === "text" && called) block.afterCall = true;
        }
        for (const block of blocks) {
          if (block.kind === "tool-call" && block.callId) callItems.set(block.callId, item);
        }
        return;
      }
      case "toolResult":
      case "tool": {
        const callId = str(message.toolCallId) ?? str(message.tool_call_id);
        const call = callId ? pendingCalls.get(callId) : undefined;
        if (!call) return;
        const text = textOf(message.content);
        const result: ToolResult = {
          isError: message.isError === true,
          text:
            text.length > MAX_TOOL_RESULT_CHARS
              ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… (${text.length - MAX_TOOL_RESULT_CHARS} more characters)`
              : text,
        };
        const facts = historyFacts(message.details);
        // Cut by the gateway when it stored the row, or here at this app's cap.
        const cut = cutByGateway || text.length > MAX_TOOL_RESULT_CHARS;
        call.result = { ...result, ...(facts ? { facts } : {}), ...(cut ? { clipped: true } : {}) };
        const holder = callItems.get(callId!);
        if (cutByGateway && holder) holder.truncated = true;
        return;
      }
      default: {
        // The gateway's record of the run's failure is the run's too: the person's rows before it
        // joined that run (#1244). Only that record: no other row is known to be written there.
        const runId = str(info.runId);
        if (
          message.role === "custom" &&
          message.customType === RUN_FAILED_BEFORE_REPLY &&
          runId !== null &&
          runId === precedingRun
        ) {
          for (const user of pendingUsers) user.steered = true;
        }
        return;
      }
    }
  });
  return items;
}

/**
 * A user row's reply reference (`__openclaw.replyToId`). Its text is the preview stored beside it
 * (`replyToPreview {text, senderLabel?}`), or else the message history attached at read time
 * (`replyToMessage {ok, message}`). Cut to its bound here. Nothing else makes a user row a reply.
 */
function replyReference(info: RawRecord): TranscriptItem["replyTo"] | null {
  const id = str(info.replyToId);
  if (!id) return null;
  const preview = asRecord(info.replyToPreview);
  const attached = asRecord(info.replyToMessage);
  const original = attached?.ok === true ? asRecord(attached.message) : null;
  const text = str(preview?.text) ?? (original ? textOf(original.content).trim() || null : null);
  return {
    id,
    text: text === null ? null : text.length > 480 ? `${text.slice(0, 479)}…` : text,
    sender: str(preview?.senderLabel),
  };
}

/** Visible text from a streaming `chat` event's message snapshot. */
export function liveTextFromChatMessage(message: unknown): string {
  return textOf(asRecord(message)?.content);
}

/**
 * The detail keys of a history row the reading reads: those the gateway's
 * chat display projection keeps that say how a call ended, a diff's line
 * counts (the diff itself is in the step's raw payload), and the MCP App it names.
 */
function historyFacts(details: unknown): Record<string, unknown> | null {
  const d = asRecord(details);
  if (!d) return null;
  const out: Record<string, unknown> = {};
  if (typeof d.exitCode === "number" && Number.isFinite(d.exitCode)) out.exitCode = d.exitCode;
  for (const key of ["ok", "changed", "created"] as const)
    if (typeof d[key] === "boolean") out[key] = d[key];
  if (typeof d.diff === "string") {
    const rows = d.diff.split("\n");
    out.diffStat = {
      added: rows.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
      removed: rows.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
    };
  }
  const app = mcpAppOf(d);
  if (app) out.mcpApp = app;
  return Object.keys(out).length ? out : null;
}

/** An MCP App's server and tool names, and its view id, in JSON characters. */
export const MAX_MCP_APP_NAME_CHARS = 64;
export const MAX_MCP_APP_VIEW_ID_CHARS = 130;

/**
 * The MCP App a tool result's `details` name (`mcpAppPreview.mcpApp`, OpenClaw 2026.10.6), as its
 * server, its tool and its view, each cut to its bound (a cut name ends in "…"). A view id past its
 * bound is left out, since cut it would name another view; the gateway's own limit (128
 * characters) keeps it within.
 */
export function mcpAppOf(
  details: unknown,
): { serverName: string; toolName: string; viewId?: string } | null {
  const app = asRecord(asRecord(asRecord(details)?.mcpAppPreview)?.mcpApp);
  const serverName = str(app?.serverName);
  const toolName = str(app?.toolName);
  if (!serverName || !toolName) return null;
  const viewId = str(app?.viewId);
  // A name cut to its bound ends in "…", so it doesn't read as the whole name.
  const name = (whole: string) =>
    cutText(whole, MAX_MCP_APP_NAME_CHARS) === whole
      ? whole
      : `${cutText(whole, MAX_MCP_APP_NAME_CHARS - 1)}…`;
  return {
    serverName: name(serverName),
    toolName: name(toolName),
    ...(viewId && jsonTextLength(viewId) <= MAX_MCP_APP_VIEW_ID_CHARS ? { viewId } : {}),
  };
}

/**
 * When a task's loaded history ends with an update line (`updateNoticeLine`) and its listed
 * preview is the one the gateway makes of that notice (`gatewayPreviewOf`): the item before the line, or null when there is none. Undefined otherwise:
 * the listed row then has something newer, or the line is not this device's to draw.
 */
function beforeUpdateNotice(
  task: Task,
  transcript: Transcript | undefined,
  scope: UpdateNoticeScope,
): TranscriptItem | null | undefined {
  const items = transcript?.items ?? [];
  const last = items.at(-1);
  if (!last || last.truncated === true || task.preview === null) return undefined;
  if (!updateNoticeLine(last, task.key, scope)) return undefined;
  const listed = gatewayPreviewOf(updateNoticeText(last));
  if (listed === null || plainPreview(listed) !== task.preview) return undefined;
  return items.at(-2) ?? null;
}

/**
 * For a viewer that keeps its own memory of what it read (a read-only connection), when it read a
 * task through, past an update notice that is all that came since: when the task's listed preview
 * is the notice its loaded history ends with, and the viewer read the task at or after the latest
 * row before it, or before the first of the quiet lines it ends a run of (skill notes included,
 * `readThroughQuietLines`; so every row of a merged turn; both are the gateway's times), the
 * task's own time. Otherwise `seenAt`. On a
 * connection that writes, the gateway keeps unread, and the notice doesn't raise it: writing it
 * moves only the row's `updatedAt` (OpenClaw 2026.10.6, `deriveSessionUnread`).
 */
export function seenThroughUpdateNotice(
  task: Task,
  seenAt: number | undefined,
  transcript: Transcript | undefined,
  scope: UpdateNoticeScope,
): number | undefined {
  if (seenAt === undefined || task.updatedAt === null || task.updatedAt <= seenAt) return seenAt;
  if (beforeUpdateNotice(task, transcript, scope) === undefined) return seenAt;
  return readThroughQuietLines({ ...task, updatedAt: task.updatedAt }, seenAt, transcript!, scope);
}

/**
 * Past the quiet lines a loaded history ends with, whose last one the listed preview is: back
 * through every earlier one to the first. Quiet is only what the gateway vouches for: a skill note
 * it marks (OpenClaw 2026.11.10, `SkillNote.agentId`) and an update line this device followed
 * (F-560, F-590). An unmarked note, which a bot's message can imitate (2026.10.6), a row the
 * gateway cut, and anything else is what the viewer must have read: it stops the walk, and as the
 * last line it isn't passed.
 * The viewer read the task through when it read at or after the latest row before the first quiet
 * line (`updateNoticeAfter` or `SkillNote.after`, both the gateway's times): then the task's own
 * time.
 */
function readThroughQuietLines(
  task: Task & { updatedAt: number },
  seenAt: number,
  transcript: Transcript,
  scope: UpdateNoticeScope,
): number {
  const from = quietLinesReadFrom(task.key, transcript, scope);
  return from === null || seenAt < from ? seenAt : task.updatedAt;
}

/**
 * The time a viewer must have read a task at to have read it through, past the quiet lines its
 * history ends with (`readThroughQuietLines`): the latest row before the first of them; 0, so any
 * read, when the whole conversation has nothing else; null when no read is enough: the history
 * doesn't end with a quiet line, or what came before them has no time or isn't loaded.
 */
function quietLinesReadFrom(
  taskKey: string,
  history: Pick<Transcript, "items" | "hasMore">,
  scope: UpdateNoticeScope,
): number | null {
  const items = history.items;
  const quiet = (item: TranscriptItem | undefined) => quietLine(item, taskKey, scope);
  if (!quiet(items.at(-1))) return null;
  let first = items.length - 1;
  while (first > 0 && quiet(items[first - 1])) first -= 1;
  // Nothing loaded before the lines: the conversation had nothing else only if it is all loaded.
  if (first === 0) return history.hasMore ? null : 0;
  const head = items[first]!;
  if (head.skillNote) return head.skillNote.after ?? null;
  return (head.sessionNotice ? head.sessionNoticeAfter : head.updateNoticeAfter) ?? null;
}

/**
 * Whether an item of task `taskKey` is a quiet line (`readThroughQuietLines`): a skill note the
 * gateway marks, or an update line this device followed. A row the gateway cut is still to read: a
 * real notice is never that long (the gateway cuts at 8,000 characters; a note folds only up to
 * `MAX_SKILL_NOTE_CHARS`).
 */
function quietLine(
  item: TranscriptItem | undefined,
  taskKey: string,
  scope: UpdateNoticeScope,
): boolean {
  return (
    item?.truncated !== true &&
    ((item?.skillNote !== undefined && item.skillNote.agentId !== null) ||
      item?.sessionNotice === true ||
      updateNoticeLine(item, taskKey, scope) !== null)
  );
}

/**
 * The `lastMessagePreview` the gateway lists for a quiet line when it is the task's last message
 * (`gatewayPreviewOf`), or null when that can't be told. The gateway's notice that a task changed
 * is listed as its text, flattened to one line: the gateway's Markdown flattening leaves its plain
 * words as they are, the `_` of `session_status` included (OpenClaw 2026.10.6,
 * `projectSessionDisplayMessage`).
 */
function listedPreviewOf(item: TranscriptItem): string | null {
  if (!item.sessionNotice) return gatewayPreviewOf(updateNoticeText(item));
  const text = item.blocks[1];
  return text?.kind === "text" ? listPreviewCut(text.text.replace(/\s+/g, " ").trim()) : null;
}

/** The most of a message's words kept for a preview in place of the gateway's: more than two lines show. */
const MAX_PREVIEW_CHARS = 400;

/**
 * Whether a task's loaded history was asked for while the list held the row it lists now
 * (`Transcript.listedAs`). Only then does it hold whatever made that row: the gateway stamps a
 * row's `updatedAt` after writing what moved it, and this client held that row before it asked.
 * A row moved since, by a newer reply or a change without a preview, is not yet in it.
 */
export function historyHoldsRow(
  task: Task,
  transcript: Transcript | undefined,
): transcript is Transcript {
  const row = transcript?.listedAs;
  return row !== undefined && row.updatedAt === task.updatedAt && row.preview === task.preview;
}

/**
 * The quiet lines a task's history ends with, read after the list held its row (F-560, F-590):
 * null unless the last row is a quiet line (`quietLine`) and the listed preview is the one the
 * gateway makes of it (`gatewayPreviewOf`). Then the time a viewer must have read at to have read
 * them through (`quietLinesReadFrom`), and the latest text before them that isn't a quiet line too,
 * null when nothing loaded has any, so the title shows. A quiet line is not what the bot said.
 */
export function quietEnd(
  task: Task,
  history: Pick<Transcript, "items" | "hasMore">,
  scope: UpdateNoticeScope,
): QuietEnd | null {
  const items = history.items;
  const quiet = (item: TranscriptItem | undefined) => quietLine(item, task.key, scope);
  const last = items.at(-1);
  if (task.preview === null || !last || !quiet(last)) return null;
  const listed = listedPreviewOf(last);
  if (listed === null || plainPreview(listed) !== task.preview) return null;
  let shown: string | null = null;
  for (let index = items.length - 2; index >= 0 && shown === null; index -= 1) {
    const item = items[index]!;
    if (item.role === "system" || quiet(item)) continue;
    const text = item.blocks.findLast((block) => block.kind === "text" && block.text.trim());
    // Cut after its Markdown is read, so a long link isn't cut inside its address.
    if (text?.kind === "text") shown = plainPreview(text.text)?.slice(0, MAX_PREVIEW_CHARS) ?? null;
  }
  return { readFrom: quietLinesReadFrom(task.key, history, scope), shown };
}

/** Whether a read of a task's last rows was for the row it lists now, on this gateway. */
export function tailHoldsRow(
  task: Task | undefined,
  tail: QuietTail | undefined,
  gatewayId: string | null,
): tail is QuietTail {
  return (
    task !== undefined &&
    gatewayId !== null &&
    tail?.gatewayId === gatewayId &&
    tail.updatedAt === task.updatedAt &&
    tail.preview === task.preview
  );
}

/** The quiet end a read of a task's last rows found, while it holds the row the task lists. */
function tailEnd(
  task: Task,
  tail: QuietTail | undefined,
  gatewayId: string | null,
): QuietEnd | null {
  return tailHoldsRow(task, tail, gatewayId) ? tail.end : null;
}

/**
 * A task as a list shows it (the iPhone's Home): while its newest rows are quiet lines, as its
 * loaded history read after the list held its row says (`historyHoldsRow`), or else a read of its
 * last rows for that row (`tail`), its preview is the text before them (`quietEnd`). No time is
 * changed, so the order stays the gateway's. Otherwise the task as listed.
 */
export function taskWithoutQuietLines(
  task: Task,
  transcript: Transcript | undefined,
  scope: UpdateNoticeScope,
  tail?: QuietTail,
): Task {
  const end = historyHoldsRow(task, transcript)
    ? quietEnd(task, transcript, scope)
    : tailEnd(task, tail, scope.gatewayId);
  return !end || end.shown === task.preview ? task : { ...task, preview: end.shown };
}

/**
 * For a viewer that keeps its own memory of what it read (a read-only connection), when it read a
 * task through, past the quiet lines a read of its last rows found for the row the task lists now
 * (`QuietTail`) on the gateway `gatewayId`: the task's own time when the viewer read at or after
 * the latest row before them (`QuietEnd.readFrom`). Otherwise `seenAt`.
 */
export function seenThroughQuietTail(
  task: Task,
  seenAt: number | undefined,
  tail: QuietTail | undefined,
  gatewayId: string | null,
): number | undefined {
  if (seenAt === undefined || task.updatedAt === null || task.updatedAt <= seenAt) return seenAt;
  const readFrom = tailEnd(task, tail, gatewayId)?.readFrom ?? null;
  return readFrom !== null && seenAt >= readFrom ? task.updatedAt : seenAt;
}

/**
 * When a task's loaded history ends with skill notes (`TranscriptItem.skillNote`) and its listed
 * preview is the one the gateway makes of the last of them (`gatewayPreviewOf`): the index of the
 * first of those notes. Undefined otherwise: the listed row then has something newer.
 */
function trailingSkillNotes(task: Task, transcript: Transcript | undefined): number | undefined {
  const items = transcript?.items ?? [];
  const last = items.at(-1);
  if (!last?.skillNote || last.truncated === true || task.preview === null) return undefined;
  const listed = gatewayPreviewOf(updateNoticeText(last));
  if (listed === null || plainPreview(listed) !== task.preview) return undefined;
  let first = items.length - 1;
  while (first > 0 && items[first - 1]!.skillNote) first -= 1;
  return first;
}

/**
 * For a viewer that keeps its own memory of what it read (a read-only connection), when it read a
 * task through, past quiet lines that are all that came since: when the task's listed preview is
 * the skill note its loaded history ends with, the gateway marks that note, and the viewer read the
 * task at or after the latest row before the first of the quiet lines there, update lines this
 * device vouches for included (`readThroughQuietLines`), the task's own time. Otherwise `seenAt`:
 * an unmarked note (2026.10.6), which a bot can imitate, is still to read. On a connection that writes, the gateway keeps unread, and the note
 * doesn't raise it (OpenClaw 2026.10.6 and 2026.11.10: writing it moves only `updatedAt`).
 */
export function seenThroughSkillNote(
  task: Task,
  seenAt: number | undefined,
  transcript: Transcript | undefined,
  scope: UpdateNoticeScope,
): number | undefined {
  if (seenAt === undefined || task.updatedAt === null || task.updatedAt <= seenAt) return seenAt;
  if (trailingSkillNotes(task, transcript) === undefined) return seenAt;
  return readThroughQuietLines({ ...task, updatedAt: task.updatedAt }, seenAt, transcript!, scope);
}

/**
 * For a viewer that keeps its own memory of what it read (a read-only connection), when it read a
 * task through, past the gateway's notice that a task changed: when the task's listed preview is
 * the notice its loaded history ends with, and the viewer read the task at or after the latest row
 * before the first of the quiet lines there (`readThroughQuietLines`), the task's own time.
 * Otherwise `seenAt`.
 */
export function seenThroughSessionNotice(
  task: Task,
  seenAt: number | undefined,
  transcript: Transcript | undefined,
  scope: UpdateNoticeScope,
): number | undefined {
  if (seenAt === undefined || task.updatedAt === null || task.updatedAt <= seenAt) return seenAt;
  const last = transcript?.items.at(-1);
  if (!last?.sessionNotice || task.preview === null) return seenAt;
  const listed = listedPreviewOf(last);
  if (listed === null || plainPreview(listed) !== task.preview) return seenAt;
  return readThroughQuietLines({ ...task, updatedAt: task.updatedAt }, seenAt, transcript!, scope);
}
