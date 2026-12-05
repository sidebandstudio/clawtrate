// A task's own model and effort in the fixture (F-045): `taskmodel=` in the address gives every
// task the model its session row would report (its bot's, inherited) and an effort of its own,
// and answers `listTaskModels` and `setTaskModel` as core does. `taskmodel=own`: no effort of the
// task's own. `taskmodel=held`: a change never gets its answer, so the waiting state stays.
// `taskmodel=refused`: the gateway refuses the change with its own words. Every task runs at
// standard, as nothing set gives it, and its fast mode switch writes as core does.

import type {
  BridgeCommand,
  BridgeResultFor,
  CatalogModel,
  ClawtrateState,
  TaskModelReceipt,
  TaskModels,
} from "@clawtrate/core";

const model = (id: string, levels: string[]): CatalogModel => ({
  provider: "scripted",
  id,
  name: null,
  available: true,
  levels,
  defaultLevel: levels.length > 0 ? "low" : null,
});

/** The models the fixture's gateway lists for a task. */
export const TASK_MODELS: TaskModels = {
  status: "ready",
  models: [
    model("dev-1", ["off", "low", "medium", "high"]),
    model("dev-2", ["off", "low", "medium", "high"]),
    { ...model("dev-lite", []), available: false },
  ],
};

export function withTaskModels(state: ClawtrateState, mode: string): ClawtrateState {
  const modelOf = new Map(state.bots.map((bot) => [bot.id, bot.model]));
  return {
    ...state,
    tasksByBot: Object.fromEntries(
      Object.entries(state.tasksByBot).map(([botId, tasks]) => [
        botId,
        tasks.map((task) => {
          const inherited = modelOf.get(botId);
          if (!inherited) return task;
          const { effort: _effort, ...rest } = task;
          return {
            ...rest,
            inheritedModel: inherited,
            fast: { mode: false, from: "none" as const },
            ...(mode === "own" ? {} : { effort: "medium" }),
          };
        }),
      ]),
    ),
  };
}

export function taskModelAnswer<C extends BridgeCommand>(
  command: C,
  mode: string,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<BridgeResultFor<C>> | null {
  if (command.type === "listTaskModels") return Promise.resolve(TASK_MODELS as BridgeResultFor<C>);
  if (command.type !== "setTaskModel") return null;
  if (mode === "held") return new Promise(() => {});
  if (mode === "refused")
    return Promise.reject(
      new Error('thinkingLevel "high" is not supported for scripted/dev-1 (use off|low|medium)'),
    );
  const { task, patch } = command;
  const state = get();
  const row = state.tasksByBot[task.botId]?.find((each) => each.key === task.key);
  const receipt: TaskModelReceipt = {
    at: Date.now(),
    patch,
    previousEffort: row?.effort ?? null,
  };
  set({
    ...state,
    tasksByBot: {
      ...state.tasksByBot,
      [task.botId]: (state.tasksByBot[task.botId] ?? []).map((each) => {
        if (each.key !== task.key) return each;
        const next = { ...each };
        if (patch.model === null) {
          delete next.modelOverride;
          delete next.effort;
        } else if (patch.model !== undefined) next.modelOverride = patch.model;
        if (patch.thinkingLevel === null) delete next.effort;
        else if (patch.thinkingLevel !== undefined) next.effort = patch.thinkingLevel;
        // Nothing set gives standard here, so clearing the task's own goes back to that.
        if (patch.fastMode === null) next.fast = { mode: false, from: "none" };
        else if (patch.fastMode !== undefined)
          next.fast = { mode: patch.fastMode, from: "task", own: patch.fastMode };
        return next;
      }),
    },
  });
  return Promise.resolve(receipt as BridgeResultFor<C>);
}
