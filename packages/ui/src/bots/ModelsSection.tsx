// Settings › OpenClaw › Models (docs/design/gateway-settings.md sections 3 and 4.1): the default model every bot
// uses and the account it runs on, its backup models and the thinking level. A change applies at
// once, read back against the value this device wrote, with "Put back <earlier value>" while the
// setting still holds it (section 6). A change that restarts OpenClaw waits for one press
// (section 7). Writes go through the accounts engine, which reads and writes the models already.

import {
  gatewayBotHidden,
  MAX_FALLBACKS,
  MAX_OPAQUE_ID_CHARS,
  resolveDefaultsModel,
  usableDefaultsAccount,
  defaultsCut,
  PUT_BACK_CUT,
  type DefaultsBackupEdit,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type DefaultsChange,
  type DefaultsValues,
  type HostInfo,
} from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { AdminBar, GrantedBar, useGranted } from "./parts.tsx";
import { accountName, accountParts, providerName } from "./words.ts";
import type { SectionView } from "./AccountsSection.tsx";

/** A model reference as a person reads it: the model's name, and the account it runs on. */
export function modelWords(ref: string | null, accounts: AccountsState, backup = false): string {
  const parsed = resolveDefaultsModel(ref, accounts.models);
  if (!parsed) return ref ?? "None";
  const model = accounts.models.find(
    (m) => m.provider === parsed.provider && m.id === parsed.model,
  );
  const name = model?.name ?? parsed.model;
  const account =
    !backup && parsed.account ? accounts.accounts.find((a) => a.id === parsed.account) : null;
  if (account) return `${name}, on ${accountName(account, accounts)}`;
  return `${name}, ${providerName(parsed.provider)}`;
}

/**
 * Accounts' "Default model" row, once the defaults are read: the model's name, with its account's
 * label when that has one, else its provider. Never an account's id: an unlabeled account's id
 * stays on the Default model page.
 */
export function defaultModelName(accounts: AccountsState): string | null {
  if (!accounts.defaults) return null;
  const ref = accounts.defaults.primary;
  const parsed = resolveDefaultsModel(ref, accounts.models);
  if (!parsed) return ref === null ? "None" : null;
  const model = accounts.models.find(
    (m) => m.provider === parsed.provider && m.id === parsed.model,
  );
  const account = parsed.account ? accounts.accounts.find((a) => a.id === parsed.account) : null;
  const label = account ? accountParts(account, accounts).label : null;
  return `${model?.name ?? parsed.model}, ${label ? `on ${label}` : providerName(parsed.provider)}`;
}

/** Why an indirect backup list can't be changed here, by where OpenClaw takes it from. */
export function backupsFromWords(kind: "file" | "variable" | "other"): string {
  return kind === "file"
    ? "These backups can't be changed here: OpenClaw's settings include another file."
    : kind === "variable"
      ? "These backups can't be changed here: OpenClaw fills them in from a variable."
      : "These backups can't be changed here: OpenClaw's settings don't write them as a list.";
}

/** Models writes from this UI restart on either supported gateway when reload is off. */
export function restartWords(restart: boolean): { line: string; button: string } {
  return restart
    ? { line: "A restart interrupts running tasks.", button: "Save and restart" }
    : { line: "", button: "Save" };
}

const FIELD_NAMES: Record<keyof DefaultsValues, string> = {
  primary: "Default model",
  fallbacks: "Backup models",
  thinking: "Thinking",
};

/** One setting's value as a person reads it. */
function valueWords(
  field: keyof DefaultsValues,
  values: DefaultsValues,
  accounts: AccountsState,
): string {
  const value = values[field];
  if (field === "primary") return modelWords((value as string | null) ?? null, accounts);
  if (field === "fallbacks") {
    const list = (value as string[] | null) ?? [];
    return list.length === 0
      ? "none"
      : list.map((ref) => modelWords(ref, accounts, true)).join(", then ");
  }
  return (value as string | null) ?? "the model's own";
}

