// A task's own model and effort, in the Work pane's Details (F-045): the two selects of a bot's
// settings (bots.md section 9) for the open task alone. A change waits for the running turn to
// settle, then goes to the gateway with `sessions.patch` (core's `setTaskModel`, which holds it),
// and the conversation gets a grey line from the gateway's answer. Below the interactive tier the
// values are facts and nothing is offered. A bot's own model and effort stay in its settings.

import {
  DEFAULT_MODEL,
  FAST_MODE_COST,
  isFast,
  parseModelRef,
  taskFastLine,
  taskFastAnnouncement,
  offersFastMode,
  modelsThere,
  withModelsOf,
  type Bot,
  type CatalogModel,
  type ConnectionState,
  type ReadStamp,
  type Task,
  type TaskModelPatch,
  type TaskModelTarget,
  type TaskModels,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { screenStamp, shownStamp } from "./stamp.ts";
import { refusalWords } from "./live.ts";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { isNotAvailable, notAvailable } from "./NotAvailable.tsx";
import { ModelsUnknown } from "./bots/ModelPair.tsx";
import { Select } from "./bots/parts.tsx";
import { FastSwitch } from "./bots/FastModeSwitch.tsx";
import {
  EFFORT_LABEL,
  effortFor,
  levelWord,
  modelNote,
  modelsOf,
  noFastLine,
} from "./bots/words.ts";
import {
  afterLast,
  liveRead,
  modelChangeFailed,
  modelChangeWords,
  nextMade,
  rememberModelChange,
  rowAfter,
  unconfirmed,
  unsure,
  type PaneRead,
} from "./task-model.ts";
import { TASK_TURN_UNREAD } from "@clawtrate/core";
import { settleTaskModelRequest, useTaskModelRequest } from "./task-model-request.ts";
import { engineMachine } from "./format.ts";

export { liveRead, rowAfter, shows, UNCONFIRMED } from "./task-model.ts";
export type { PaneRead } from "./task-model.ts";

/** A chat's own model against its bot's (#6567), and the one press that gives it to the bot. */
export const CHAT_MODEL_WORDS = {
  only: "Only for this chat.",
  everything: (bot: string) => `Use for everything ${bot} does`,
  used: (bot: string) => `${bot}'s model changed`,
  failed: (bot: string, why: string) => `Couldn't change ${bot}'s model: ${why}`,
} as const;

/** The task's model as its session row reports it: its own, else the one it inherits. */
export function taskModelRef(task: Pick<Task, "modelOverride" | "inheritedModel">) {
  return parseModelRef(task.modelOverride ?? task.inheritedModel ?? null);
}

/**
 * The model part of a change. On the engine the model the task inherits is its bot's choice
 * again. The menu adds an effort only when its list rules out the one in use.
 */
export function chosenModel(
  engine: boolean,
  provider: string,
  value: string,
  inherited: string | undefined,
): TaskModelPatch {
  const model = `${provider}/${value}`;
  return { model: engine && model === inherited ? null : model };
}

/** Whether a turn of the task is under way, waiting on the person included, so a change waits. */
export const running = (transcript: Pick<Transcript, "runs"> | undefined) =>
  transcript?.runs.some(
    (run) => run.state === "running" || run.state === "waiting" || run.state === "stopping",
  ) ?? false;

type Status =
  | { kind: "idle" }
  /** `unread`: the gateway couldn't say whether a turn runs; asked again at the next list read. */
  | { kind: "saving"; held: boolean; unread?: boolean; patch: TaskModelPatch; order: number }
  | { kind: "failed"; text: string };

/** The pane's read for a task: none for a row with no session id, which the write's guard needs. */
export function paneRead(
  target: TaskModelTarget,
  read: ReadStamp | null,
  connection: Pick<ConnectionState, "status" | "gatewayId" | "target" | "connectedAt">,
): PaneRead | null {
  return target.sessionId === null ? null : liveRead(read, connection);
}

/**
 * What a pending choice and its status belong to: the task, its session and the connection, a
 * reconnect to the same gateway being a new one.
 */
export function scopeOf(target: TaskModelTarget, read: PaneRead | null): string {
  return JSON.stringify([
    read?.gatewayId ?? null,
    read?.target ?? null,
    read?.connectedAt ?? null,
    target.key,
    target.sessionId,
  ]);
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The words of a change that failed: the gateway's reason, or that its answer didn't come. */
export function failedWords(error: unknown, on?: string): string {
  if (unsure(error)) return unconfirmed(on);
  return `Couldn't change the model: ${messageOf(error)}`;
}

/**
 * The Details group's form: selects where the connection writes; else the task's model and effort
 * as facts. `unavailable` is facts too, with the grey line, while the engine doesn't list a task's
 * models: the selects that read fills are left out.
 */
export function modelForm(
  interactive: boolean,
  models: { status: string; failure?: unknown },
): "selects" | "facts" | "unavailable" {
  if (!interactive) return "facts";
  return models.status === "error" && isNotAvailable(models.failure) ? "unavailable" : "selects";
}

export function TaskModel({
  bot,
  task,
  transcript,
  connection,
  interactive,
  visible,
  announce,
}: {
  bot: Bot;
  task: Task;
  transcript: Transcript | undefined;
  connection: ConnectionState;
  /** The connection may send to this task (`canOperate`, not a read-only viewer). */
  interactive: boolean;
  /** The Details tab is the one in view: the models are read only then. */
  visible: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const { discovery, accounts, workMachines } = useClawtrateState();
  const runsOn = accounts.bindings.find((each) => each.botId === bot.id);
  // The bot's program's models on the machine it works on, once known; else its own subscription's.
  const ref = taskModelRef(task);
  const there = modelsThere(workMachines, bot.worksOn, ref?.provider);
  const catalog = withModelsOf(accounts, runsOn?.account, there);
  const machine = workMachines?.find((each) => each.id === bot.worksOn);
  // On the engine a model goes by the name its agent gives it; on a gateway, by its id.
  const engine = connection.engine === true;
  const nameOf = (model: string) => {
    if (!engine) return model;
    const id = parseModelRef(model)?.model ?? model;
    return modelsOf(catalog, ref?.provider ?? "").find((m) => m.id === id)?.name ?? id;
  };
  // The models read for this task on this connection, by the key they were read under: an answer
  // under another key is not this one's, and reads as loading.
  const [held, setHeld] = useState<{
    key: string;
    answer: TaskModels | { status: "error"; failure: unknown };
  } | null>(null);
  const target: TaskModelTarget = {
    key: task.key,
    botId: task.botId,
    sessionId: task.sessionId ?? null,
  };
  // The row on screen, where it was read: the stamp every read and change from here carries. A
  // row with no session id can't be written with its session's guard, so it is not offered.
  const read = paneRead(target, discovery.tasksRead, connection);
  const scope = scopeOf(target, read);
  // A pending choice and its status belong to their scope: drawn only there, and an answer that
  // comes back after it changed settles only its own.
  const [kept, setKept] = useState<ReadonlyMap<string, Status>>(new Map());
  const status: Status = kept.get(scope) ?? { kind: "idle" };
  // What a person sees here now: null once the pane is closed.
  const shownNow = useRef<{ scope: string; visible: boolean } | null>(null);
  useEffect(() => {
    shownNow.current = { scope, visible };
    return () => {
      shownNow.current = null;
    };
  }, [scope, visible]);
  // The catalog is the bot's agent's, subscription's and machine's as well: a move of the bot, or
  // other models there, reads it again.
  // A refresh can change the same plan’s models or their effort levels on another device.
  // Key the read by this program’s list so an unchanged refresh keeps the open choices.
  const provider = runsOn?.provider ?? ref?.provider;
  const readKey = useMemo(
    () =>
      JSON.stringify([
        scope,
        task.inheritedModel,
        provider,
        runsOn?.account,
        bot.worksOn,
        engine && provider ? modelsOf(catalog, provider) : null,
      ]),
    [scope, task.inheritedModel, provider, runsOn?.account, bot.worksOn, engine, catalog],
  );
  const models = held?.key === readKey ? held.answer : { status: "loading" as const };
  // Only the newest read's answer is taken, and none after the task, connection or bot's
  // subscription changed.
  const reads = useRef(0);
  useEffect(() => {
    if (!visible || !interactive || read === null) return;
    const n = ++reads.current;
    const key = readKey;
    const stamp = { gatewayId: read.gatewayId, target: read.target };
    bridge.invoke({ type: "listTaskModels", task: target, stamp }).then(
      (answer) => n === reads.current && setHeld({ key, answer }),
      (failure: unknown) =>
        n === reads.current && setHeld({ key, answer: { status: "error", failure } }),
    );
    return () => {
      reads.current += 1;
    };
    // The target is read from the task; the key names everything it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, visible, interactive, read === null, bridge]);

  // The bot's own model changed to this chat's: its press under way, or why it failed.
  const [given, setGiven] = useState<{ scope: string; error: string | null } | null>(null);
  const busy = status.kind === "saving";
  const save = async (patch: TaskModelPatch, order = nextMade()) => {
    if (read === null) return;
    // Why the bot couldn't have the model before goes once another is picked.
    if (patch.model !== undefined) setGiven((now) => (now?.error ? null : now));
    const stamp = { gatewayId: read.gatewayId, target: read.target };
    const mine = scope;
    const settle = (next: Status) => setKept((now) => new Map(now).set(mine, next));
    // A change that didn't go through is said here, or in its chat once this isn't in view.
    const fail = (error: unknown) => {
      if (shownNow.current?.scope === mine && shownNow.current.visible) {
        settle({ kind: "failed", text: failedWords(error, engineMachine(connection)) });
        return;
      }
      settle({ kind: "idle" });
      rememberModelChange({
        ...{ made: order, target, stamp, at: afterLast(bridge.getState(), target) },
        text: modelChangeFailed(patch, error, messageOf(error)),
      });
    };
    const held = running(transcript);
    // The turns there are now: one that starts before the change is written ran on the old model.
    const before = new Set((transcript?.runs ?? []).map((run) => run.id));
    // On the engine nothing waits: the change lands at once and the running turn keeps its model.
    const waits = held && !engine;
    settle({ kind: "saving", held: waits, patch, order });
    if (waits) announce(`Held until ${bot.name}'s turn ends`);
    try {
      const receipt = await bridge.invoke({
        type: "setTaskModel",
        task: target,
        stamp,
        patch,
        connectedAt: read.connectedAt,
      });
      // The row as core read it back after the change, on the same connection, task and session.
      const now = await rowAfter(bridge, target, patch, read);
      // The engine's answer is its yes: a reconnect or a newer change may keep the row from showing it.
      if (!now && !engine) return fail(new Error(unconfirmed()));
      const { thinkingLevel = receipt.previousEffort, fastMode = null } = patch;
      const effort = now ? (now.effort ?? null) : thinkingLevel;
      const fast = now ? (now.fast?.mode ?? null) : fastMode;
      const after = bridge.getState().transcripts[target.key]?.runs ?? [];
      const overtaken = held && after.some((run) => !before.has(run.id));
      rememberModelChange({
        made: order,
        target,
        stamp,
        at: receipt.at,
        text: modelChangeWords(
          // On the engine a model goes by its name (rule 18).
          engine && patch.model ? { ...patch, model: nameOf(patch.model) } : patch,
          bot.name,
          receipt.previousEffort,
          effort,
          overtaken,
          fast,
        ),
      });
      settle({ kind: "idle" });
      // Never said over another task, or after a reconnect.
      if (shownNow.current && shownNow.current.scope !== mine) return;
      announce(
        patch.model !== undefined
          ? "Model changed for this task"
          : patch.fastMode !== undefined
            ? taskFastAnnouncement(fast)
            : `${EFFORT_LABEL} changed for this task`,
      );
    } catch (error) {
      // The gateway couldn't say whether a turn runs: the change waits for the next list read.
      if (error instanceof Error && error.message === TASK_TURN_UNREAD)
        settle({ kind: "saving", held: true, unread: true, patch, order });
      else fail(error);
    }
  };

  // A change the gateway couldn't say a turn for is asked again when the task list is read
  // again (a reconnect, a refresh): once per read, never on a timer.
  const listRead = discovery.tasksRead;
  const lastList = useRef(listRead);
  useEffect(() => {
    if (lastList.current === listRead) return;
    lastList.current = listRead;
    if (status.kind === "saving" && status.unread) void save(status.patch, status.order);
    // Only a new read of the list asks again; the status and the save are this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listRead]);

  // "Change model" on a run of this chat (#5230): its menu, pressed open as a person would press it
  // once the models are read. Where it can't open, focus goes to Details. Disconnected, that is at
  // once: a menu never opens by itself when the connection is back.
  const asked = useTaskModelRequest();
  const reading = interactive && read !== null && !busy && models.status === "loading";
  useEffect(() => {
    if (!visible || reading || asked?.key !== task.key) return;
    settleTaskModelRequest(asked);
    requestAnimationFrame(() => {
      const details = document.getElementById("work-tabpanel-details");
      const menu = details?.querySelector<HTMLElement>(
        '[data-testid="task-model-select"]:not(:disabled)',
      );
      menu?.scrollIntoView?.({ block: "nearest" });
      (menu ?? details)?.focus();
      menu?.click();
    });
  }, [asked, visible, reading, task.key]);

  if (!ref) return null;
  // The task's fast mode, as its row says, and where from: the bot's own default or the
  // gateway's is told apart only from a config this device read (its bots' settings).
  const binding = accounts.bindings.find((each) => each.botId === task.botId);
  // What it costs, under every fast switch, after where the task's setting comes from.
  const from = taskFastLine(task.fast, bot.name, binding);
  const fastLine = from ? `${from}. ${FAST_MODE_COST}` : FAST_MODE_COST;
  // A switch left on for a model that can't run fast goes with its press: the model takes focus.
  const focusModel = () => {
    if (document.activeElement === null || document.activeElement === document.body)
      document.querySelector<HTMLElement>('[data-testid="task-model-select"]')?.focus();
  };
  const fastSwitch = (modelRow: CatalogModel | undefined, offered: boolean) => {
    // No switch where the gateway reports no fast mode, or confirms it does nothing for the model;
    // on the engine, only where its agent's list says the model can run fast.
    const offers = engine
      ? modelsOf(catalog, ref.provider).find((m) => m.id === ref.model)?.supportsFast === true
      : offersFastMode(modelRow);
    // Left on for a model that can't run fast: it says so, and goes once it is off. Another
    // computer's models may not be known, and a bot that needs a model chosen runs on none yet.
    const lost =
      engine &&
      isFast(task.fast?.mode) &&
      (bot.worksOn === undefined || there !== undefined) &&
      !(binding?.modelChoice === "needed" && task.modelOverride === undefined)
        ? noFastLine(catalog, ref.provider, ref.model)
        : null;
    if (!task.fast || (!offers && lost === null)) return null;
    const fast = task.fast;
    const going = status.kind === "saving" ? status.patch.fastMode : undefined;
    // While a press goes, what was chosen.
    const on = typeof going === "boolean" ? going : isFast(fast.mode);
    return (
      <FastSwitch
        id="task-fast"
        testId="task-fast-mode"
        on={on}
        line={lost ?? fastLine}
        disabled={!offered || busy || read === null}
        onSwitch={(next) =>
          void save({ fastMode: next }).then(() => {
            if (lost !== null) requestAnimationFrame(focusModel);
          })
        }
      />
    );
  };
  const effortWord = task.effort ? levelWord(task.effort) : `${bot.name}'s own`;
  const own = task.modelOverride === undefined && task.effort === undefined;
  const info = (
    <InfoCard id="task-model-info">
      For this task only, from its next turn. {bot.name}'s own model and effort are in its settings.
    </InfoCard>
  );
  const head = (
    <h3 className="b-tabgroup work-group">
      Model
      <InfoTip id="task-model-info" about="this task's model" />
    </h3>
  );

  const form = modelForm(interactive, models);
  if (form !== "selects")
    return (
      <>
        {head}
        {info}
        <dl className="facts" data-testid="task-model">
          <div>
            <dt>Model</dt>
            {/* Its short name, as the menu shows it where it can be changed (rule 18). */}
            <dd>{nameOf(ref.model)}</dd>
          </div>
          <div>
            <dt>{EFFORT_LABEL}</dt>
            <dd>{effortWord}</dd>
          </div>
        </dl>
        {form === "unavailable"
          ? notAvailable("Choosing a model", models.status === "error" ? models.failure : null)
          : // No model list is read here: the gateway's picker says whether the model takes it.
            fastSwitch(
              modelsOf(catalog, ref.provider).find((m) => m.id === ref.model),
              false,
            )}
      </>
    );

  // The bot's model, where the chat has none of its own and the bot's doesn't count where it runs
  // now (`modelChoice`): not shown as chosen, so it can be chosen. Nor is it what an agent picks
  // itself, for one that runs only on a model chosen.
  const needed = binding?.modelChoice === "needed";
  const unchosen = task.modelOverride === undefined && needed;
  const list: CatalogModel[] =
    models.status === "ready"
      ? models.models.filter(
          (m) =>
            m.provider === ref.provider &&
            (binding?.modelChoice === undefined || m.id !== DEFAULT_MODEL),
        )
      : [];
  const row = unchosen ? undefined : list.find((m) => m.id === ref.model);
  // Why the bot can't have some of them: only bots on some models can use a Google account.
  const why = bot.google?.choice;
  const inherited = parseModelRef(task.inheritedModel ?? null)?.model;
  const ownHeld = list.some((m) => m.id === inherited && m.noGoogle) ? why : undefined;
  // Keep the chat’s effort (or the bot’s) unless this model lists levels and rules it out.
  // Show the replacement before the choice, alongside any cost note, and save both together.
  const effort = task.effort ?? binding?.effort;
  const effortChange = (m: CatalogModel) =>
    engine && effort && (unchosen || m.id !== ref.model) && !m.levels.includes(effort)
      ? effortFor(m)
      : null;
  const modelChoices = [
    // The chosen model always has a checked row, listed or not.
    ...(row || unchosen ? [] : [{ value: ref.model, label: nameOf(ref.model) }]),
    ...list.map((m) => {
      const enabled = m.available && !(why && m.noGoogle);
      const change = enabled ? effortChange(m) : null;
      const note = [modelNote(m, why), change && `${EFFORT_LABEL} changes to ${levelWord(change)}`]
        .filter(Boolean)
        .join(" · ");
      return {
        value: m.id,
        label: (engine && m.name) || m.id,
        ...(enabled ? {} : { disabled: true }),
        ...(note ? { note } : {}),
      };
    }),
  ];
  // A model of the chat's own that isn't its bot's: said, with the way to make it the bot's. The
  // bot changes only by that press, and keeps an effort the model can run at.
  const onlyHere =
    engine &&
    !busy &&
    binding !== undefined &&
    task.modelOverride !== undefined &&
    task.modelOverride !== task.inheritedModel;
  const giving = given?.scope === scope && given.error === null;
  const giveable =
    onlyHere &&
    connection.canManage &&
    binding.provider === ref.provider &&
    row?.available === true &&
    !(why && row.noGoogle);
  const give = async () => {
    if (giving || !giveable) return;
    const mine = scope;
    const settle = (error: string | null) =>
      setGiven((now) => (now?.scope !== mine ? now : error === null ? null : { ...now, error }));
    setGiven({ scope: mine, error: null });
    try {
      await bridge.invoke({
        ...{ type: "setBotModel", botId: bot.id, model: ref.model },
        effort: effortFor(row, binding.effort),
        shownEffort: binding.effort,
        stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
      });
      settle(null);
      if (shownNow.current?.scope !== mine) return;
      announce(CHAT_MODEL_WORDS.used(bot.name));
      requestAnimationFrame(focusModel);
    } catch (error) {
      settle(CHAT_MODEL_WORDS.failed(bot.name, refusalWords(messageOf(error))));
    }
  };
  const levels = row?.levels ?? [];
  // While a change waits or goes, the selects show what was chosen; then what the gateway has.
  const chosen: TaskModelPatch = status.kind === "saving" ? status.patch : {};
  const shownModel =
    chosen.model === undefined
      ? unchosen
        ? "Choose"
        : ref.model
      : chosen.model === null
        ? (parseModelRef(task.inheritedModel ?? null)?.model ?? ref.model)
        : (parseModelRef(chosen.model)?.model ?? ref.model);
  const shownEffort =
    chosen.thinkingLevel === undefined ? task.effort : (chosen.thinkingLevel ?? undefined);
  // A model listed with no levels has no effort to choose: words, not a select that never opens.
  const effortFixed = models.status === "ready" && levels.length === 0;
  return (
    <>
      {head}
      {info}
      <div
        className="b-pair task-model-pair"
        data-alone={effortFixed || undefined}
        data-testid="task-model"
        aria-busy={busy || undefined}
      >
        <Select
          label="Model"
          labelShown={false}
          value={shownModel}
          choices={modelChoices}
          roomy={modelChoices.some((m) => "note" in m)}
          rows={
            // The bot's own is no way on while it needs a model itself.
            own || (needed && task.modelOverride !== undefined)
              ? []
              : [
                  {
                    label: `Use ${bot.name}'s own`,
                    ...(ownHeld === undefined ? {} : { note: ownHeld, disabled: true }),
                    close: "back",
                    onSelect: () => void save({ model: null, thinkingLevel: null }),
                  },
                ]
          }
          disabled={busy || read === null || models.status !== "ready"}
          testId="task-model-select"
          onChoose={(value) => {
            if (!unchosen && value === ref.model) return;
            const next = list.find((m) => m.id === value);
            if (!next) return;
            const change = effortChange(next);
            void save({
              ...chosenModel(
                engine,
                ref.provider,
                value,
                unchosen ? undefined : task.inheritedModel,
              ),
              ...(change && { thinkingLevel: change }),
            });
          }}
        />
        {!effortFixed && (
          <Select
            label={EFFORT_LABEL}
            value={shownEffort ?? `${bot.name}'s own`}
            choices={levels.map((level) => ({ value: level, label: levelWord(level) }))}
            disabled={busy || read === null || levels.length === 0}
            testId="task-effort-select"
            onChoose={(level) => {
              if (level !== task.effort) void save({ thinkingLevel: level });
            }}
          />
        )}
      </div>
      {effortFixed && (
        <>
          <dl className="facts" data-testid="task-effort">
            <div>
              <dt>{EFFORT_LABEL}</dt>
              <dd>{effortWord}</dd>
            </div>
          </dl>
          {/* Why, only where the list says it: the model is listed, with no levels. */}
          {row && (
            <p className="b-hint" data-testid="task-effort-line">
              This model doesn't let you choose how hard it thinks.
            </p>
          )}
        </>
      )}
      {onlyHere && (
        <div className="task-model-only" data-testid="task-model-only">
          <p className="b-hint">{CHAT_MODEL_WORDS.only}</p>
          {giveable && (
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={giving || read === null}
              onClick={() => void give()}
            >
              {CHAT_MODEL_WORDS.everything(bot.name)}
            </button>
          )}
          {given?.scope === scope && given.error !== null && (
            <p className="b-hint" data-tone="danger" role="alert">
              {given.error}
            </p>
          )}
        </div>
      )}
      {machine && !there && models.status !== "error" && (
        <ModelsUnknown key={machine.id} machine={machine} connection={connection} />
      )}
      {fastSwitch(row, models.status === "ready")}
      {status.kind === "saving" && (
        <p className="b-hint" data-testid="task-model-line">
          {status.unread
            ? `Waiting to read whether ${bot.name}'s turn has ended.`
            : status.held
              ? `Held until ${bot.name}'s turn ends.`
              : "Saving…"}
        </p>
      )}
      {status.kind === "failed" && (
        <p className="b-hint" data-tone="danger" data-testid="task-model-line" role="alert">
          {status.text}
        </p>
      )}
      {models.status === "error" && (
        <p className="b-hint" data-testid="task-model-line">
          Couldn't load the models.
        </p>
      )}
    </>
  );
}
