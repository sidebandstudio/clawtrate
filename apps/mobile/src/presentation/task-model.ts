import {
  createStore,
  parseModelRef,
  type CatalogModel,
  type ClawtrateState,
  type GatewayStamp,
  type Task,
  type TaskModelPatch,
  type TaskModelReceipt,
  type TaskModelTarget,
} from "@clawtrate/core";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { sendWait } from "./composer.ts";
import {
  EFFORT_LABEL,
  effortFor,
  levelWord,
  providerName,
} from "../../../../packages/ui/src/bots/words.ts";

/** The button that puts a task back on its bot's model and effort: "Use Ada's own". */
export const ownModelWords = (botName: string) => `Use ${botName}'s own`;
const own = (botName: string) => `${botName}'s own`;

/**
 * A model as a person reads it, on the engine: the name its agent's list gives it, "Codex
 * picks" for the agent's own, never its id (desk rule 16); the id only when the list has none.
 */
export function modelName(models: readonly CatalogModel[], ref: string): string {
  const parsed = parseModelRef(ref);
  const id = parsed?.model ?? ref;
  const listed = models.find((each) => each.provider === parsed?.provider && each.id === id);
  return listed?.name ?? id;
}

/**
 * The Model row: on a gateway the task's own choice, or its bot's; on the engine (`names`) the
 * name of the model it runs on, its own or its bot's, and its own effort when it has one.
 */
export function taskModelSummary(
  task: Pick<Task, "modelOverride" | "inheritedModel" | "effort">,
  botName: string,
  scrub = (text: string) => text,
  names?: readonly CatalogModel[],
): string {
  const effortWord = task.effort ? levelWord(scrub(task.effort)) : null;
  const ref = task.modelOverride ?? task.inheritedModel;
  if (names && ref) {
    const name = scrub(modelName(names, ref));
    return effortWord ? `${name} · ${effortWord}` : name;
  }
  if (!task.modelOverride && !task.effort) return own(botName);
  const model = task.modelOverride ? scrub(task.modelOverride) : own(botName);
  return `${model} · ${effortWord ?? `thinks as ${botName} does`}`;
}

export function canChooseTaskModel(state: ClawtrateState, stamp: GatewayStamp): boolean {
  return (
    state.connection.status === "connected" &&
    canOperate(state.connection) &&
    sendWait(stamp, state) === null
  );
}

/** Whether the task's model can be chosen here: never on a Member's chat that isn't theirs. */
export function taskModelHere(
  state: ClawtrateState,
  task: TaskModelTarget,
  stamp: GatewayStamp,
  connectedAt: number | null,
): boolean {
  return (
    canChooseTaskModel(state, stamp) &&
    state.connection.connectedAt === connectedAt &&
    !!state.tasksByBot[task.botId]?.some(
      (row) => row.key === task.key && row.sessionId === task.sessionId && !row.cantChange,
    )
  );
}

export function modelRef(model: CatalogModel): string {
  return `${model.provider}/${model.id}`;
}

export function chosenModelPatch(model: CatalogModel, effort: string | undefined): TaskModelPatch {
  return { model: modelRef(model), thinkingLevel: effortFor(model, effort) };
}

export function modelGroups(
  models: readonly CatalogModel[],
  query: string,
  scrub: (s: string) => string,
) {
  const groups = new Map<string, CatalogModel[]>();
  const term = query.trim().toLowerCase();
  for (const model of models) {
    const search = `${providerName(scrub(model.provider))} ${scrub(model.id)} ${scrub(model.name ?? "")}`;
    if (!search.toLowerCase().includes(term)) continue;
    const group = groups.get(model.provider) ?? [];
    if (!group.some((row) => row.id === model.id)) group.push(model);
    groups.set(model.provider, group);
  }
  return groups;
}

export function modelChangeWords(
  patch: TaskModelPatch,
  botName: string,
  scrub = (text: string) => text,
): string {
  if (patch.model === null) return `Using ${own(botName)} model and how hard it thinks.`;
  if (patch.model !== undefined) return `Model changed to ${scrub(patch.model)}`;
  return `${EFFORT_LABEL} changed to ${patch.thinkingLevel ? levelWord(scrub(patch.thinkingLevel)) : own(botName)}`;
}

export type ModelChange = TaskModelReceipt & {
  id: number;
  target: TaskModelTarget;
  stamp: GatewayStamp;
  text?: string;
};
const stores = new WeakMap<object, ReturnType<typeof newChanges>>();
const newChanges = () => createStore<readonly ModelChange[]>([]);

export function modelChanges(runtime: object) {
  const existing = stores.get(runtime);
  if (existing) return existing;
  const store = newChanges();
  stores.set(runtime, store);
  return store;
}

export function changesHere(
  changes: readonly ModelChange[],
  task: TaskModelTarget,
  stamp: GatewayStamp,
) {
  return changes.filter(
    (change) =>
      change.target.key === task.key &&
      change.target.botId === task.botId &&
      change.target.sessionId === task.sessionId &&
      change.stamp.target === stamp.target &&
      change.stamp.gatewayId !== null &&
      change.stamp.gatewayId === stamp.gatewayId,
  );
}

export function rememberModelChange(
  runtime: object,
  target: TaskModelTarget,
  stamp: GatewayStamp,
  receipt: TaskModelReceipt,
  text?: string,
) {
  modelChanges(runtime).update((changes) => [
    ...changes.slice(-127),
    { ...receipt, target, stamp, id: (changes.at(-1)?.id ?? 0) + 1, ...(text && { text }) },
  ]);
}

export function requestedTaskEffort(
  changes: readonly ModelChange[],
  startedAt: number | null,
  current: string | undefined,
): string | null {
  if (changes.length === 0) return current ?? null;
  if (startedAt === null) return null;
  const next = changes.find((change) => startedAt < change.at);
  if (next) return next.previousEffort;
  return changes.at(-1)?.patch.thinkingLevel ?? null;
}