/** The line a change leaves, as `section 6` and `section 7` word it. */
export function changeLine(change: DefaultsChange, accounts: AccountsState): string {
  const field = change.backupEdit
    ? "fallbacks"
    : ((Object.keys(change.after)[0] ?? "primary") as keyof DefaultsValues);
  const name = FIELD_NAMES[field];
  const after = valueWords(field, change.after, accounts);
  switch (change.status) {
    case "held":
      return restartWords(change.restart).line;
    case "saving":
      return `Saving ${name.toLowerCase()}…`;
    case "restarting":
      return `OpenClaw is restarting to apply ${name.toLowerCase()}.`;
    case "saved":
      return `${name} ${field === "fallbacks" ? "are" : "is"} now ${after}.`;
    case "changedSince":
      if (field === "fallbacks")
        return "OpenClaw reported different model settings. Review the current models before saving.";
      return `Changed on another device since: ${name.toLowerCase()} is now ${valueWords(field, change.current ?? {}, accounts)}.`;
    case "notApplied":
      return "Saved. OpenClaw hasn't applied it yet.";
    case "unconfirmed":
      return "Clawtrate couldn't confirm whether OpenClaw applied the change.";
    case "failed":
      return change.error ?? "That change wasn't saved.";
  }
}

export function useModelsSection({
  accounts,
  bots,
  connection,
  info,
  announce,
  toNav,
  showGatewayBot = false,
}: {
  accounts: AccountsState;
  bots: readonly Bot[];
  /** "Show the gateway's own bot" (Advanced): otherwise it is left out, as in every bot list. */
  showGatewayBot?: boolean;
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  toNav: ReactNode;
}): SectionView {
  const bridge = useBridge();
  const granted = useGranted(connection);
  const admin = connection.canAdmin && !info.readOnly;
  // Where the values shown were read: a change made from them goes only to that gateway.
  const shownOn = accounts.readOn ?? shownStamp(connection);
  const [busy, setBusy] = useState(false);
  /** The held change the person set aside with Cancel, by when it was held. */
  const [setAside, setSetAside] = useState<number | null>(null);
  /**
   * A command refused before the engine recorded it (another gateway here, or a value it
   * refuses), with the change shown when it was pressed: shown until the engine records another.
   */
  const [refused, setRefused] = useState<{ text: string; over: number | null } | null>(null);
  const defaults = accounts.defaults;
  const change = accounts.defaultsChange;

  // Busy from the press: waiting for the gateway to name itself is part of the save.
  const run = async (command: () => Promise<Parameters<typeof bridge.invoke>[0]>) => {
    const over = change?.at ?? null;
    setBusy(true);
    setRefused(null);
    try {
      await bridge.invoke(await command());
    } catch (error) {
      // What the engine recorded in `defaultsChange` is said by its line; this is for the rest.
      setRefused({ text: error instanceof Error ? error.message : String(error), over });
    } finally {
      setBusy(false);
    }
  };
  const set = async (values: DefaultsValues, edit?: DefaultsBackupEdit, changeId?: string) => {
    setSetAside(null);
    await run(async () => ({
      type: "setModelDefaults",
      values,
      restart: changeId !== undefined,
      ...(edit ? { edit } : {}),
      ...(changeId ? { changeId } : {}),
      stamp: await screenStamp(bridge, shownOn),
    }));
  };
  const putBackRestarts = defaults?.reloadOff === true || change?.restart === true;
  const putBack = async () => {
    if (!change?.id) return;
    const changeId = change.id;
    await run(async () => ({
      type: "putBackModelDefaults",
      changeId,
      restart: putBackRestarts,
      stamp: await screenStamp(bridge, shownOn),
    }));
  };

  const shared = accounts.accounts.filter(
    (account) =>
      !account.keptBy &&
      usableDefaultsAccount(account.status) &&
      accounts.defaultModelAccounts?.includes(account.id),
  );
  const choices = shared.flatMap((account) =>
    accounts.models
      .filter((model) => model.provider === account.provider && model.available)
      .map((model) => ({
        ref: `${model.provider}/${model.id}@${account.id}`,
        words: `${model.name ?? model.id} · ${accountName(account, accounts)}`,
      })),
  );
  const options = (current: string | null) => {
    const listed = choices.some((c) => c.ref === current);
    return (
      <>
        {current !== null && !listed && (
          <option value={current}>{modelWords(current, accounts)}</option>
        )}
        {choices.map((c) => (
          <option key={c.ref} value={c.ref}>
            {c.words}
          </option>
        ))}
      </>
    );
  };
  const primary = resolveDefaultsModel(defaults?.primary ?? null, accounts.models);
  const levels =
    accounts.models.find((m) => m.provider === primary?.provider && m.id === primary?.model)
      ?.levels ?? [];
  const fallbacks = defaults?.fallbacks ?? [];
  const longBackups = fallbacks.length > MAX_FALLBACKS || defaults?.backupsUnread === true;
  // OpenClaw takes the list from a file or a variable: an edit would replace what it points to.
  const backupsFrom = defaults?.backupsFrom ?? null;
  const fixedBackups = longBackups || backupsFrom !== null;
  const backupChoiceModels = fixedBackups
    ? []
    : accounts.models.filter((model) => {
        if (!model.available || !shared.some((account) => account.provider === model.provider))
          return false;
        if (primary?.provider === model.provider && primary.model === model.id) return false;
        return !fallbacks.some((ref) => {
          const parsed = resolveDefaultsModel(ref, accounts.models);
          return parsed?.provider === model.provider && parsed.model === model.id;
        });
      });
  const disabled = !admin || busy || defaults === null;

  const line =
    refused && refused.over === (change?.at ?? null) && change?.status !== "held" ? (
      <div className="b-models-line" role="status" data-status="failed">
        <span>{refused.text}</span>
      </div>
    ) : change && !(change.status === "held" && setAside === change.at) ? (
      <div className="b-models-line" role="status" data-status={change.status}>
        {change.status !== "held" && <span>{changeLine(change, accounts)}</span>}
        {change.status === "held" && (
          <>
            {refused && refused.over === change.at && <span>{refused.text}</span>}
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              disabled={!admin || busy || !change.id}
              onClick={() => void set({}, undefined, change.id)}
            >
              {change.putBack ? "Put back and restart" : restartWords(change.restart).button}
            </button>
            <button
              type="button"
              className="button"
              data-variant="quiet"
              data-size="sm"
              disabled={busy}
              onClick={() => {
                setSetAside(change.at);
                announce("Not changed");
              }}
            >
              Cancel
            </button>
            {change.restart && (
              <span className="b-models-restart-note">{restartWords(true).line}</span>
            )}
          </>
        )}
        {change.status === "saved" &&
          change.id &&
          change.canPutBack !== false &&
          defaultsCut(change, "before") && <span>{PUT_BACK_CUT}</span>}
        {change.status === "saved" &&
          change.id &&
          change.canPutBack !== false &&
          !defaultsCut(change, "before") &&
          (!fixedBackups || !("fallbacks" in change.before)) && (
            <>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                disabled={!admin || busy}
                onClick={() => void putBack()}
              >
                Put back{" "}
                {valueWords(
                  (Object.keys(change.before)[0] ?? "primary") as keyof DefaultsValues,
                  change.before,
                  accounts,
                )}
                {putBackRestarts ? " and restart" : ""}
              </button>
              {putBackRestarts && (
                <span className="b-models-restart-note">{restartWords(true).line}</span>
              )}
            </>
          )}
      </div>
    ) : null;

  const body = (
    <div className="b-models">
      {defaults === null ? (
        accounts.status === "error" ? (
          // The heading's words alone: the gateway's own sentence isn't for a person and can carry a
          // path (#1292).
          <div className="b-actions" data-testid="models-failed">
            <p className="b-hint" style={{ margin: 0 }}>
              Couldn't load the gateway's accounts
            </p>
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => void bridge.send({ type: "refreshAccounts" })}
            >
              Try again
            </button>
          </div>
        ) : (
          <p className="b-hint">Reading the models…</p>
        )
      ) : (
        <>
          <h4 className="b-group">For every bot</h4>
          {/* One card, three rows: each setting's name, and its control at the right (rule 12). */}
          <div className="b-models-every">
            <div className="b-models-row">
              <span className="b-models-row-name">
                <span id="models-default-label">Default model</span>
                <InfoTip id="models-default-note" about="Default model" />
              </span>
              <select
                className="input"
                aria-labelledby="models-default-label"
                aria-describedby="models-default-note"
                value={defaults.primary ?? ""}
                disabled={disabled}
                onChange={(event) => void set({ primary: event.target.value })}
              >
                {defaults.primary === null && <option value="">None</option>}
                {options(defaults.primary)}
              </select>
            </div>
            <InfoCard id="models-default-note">
              What a bot uses unless it has a model of its own.
            </InfoCard>
            <div className="b-models-row">
              <span className="b-models-row-name">
                <span id="b-models-backups">If it can't answer</span>
                <InfoTip id="models-backups-note" about="If it can't answer" />
              </span>
              {!fixedBackups && (
                <select
                  className="input"
                  aria-label="Add a backup model"
                  value=""
                  disabled={disabled || fallbacks.length >= MAX_FALLBACKS}
                  onChange={(event) =>
                    event.target.value &&
                    void set({}, { operation: "add", model: event.target.value })
                  }
                >
                  <option value="">
                    {fallbacks.length === 0 ? "Add a backup model" : "Add another"}
                  </option>
                  {backupChoiceModels.map((model) => {
                    const ref = `${model.provider}/${model.id}`;
                    return (
                      <option key={ref} value={ref}>
                        {model.name ?? model.id} · {providerName(model.provider)}
                      </option>
                    );
                  })}
                </select>
              )}
              <InfoCard id="models-backups-note">
                Bots that use the default model try these in order using their own accounts.
              </InfoCard>
              {longBackups && (
                <span className="b-hint">
                  Lists with more than 16 backup models can't be edited here.
                </span>
              )}
              {backupsFrom && (
                <span className="b-hint">
                  {backupsFromWords(backupsFrom.kind)}
                  {backupsFrom.from !== null && (
                    <InfoTip
                      id="models-backups-from"
                      about="where these backups come from"
                      describes={false}
                    />
                  )}
                </span>
              )}
              {backupsFrom?.from != null && (
                <InfoCard id="models-backups-from">
                  {backupsFrom.kind === "file" ? "Included file: " : "Variable: "}
                  {backupsFrom.from}
                </InfoCard>
              )}
              <ul
                className="b-models-backups"
                aria-labelledby="b-models-backups"
                aria-describedby="models-backups-note"
              >
                {fallbacks.map((ref, index) => (
                  <li key={`${index}:${ref}`}>
                    <span>{modelWords(ref, accounts, true)}</span>
                    {admin && !fixedBackups && ref.length <= MAX_OPAQUE_ID_CHARS && (
                      <button
                        type="button"
                        className="button"
                        data-variant="quiet"
                        data-size="sm"
                        disabled={disabled}
                        aria-label={`Remove ${modelWords(ref, accounts, true)} from the backups`}
                        onClick={() => void set({}, { operation: "remove", model: ref })}
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            {(levels.length > 0 || defaults.thinking !== null) && (
              <label className="b-models-row">
                <span className="b-models-row-name">Thinking</span>
                <select
                  className="input"
                  value={defaults.thinking ?? ""}
                  disabled={disabled}
                  onChange={(event) => void set({ thinking: event.target.value || null })}
                >
                  <option value="">The model's own</option>
                  {defaults.thinking !== null && !levels.includes(defaults.thinking) && (
                    <option value={defaults.thinking}>{defaults.thinking}</option>
                  )}
                  {levels.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {line}
          <h4 className="b-group">Each bot</h4>
          <ul className="facts b-models-bots">
            {bots
              .filter((bot) => !gatewayBotHidden(bot, bots, showGatewayBot))
              .map((bot) => {
                const binding = accounts.bindings.find((b) => b.botId === bot.id);
                const own = binding?.primary ?? null;
                return (
                  <li key={bot.id}>
                    <span className="b-models-bot">{bot.name}</span>
                    <span className="b-open-value">
                      <span>
                        {binding?.mode === "waiting"
                          ? "Waiting for the gateway to apply a change"
                          : binding?.mode === "default-model" && !own
                            ? `The default: ${modelWords(defaults.primary, accounts)}`
                            : own
                              ? modelWords(own, accounts)
                              : "Model unavailable"}
                      </span>
                    </span>
                  </li>
                );
              })}
          </ul>
        </>
      )}
    </div>
  );

  const foot = granted ? (
    <GrantedBar />
  ) : admin ? null : (
    <AdminBar connection={connection} info={info} need="Changing the models needs admin access." />
  );
  return { title: "Models", back: toNav, body, foot };
}
