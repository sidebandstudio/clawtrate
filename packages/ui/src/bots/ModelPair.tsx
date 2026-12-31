// Model and effort, side by side (bots.md section 9): the models the agent
// lists, unavailable ones shown and disabled, and the levels it lists for the
// chosen model; a model with none has no Effort. The last row takes a model id
// typed in. "Refresh" asks the agents to look for their models again, on a
// person's press only, and says once what changed (#565).

import {
  DEFAULT_MODEL,
  gatewayStamp,
  MAX_MODEL_ID_CHARS,
  modelIdProblem,
  type AccountsState,
  type CatalogModel,
  type ConnectionState,
  type ModelRefresh,
  type WorkMachine,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState } from "react";
import { composing } from "../held-keys.ts";
import { useBridge } from "../bridge.tsx";
import { machineName } from "../format.ts";
import { Select, type SelectRow } from "./parts.tsx";
import { EFFORT_LABEL, levelWord, modelNote, modelsOf, providerName } from "./words.ts";
import { WORKS_ON_WORDS } from "./works-on-words.ts";

/** One Refresh, as this screen holds it: under way, or what it found. */
export type HeldRefresh = { status: "looking" } | ModelRefresh;

/**
 * What a screen's held answer belongs to: the provider, and the connection it was asked on
 * (its address, its identity, the host's target and the time it connected). Empty while the
 * screen doesn't show the pair. An answer asked under one key is never shown under another.
 */
export function heldKey(provider: string, connection: ConnectionState, shown: boolean): string {
  const stamp = gatewayStamp(connection);
  return shown
    ? [
        provider,
        connection.status,
        connection.gatewayUrl ?? "",
        stamp.gatewayId ?? "",
        stamp.target,
        connection.connectedAt ?? "",
      ].join(" ")
    : "";
}

/** What Refresh finds of a bot's machine that isn't connected, which can't be asked; else null. */
export const awayRefresh = (machine: WorkMachine | undefined): ModelRefresh | null =>
  machine?.connected === false
    ? { status: "error", error: WORKS_ON_WORDS.notConnected(machine.name) }
    : null;

/** How long a machine's models get to be read before a menu says that they aren't known. */
export const MODELS_READ_MS = 600;

/**
 * Under the model menu of a bot whose machine's models aren't known here: whose are shown. They may
 * be on their way as the page opens, so the line waits a moment, and then fades in.
 */
export function ModelsUnknown({
  machine,
  connection,
}: {
  machine: WorkMachine;
  connection: ConnectionState;
}) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), MODELS_READ_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!waited) return null;
  return (
    <p className="b-hint b-late" data-testid="models-unknown">
      {WORKS_ON_WORDS.noModels(machine.name, machineName(connection))}
    </p>
  );
}

/**
 * A screen's Refresh (#565): one at a time, on a press. The rows it found reach the menu through
 * the accounts; what changed is this screen's, held only while the screen shows the pair for the
 * provider, account and connection it was asked on (`shown` false, or the screen going, drops it).
 */
export function useModelList(
  provider: string,
  account: string | null,
  connection: ConnectionState,
  shown: boolean,
  /** The machine the bot works on: its programs are asked, and only while it is connected. */
  machine?: WorkMachine,
) {
  const bridge = useBridge();
  const [refresh, setRefresh] = useState<HeldRefresh | null>(null);
  const stamp = gatewayStamp(connection);
  // An account's id starts with its provider's.
  const on = machine ? `${machine.id} ${machine.connected}` : "";
  const key = heldKey(`${on} ${account ?? provider}`, connection, shown);
  // What was held, or still on its way, goes with the account or connection it was for, the
  // machine's own included: that it isn't connected is said only while it isn't.
  const [heldFor, setHeldFor] = useState(key);
  if (heldFor !== key) {
    setHeldFor(key);
    setRefresh(null);
  }
  // Only the newest ask's answer is taken: none from before a change, or after the screen goes.
  const refreshes = useRef(0);
  useEffect(() => {
    refreshes.current += 1;
  }, [key]);
  useEffect(
    () => () => {
      refreshes.current += 1;
    },
    [],
  );
  const lookAgain = () => {
    if (refresh?.status === "looking" || key === "") return;
    const away = awayRefresh(machine);
    if (away !== null) return setRefresh(away);
    const n = ++refreshes.current;
    const keep = (next: HeldRefresh) => {
      if (n === refreshes.current) setRefresh(next);
    };
    setRefresh({ status: "looking" });
    bridge
      .invoke({
        type: "refreshModels",
        provider,
        ...(account && { account }),
        ...(machine && { machine: machine.id }),
        stamp,
      })
      .then(keep, (error: unknown) =>
        keep({ status: "error", error: error instanceof Error ? error.message : String(error) }),
      );
  };
  return {
    /** The last Refresh: under way, or what it found; null when none was pressed. */
    refresh,
    lookAgain,
  };
}

