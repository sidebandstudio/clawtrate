// What a bot's new tasks and routines run on (#6567): its own model, by name, with the one its agent
// picks today where the agent chooses; and the way to change it where a routine is made. The choice
// is the bot's: a routine keeps none of its own.

import {
  DEFAULT_MODEL,
  modelsThere,
  parseModelRef,
  withModelsOf,
  type Bot,
  type CatalogModel,
  type ClawtrateState,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { refusalWords } from "../live.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { ModelPair, rowFor, useModelList } from "./ModelPair.tsx";
import { effortFor, providerName, todayNote } from "./words.ts";

export const BOTS_MODEL_WORDS = {
  change: "Change model",
  forAll: (bot: string) =>
    `This is ${bot}’s model. A change here is for all of ${bot}’s tasks and routines without their own.`,
  own: "The task it runs in has a model of its own.",
  choose: (bot: string) => `${bot} needs a model.`,
  failed: (bot: string, why: string) => `Couldn’t change ${bot}’s model: ${why}`,
} as const;

/** A model by its name, and the one it is today where the agent picks and that is known. */
export const modelWords = (
  provider: string,
  model: string,
  row: CatalogModel | undefined,
  todayKnown = true,
) =>
  [
    row?.name || (model === DEFAULT_MODEL ? `${providerName(provider)} picks` : model),
    ...(todayKnown && row?.today ? [todayNote(row.today)] : []),
  ].join(" · ");

/** What the engine has `bot` on, with the models offered to it; null until its subscription is read. */
export function botsModel({ accounts, workMachines }: ClawtrateState, bot: Bot) {
  const binding = accounts.bindings.find((each) => each.botId === bot.id);
  if (!binding?.provider) return null;
  const { provider } = binding;
  const there = modelsThere(workMachines, bot.worksOn, provider);
  const offered = withModelsOf(accounts, binding.account, there);
  // One that doesn't count where the bot runs now is none: it is to be chosen.
  const model = binding.modelChoice === "needed" ? null : binding.model;
  // Until the machine it works on says its models, the ones offered are another's: what the agent
  // picks there today isn't known.
  const todayKnown = bot.worksOn === undefined || there !== undefined;
  return { binding, provider, offered, model, row: rowFor(offered, provider, model), todayKnown };
}

/** In the routine editor: what the routine runs on, and its bot's own picker. */
export function RoutineModel({
  state,
  bot,
  taskKey,
}: {
  state: ClawtrateState;
  bot: Bot;
  /** The task a routine that keeps one runs in, once it has. */
  taskKey: string | undefined;
}) {
  const bridge = useBridge();
  const { connection, accounts, workMachines = [] } = state;
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  // The menu takes the place of the button that opened it, and its focus.
  useEffect(() => {
    if (open) field.current?.querySelector<HTMLElement>('[data-testid="model-select"]')?.focus();
  }, [open]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const on = botsModel(state, bot);
  const list = useModelList(
    on?.provider ?? "",
    on?.binding.account ?? null,
    connection,
    open,
    workMachines.find((each) => each.id === bot.worksOn),
  );
  const task = state.tasksByBot[bot.id]?.find((each) => each.key === taskKey);
  // A task this device hasn't read may have a model of its own: nothing is said of it.
  if (on === null || (taskKey !== undefined && task === undefined)) return null;
  const { binding, provider, offered, model, row, todayKnown } = on;
  const own = task?.modelOverride;
  const kept = own === undefined ? undefined : (parseModelRef(own)?.model ?? own);
  const shown = kept ?? model;
  const live = connection.status === "connected" && connection.canManage;
  const save = async (next: string, effort: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await bridge.invoke({
        ...{ type: "setBotModel", botId: bot.id, model: next, effort },
        shownEffort: binding.effort,
        stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
      });
    } catch (failure) {
      const why = failure instanceof Error ? failure.message : String(failure);
      setError(BOTS_MODEL_WORDS.failed(bot.name, refusalWords(why)));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="r-field r-model" data-testid="routine-model" ref={field}>
      <span className="r-label">Model</span>
      {(!open || kept !== undefined) && (
        <div className="r-inline">
          <p className="r-locked">
            {shown === null
              ? BOTS_MODEL_WORDS.choose(bot.name)
              : modelWords(provider, shown, rowFor(offered, provider, shown), todayKnown)}
          </p>
          {live && kept === undefined && (
            <button type="button" className="button" data-size="sm" onClick={() => setOpen(true)}>
              {BOTS_MODEL_WORDS.change}
            </button>
          )}
        </div>
      )}
      {kept !== undefined && <p className="r-hint">{BOTS_MODEL_WORDS.own}</p>}
      {open && kept === undefined && (
        <>
          <ModelPair
            accounts={offered}
            provider={provider}
            list={list}
            model={model}
            effort={effortFor(row, binding.effort)}
            disabled={!live || saving}
            choiceOnly={binding.modelChoice !== undefined}
            modelLabelShown={false}
            placeholder="Choose"
            held={bot.google?.choice}
            announce={setSaid}
            onModel={(next, nextRow) => void save(next, effortFor(nextRow, binding.effort))}
            onEffort={(effort) => model !== null && void save(model, effort)}
          />
          <p className="r-hint">{BOTS_MODEL_WORDS.forAll(bot.name)}</p>
          <p className="visually-hidden" role="status">
            {said}
          </p>
        </>
      )}
      {error && (
        <p className="r-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
