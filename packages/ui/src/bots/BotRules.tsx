// A bot's rules, on the engine: the Permissions group's Rules row, and its page, where a person
// adds and removes what the engine stops the bot from doing, chooses the only files it may change,
// sees whether each rule holds, and takes back an "Always allow" (`rule-words.ts`, the same words
// as the iPhone's).

import type {
  AllowedAction,
  Bot,
  BotRulesChange,
  ClawtrateBridge,
  WorkspaceEntry,
  WorkspacePage,
} from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AllowedList } from "./AllowedList.tsx";
import { StateDot } from "./parts.tsx";
import {
  ALLOWED_LABEL,
  allowedLead,
  ONLY_FILES_LABEL,
  ONLY_FILES_LINE,
  RULES_APART,
  RULES_LABEL,
  ruleChoices,
  ruleRows,
  rulesLead,
  rulesSummary,
  toolsLater,
  withOnlyFiles,
  withRule,
} from "./rule-words.ts";

const folderStarts = new WeakMap<ClawtrateBridge, Set<(page: WorkspacePage) => void>>();

/** Hear of each folder's first page this file reads on `bridge`, until the returned stop is called. */
export function onFolderStart(
  bridge: ClawtrateBridge,
  heard: (page: WorkspacePage) => void,
): () => void {
  const set = folderStarts.get(bridge) ?? new Set();
  folderStarts.set(bridge, set.add(heard));
  return () => void set.delete(heard);
}

/**
 * A folder's first page, read outside the Files tab. The engine client keeps one mark per page
 * number for each window, so this read replaces the mark that the Files tab's Show more starts from
 * when both first pages hold as many entries. The Files tab hears of the page, so its next Show
 * more goes on from the names the mark now follows (`useWorkspaceFolder`).
 */
export function readFolderStart(
  bridge: ClawtrateBridge,
  botId: string,
  path: string,
): Promise<WorkspacePage> {
  return bridge.invoke({ type: "listWorkspace", botId, path, offset: 0 }).then((page) => {
    for (const heard of folderStarts.get(bridge) ?? []) heard(page);
    return page;
  });
}

export function RulesRow({
  bot,
  changed,
  onOpen,
}: {
  bot: Bot;
  /** Who last changed a rule, or what it may do without asking. */
  changed: string | null;
  onOpen: () => void;
}) {
  return (
    <dl className="facts b-solo">
      <div>
        <button type="button" className="b-open" data-bs="rules" onClick={onOpen}>
          <span className="b-open-body">
            <span className="b-row-main">
              <span>{RULES_LABEL}</span>
              {changed && <small>{changed}</small>}
            </span>
            <span className="b-open-value" data-testid="bot-rules-summary">
              <span>{rulesSummary(bot.rules)}</span>
            </span>
          </span>
          <ChevronIcon />
        </button>
      </div>
    </dl>
  );
}

const TONES = { ok: "ok", warn: "warn", bad: "danger" } as const;