export type ModelListHandle = ReturnType<typeof useModelList>;

/** The chosen model's row, if the agent lists it. */
export function rowFor(
  accounts: AccountsState,
  provider: string | null,
  model: string | null,
): CatalogModel | undefined {
  if (!provider || model === null) return undefined;
  return modelsOf(accounts, provider).find((m) => m.id === model);
}

/**
 * What the menu lists for a provider: the agent's models, and the chosen model pinned first when
 * they don't have it, so it always has a checked row. `choiceOnly`: the agent runs only on a model
 * chosen, so its own pick isn't one to choose.
 */
export function modelMenu(
  accounts: AccountsState,
  provider: string,
  model: string | null,
  choiceOnly = false,
) {
  const all = modelsOf(accounts, provider);
  const picker = choiceOnly ? all.filter((each) => each.id !== DEFAULT_MODEL) : all;
  const row: CatalogModel | undefined = picker.find((m) => m.id === model);
  return {
    picker,
    pinned: model !== null && row === undefined ? model : null,
    row,
  };
}

/** A menu item's name, as a screen reader says it: its label, else its text. */
/** A menu item as a screen reader tells it apart: its role and its name. */
const itemName = (item: HTMLElement) =>
  `${item.getAttribute("role") ?? ""}\n${item.getAttribute("aria-label") ?? item.textContent ?? ""}`;

