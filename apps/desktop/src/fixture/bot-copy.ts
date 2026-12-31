// The fixture's Duplicate <Bot> (docs/parity.md F-048): what the dialog reads of a bot, and a
// copy answered as the gateway's reads would settle it, closely enough for interface checks. A
// copy that is made joins the fixture's bot list, as it joins the gateway's. Every name, model
// and routine is made up.
//
// Address parameters:
//   copyread=loading|failed   the dialog's read never answers, or fails
//   copykept=1                Pip's model is on an account Pip keeps alone ("Pip's key")
//   copyleft=1                Pip has a GitHub sign-in, a sandbox set-up and command paths of its own
//   copyresult=attention|refused|account-changed|unconfirmed|offline|failed   how the copy goes:
//            attention: the effort still has the new bot's starting value, SOUL.md was changed
//            by another writer and the tool permissions couldn't be checked; Check again then
//            reads them as written, and Try again writes the effort; refused: the gateway refuses
//            the name as taken; unconfirmed: the create's answer is lost; offline: it never left;
//            failed: nothing could be sent.
//   importresult=attention|refused|unconfirmed|offline   the same for Add Bot
//   became=none|made|making|refused|removed|unread|older   what each look at a create whose answer
//            was lost finds, in order and the last from then on: `making,made`. Made, the bot joins
//            the list.

import {
  ACCOUNT_CHANGED,
  type BotExportRead,
  type SaveResult,
  type BotCopyOutcome,
  type BotCopySource,
  type BotMade,
  type BridgeCommand,
  type ClawtrateState,
  type CopyPlan,
  type CopyRow,
} from "@clawtrate/core";
import { SAVED_PLACE } from "./bot-files.ts";

export type BotCopyParams = {
  read: string | null;
  kept: boolean;
  result: string | null;
  /** How Export file… ends: `cancelled`, `unchanged`, `absent`, `saved-anyway`, `unknown`, `web`. */
  save?: string | null;
  /** `failed`: Export's read fails. */
  exportRead?: string | null;
  /** How Add Bot ends, as `copyresult` does for a copy. */
  importResult?: string | null;
  /** What each look at a create whose answer was lost finds. */
  became?: readonly string[];
  /** `copyleft=1`: Pip has a GitHub sign-in, a sandbox set-up and command paths of its own. */
  leftOut?: boolean;
};

export function botCopyParams(params: URLSearchParams): BotCopyParams {
  return {
    read: params.get("copyread"),
    kept: params.get("copykept") === "1",
    result: params.get("copyresult"),
    save: params.get("exportsave"),
    exportRead: params.get("exportread"),
    importResult: params.get("importresult"),
    became: params.get("became")?.split(",") ?? [],
    leftOut: params.get("copyleft") === "1",
  };
}

export const NO_BOT_COPY_PARAMS: BotCopyParams = { read: null, kept: false, result: null };

/** The fixture's save dialog for Export file…, ending as `exportsave` says. */
export function exportSave(
  params: BotCopyParams,
  saved: Array<{ name: string; data: string }>,
  later: (run: () => void) => void,
): ((file: { name: string; data: ArrayBuffer }) => Promise<SaveResult>) | null {
  if (params.save === "web") return null;
  return (file) =>
    new Promise((resolve) =>
      later(() => {
        if (params.save === "cancelled") return resolve({ status: "cancelled" });
        const target = params.save as "unchanged" | "absent" | "saved-anyway" | "unknown" | null;
        if (target && ["unchanged", "absent", "saved-anyway", "unknown"].includes(target))
          return resolve({ status: "failed", message: "The disk is full", target });
        let binary = "";
        for (const byte of new Uint8Array(file.data)) binary += String.fromCharCode(byte);
        saved.push({ name: file.name, data: btoa(binary) });
        resolve({ status: "saved", name: file.name, place: SAVED_PLACE });
      }),
    );
}

const FIXTURE_GATEWAY = "fixture-gateway";
/** A 1 by 1 PNG, made up: the picture Export shows and writes. */
const FIXTURE_PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
/** How long the fixture's gateway takes to make a copy, so its busy state can be seen. */
const COPY_MS = 400;
const idOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "bot";

const OFFLINE: BotCopyOutcome = {
  kind: "not-sent",
  message: "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
  why: "offline",
};

