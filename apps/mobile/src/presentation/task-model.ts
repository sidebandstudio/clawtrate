import {
  createStore,
  type CatalogModel,
  type ClawtrateState,
  type GatewayStamp,
  type Task,
  type TaskModelPatch,
  type TaskModelReceipt,
  type TaskModelTarget,
} from "@clawtrate/core";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { sendWait } from "./composer.ts";
import { effortFor, levelWord, providerName } from "../../../../packages/ui/src/bots/words.ts";

export const OWN_MODEL = "Use the bot's own";
const OWN = "the bot's own";

export function taskModelSummary(
  task: Pick<Task, "modelOverride" | "effort">,
  scrub = (text: string) => text,
): string {
  if (!task.modelOverride && !task.effort) return OWN;
  const model = task.modelOverride ? scrub(task.modelOverride) : OWN;
  const effort = task.effort ? levelWord(scrub(task.effort)) : `${OWN} effort`;
  return `${model} · ${effort}`;
}

export function canChooseTaskModel(state: ClawtrateState, stamp: GatewayStamp): boolean {
  return (
    state.connection.status === "connected" &&
    canWrite(state.connection) &&
    sendWait(stamp, state) === null
  );
}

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
      (row) => row.key === task.key && row.sessionId === task.sessionId,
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

export function modelChangeWords(patch: TaskModelPatch, scrub = (text: string) => text): string {
  if (patch.model === null) return "Using the bot's own model and effort.";
  if (patch.model !== undefined) return `Model changed to ${scrub(patch.model)}`;
  return `Effort changed to ${patch.thinkingLevel ? levelWord(scrub(patch.thinkingLevel)) : OWN}`;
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
