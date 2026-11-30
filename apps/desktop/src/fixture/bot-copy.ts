// The fixture's Duplicate <Bot> (docs/parity.md F-048): what the dialog reads of a bot, and a
// copy answered as the gateway's reads would settle it, closely enough for interface checks. A
// copy that is made joins the fixture's bot list, as it joins the gateway's. Every name, model
// and routine is made up.
//
// Address parameters:
//   copyread=loading|failed   the dialog's read never answers, or fails
//   copykept=1                Pip's model is on an account Pip keeps alone ("Pip's key")
//   copyleft=1                Pip has a GitHub sign-in, a sandbox set-up and command paths of its own
//   copyresult=attention|refused|unconfirmed|unlisted|unknown|failed   how the copy goes:
//            attention: the effort still has the new bot's starting value, SOUL.md was changed
//            by another writer and the tool permissions couldn't be checked; Check again then
//            reads them as written, and Try again writes the effort; refused: the gateway refuses
//            the name as taken; unconfirmed: the create's answer is lost and the list shows the
//            copy; unlisted: lost, and the list doesn't show it; unknown: lost, and the list
//            can't be read; failed: nothing could be sent.

import {
  type BotCopyOutcome,
  type BotCopySource,
  type BridgeCommand,
  type ClawtrateState,
  type CopyPlan,
  type CopyRow,
} from "@clawtrate/core";

export type BotCopyParams = {
  read: string | null;
  kept: boolean;
  result: string | null;
  /** `copyleft=1`: Pip has a GitHub sign-in, a sandbox set-up and command paths of its own. */
  leftOut?: boolean;
};

export function botCopyParams(params: URLSearchParams): BotCopyParams {
  return {
    read: params.get("copyread"),
    kept: params.get("copykept") === "1",
    result: params.get("copyresult"),
    leftOut: params.get("copyleft") === "1",
  };
}

export const NO_BOT_COPY_PARAMS: BotCopyParams = { read: null, kept: false, result: null };

const FIXTURE_GATEWAY = "fixture-gateway";
/** How long the fixture's gateway takes to make a copy, so its busy state can be seen. */
const COPY_MS = 400;
const idOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "bot";

export function botCopyCommands(params: BotCopyParams) {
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
      if (!state.connection.canAdmin)
        return Promise.resolve({
          kind: "not-sent",
          message: "Duplicating a bot needs admin access.",
        });
      const from = source(state, command.botId);
      const id = idOf(command.name);
      return later((): BotCopyOutcome => {
        if (params.result === "failed")
          return { kind: "not-sent", message: "Not connected to the gateway. Nothing was made." };
        if (params.result === "refused" || get().bots.some((bot) => bot.id === id))
          return { kind: "refused", message: `agent "${id}" already exists` };
        if (
          params.result === "unconfirmed" ||
          params.result === "unlisted" ||
          params.result === "unknown"
        ) {
          if (params.result === "unconfirmed") add(get, set, from, id, command.name);
          return {
            kind: "unconfirmed",
            name: command.name,
            listed: params.result === "unknown" ? null : params.result === "unconfirmed",
            botId: params.result === "unconfirmed" ? id : null,
          };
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
    if (command.type === "findBotCopy")
      return later((): BotCopyOutcome => ({
        kind: "unconfirmed",
        name: command.name,
        listed: false,
        botId: null,
      }));
    return null;
  };
}
