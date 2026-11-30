// A task's own model and effort, in the Work pane's Details (F-045): the two selects of a bot's
// settings (bots.md section 9) for the open task alone. A change waits for the running turn to
// settle, then goes to the gateway with `sessions.patch` (core's `setTaskModel`, which holds it),
// and the conversation gets a grey line from the gateway's answer. Below the interactive tier the
// values are facts and nothing is offered. A bot's own model and effort stay in its settings.

import {
  gatewayStamp,
  parseModelRef,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Task,
  type TaskModelPatch,
  type TaskModelTarget,
  type TaskModels,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { Select } from "./bots/parts.tsx";
import { levelWord } from "./bots/words.ts";
import { screenStamp, shownStamp } from "./stamp.ts";
import { modelChangeWords, rememberModelChange } from "./task-model.ts";

/** The task's model as its session row reports it: its own, else the one it inherits. */
export function taskModelRef(task: Pick<Task, "modelOverride" | "inheritedModel">) {
  return parseModelRef(task.modelOverride ?? task.inheritedModel ?? null);
}

/** Whether a run of the task is under way, so a change waits for it. */
const running = (transcript: Transcript | undefined) =>
  transcript?.runs.some((run) => run.state === "running" || run.state === "stopping") ?? false;

type Status =
  | { kind: "idle" }
  | { kind: "saving"; held: boolean; patch: TaskModelPatch }
  | { kind: "failed"; text: string };

/** The words of a change that failed: the gateway's reason, or that its answer didn't come. */
export function failedWords(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    (error instanceof Error && error.name === "OutcomeUnknownError") ||
    /didn't confirm/.test(message)
  )
    return "Couldn't confirm the change. Showing what the gateway has.";
  return `Couldn't change the model: ${message}`;
}

/** How long a save waits for the snapshot that shows its change, after the gateway took it. */
const SNAPSHOT_WAIT_MS = 3_000;

/** Whether a row shows what a patch set. */
export function shows(row: Task | undefined, patch: TaskModelPatch): boolean {
  if (!row) return false;
  if (patch.model !== undefined && (row.modelOverride ?? null) !== patch.model) return false;
  if (patch.thinkingLevel !== undefined && (row.effort ?? null) !== patch.thinkingLevel)
    return false;
  return true;
}

/**
 * The task's row once a snapshot shows the change (the answer to the command can come before
 * the snapshot that follows it), or as it is after a short wait: the line then says no more than
 * the patch itself.
 */
function rowAfter(
  bridge: Pick<ClawtrateBridge, "getState" | "subscribe">,
  target: TaskModelTarget,
  patch: TaskModelPatch,
): Promise<Task | undefined> {
  const find = (state: ClawtrateState) =>
    state.tasksByBot[target.botId]?.find((each) => each.key === target.key);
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
    const timer = setTimeout(() => finish(undefined), SNAPSHOT_WAIT_MS);
    const now = find(bridge.getState());
    if (shows(now, patch)) return finish(now);
    unsubscribe = bridge.subscribe((state) => {
      const row = find(state);
      if (shows(row, patch)) finish(row);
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
  const ref = taskModelRef(task);
  // The models read for this task on this connection, by the key they were read under: an answer
  // under another key is not this one's, and reads as loading.
  const [held, setHeld] = useState<{
    key: string;
    answer: TaskModels | { status: "error" };
  } | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const target: TaskModelTarget = {
    key: task.key,
    botId: task.botId,
    sessionId: task.sessionId ?? null,
  };
  const readKey = [connection.gatewayId, connection.target, connection.connectedAt, task.key].join(
    " ",
  );
  const models = held?.key === readKey ? held.answer : { status: "loading" as const };
  // Only the newest read's answer is taken, and none after the task or connection changed.
  const reads = useRef(0);
  useEffect(() => {
    if (!visible || !interactive || connection.status !== "connected") return;
    const n = ++reads.current;
    const key = readKey;
    bridge.invoke({ type: "listTaskModels", task: target, stamp: gatewayStamp(connection) }).then(
      (answer) => n === reads.current && setHeld({ key, answer }),
      () => n === reads.current && setHeld({ key, answer: { status: "error" } }),
    );
    return () => {
      reads.current += 1;
    };
    // The target is read from the task; the key names everything it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, visible, interactive, connection.status, bridge]);
  // A status belongs to the task it was set on.
  const [statusFor, setStatusFor] = useState(task.key);
  if (statusFor !== task.key) {
    setStatusFor(task.key);
    setStatus({ kind: "idle" });
  }

  if (!ref) return null;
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
      </>
    );

  const list: CatalogModel[] =
    models.status === "ready" ? models.models.filter((m) => m.provider === ref.provider) : [];
  const row = list.find((m) => m.id === ref.model);
  const busy = status.kind === "saving";
  const save = async (patch: TaskModelPatch) => {
    const held = running(transcript);
    setStatus({ kind: "saving", held, patch });
    if (held) announce(`Held until ${bot.name}'s turn ends`);
    const stamp = await screenStamp(bridge, shownStamp(connection));
    try {
      const receipt = await bridge.invoke({ type: "setTaskModel", task: target, stamp, patch });
      // The row as core read it back after the change, once its snapshot has arrived here.
      const now = await rowAfter(bridge, target, patch);
      const effort =
        patch.thinkingLevel !== undefined
          ? patch.thinkingLevel
          : (now?.effort ?? receipt.previousEffort);
      rememberModelChange({
        target,
        stamp,
        at: receipt.at,
        text: modelChangeWords(patch, bot.name, receipt.previousEffort, effort),
        previousEffort: receipt.previousEffort,
        effort,
      });
      setStatus({ kind: "idle" });
      announce(
        patch.model !== undefined ? "Model changed for this task" : "Effort changed for this task",
      );
    } catch (error) {
      setStatus({ kind: "failed", text: failedWords(error) });
    }
  };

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
          disabled={busy || models.status !== "ready"}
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
          disabled={busy || levels.length === 0}
          testId="task-effort-select"
          onChoose={(level) => {
            if (level !== task.effort) void save({ thinkingLevel: level });
          }}
        />
      </div>
      {status.kind === "saving" && (
        <p className="b-hint" data-testid="task-model-line">
          {status.held ? `Held until ${bot.name}'s turn ends.` : "Saving…"}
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