export function botCopyCommands(params: BotCopyParams) {
  /** Makes the bot whose create's answer was lost, once a look finds it. */
  let lost: (() => string) | null = null;
  let looks = 0;
  const stampOf = (state: ClawtrateState) => ({
    gatewayId: state.connection.gatewayId ?? FIXTURE_GATEWAY,
    target: state.connection.target,
    connectedAt: state.connection.connectedAt,
  });
  const source = (state: ClawtrateState, botId: string): BotCopySource => {
    const bot = state.bots.find((each) => each.id === botId);
    const binding = state.accounts.bindings.find((each) => each.botId === botId);
    return {
      stamp: stampOf(state),
      botId,
      name: bot?.name ?? botId,
      listed: bot !== undefined,
      picture: bot?.avatarUrl != null,
      label: bot?.theme ?? null,
      model:
        params.kept && botId === "pip"
          ? "anthropic/claude-sonnet-4.6@anthropic:pip"
          : (binding?.primary ?? bot?.model ?? null),
      effort: binding?.effort ?? "medium",
      defaultModel: "openai/gpt-5.5",
      defaultEffort: "medium",
      tools: true,
      skills: botId === "pip",
      toolsTooLarge: false,
      limitsLeftOut:
        params.leftOut && botId === "pip" ? ["github", "sandbox-setup", "own-setup"] : [],
      files: {
        "AGENTS.md": { state: "present", lines: 12 },
        "SOUL.md": { state: "present", lines: 3 },
      },
      job: "Plans the week with the household and keeps the lists short.",
      routines: botId === "pip" ? ["Weekly plan", "Sunday reminder"] : [],
      routinesOmitted: 0,
      route: botId === "marlow",
    };
  };
  const row = (key: CopyRow["key"], requested: string, more: Partial<CopyRow> = {}): CopyRow => ({
    key,
    status: "written",
    requested,
    start: "its starting value",
    observed: null,
    want: `want-${key}`,
    from: `from-${key}`,
    ...more,
  });
  /** The rows a copy of these items has, written unless the scenario says otherwise. */
  const rows = (from: BotCopySource, name: string, copy: string[], account?: string | null) => {
    const list: CopyRow[] = [row("made", name), row("identity", "its name")];
    if (copy.includes("picture")) {
      if (from.picture) list.push(row("picture", `${from.name}'s picture`));
      if (from.label) list.push(row("label", from.label, { start: "no label" }));
    }
    if (copy.includes("model") && from.model) {
      const [ref] = from.model.split("@");
      const model = account === undefined ? from.model : account ? `${ref}@${account}` : ref!;
      list.push(
        row("model", model),
        row("fallbacks", "none", { start: "the gateway's fallback list" }),
      );
      if (from.effort)
        list.push(
          row("effort", from.effort, {
            start: "the gateway's default, medium",
            ...(params.result === "attention" ? { status: "starting" as const } : {}),
          }),
        );
    }
    if (copy.includes("tools")) {
      if (from.tools)
        list.push(
          row("tools", '{"exec":{"mode":"ask"}}', {
            start: "the gateway's defaults",
            ...(params.result === "attention" ? { status: "unchecked" as const } : {}),
          }),
        );
      if (from.skills)
        list.push(row("skills", "weather, calendar", { start: "the gateway's skills" }));
    }
    if (copy.includes("instructions"))
      list.push(
        row("AGENTS.md", `${from.name}'s AGENTS.md`, { start: "its starting file" }),
        row("SOUL.md", `${from.name}'s SOUL.md`, {
          start: "its starting file",
          ...(params.result === "attention"
            ? { status: "changed" as const, observed: "another text" }
            : {}),
        }),
      );
    return list;
  };
  const add = (
    get: () => ClawtrateState,
    set: (state: ClawtrateState) => void,
    from: BotCopySource,
    id: string,
    name: string,
  ) => {
    const state = get();
    const was = state.bots.find((bot) => bot.id === from.botId);
    if (!was || state.bots.some((bot) => bot.id === id)) return;
    set({ ...state, bots: [...state.bots, { ...was, id, name, isDefault: false }] });
  };

  return (
    command: BridgeCommand,
    get: () => ClawtrateState,
    set: (state: ClawtrateState) => void,
    deferred: (run: () => void, ms: number) => void,
  ): Promise<unknown> | null => {
    const later = <T>(value: () => T, ms = COPY_MS) =>
      new Promise<T>((resolve) => deferred(() => resolve(value()), ms));
    if (command.type === "readBotCopy") {
      if (params.read === "loading") return new Promise(() => {});
      if (params.read === "failed")
        return Promise.reject(new Error("The gateway didn't answer in time."));
      return Promise.resolve(source(get(), command.botId));
    }
    if (command.type === "duplicateBot") {
      const state = get();
      if (!state.connection.canManage)
        return Promise.resolve({
          kind: "not-sent",
          message: "Duplicating a bot needs admin access.",
        });
      const from = source(state, command.botId);
      const id = idOf(command.name);
      return later((): BotCopyOutcome => {
        if (params.result === "failed")
          return { kind: "not-sent", message: "Not connected to the gateway. Nothing was made." };
        if (params.result === "account-changed")
          return { kind: "account-changed", message: ACCOUNT_CHANGED };
        if (params.result === "refused" || get().bots.some((bot) => bot.id === id))
          return { kind: "refused", message: `agent "${id}" already exists` };
        if (params.result === "offline") return OFFLINE;
        if (params.result === "unconfirmed") {
          lost = () => (add(get, set, from, id, command.name), id);
          return { kind: "unconfirmed", name: command.name, listed: null, botId: null };
        }
        add(get, set, from, id, command.name);
        const plan: CopyPlan = {
          stamp: command.stamp,
          sourceId: command.botId,
          botId: id,
          name: command.name,
          rows: rows(from, command.name, command.copy, command.account),
        };
        return { kind: "made", plan };
      });
    }
    if (command.type === "checkBotCopy" || command.type === "retryBotCopy") {
      const settle = command.type === "checkBotCopy" ? "unchecked" : "starting";
      return later((): CopyPlan => ({
        ...command.plan,
        rows: command.plan.rows.map((each) =>
          each.status === settle || (command.type === "retryBotCopy" && each.status === "unchecked")
            ? { ...each, status: "written" }
            : each,
        ),
      }));
    }
    if (command.type === "readBotExport") {
      if (params.exportRead === "failed")
        return Promise.reject(new Error("The gateway didn't answer in time."));
      const from = source(get(), command.botId);
      const [model, account] = (from.model ?? "").split("@");
      const read: BotExportRead = {
        stamp: from.stamp,
        botId: from.botId,
        name: from.name,
        label: from.label,
        picture: { kind: "inline", url: FIXTURE_PICTURE },
        model: model || null,
        account: account ?? null,
        effort: from.effort,
        files: {
          "AGENTS.md": {
            state: "present",
            text: `# ${from.name}\n\nPlan the week with the household. Keep lists short.\n`,
            lines: 3,
          },
          "SOUL.md": { state: "present", text: "Patient and practical.\n", lines: 1 },
        },
        job: from.job,
      };
      return Promise.resolve(read);
    }
    if (command.type === "checkBotImport")
      return Promise.resolve({
        model:
          command.model === null
            ? "none"
            : command.model.startsWith("openai/")
              ? "listed"
              : "unlisted",
        effort:
          command.effort === null
            ? "none"
            : command.model?.startsWith("openai/")
              ? "offered"
              : "refused",
        defaultModel: "openai/gpt-5.5",
        // The engine names the agent an imported bot would run on.
        ...(get().connection.engine === true && {
          runsOn: {
            agent: "codex",
            ...(command.model?.startsWith("openai/")
              ? { model: command.model.slice("openai/".length), effort: command.effort }
              : { model: null, effort: null }),
          },
        }),
      });
    if (command.type === "importBot") {
      const state = get();
      if (!state.connection.canManage)
        return Promise.resolve({ kind: "not-sent", message: "Adding a bot needs admin access." });
      const from = source(state, "pip");
      const id = idOf(command.name);
      return later((): BotCopyOutcome => {
        if (params.importResult === "refused" || get().bots.some((bot) => bot.id === id))
          return { kind: "refused", message: `agent "${id}" already exists` };
        if (params.importResult === "offline") return OFFLINE;
        if (params.importResult === "unconfirmed") {
          lost = () => (add(get, set, from, id, command.name), id);
          return { kind: "unconfirmed", name: command.name, listed: null, botId: null };
        }
        add(get, set, from, id, command.name);
        const list: CopyRow[] = [
          row("made", command.name),
          row("identity", "its name"),
          row("picture", "the file's picture"),
          row("label", "planning", { start: "no label" }),
          row("model", "openai/gpt-5.5-mini"),
          row("fallbacks", "none"),
          row("effort", "low", {
            start: "the gateway's default, medium",
            ...(params.importResult === "attention" ? { status: "starting" as const } : {}),
          }),
          row("AGENTS.md", "the file's AGENTS.md", { start: "its starting file" }),
        ];
        return {
          kind: "made",
          plan: {
            stamp: command.stamp,
            sourceId: "file",
            botId: id,
            name: command.name,
            origin: "file",
            rows: list,
          },
        };
      });
    }
    if (command.type === "readBotMade")
      return later((): BotMade => {
        const became = params.became ?? [];
        const kind = became[Math.min(looks, became.length - 1)] ?? "none";
        looks += 1;
        if (kind === "refused") return { kind, message: "Another bot is already called Wren." };
        if (kind !== "made") return { kind: kind as "none" };
        return { kind, botId: lost?.() ?? "pip" };
      });
    if (command.type === "giveBotFiles") return later(() => ({ notAdded: [] }));
    return null;
  };
}
