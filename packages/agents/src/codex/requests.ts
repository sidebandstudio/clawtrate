// Codex's requests to the person: what each asks, and the reply each answer becomes. Every one can
// be declined. An approval's option ids are Codex's own decisions, passed through unchanged.

import { isAbsolute, resolve, sep } from "node:path";
import type { RequestAction, RequestAnswer, RequestEvent, RequestOption } from "../adapter.ts";
import { cardDetails, engineCard, type EngineServer } from "../engine-tools.ts";
import {
  fromFolder,
  OWN_SETTINGS_REFUSAL,
  OWN_SETTINGS_RULE,
  WORK_SETTINGS_REFUSAL,
  type OwnSettings,
  type Reaching,
  SETTINGS_UNKNOWN,
} from "../settings-files.ts";
import { isPathInside } from "../paths.ts";
import { ACCESS_BLOCKED, otherComputerWords, PLACES_MAX } from "../other-computers.ts";
import type { Blocked } from "../rules.ts";
import {
  ONE_SPACED,
  oneLine,
  plainly,
  questionChoice,
  questionPrompts,
  shownPath,
  startsIn,
} from "../text.ts";
import type { ApplyPatchApprovalParams } from "./protocol/ApplyPatchApprovalParams.ts";
import type { ExecCommandApprovalParams } from "./protocol/ExecCommandApprovalParams.ts";
import type { CommandExecutionRequestApprovalParams } from "./protocol/v2/CommandExecutionRequestApprovalParams.ts";
import type { FileChangeRequestApprovalParams } from "./protocol/v2/FileChangeRequestApprovalParams.ts";
import type { McpServerElicitationRequestParams } from "./protocol/v2/McpServerElicitationRequestParams.ts";
import type { PermissionsRequestApprovalParams } from "./protocol/v2/PermissionsRequestApprovalParams.ts";
import type { PermissionsRequestApprovalResponse } from "./protocol/v2/PermissionsRequestApprovalResponse.ts";
import type { RequestPermissionProfile } from "./protocol/v2/RequestPermissionProfile.ts";
import type { ToolRequestUserInputParams } from "./protocol/v2/ToolRequestUserInputParams.ts";
import type { ToolRequestUserInputResponse } from "./protocol/v2/ToolRequestUserInputResponse.ts";

/** One thing to answer. A request asking several questions has one part a question. */
export interface AskPart {
  readonly kind: "question" | "approval";
  readonly prompt: string;
  readonly options: readonly RequestOption[];
  /** A typed answer is taken, not only an option. */
  readonly freeText: boolean;
  /** Codex says its answer is a secret (`RequestEvent.secret`). */
  readonly secret?: true;
  readonly action?: RequestAction;
  /** What a card for one of the engine's tools carries beside its words (`cardDetails`). */
  readonly details?: Pick<RequestEvent, "text" | "textCut" | "ownerOnly">;
}

export interface CodexAsk {
  /** Codex's turn, when the request names it. */
  readonly codexTurnId: string | null;
  /** The item the request is about, when it names one. */
  readonly itemId?: string;
  readonly parts: readonly AskPart[];
  /** Codex's reply, or what will be, from one answer a part; null declines that part. */
  reply(answers: readonly (RequestAnswer | null)[]): unknown;
}

export const DECLINE = "decline";

const APPROVAL_OPTIONS: RequestOption[] = [
  { id: "accept", label: "Allow" },
  { id: "acceptForSession", label: "Allow for this session" },
  { id: DECLINE, label: "Decline" },
  { id: "cancel", label: "Decline and stop" },
];
const LEGACY_OPTIONS: RequestOption[] = [
  { id: "approved", label: "Allow" },
  { id: "approved_for_session", label: "Allow for this session" },
  { id: "denied", label: "Decline" },
  { id: "abort", label: "Decline and stop" },
];

/** The answers that grant for the rest of the session. */
const notForSession = (option: RequestOption) =>
  option.id !== "acceptForSession" && option.id !== "approved_for_session";
const chosen = (answer: RequestAnswer | null | undefined, declined: string) =>
  answer && "optionId" in answer ? answer.optionId : declined;
const lines = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join("\n");
const approval = (prompt: string, options: RequestOption[], action?: RequestAction): AskPart => ({
  kind: "approval",
  prompt,
  options,
  freeText: false,
  ...(action === undefined ? {} : { action }),
});
/** `exact` when `text` is the command as Codex runs it, not argv joined back into one. */
const command = (text: string | null | undefined, exact = false): RequestAction =>
  text ? { kind: "command", command: text, ...(exact && { exact }) } : { kind: "command" };