/** Names in a sentence: "a", "a and b", "a, b and c", and "and 3 more" past the names given. */
export function namesLine(names: string[], count: number): string {
  const rest = count - names.length;
  const all = rest > 0 ? [...names, `${rest.toLocaleString("en-US")} more`] : names;
  if (all.length <= 1) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** What a Refresh found, in plain words (#565): the new models by name, the first few and a
 * count, and the ones no longer listed; else "Nothing new". */
export function refreshLine(result: ModelRefresh): string {
  if (result.status === "error") return `Couldn't refresh: ${result.error}`;
  const found: string[] = [];
  if (result.addedCount > 0) found.push(`New: ${namesLine(result.added, result.addedCount)}.`);
  if (result.removedCount > 0)
    found.push(`No longer listed: ${namesLine(result.removed, result.removedCount)}.`);
  return found.length > 0 ? found.join(" ") : "Nothing new.";
}

/**
 * A typed model id, or why it can't be one, under the rule the bridge applies to every model id
 * (`modelIdProblem`). OpenCode needs the vendor prefix even when the vendor is OpenCode itself.
 */
export function typedModel(text: string, provider: string): { id: string } | { error: string } {
  let id = text.trim();
  if (provider !== "opencode" && id.startsWith(`${provider}/`)) id = id.slice(provider.length + 1);
  switch (modelIdProblem(id)) {
    case "empty":
      return { error: "Type a model id." };
    case "long":
      return { error: `A model id is at most ${MAX_MODEL_ID_CHARS} characters.` };
    case "control":
      return { error: "A model id can't hold control characters." };
    case "space":
      return { error: "A model id has no spaces and no @." };
    case "pattern":
      return { error: "A model id can't hold *." };
    case null:
      return { id };
  }
}

export function ModelPair({
  accounts,
  provider,
  list,
  model,
  effort,
  savedEffort,
  disabled,
  onModel,
  onEffort,
  placeholder,
  choiceOnly = false,
  modelLabelShown = true,
  held,
  noteId,
  announce,
}: {
  accounts: AccountsState;
  provider: string;
  /** This screen's Refresh (`useModelList`). */
  list: ModelListHandle;
  model: string | null;
  /** The effort as the screen resolved it from the model's row: what it shows and what it sends. */
  effort: string | null;
  /** In Settings, choosing the displayed fallback replaces a level the model dropped. */
  savedEffort?: string | null;
  disabled: boolean;
  /** The model's row, when the agent lists it: its levels decide the effort. */
  onModel: (model: string, row: CatalogModel | undefined) => void;
  onEffort: (effort: string) => void;
  /** Shown while no model is chosen: "Choose". */
  placeholder?: string;
  /** The agent runs only on a model chosen (`BotBinding.modelChoice`): "OpenCode picks" isn't offered. */
  choiceOnly?: boolean;
  /** False where a heading above already names Model: the select shows its value alone. */
  modelLabelShown?: boolean;
  /** Why the bot can't have a model marked `noGoogle` (`Bot.google`); none for most. */
  held?: string | undefined;
  /** The id under which the screen shows the chosen model's note itself, in a place of its own. */
  noteId?: string;
  /** The screen's polite announcer: what a Refresh found is said there once. */
  announce: (text: string) => void;
}) {
  const menu = modelMenu(accounts, provider, model, choiceOnly);
  const who = providerName(provider);
  // What to know of the chosen model stays in view: it may be one nobody picked from the menu.
  const known = menu.row?.note;
  const ownId = useId();
  const knownId = noteId ?? ownId;
  const found = list.refresh;
  // A model goes by its name where it has one.
  const shownName = (each: CatalogModel) => each.name || each.id;
  const isHeld = (each: CatalogModel) => held !== undefined && each.noGoogle === true;
  // What a Refresh found: one line under the row. Nothing before a press, so the menu at rest has
  // no paragraph.
  const said = found && found.status !== "looking" ? refreshLine(found) : null;

  // The field for a model id typed in (section 9), and the last id it chose.
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [typedError, setTypedError] = useState<string | null>(null);
  const [typedId, setTypedId] = useState<string | null>(null);
  const pairRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const saidFor = useRef<HeldRefresh | null>(null);
  // The menu item a person last moved focus to, by its name: a focus event marks each move they
  // make, and none comes when rows change under focus.
  const focusedItem = useRef<string | null>(null);
  useEffect(() => {
    // Only a new answer is said: not the same one again when the words around it change.
    if (said === null || saidFor.current === found) return;
    saidFor.current = found;
    announce(said);
    // Rows the answer added or removed above the item a person was on would otherwise put another
    // under focus: focus goes back to that item, Refresh or one they moved to while it looked,
    // and the line under Refresh comes into view on a short screen.
    const items = [
      ...(pairRef.current?.querySelectorAll<HTMLElement>('[role="menu"] .menu-item') ?? []),
    ];
    const item = items.find((each) => itemName(each) === focusedItem.current);
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (!item || (!lost && !pairRef.current?.contains(active))) return;
    item.focus();
    if (focusedItem.current === "menuitem\nRefresh")
      item.closest("li")?.nextElementSibling?.scrollIntoView?.({ block: "nearest" });
  }, [found, said, announce]);
  // On a phone the field and its buttons can open below the fold.
  useEffect(() => {
    if (typing) fieldRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [typing]);
  const backToSelect = () =>
    pairRef.current?.querySelector<HTMLElement>('[data-testid="model-select"]')?.focus();
  const stopTyping = () => {
    setTyping(false);
    setText("");
    setTypedError(null);
  };
  // Another provider: what was typed for the last one, its error and its note go.
  const [typedFor, setTypedFor] = useState(provider);
  if (typedFor !== provider) {
    setTypedFor(provider);
    stopTyping();
    setTypedId(null);
  }
  const takeTyped = () => {
    const result = typedModel(text, provider);
    if ("error" in result) return setTypedError(result.error);
    // An id the menu lists is that row: one the picker disables can't be had by typing it.
    const listed = menu.picker.find((m) => m.id === result.id);
    if ((listed && !listed.available) || (choiceOnly && result.id === DEFAULT_MODEL))
      return setTypedError("Not available");
    if (listed && isHeld(listed)) return setTypedError(held ?? "Not available");
    backToSelect();
    stopTyping();
    setTypedId(result.id);
    onModel(result.id, listed);
  };

  const rows: SelectRow[] = [];
  const looking = found?.status === "looking";
  rows.push({
    label: "Refresh",
    note: looking ? "Looking…" : "Look for new models",
    ...(looking ? { disabled: true } : {}),
    ...(said ? { line: said } : {}),
    onSelect: () => list.lookAgain(),
  });
  rows.push({
    label: "Use another model…",
    note: "Type its id",
    close: "on",
    onSelect: () => setTyping(true),
  });

  const levels = menu.row?.levels ?? [];
  // A model with no levels has no Effort control: Model takes the row.
  const noEffort = levels.length === 0;
  const replace = savedEffort != null && effort !== null && savedEffort !== effort;
  return (
    <>
      <div
        className="b-pair"
        data-alone={noEffort || undefined}
        ref={pairRef}
        onFocus={(event) => {
          const item =
            event.target instanceof HTMLElement ? event.target.closest(".menu-item") : null;
          if (item instanceof HTMLElement) focusedItem.current = itemName(item);
        }}
      >
        <Select
          label="Model"
          labelShown={modelLabelShown}
          value={model ?? placeholder ?? "Choose"}
          choices={[
            ...(menu.pinned ? [{ value: menu.pinned, label: menu.pinned }] : []),
            ...menu.picker.map((each) => {
              const note = modelNote(each, held);
              return {
                value: each.id,
                label: shownName(each),
                disabled: !each.available || isHeld(each),
                ...(note === undefined ? {} : { note }),
              };
            }),
          ]}
          roomy={menu.picker.some((each) => each.note !== undefined || isHeld(each))}
          rows={rows}
          onChoose={(next) => {
            stopTyping();
            onModel(
              next,
              menu.picker.find((m) => m.id === next),
            );
          }}
          onKeep={stopTyping}
          disabled={disabled}
          testId="model-select"
          {...(known === undefined ? {} : { describedBy: knownId })}
        />
        {!noEffort && (
          <Select
            label={EFFORT_LABEL}
            value={levels.length > 0 && effort ? effort : "Not offered"}
            choices={levels.map((level) => ({ value: level, label: levelWord(level) }))}
            onChoose={onEffort}
            {...(replace && { onKeep: () => onEffort(effort) })}
            disabled={disabled || levels.length === 0}
            testId="effort-select"
          />
        )}
      </div>
      {known !== undefined && noteId === undefined && (
        <p className="b-hint" id={knownId} data-testid="model-note">
          {known}
        </p>
      )}
      {typing && !disabled && (
        <div className="b-model-typed" data-testid="model-typed" ref={fieldRef}>
          <label className="b-field">
            <span>Model id</span>
            <input
              className="input"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={text}
              aria-invalid={typedError ? true : undefined}
              aria-describedby={typedError ? "b-model-typed-error" : "b-model-typed-hint"}
              data-testid="model-id"
              onChange={(event) => {
                setText(event.target.value);
                setTypedError(null);
              }}
              onKeyDown={(event) => {
                if (composing(event)) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  takeTyped();
                } else if (event.key === "Escape") {
                  // Escape belongs to the field first, not the dialog around it.
                  event.preventDefault();
                  event.stopPropagation();
                  backToSelect();
                  stopTyping();
                }
              }}
            />
          </label>
          {typedError ? (
            <p className="b-field-error" id="b-model-typed-error" role="alert">
              {typedError}
            </p>
          ) : (
            <p className="b-hint" id="b-model-typed-hint">
              As {who} names it.
            </p>
          )}
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="primary"
              onClick={takeTyped}
            >
              Use
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                stopTyping();
                backToSelect();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {typedId !== null && typedId === model && menu.row === undefined && !typing && (
        <p className="b-hint" data-testid="model-typed-line">
          {typedId} was typed in.
        </p>
      )}
    </>
  );
}
