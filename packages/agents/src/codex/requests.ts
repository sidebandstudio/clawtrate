// Codex's requests to the person: what each asks, and the reply each answer becomes. Every one can
// be declined. An approval's option ids are Codex's own decisions, passed through unchanged.

import { isAbsolute } from "node:path";
import type { RequestAction, RequestAnswer, RequestEvent, RequestOption } from "../adapter.ts";
import { cardDetails, engineCard, type EngineServer } from "../engine-tools.ts";
import {
  fromFolder,
  OWN_SETTINGS_REFUSAL,
  WORK_SETTINGS_REFUSAL,
  type OwnSettings,
} from "../settings-files.ts";
import { isPathInside } from "../paths.ts";
import { shownPath } from "../text.ts";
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
  /** Codex's reply, from one answer a part; null declines that part. */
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
/** The action with the reason Codex gave for it, when it gave one. */
const because = (action: RequestAction, reason: string | null | undefined): RequestAction =>
  reason?.trim() ? { ...action, reason: reason.trim() } : action;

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
  const declined = { decision: DECLINE };
  const denied = {
    decision: { denied: { rejection: own.working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_REFUSAL } },
  };
  const listed = (paths: readonly string[]) => paths.some((path) => own.path(path, folder));
  const named = (command: string, cwd: string | null | undefined) => {
    const found = own.command(
      command,
      cwd === null || cwd === undefined ? [folder] : [folder, cwd],
    );
    return found === "named" || (own.working && found === "unchecked");
  };
  switch (method) {
    case "item/fileChange/requestApproval": {
      const { itemId } = params as FileChangeRequestApprovalParams;
      return listed(changed(itemId) ?? []) ? declined : undefined;
    }
    case "applyPatchApproval": {
      const paths = Object.entries((params as ApplyPatchApprovalParams).fileChanges).flatMap(
        ([path, change]) =>
          change?.type === "update" && change.move_path !== null
            ? [path, change.move_path]
            : [path],
      );
      return listed(paths) ? denied : undefined;
    }
    case "item/commandExecution/requestApproval": {
      const { command, cwd } = params as CommandExecutionRequestApprovalParams;
      return typeof command === "string" && named(command, cwd) ? declined : undefined;
    }
    case "execCommandApproval": {
      const { command, cwd } = params as ExecCommandApprovalParams;
      return named(command.join(" "), cwd) ? denied : undefined;
    }
    case "item/permissions/requestApproval": {
      const p = params as PermissionsRequestApprovalParams;
      if (!grantsOwnSettings(p.permissions, p.cwd || folder, own)) return undefined;
      return { permissions: {}, scope: "turn" } satisfies PermissionsRequestApprovalResponse;
    }
    default:
      return undefined;
  }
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
 * a file change item is changing, by its id, as its item named them.
 */
export function describeAsk(
  method: string,
  params: unknown,
  own?: OwnSettings,
  engine?: EngineServer,
  changed?: (itemId: string) => readonly string[] | undefined,
): CodexAsk | null {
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
        p.reason,
      );
      return {
        codexTurnId: p.turnId,
        itemId: p.itemId,
        parts: [approval(lines(p.reason, what) || "Run a command", options, action)],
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
            lines(p.reason, ...permissionLines(p.permissions)) || "Allow more access",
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
      return {
        codexTurnId: p.turnId,
        itemId: p.itemId,
        parts: p.questions.map((question) => ({
          kind: "question",
          prompt: question.question,
          options: [
            ...(question.options ?? []).map(({ label }) => ({ id: label, label })),
            // A real choice with this id keeps it. Closing the card can still skip the part.
            ...(question.options?.some(({ label }) => label === DECLINE)
              ? []
              : [{ id: DECLINE, label: "Skip", skip: true as const }]),
          ],
          freeText: question.isOther || !question.options?.length,
          ...(question.isSecret && { secret: true as const }),
        })),
        reply: (answers): ToolRequestUserInputResponse => ({
          answers: Object.fromEntries(
            p.questions.map((question, index) => {
              const answer = answers[index];
              const labels = (question.options ?? []).map(({ label }) => label);
              const given = !answer
                ? []
                : "text" in answer
                  ? [answer.text]
                  : answer.optionId !== DECLINE || labels.includes(DECLINE)
                    ? [answer.optionId]
                    : [];
              return [question.id, { answers: given }];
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
        tool === undefined ? undefined : { kind: "tool", tool },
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
      const action = because(
        exec ? command(what) : fileChange(Object.keys(p.fileChanges)),
        p.reason,
      );
      return {
        codexTurnId: null,
        parts: [approval(lines(p.reason, what) || "Allow this", options, action)],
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