/**
 * Each path as an approval names one (`shownPath`), a path it cannot show left out; `exact` for
 * one path, uncut, in the bot's `folder` (known when asking).
 */
function fileChange(paths: readonly string[] = [], folder?: string): RequestAction {
  const shown = paths.flatMap((path) => shownPath(path) ?? []);
  if (shown.length === 0) return { kind: "file_change" };
  const [one] = paths;
  const exact =
    paths.length === 1 &&
    one !== undefined &&
    shown[0] === one &&
    folder !== undefined &&
    isPathInside(folder, one);
  return { kind: "file_change", paths: shown, ...(exact && { exact }) };
}
/** The action with the reason for it, when there is one: Codex's own, or `engines`. */
const because = (
  action: RequestAction,
  reason: string | null | undefined,
  engines = false,
): RequestAction => (reason ? { ...action, reason, ...(!engines && { botReason: true }) } : action);

/**
 * The reply that refuses a request, without asking, when it would change one of the bot's own
 * settings files (`own`, its listed places): a file change that names one (a request names its
 * change by item id, whose paths came with the item: `changed`; the older request names its
 * paths), a command whose text names one, read from the folder it runs in, or a grant of more
 * access that would let the bot write one (`grantsOwnSettings`), which would last at least the
 * turn and so let later changes run unasked. The older requests carry the reason; the newer ones
 * only decline. Undefined for any other request.
 */
export function ownSettingsRefusal(
  method: string,
  params: unknown,
  own: OwnSettings,
  folder: string,
  changed: (itemId: string) => readonly string[] | undefined,
): unknown {
  if (method === "item/permissions/requestApproval") {
    const p = params as PermissionsRequestApprovalParams;
    if (!grantsOwnSettings(p.permissions, p.cwd || folder, own)) return undefined;
    return refusing(method, own);
  }
  const refused = reaching(method, params, folder, changed).some((what) => {
    const { found } = own.check(what);
    return found === "named" || ("command" in what && own.working && found === "unchecked");
  });
  return refused ? refusing(method, own) : undefined;
}

/** What a request would write or run, each with the folders it is read from. */
function reaching(
  method: string,
  params: unknown,
  folder: string,
  changed: (itemId: string) => readonly string[] | undefined,
): Reaching[] {
  const written = (paths: readonly string[]) => paths.map((path) => ({ path, cwds: [folder] }));
  const run = (command: string, cwd: string | null | undefined) => [
    { command, cwds: cwd === null || cwd === undefined ? [folder] : [folder, cwd] },
  ];
  switch (method) {
    case "item/fileChange/requestApproval":
      return written(changed((params as FileChangeRequestApprovalParams).itemId) ?? []);
    case "applyPatchApproval":
      return written(
        Object.entries((params as ApplyPatchApprovalParams).fileChanges).flatMap(([path, change]) =>
          change?.type === "update" && change.move_path !== null
            ? [path, change.move_path]
            : [path],
        ),
      );
    case "item/commandExecution/requestApproval": {
      const { command, cwd } = params as CommandExecutionRequestApprovalParams;
      return typeof command === "string" ? run(command, cwd) : [];
    }
    case "execCommandApproval": {
      const { command, cwd } = params as ExecCommandApprovalParams;
      return run(command.join(" "), cwd);
    }
    default:
      return [];
  }
}

/** The places a request for more access names, each to read or to write. */
function granted(p: PermissionsRequestApprovalParams, folder: string): Reaching[] {
  const { fileSystem } = p.permissions;
  const to = writes(p.permissions).flatMap(({ path }) => path ?? []);
  const from = [
    ...(fileSystem?.read ?? []),
    ...(fileSystem?.entries ?? []).flatMap(({ path: at }) =>
      at.type === "path"
        ? at.path
        : at.type === "glob_pattern"
          ? at.pattern
          : Object.values(at.value ?? {}).filter((each) => typeof each === "string"),
    ),
  ];
  const cwds = [p.cwd || folder];
  return [
    ...to.map((path) => ({ path, cwds, grant: true as const })),
    ...from.filter((path) => !to.includes(path)).map((path) => ({ path, cwds })),
  ];
}