export function BotRules({
  bot,
  name,
  agent,
  admin,
  changed,
  save,
  remove,
  onBack,
}: {
  bot: Bot;
  name: string;
  /** The bot's agent program (`claude`, `codex`), for its statuses' words. */
  agent: string | null;
  admin: boolean;
  /** Who last changed the rules, and what the bot may do without asking. */
  changed: { rules: string | null; allowed: string | null };
  /** Writes the bot's rules whole, null for none; `said` is announced once they are. */
  save: (rules: BotRulesChange | null, said: string) => Promise<void>;
  /** Takes an action off what the bot does without asking. */
  remove: (action: AllowedAction) => Promise<void>;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  // shortcut: the folder's first page at its top level only; a deeper path waits for a tree picker.
  const [entries, setEntries] = useState<readonly WorkspaceEntry[] | null>(null);
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    readFolderStart(bridge, bot.id, "").then(
      (page: WorkspacePage) => live && setEntries(page.entries),
      () => live && setEntries([]),
    );
    return () => {
      live = false;
    };
  }, [bridge, bot.id]);

  const write = (rules: BotRulesChange | null, said: string) => run(() => save(rules, said));
  const run = (change: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    change().then(
      () => {
        setBusy(false);
        setChoice("");
        setPicked(null);
      },
      (failure: unknown) => {
        setBusy(false);
        setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
  };

  const rows = ruleRows(bot.rules, agent, name);
  const choices = ruleChoices(bot);
  const files = picked ?? bot.rules?.writeOnly ?? [];
  const off = !admin || busy;
  return (
    <>
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to settings"
          onClick={onBack}
        >
          <BackIcon />
        </button>
        <h3 tabIndex={-1} data-bs-focus="">
          {RULES_LABEL}
        </h3>
      </div>
      <p className="b-lead" style={{ textAlign: "left" }}>
        {rulesLead(name)}
      </p>
      <p className="b-hint">{RULES_APART}</p>
      {rows.length > 0 && (
        <ul className="facts b-rules" aria-label={`${name}'s rules`} data-testid="bot-rules">
          {rows.map((row) => (
            <li key={row.key} className="b-row" data-rule={row.key}>
              <span className="b-row-main">
                <span>{row.title}</span>
                <small>{row.detail}</small>
                <span className="b-rule-status">
                  <StateDot tone={TONES[row.tone]} word={row.statusWord} />
                  {row.hint && (
                    <InfoTip id={`rule-why-${row.key}`} about={`${row.title}: ${row.statusWord}`} />
                  )}
                </span>
              </span>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                aria-label={`Remove ${row.title}`}
                disabled={off}
                onClick={() => write(row.without, "Rule removed")}
              >
                Remove
              </button>
              {row.hint && <InfoCard id={`rule-why-${row.key}`}>{row.hint}</InfoCard>}
            </li>
          ))}
        </ul>
      )}
      {changed.rules && <p className="b-hint">{changed.rules}</p>}
      {bot.allowed === undefined && changed.allowed && <p className="b-hint">{changed.allowed}</p>}
      {bot.allowed !== undefined && (
        <>
          <h4 className="b-group">{ALLOWED_LABEL}</h4>
          <p className="b-hint">{allowedLead(name, bot.permissions !== "full")}</p>
          <AllowedList
            bot={bot}
            label={ALLOWED_LABEL}
            className="facts b-rules"
            testId="bot-allowed"
            off={off}
            onRemove={(action) => run(() => remove(action))}
          />
          {changed.allowed && <p className="b-hint">{changed.allowed}</p>}
        </>
      )}
      <h4 className="b-group">Add a rule</h4>
      <div className="b-actions">
        <select
          className="input b-rule-pick"
          aria-label="Rule to add"
          value={choice}
          disabled={off}
          onChange={(event) => setChoice(event.target.value)}
        >
          <option value="">Choose…</option>
          {choices.map((each) => (
            <option key={each.pattern} value={each.pattern}>
              {`${each.title} — ${each.detail}`}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="button"
          data-size="sm"
          disabled={off || choice === ""}
          onClick={() => write(withRule(bot.rules, choice), "Rule added")}
        >
          Add
        </button>
      </div>
      {bot.tools === undefined && <p className="b-hint">{toolsLater(name)}</p>}
      <h4 className="b-group">{ONLY_FILES_LABEL}</h4>
      <p className="b-hint">{ONLY_FILES_LINE}</p>
      {entries !== null && entries.length > 0 && (
        <ul className="facts b-rule-files" aria-label={`Files ${name} may change`}>
          {entries.map((entry) => (
            <li key={entry.path}>
              <label>
                <input
                  type="checkbox"
                  checked={files.includes(entry.path)}
                  disabled={off}
                  onChange={(event) =>
                    setPicked(
                      event.target.checked
                        ? [...files, entry.path]
                        : files.filter((each) => each !== entry.path),
                    )
                  }
                />
                <span>{entry.kind === "directory" ? `${entry.name}/` : entry.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="b-actions" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          disabled={off || (picked === null && bot.rules?.writeOnly !== undefined)}
          onClick={() => write(withOnlyFiles(bot.rules, files), "Files saved")}
        >
          {bot.rules?.writeOnly === undefined ? `Use ${ONLY_FILES_LABEL}` : "Save files"}
        </button>
        {bot.rules?.writeOnly !== undefined && (
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            disabled={off}
            onClick={() =>
              write(
                rows.find((row) => row.key === "write-only")?.without ?? null,
                "Any file allowed",
              )
            }
          >
            Allow any file
          </button>
        )}
      </div>
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
