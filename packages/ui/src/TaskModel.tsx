// A task's own model and effort, in the Work pane's Details (F-045): the two selects of a bot's
// settings (bots.md section 9) for the open task alone. A change waits for the running turn to
// settle, then goes to the gateway with `sessions.patch` (core's `setTaskModel`, which holds it),
// and the conversation gets a grey line from the gateway's answer. Below the interactive tier the
// values are facts and nothing is offered. A bot's own model and effort stay in its settings.

import {
  fastSwitchWrite,
  inheritedTaskFast,
  isFast,
  parseModelRef,
  taskFastWords,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayStamp,
  type ReadStamp,
  type Task,
  type TaskModelPatch,
  type TaskModelTarget,
  type TaskModels,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { Select } from "./bots/parts.tsx";
import { FastSwitch } from "./bots/FastModeSwitch.tsx";
import { levelWord } from "./bots/words.ts";
import { modelChangeWords, nextMade, rememberModelChange } from "./task-model.ts";
import { TASK_TURN_UNREAD } from "@clawtrate/core";

/** The task's model as its session row reports it: its own, else the one it inherits. */
export function taskModelRef(task: Pick<Task, "modelOverride" | "inheritedModel">) {
  return parseModelRef(task.modelOverride ?? task.inheritedModel ?? null);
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

/** A pane's read stamp: the gateway, the connection's target, and the hello it was read on. */
export type PaneRead = GatewayStamp & { connectedAt: number | null };

/** The words when the gateway's answer, or a read after it, doesn't show the change. */
export const UNCONFIRMED = "Couldn't confirm the change. Showing what the gateway has.";

/**
 * Where the task's row on screen was read, when that is the live connection: the gateway that
 * named itself, the connection's target and its hello. Null while the rows on screen are kept
 * from before (after a reconnect, until the new list arrives), so nothing is offered then.
 */
export function liveRead(
  read: ReadStamp | null,
  connection: Pick<ConnectionState, "status" | "gatewayId" | "target" | "connectedAt">,
): PaneRead | null {
  if (connection.status !== "connected" || read === null || read.gatewayId === null) return null;
  if (
    read.gatewayId !== connection.gatewayId ||
    read.target !== connection.target ||
    read.connectedAt !== connection.connectedAt
  )
    return null;
  return { gatewayId: read.gatewayId, target: read.target, connectedAt: read.connectedAt };
}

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

/** The words of a change that failed: the gateway's reason, or that its answer didn't come. */
export function failedWords(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    (error instanceof Error && error.name === "OutcomeUnknownError") ||
    /didn't confirm/.test(message)
  )
    return UNCONFIRMED;
  return `Couldn't change the model: ${message}`;
}

/** How long a save waits for a read of the row that shows its change, after the gateway took it. */
const SNAPSHOT_WAIT_MS = 3_000;

/** Whether a row, of the change's own task and session, shows what a patch set. */
export function shows(
  row: Task | undefined,
  patch: TaskModelPatch,
  target?: TaskModelTarget,
): boolean {
  if (!row) return false;
  if (target && (row.key !== target.key || (row.sessionId ?? null) !== target.sessionId))
    return false;
  if (patch.model !== undefined && (row.modelOverride ?? null) !== patch.model) return false;
  if (patch.thinkingLevel !== undefined && (row.effort ?? null) !== patch.thinkingLevel)
    return false;
  if (patch.fastMode !== undefined && (row.fast?.own ?? null) !== patch.fastMode) return false;
  return true;
}

/**
 * The task's row once a read shows the change (the answer to the command can come before the
 * snapshot that follows it): a row of the same task and session, in rows read on the connection
 * the change was made on. Undefined when none comes within the wait: the change is then not
 * confirmed, and nothing is said of it.
 */
export function rowAfter(
  bridge: Pick<ClawtrateBridge, "getState" | "subscribe">,
  target: TaskModelTarget,
  patch: TaskModelPatch,
  read: PaneRead,
  waitMs = SNAPSHOT_WAIT_MS,
): Promise<Task | undefined> {
  const find = (state: ClawtrateState) => {
    const here = liveRead(state.discovery.tasksRead, state.connection);
    // Rows read on the connection the change was made on, never a later one.
    if (
      here?.gatewayId !== read.gatewayId ||
      here.target !== read.target ||
      here.connectedAt !== read.connectedAt
    )
      return undefined;
    const row = state.tasksByBot[target.botId]?.find((each) => each.key === target.key);
    return shows(row, patch, target) ? row : undefined;
  };
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe = () => {};
    const finish = (row: Task | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(row);
    };
    const timer = setTimeout(() => finish(undefined), waitMs);
    const now = find(bridge.getState());
    if (now) return finish(now);
    unsubscribe = bridge.subscribe((state) => {
      const row = find(state);
      if (row) finish(row);
    });
  });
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
  /** The connection may send to this task (`canWrite`, not a read-only viewer). */
  interactive: boolean;
  /** The Details tab is the one in view: the models are read only then. */
  visible: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const { discovery, accounts } = useClawtrateState();
  const ref = taskModelRef(task);
  // The models read for this task on this connection, by the key they were read under: an answer
  // under another key is not this one's, and reads as loading.
  const [held, setHeld] = useState<{
    key: string;
    answer: TaskModels | { status: "error" };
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
  // comes back after it changed marks nothing.
  const [kept, setStatusIn] = useState<{ scope: string; status: Status } | null>(null);
  const status: Status = kept?.scope === scope ? kept.status : { kind: "idle" };
  const scopeNow = useRef(scope);
  useEffect(() => {
    scopeNow.current = scope;
  }, [scope]);
  const readKey = scope;
  const models = held?.key === readKey ? held.answer : { status: "loading" as const };
  // Only the newest read's answer is taken, and none after the task or connection changed.
  const reads = useRef(0);
  useEffect(() => {
    if (!visible || !interactive || read === null) return;
    const n = ++reads.current;
    const key = readKey;
    const stamp = { gatewayId: read.gatewayId, target: read.target };
    bridge.invoke({ type: "listTaskModels", task: target, stamp }).then(
      (answer) => n === reads.current && setHeld({ key, answer }),
      () => n === reads.current && setHeld({ key, answer: { status: "error" } }),
    );
    return () => {
      reads.current += 1;
    };
    // The target is read from the task; the key names everything it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, visible, interactive, read === null, bridge]);

  const busy = status.kind === "saving";
  const save = async (patch: TaskModelPatch, order = nextMade()) => {
    if (read === null) return;
    const stamp = { gatewayId: read.gatewayId, target: read.target };
    const mine = scope;
    const setStatus = (next: Status) => {
      // Only while the pane still shows the task, session and connection the choice was made in.
      if (scopeNow.current === mine) setStatusIn({ scope: mine, status: next });
    };
    const held = running(transcript);
    // The turns there are now: one that starts before the change is written ran on the old model.
    const before = new Set((transcript?.runs ?? []).map((run) => run.id));
    setStatus({ kind: "saving", held, patch, order });
    if (held) announce(`Held until ${bot.name}'s turn ends`);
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
      if (scopeNow.current !== mine) return;
      if (!now) {
        setStatus({ kind: "failed", text: UNCONFIRMED });
        return;
      }
      const after = bridge.getState().transcripts[target.key]?.runs ?? [];
      const overtaken = held && after.some((run) => !before.has(run.id));
      rememberModelChange({
        made: order,
        target,
        stamp,
        at: receipt.at,
        text: modelChangeWords(
          patch,
          bot.name,
          receipt.previousEffort,
          now.effort ?? null,
          overtaken,
          now.fast?.mode ?? null,
        ),
      });
      setStatus({ kind: "idle" });
      announce(
        patch.model !== undefined
          ? "Model changed for this task"
          : patch.fastMode !== undefined
            ? `Fast mode ${isFast(now.fast?.mode) ? "on" : "off"} for this task`
            : "Effort changed for this task",
      );
    } catch (error) {
      // The gateway couldn't say whether a turn runs: the change waits for the next list read.
      if (error instanceof Error && error.message === TASK_TURN_UNREAD)
        setStatus({ kind: "saving", held: true, unread: true, patch, order });
      else setStatus({ kind: "failed", text: failedWords(error) });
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

  if (!ref) return null;
  // The task's fast mode, as its row says, and where from: the bot's own default or the
  // gateway's is told apart only from a config this device read (its bots' settings).
  const binding = accounts.bindings.find((each) => each.botId === task.botId);
  const fastLine = task.fast
    ? taskFastWords(
        task.fast,
        bot.name,
        binding ? (binding.fast != null ? "bot" : "gateway") : null,
      )
    : null;
  const fastSwitch = (modelRow: CatalogModel | undefined, offered: boolean) => {
    // No switch where the gateway reports no fast mode, or confirms it does nothing for the model.
    if (!task.fast || modelRow?.supportsFast === false) return null;
    const fast = task.fast;
    const going = status.kind === "saving" ? status.patch.fastMode : undefined;
    const on =
      going === undefined
        ? isFast(fast.mode)
        : going === null
          ? isFast(inheritedTaskFast(fast, modelRow))
          : going;
    return (
      <FastSwitch
        id="task-fast"
        testId="task-fast-mode"
        on={on}
        line={fastLine}
        disabled={!offered || busy || read === null}
        onSwitch={(next) => {
          const value = fastSwitchWrite(inheritedTaskFast(fast, modelRow), next);
          if (value === null && fast.own === undefined) return;
          void save({ fastMode: value });
        }}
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

  if (!interactive)
    return (
      <>
        {head}
        {info}
        <dl className="facts" data-testid="task-model">
          <div>
            <dt>Model</dt>
            <dd>{`${ref.provider}/${ref.model}`}</dd>
          </div>
          <div>
            <dt>Effort</dt>
            <dd>{effortWord}</dd>
          </div>
        </dl>
        {fastSwitch(undefined, false)}
      </>
    );

  const list: CatalogModel[] =
    models.status === "ready" ? models.models.filter((m) => m.provider === ref.provider) : [];
  const row = list.find((m) => m.id === ref.model);
  const modelChoices = [
    // The chosen model always has a checked row, listed or not.
    ...(row ? [] : [{ value: ref.model, label: ref.model }]),
    ...list.map((m) => ({
      value: m.id,
      label: m.id,
      ...(m.available ? {} : { disabled: true, note: "Not available" }),
    })),
  ];
  const levels = row?.levels ?? [];
  // While a change waits or goes, the selects show what was chosen; then what the gateway has.
  const chosen: TaskModelPatch = status.kind === "saving" ? status.patch : {};
  const shownModel =
    chosen.model === undefined
      ? ref.model
      : chosen.model === null
        ? (parseModelRef(task.inheritedModel ?? null)?.model ?? ref.model)
        : (parseModelRef(chosen.model)?.model ?? ref.model);
  const shownEffort =
    chosen.thinkingLevel === undefined ? task.effort : (chosen.thinkingLevel ?? undefined);
  return (
    <>
      {head}
      {info}
      <div className="b-pair" data-testid="task-model" aria-busy={busy || undefined}>
        <Select
          label="Model"
          value={shownModel}
          choices={modelChoices}
          rows={
            own
              ? []
              : [
                  {
                    label: `Use ${bot.name}'s own`,
                    close: true,
                    onSelect: () => void save({ model: null, thinkingLevel: null }),
                  },
                ]
          }
          disabled={busy || read === null || models.status !== "ready"}
          testId="task-model-select"
          onChoose={(value) => {
            if (value === ref.model) return;
            void save({ model: `${ref.provider}/${value}` });
          }}
        />
        <Select
          label="Effort"
          value={shownEffort ?? `${bot.name}'s own`}
          choices={levels.map((level) => ({ value: level, label: levelWord(level) }))}
          disabled={busy || read === null || levels.length === 0}
          testId="task-effort-select"
          onChoose={(level) => {
            if (level !== task.effort) void save({ thinkingLevel: level });
          }}
        />
      </div>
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