/** A longer path to such a place, or a longer card, isn't shown, as nothing of it may be cut. */
const PLACE_MAX_CHARS = 400;
const PLACES_CARD_MAX_CHARS = 4_000;
/** What Codex's hook tells the bot when such a request names more, or anything else. */
const ONLY_PLACES = `A request for access on another computer may only name places to read or to write, at most ${PLACES_MAX}, each by its full path. Ask for them alone.`;
/** On the card for such a request: Codex holds the grant for the turn. */
const FOR_THIS_RUN = "If you allow this, it lasts until the end of this run.";

/**
 * Whether `path` is one place by its full path, with nothing in it left to read in another way:
 * Windows leaves out a dot or a space that a part ends in.
 */
const isFullPath = (path: unknown): path is string => {
  if (typeof path !== "string" || !isAbsolute(path) || path.length > PLACE_MAX_CHARS) return false;
  const plain = (each: string) => each.replaceAll("/", sep).replace(/[\\/]+$/u, "");
  return (
    plain(resolve(path)) === plain(path) &&
    !/[*?"<>|]|[. ](?:[\\/]|$)/u.test(path.replace(/^\\\\\?\\/u, ""))
  );
};

/**
 * What such a request asks for, when that is places to read or to write and nothing else, with a
 * line for each; undefined for any other: what a card can't show whole isn't put to the person.
 */
function onlyPlaces({ network, fileSystem, ...others }: RequestPermissionProfile) {
  const { read, write, entries, globScanMaxDepth: _, ...unknown } = fileSystem ?? ({} as never);
  const isSet = (each: unknown) => each !== null && each !== undefined && each !== false;
  if ([network ?? {}, others, unknown].some((each) => Object.values(each).some(isSet)))
    return undefined;
  const places = [
    ...(read ?? []).map((path) => ({ access: "read", path })),
    ...(write ?? []).map((path) => ({ access: "write", path })),
    ...(entries ?? []).map(({ access, path: at }) => ({
      access,
      path: at.type === "path" ? at.path : undefined,
    })),
  ];
  const lines = new Set<string>();
  for (const { access, path } of places) {
    if ((access !== "read" && access !== "write") || !isFullPath(path)) return undefined;
    lines.add(`${access === "read" ? "Read" : "Write"}: ${plainly(path, ONE_SPACED)}`);
  }
  if (lines.size > PLACES_MAX) return undefined;
  const only = {
    read: read ?? null,
    write: write ?? null,
    ...(entries && {
      entries: entries.map(({ access, path: at }) => ({
        path: { type: "path" as const, path: at.type === "path" ? at.path : "" },
        access,
      })),
    }),
  };
  return { lines: [...lines], permissions: { fileSystem: only } };
}

/** Codex's reply that refuses such a request, with why where it takes that. */
const refusing = (method: string, own: OwnSettings, why?: string): object =>
  method === "item/permissions/requestApproval"
    ? ({ permissions: {}, scope: "turn" } satisfies PermissionsRequestApprovalResponse)
    : method === "applyPatchApproval" || method === "execCommandApproval"
      ? {
          decision: {
            denied: {
              rejection: why ?? (own.working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_REFUSAL),
            },
          },
        }
      : { decision: DECLINE };

/**
 * `ask`, the request `method`, as it is put to the person where it would reach another computer
 * than the bot's folder is on: its card names that one in place of Codex's own reason, a yes is for
 * this one alone, and after it the bot's settings files are looked for there too before Codex has
 * its reply. A request for more access there names each place, whole, and is granted those alone for
 * the turn; one that asks for anything else is `refused`. As it is for any other request. `hook`: our
 * own hook asks, which is told why not. `over`: whether the turn was stopped or ended meanwhile.
 * `blocked` is told of each request for more access refused here, for a row in the chat.
 */
export function askThere(
  ask: CodexAsk,
  method: string,
  params: unknown,
  own: OwnSettings,
  {
    folder,
    changed,
    hook,
    over,
    blocked,
  }: {
    readonly folder: string;
    readonly changed: (itemId: string) => readonly string[] | undefined;
    readonly hook: boolean;
    readonly over: () => boolean;
    readonly blocked: (row: Blocked) => void;
  },
): CodexAsk | { readonly refused: object } {
  const whats =
    method === "item/permissions/requestApproval"
      ? granted(params as PermissionsRequestApprovalParams, folder)
      : reaching(method, params, folder, changed);
  const asked = whats.map((what) => ({ what, ...own.check(what) }));
  const other = new Set(asked.flatMap((each) => each.other));
  if (other.size === 0) return ask;
  const forAccess = method === "item/permissions/requestApproval";
  const no = (because: keyof typeof ACCESS_BLOCKED) => {
    if (forAccess) blocked(ACCESS_BLOCKED[because]);
    const why = {
      unclear: ONLY_PLACES,
      settings: undefined,
      silent: SETTINGS_UNKNOWN,
      failed: SETTINGS_UNKNOWN,
    }[because];
    return {
      ...refusing(method, own, why),
      ...(hook && { why: why ?? (own.working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_RULE) }),
    };
  };
  const access = forAccess
    ? onlyPlaces((params as PermissionsRequestApprovalParams).permissions)
    : null;
  if (access === undefined) return { refused: no("unclear") };
  const words = otherComputerWords(
    [...other],
    asked.flatMap((each) => each.sure),
  );
  const reason = access === null ? words : lines(words, ...access.lines, FOR_THIS_RUN);
  if (access !== null && reason!.length > PLACES_CARD_MAX_CHARS) return { refused: no("unclear") };
  const because = reason === undefined ? {} : { reason };
  const said = describeAsk(method, params, own, undefined, changed, reason);
  const parts = (said ?? ask).parts.map(({ action, ...part }) => {
    const { exact: _, ...does } = action ?? { kind: "command" as const };
    return {
      ...part,
      ...(access !== null && { prompt: reason! }),
      options: part.options.filter(notForSession),
      action: { ...does, ...because },
    };
  });
  const checked = async (answers: readonly (RequestAnswer | null)[]): Promise<unknown> => {
    for (const each of asked) {
      const found = await own.checkThere(each.what, each.other);
      if (over()) return ask.reply(answers.map(() => null));
      if (found === "silent") return no("silent");
      if (found === "named" || (own.working && found === "unchecked")) return no("settings");
    }
    if (access === null) return ask.reply(answers);
    const { permissions } = access;
    return { permissions, scope: "turn" } satisfies PermissionsRequestApprovalResponse;
  };
  const reply = (answers: readonly (RequestAnswer | null)[]): unknown =>
    ["accept", "approved"].includes(chosen(answers[0], DECLINE))
      ? checked(answers).catch(() => no("failed"))
      : ask.reply(answers);
  return { ...ask, parts, reply };
}

/**
 * Where a profile asks to write: each path, pattern and special place with write access. A path
 * that starts with what may be expanded (`~`, `$HOME`, `%USERPROFILE%`) can't be named here.
 */
function writes(profile: RequestPermissionProfile): { path?: string; other?: string }[] {
  const fileSystem = profile.fileSystem;
  if (fileSystem === null) return [];
  const named = (path: string) => (/^[~$%]/u.test(path) ? { other: path } : { path });
  const entries = (fileSystem.entries ?? []).filter((entry) => entry.access === "write");
  return [
    ...(fileSystem.write ?? []).map(named),
    ...entries.map(({ path: at }) =>
      at.type === "path"
        ? named(at.path)
        : { other: at.type === "glob_pattern" ? at.pattern : at.value.kind },
    ),
  ];
}

/**
 * Whether a grant of `profile` would let the bot write one of its own settings files: a path to
 * write is a listed place, the bot's folder or a folder above it; a pattern or a special place,
 * whose reach can't be told from its shape, counts as one.
 */
export function grantsOwnSettings(
  profile: RequestPermissionProfile,
  cwd: string,
  own: OwnSettings,
): boolean {
  return writes(profile).some(({ path }) =>
    path === undefined ? true : own.covers(fromFolder(cwd, path)),
  );
}

/**
 * At most this many places a request for more access names on its card besides the network and its
 * writes; the rest are counted.
 */
export const PERMISSION_PLACES_SHOWN = 8;

/**
 * The places a request for more access asks for, one a line, as an approval names a path: the
 * network and every write first, so no write is left out, then the rest up to the limit.
 */
function permissionLines(profile: RequestPermissionProfile): string[] {
  const fileSystem = profile.fileSystem;
  const entries = (fileSystem?.entries ?? []).map(({ path: at, access }) => {
    const what =
      at.type === "path"
        ? shownPath(at.path)
        : at.type === "glob_pattern"
          ? shownPath(at.pattern)
          : at.value.kind;
    return { access, line: `${access[0]!.toUpperCase()}${access.slice(1)}: ${what ?? "a path"}` };
  });
  const others = [
    ...(fileSystem?.read ?? []).map((path) => `Read: ${shownPath(path) ?? "a path"}`),
    ...entries.filter(({ access }) => access !== "write").map(({ line }) => line),
  ];
  const more = others.length - PERMISSION_PLACES_SHOWN;
  return [
    ...(profile.network?.enabled ? ["Network"] : []),
    ...(fileSystem?.write ?? []).map((path) => `Write: ${shownPath(path) ?? "a path"}`),
    ...entries.filter(({ access }) => access === "write").map(({ line }) => line),
    ...others.slice(0, PERMISSION_PLACES_SHOWN),
    ...(more > 0 ? [`And ${more} more.`] : []),
  ];
}

/** Codex's mark on an elicitation that asks to approve a call of a tool server's tool. */
export const TOOL_CALL_APPROVAL = "mcp_tool_call";

/**
 * The engine's tool and its input, when a request asks to approve a call of one: Codex's approval
 * of a tool call, from the server the engine named `engineServer` at launch. Any other server's
 * tool, whatever it is called, is none.
 */
export function engineToolCall(
  method: string,
  params: unknown,
  engineServer: string | undefined,
): { readonly tool: string; readonly input: Record<string, unknown> } | undefined {
  if (method !== "mcpServer/elicitation/request" || engineServer === undefined) return undefined;
  const p = params as McpServerElicitationRequestParams;
  return p.serverName === engineServer ? toolCall(p) : undefined;
}

/** The tool and its input, when an elicitation is Codex's approval of a tool server's tool call. */
function toolCall(
  p: McpServerElicitationRequestParams,
): { readonly tool: string; readonly input: Record<string, unknown> } | undefined {
  const meta = p._meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const {
    codex_approval_kind: kind,
    tool_name: tool,
    tool_params: input,
  } = meta as Record<string, unknown>;
  if (kind !== TOOL_CALL_APPROVAL || typeof tool !== "string") return undefined;
  const given = typeof input === "object" && input !== null && !Array.isArray(input) ? input : {};
  return { tool, input: given as Record<string, unknown> };
}

/** Codex's reply that approves a call of a tool server's tool, once. */
export const APPROVE_TOOL_CALL = { action: "accept", content: {}, _meta: null };

/**
 * What a request from Codex asks, or null for a method this adapter does not answer. With `own`
 * (asking, the bot's listed places), a root to grant that would let the bot write one is not
 * offered for the session: the change is allowed once. A call of the engine's own tool
 * (`engine`, its server) says what the bot wants to do, from the call's input. `changed`, the files
 * a file change item is changing, by its id, as its item named them. `said`, the engine's own words,
 * stand in place of the reason Codex gives, which is made one line.
 */
export function describeAsk(
  method: string,
  params: unknown,
  own?: OwnSettings,
  engine?: EngineServer,
  changed?: (itemId: string) => readonly string[] | undefined,
  said?: string,
): CodexAsk | null {
  const given = (params as { reason?: unknown } | null)?.reason;
  const reason = said ?? (typeof given === "string" ? oneLine(given) : undefined);
  const grantsOwn = (root: string | null | undefined) =>
    own !== undefined &&
    typeof root === "string" &&
    root !== "" &&
    (!isAbsolute(root) || own.covers(root));
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": {
      const p = params as CommandExecutionRequestApprovalParams & FileChangeRequestApprovalParams;
      const files = method === "item/fileChange/requestApproval";
      const what = files ? "Change files" : p.command;
      const options = grantsOwn(p.grantRoot)
        ? APPROVAL_OPTIONS.filter(notForSession)
        : APPROVAL_OPTIONS;
      const action = because(
        files ? fileChange(changed?.(p.itemId), own?.folder) : command(p.command, true),
        reason,
        said !== undefined,
      );
      return {
        codexTurnId: p.turnId,
        itemId: p.itemId,
        parts: [
          approval(lines(reason, what) || "Run a command", options, {
            ...action,
            ...startsIn(action, own?.folder, p.cwd),
          }),
        ],
        reply: ([answer]) => ({ decision: chosen(answer, DECLINE) }),
      };
    }
    case "item/permissions/requestApproval": {
      const p = params as PermissionsRequestApprovalParams;
      const options = APPROVAL_OPTIONS.slice(0, 3);
      // Each place it would let Codex write, none for network or reading alone; a pattern or a
      // special place leaves them unnamed.
      const written = writes(p.permissions).map(({ path }) => path);
      const paths = written.every((path) => path !== undefined)
        ? { paths: written.map((path) => fromFolder(p.cwd, path)) }
        : {};
      return {
        codexTurnId: p.turnId,
        itemId: p.itemId,
        parts: [
          approval(
            lines(reason, ...permissionLines(p.permissions)) || "Allow more access",
            options,
            { kind: "access", ...paths },
          ),
        ],
        reply: ([answer]): PermissionsRequestApprovalResponse => {
          const decision = chosen(answer, DECLINE);
          if (decision === DECLINE) return { permissions: {}, scope: "turn" };
          const scope = decision === "acceptForSession" ? "session" : "turn";
          return {
            permissions: p.permissions as PermissionsRequestApprovalResponse["permissions"],
            scope,
          };
        },
      };
    }
    case "item/tool/requestUserInput": {
      const p = params as ToolRequestUserInputParams;
      const prompts = questionPrompts(p.questions);
      return {
        codexTurnId: p.turnId,
        itemId: p.itemId,
        parts: p.questions.map((question, index) => ({
          kind: "question",
          prompt: prompts[index]!,
          options: [
            // A label can itself be "decline", the id reserved for skipping the question.
            ...(question.options ?? []).map(({ label, description }, at) =>
              questionChoice(String(at + 1), label, description),
            ),
            { id: DECLINE, label: "Skip" },
          ],
          freeText: question.isOther || !question.options?.length,
          ...(question.isSecret && { secret: true as const }),
        })),
        reply: (answers): ToolRequestUserInputResponse => ({
          answers: Object.fromEntries(
            p.questions.map((question, index) => {
              const answer = answers[index];
              const value =
                !answer || ("optionId" in answer && answer.optionId === DECLINE)
                  ? undefined
                  : "text" in answer
                    ? answer.text
                    : question.options?.[Number(answer.optionId) - 1]?.label;
              return [question.id, { answers: value === undefined ? [] : [value] }];
            }),
          ),
        }),
      };
    }
    case "mcpServer/elicitation/request": {
      const p = params as McpServerElicitationRequestParams;
      // A form with fields cannot be filled in here, so it can only be declined.
      const fields = p.mode === "form" ? Object.keys(p.requestedSchema.properties ?? {}).length : 0;
      const options: RequestOption[] = [
        ...(fields === 0 ? [{ id: "accept", label: "Allow" }] : []),
        { id: DECLINE, label: "Decline" },
        { id: "cancel", label: "Cancel" },
      ];
      const call = engineToolCall(method, params, engine?.name);
      const prompt =
        call === undefined
          ? lines(p.message, p.mode === "url" ? p.url : null)
          : engineCard(engine!, call.tool, call.input);
      // The engine's own tools already say what they do; another server's says which tool.
      const tool = call === undefined ? toolCall(p)?.tool : undefined;
      const part = approval(
        prompt,
        options,
        tool === undefined ? undefined : { kind: "tool", server: p.serverName, tool },
      );
      const details = call === undefined ? undefined : cardDetails(call.tool, call.input);
      return {
        codexTurnId: p.turnId,
        parts: [details === undefined ? part : { ...part, details }],
        reply: ([answer]) => {
          const action = chosen(answer, DECLINE);
          const content = action === "accept" && p.mode !== "url" ? {} : null;
          return { action, content, _meta: null };
        },
      };
    }
    case "execCommandApproval":
    case "applyPatchApproval": {
      const p = params as ExecCommandApprovalParams & ApplyPatchApprovalParams;
      const exec = method === "execCommandApproval";
      const what = exec ? p.command.join(" ") : Object.keys(p.fileChanges).join(", ");
      const options = grantsOwn(p.grantRoot)
        ? LEGACY_OPTIONS.filter(notForSession)
        : LEGACY_OPTIONS;
      const action = because(exec ? command(what) : fileChange(Object.keys(p.fileChanges)), reason);
      return {
        codexTurnId: null,
        parts: [approval(lines(reason, what) || "Allow this", options, action)],
        reply: ([answer]) => {
          const decision = chosen(answer, "denied");
          if (decision !== "denied") return { decision };
          return { decision: { denied: { rejection: "The person declined." } } };
        },
      };
    }
    default:
      return null;
  }
}
