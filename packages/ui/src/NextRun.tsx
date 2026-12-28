// What the next message runs on, in the message field (#6723), on the engine: the model with "Fast,
// costs more" while it runs fast, one press that turns that off for this task from the next message,
// and the subscription where its agent has several. Nothing shows for a standard run on the only one.
// While what is typed answers a run's question, it goes on in that run: then the line says what that
// one is on, and what the next message changes to.

import {
  isFast,
  modelsThere,
  parseModelRef,
  withModelsOf,
  type Bot,
  type ClawtrateState,
  type GatewayAccount,
  type Task,
  type TaskModelTarget,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { providerName, RUNS_ON_WORDS, signedOut } from "./bots/runs-on-words.ts";
import { runsFast } from "@clawtrate/engine/runs-fast";
import { modelsOf } from "./bots/words.ts";
import {
  afterLast,
  liveRead,
  modelChangeFailed,
  nextMade,
  rememberModelChange,
  rowAfter,
  unsure,
} from "./task-model.ts";

/** Whether `account` is an engine's subscription, its agent with another that isn't signed out. */
const beside = (account: GatewayAccount, all: readonly GatewayAccount[]): boolean =>
  account.subscription !== undefined &&
  all.some(
    (each) => each.provider === account.provider && each.id !== account.id && !signedOut(each),
  );

/**
 * The names of the computer the run under way is on and of the one the next message goes to, once `bot`
 * works on another. Null where they are the same, and to a person the engine doesn't tell where bots
 * work: they have no list of computers, nor does their bot say one.
 */
export function computersApart(
  state: Pick<ClawtrateState, "connection" | "workMachines">,
  bot: Bot,
  running: Transcript["running"],
): { run: string; next: string } | null {
  const told = bot.worksOn !== undefined || state.workMachines !== undefined;
  if (!told || running === undefined || running.worksOn === bot.worksOn) return null;
  const name = (id: string | undefined) => computerName(state, id);
  return { run: name(running.worksOn), next: name(bot.worksOn) };
}

/** What a computer is called: another by its id, the engine's own without one. */
const computerName = (
  { connection, workMachines }: Pick<ClawtrateState, "connection" | "workMachines">,
  id: string | undefined,
): string =>
  id === undefined
    ? (connection.computer ?? "this computer")
    : (workMachines?.find((each) => each.id === id)?.name ?? "another computer");

/** "Codex · Work on Old mill", or either alone; null for neither. */
const placed = (subscription: string | null, computer: string | undefined): string | null =>
  subscription !== null && computer !== undefined
    ? `${subscription} on ${computer}`
    : (subscription ?? computer ?? null);

/**
 * What an answer goes on with in the run that asked, by what that is on (`running`), and what the next
 * message has in its place, each null where it has the same. `unknown`: what an engine from before doesn't say of the run.
 */
export function answerRun(
  state: Pick<ClawtrateState, "accounts" | "workMachines" | "connection">,
  bot: Bot,
  task: Task | undefined,
  running: NonNullable<Transcript["running"]>,
): {
  fast: boolean;
  subscription: string | null;
  unknown: string | null;
  next: { fast: NextSpeed; subscription: string | null };
} {
  const all = state.accounts.accounts;
  const bound = state.accounts.bindings.find((each) => each.botId === bot.id)?.account;
  const now = all.find((each) => each.id === bound);
  const { fast } = nextRun(state, bot, task);
  const on = all.find(
    (each) => each.subscription !== undefined && each.subscription === running.subscription,
  );
  const same = on !== undefined && on.id === now?.id;
  const lost = on === undefined && now !== undefined && beside(now, all);
  const mayBeFast = [state.accounts, ...all].some(({ models }) =>
    models?.some((each) => each.provider === (on ?? now)?.provider && each.supportsFast === true),
  );
  const unknown = [
    ...(running.fast === undefined && mayBeFast ? ["at the speed"] : []),
    ...(lost ? ["on the subscription"] : []),
  ];
  return {
    fast: running.fast === true,
    subscription: on && (!same || beside(on, all)) ? providerName(on, all) : null,
    unknown: unknown.length > 0 ? `${unknown.join(" and ")} it started with` : null,
    next: {
      fast: fast !== null && running.fast === true && "model" in fast ? null : fast,
      subscription: now && (lost || (on && !same)) ? providerName(now, all) : null,
    },
  };
}

/**
 * What a new message's run is at once Fast is on: `model`, by name, while it runs fast, which costs
 * more; `where`, the computer it depends on, while nothing says whether it can there. Null while it
 * goes at the usual speed, which costs nothing more.
 */
type NextSpeed = { model: string } | { where: string } | null;

/**
 * The next message's speed (`NextSpeed`), and its subscription's name where there are several. Without
 * a task, as `bot` starts a new one.
 */
export function nextRun(
  {
    accounts,
    workMachines,
    connection,
  }: Pick<ClawtrateState, "accounts" | "workMachines" | "connection">,
  bot: Bot,
  task: Task | undefined,
): { fast: NextSpeed; subscription: string | null } {
  const binding = accounts.bindings.find((each) => each.botId === bot.id);
  const ref = parseModelRef(task?.modelOverride ?? task?.inheritedModel ?? binding?.primary);
  const account = accounts.accounts.find((each) => each.id === binding?.account);
  const all = accounts.accounts;
  const subscription = account && beside(account, all) ? providerName(account, all) : null;
  if (ref === null || !isFast(task ? task.fast?.mode : binding?.fast))
    return { fast: null, subscription };
  const there = modelsThere(workMachines, bot.worksOn, ref.provider);
  const catalog = withModelsOf(accounts, binding?.account, there);
  const row = modelsOf(catalog, ref.provider).find((each) => each.id === ref.model);
  // A person who isn't told where bots work has a bot that says nothing of it.
  const hidden = bot.worksOn === undefined && !connection.canManage;
  const runs = runsFast({
    listed: !hidden && (bot.worksOn === undefined || there !== undefined),
    fast: row?.supportsFast,
    speedOption: undefined,
  });
  if (runs === false) return { fast: null, subscription };
  if (runs === true) return { fast: { model: row?.today ?? row?.name ?? ref.model }, subscription };
  const where = workMachines?.find((each) => each.id === bot.worksOn)?.name ?? "its computer";
  return { fast: { where }, subscription };
}

export function NextRun({
  bot,
  taskKey,
  answered,
  running,
  announce,
  onNotice,
  refocus,
}: {
  bot: Bot;
  /** The task the message goes to; null for one that starts a task of `bot`'s. */
  taskKey: string | null;
  /** What is typed now answers the question of the run under way, and goes on in it. */
  answered: boolean;
  /** What the run under way is on. It keeps its speed: beside one, Turn off says from when it holds. */
  running: Transcript["running"];
  announce: (text: string) => void;
  onNotice: (notice: { title: string; reason: string | null }) => void;
  /** Once the button went with its press. */
  refocus: () => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { connection, discovery } = state;
  const task = state.tasksByBot[bot.id]?.find((each) => each.key === taskKey);
  const turning = useRef(false);
  const [busy, setBusy] = useState(false);
  // Whether this chat is still the one drawn: what comes of a press is never said over another.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  if (!connection.engine) return null;
  const { fast, subscription } = nextRun(state, bot, task);
  const answer = answered && running && answerRun(state, bot, task, running);
  const apart = computersApart(state, bot, running);
  // Another computer runs a sign-in of its own, whatever this one's is called: it is said with it.
  const there = bot.worksOn === undefined ? undefined : computerName(state, bot.worksOn);
  const on = placed(subscription, apart?.next ?? (subscription === null ? undefined : there));
  if (fast === null && on === null && !answer) return null;
  const read = liveRead(discovery.tasksRead, connection);
  const turnOff = async (target: TaskModelTarget) => {
    if (turning.current || read === null) return;
    turning.current = true;
    setBusy(true);
    const { connectedAt, ...stamp } = read;
    const change = { made: nextMade(), target, stamp };
    const patch = { fastMode: false };
    try {
      const { at } = await bridge.invoke({
        ...{ type: "setTaskModel", task: target, stamp, patch, connectedAt },
      });
      // The line goes by the record, once it shows the change.
      await rowAfter(bridge, target, patch, read);
      rememberModelChange({
        ...{ ...change, at, text: "Fast mode off · from the next message" },
      });
      if (!here.current) return;
      announce("Fast mode off in this task from the next message");
      if (document.activeElement === null || document.activeElement === document.body) refocus();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const text = modelChangeFailed(patch, error, reason);
      if (!here.current)
        rememberModelChange({ ...change, at: afterLast(bridge.getState(), target), text });
      else if (unsure(error)) onNotice({ title: `${text}.`, reason: null });
      else onNotice({ title: "Couldn't turn off fast mode.", reason });
    } finally {
      turning.current = false;
      setBusy(false);
    }
  };
  const off = !connection.canOperate || read === null || busy;
  const button = fast !== null && task && !task.cantChange && (
    <button
      type="button"
      className="button"
      data-size="sm"
      aria-label="Turn off fast mode in this task from the next message"
      aria-disabled={off || undefined}
      onClick={() =>
        !off &&
        void turnOff({ key: task.key, botId: task.botId, sessionId: task.sessionId ?? null })
      }
    >
      {running ? "Turn off from the next message" : "Turn off"}
    </button>
  );
  const row = (words: ReactNode, on: string | null, press: ReactNode) => (
    <div className="next-run-row">
      {words && <span>{words}</span>}
      {press}
      {on !== null && (
        <span className="next-run-on">
          {RUNS_ON_WORDS.row} {on}
        </span>
      )}
    </div>
  );
  const costs = <b>Fast, costs more</b>;
  const said = (speed: NonNullable<NextSpeed>) =>
    "model" in speed ? (
      <>
        {speed.model} · {costs}
      </>
    ) : (
      <>
        <b>Fast, costs more</b> if {speed.where} has it
      </>
    );
  if (!answer)
    return (
      <div className="next-run" data-testid="next-run">
        {row(fast !== null && said(fast), on, button)}
      </div>
    );
  const { next } = answer;
  const slows = answer.fast && fast === null;
  const from = placed(
    answer.subscription,
    apart?.run ?? (answer.subscription === null ? undefined : there),
  );
  const to = apart
    ? placed(next.subscription ?? answer.subscription, apart.next)
    : next.subscription;
  const differs = next.fast !== null || to !== null || slows;
  if (!answer.fast && !answer.unknown && from === null && !differs) return null;
  return (
    <div className="next-run" data-testid="next-run">
      {row(
        <>
          Your answer continues this run
          {answer.fast && <> · {costs}</>}
          {answer.unknown && ` ${answer.unknown}`}
        </>,
        from,
        next.fast === null && button,
      )}
      {differs &&
        row(
          <>
            From the next message:
            {next.fast !== null && <> {said(next.fast)}</>}
            {slows && " the usual speed"}
          </>,
          to,
          next.fast !== null && button,
        )}
    </div>
  );
}
