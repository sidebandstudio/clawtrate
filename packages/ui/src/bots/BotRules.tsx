// A bot's rules, on the engine: the Permissions group's Rules row, and its page, where a person
// adds and removes what the engine stops the bot from doing, chooses the only files it may change,
// sees whether each rule holds, and takes back an "Always allow" (`rule-words.ts`, the same words
// as the iPhone's).

import type {
  AllowedAction,
  Bot,
  BotRulesChange,
  ClawtrateBridge,
  Task,
  WorkspaceEntry,
  WorkspacePage,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { rulePreview } from "./rule-preview.ts";
import { AllowedList } from "./AllowedList.tsx";
import { Select, StateDot } from "./parts.tsx";
import {
  ALLOWED_LABEL,
  allowedAskedLine,
  allowedLead,
  mayNotAskAgain,
  ASK_FIRST_GROUP,
  askFirstAround,
  askFirstLead,
  hasAskRule,
  askHolds,
  type AskOffer,
  askRows,
  cantAskNote,
  folderEmpty,
  folderUnread,
  ONLY_FILES_LABEL,
  ONLY_FILES_LINE,
  pageSummary,
  RULE_KINDS,
  type RuleChoiceKind,
  RULES_AGENTS,
  RULES_APART,
  RULES_LABEL,
  ruleChoices,
  ruleRows,
  rulesLead,
  toolChoices,
  takenIn,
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
  held,
  changed,
  onOpen,
}: {
  bot: Bot;
  /** What its program can be asked about first (`AskOffer`). */
  held: readonly string[] | undefined;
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
              <span>{pageSummary(bot, held)}</span>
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
  task = null,
  name,
  agent,
  decides,
  admin,
  changed,
  save,
  ask,
  remove,
  onBack,
}: {
  bot: Bot;
  task?: Task | null;
  name: string;
  /** The bot's agent program (`claude`, `codex`), for its statuses' words. */
  agent: string | null;
  /** That one, where it decides by itself when it asks. */
  decides: string | undefined;
  admin: boolean;
  /** Who last changed the rules, and what the bot may do without asking. */
  changed: { rules: string | null; allowed: string | null };
  /**
   * Writes the bot's rules whole, null for none, and takes `unask` off what it asks about first;
   * `said` is announced once they are.
   */
  save: (rules: BotRulesChange | null, said: string, unask?: string[]) => Promise<void>;
  /** Where a tool can be asked about first; absent on an engine that can't, for the page without it. */
  ask?: {
    offer: AskOffer;
    /** Whether T3 Code is on, whose tools are then offered. */
    t3Code: boolean;
    /** Adds to and takes off the bot's list; `said` is announced once it is. */
    save: (change: { add: string[]; remove: string[] }, said: string) => Promise<void>;
    /** Has the engine look at the agent programs on its computer again. */
    look: () => Promise<void>;
  };
  /** Takes an action off what the bot does without asking. */
  remove: (action: AllowedAction) => Promise<void>;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  const [picking, setKind] = useState<RuleChoiceKind>("deny");
  // shortcut: the folder's first page at its top level only; a deeper path waits for a tree picker.
  const [entries, setEntries] = useState<readonly WorkspaceEntry[] | null>(null);
  /** Why the folder couldn't be read. Try again, there for an empty one too, reads it once more. */
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  // Another rule can bring back a fresh array of the same files. Only a changed file rule
  // or a different bot replaces the choices still being edited.
  const filesKey = JSON.stringify([state.connection.gatewayId, bot.id, bot.rules?.writeOnly]);
  const [pickedFor, setPickedFor] = useState(filesKey);
  if (pickedFor !== filesKey) {
    setPickedFor(filesKey);
    setPicked(null);
  }
  useEffect(() => {
    let live = true;
    readFolderStart(bridge, bot.id, "").then(
      (page: WorkspacePage) => {
        if (!live) return;
        setUnread(null);
        setEntries(page.entries);
      },
      (error: unknown) => {
        if (!live) return;
        setUnread(error instanceof Error ? error.message : String(error));
        setEntries([]);
      },
    );
    return () => {
      live = false;
    };
  }, [bridge, bot.id, tries]);

  // Its program may have been updated since the engine last looked: the bot's row then says so.
  const [look] = useState(() =>
    ask?.offer.connected === "needs-update" && bot.worksOn === undefined ? ask.look : null,
  );
  const looked = useRef(false);
  useEffect(() => {
    if (look === null || looked.current) return;
    looked.current = true;
    // Not looked: the page says what it said before.
    look().catch(() => {});
  }, [look]);

  const write = (rules: BotRulesChange | null, said: string, unask?: string[]) =>
    run(() => save(rules, said, unask));
  const run = (change: () => Promise<void>) => {
    ran.current = { ring: document.activeElement?.matches(":focus-visible") === true };
    setBusy(true);
    setError(null);
    change().then(
      () => {
        setBusy(false);
        setChoice("");
        setKind("deny");
      },
      (failure: unknown) => {
        setBusy(false);
        setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
  };

  const rows = ruleRows(bot.rules, agent, name);
  const askFirst = bot.askFirst ?? [];
  const asked = ask ? askRows(askFirst, bot.rules?.deny, ask.offer.held) : [];
  const lines = ask ? toolChoices(bot, agent, ask.offer, ask.t3Code) : [];
  const choices = ask
    ? lines.map(({ key, title, detail }) => ({
        value: key,
        label: title,
        ...(detail !== null && { note: detail }),
      }))
    : ruleChoices(bot).map((each) => ({
        value: each.pattern,
        label: each.title,
        note: each.detail,
      }));
  // A change turns off what was pressed, or takes its row away once the record has it: the keyboard
  // goes on to the choice of the next rule.
  const pick = useRef<HTMLDivElement>(null);
  const ran = useRef<{ ring: boolean } | null>(null);
  const listed = rows.length + asked.length + (bot.allowed?.length ?? 0);
  useEffect(
    () => () => {
      if (!ran.current || document.activeElement !== document.body) return;
      const next = pick.current?.querySelector<HTMLElement>("button:enabled");
      if (!next) return;
      // The page follows only one who sees where the keyboard is.
      next.focus({ preventScroll: !ran.current.ring });
      ran.current = null;
    },
    [busy, listed],
  );
  const line = lines.find((each) => each.key === choice);
  // What can be asked about may change while the page is open.
  const kind = line?.asks ? picking : "deny";
  // Neither shows for a program that can't be held to it, but files already set, to take off.
  const ruled = agent !== null && RULES_AGENTS.includes(agent);
  const filesShown = ruled || bot.rules?.writeOnly !== undefined;
  const around = askFirstAround(bot, agent, name);
  const cantAsk = ask ? cantAskNote(line, agent, bot, ask.offer, name) : null;
  const allowedAsked = allowedAskedLine(bot, name);
  const add = () => {
    if (!ask) return write(withRule(bot.rules, choice), "Rule added");
    if (!line) return;
    const taken = takenIn(line, askFirst);
    if (kind === "ask")
      return run(() => ask.save({ add: line.patterns, remove: taken }, "Rule added"));
    write(withRule(bot.rules, ...line.patterns), "Rule added", taken);
  };
  const selected = choices.some((each) => each.value === choice);
  const preview =
    admin && selected && kind === "deny"
      ? rulePreview(state, bot, task, agent, line?.patterns ?? [choice])
      : null;
  const files = picked ?? bot.rules?.writeOnly ?? [];
  const saveFiles = () =>
    run(async () => {
      await save(withOnlyFiles(bot.rules, files), "Files saved");
      setPicked(null);
    });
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
      {ask && asked.length > 0 && (
        <>
          <div className="b-rule-ask">
            <h4 className="b-group">{ASK_FIRST_GROUP}</h4>
            {around && <InfoTip id="rule-ask-around" about={ASK_FIRST_GROUP} />}
          </div>
          {around && <InfoCard id="rule-ask-around">{around}</InfoCard>}
          <p className="b-hint">{askFirstLead(name)}</p>
          <ul
            className="facts b-rules"
            aria-label={`What ${name} asks about first`}
            data-testid="bot-ask-first-tools"
          >
            {asked.map((row) => {
              const { word, tone, line } = askHolds(row, agent, bot, ask.offer, name);
              return (
                <li key={row.key} className="b-row">
                  <span className="b-row-main">
                    <span>{row.title}</span>
                    {row.detail && <small>{row.detail}</small>}
                    {word && (
                      <span className="b-rule-status">
                        <StateDot tone={tone && TONES[tone]} word={word} />
                      </span>
                    )}
                    {line && <small>{line}</small>}
                  </span>
                  <button
                    type="button"
                    className="button"
                    data-variant="quiet"
                    data-size="sm"
                    aria-label={`Remove ${ASK_FIRST_GROUP}: ${row.title}`}
                    disabled={off}
                    onClick={() =>
                      run(() => ask.save({ add: [], remove: row.patterns }, "Rule removed"))
                    }
                  >
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {bot.allowed !== undefined && (
        <>
          <h4 className="b-group">{ALLOWED_LABEL}</h4>
          <p className="b-hint">
            {allowedLead(
              name,
              bot.permissions !== "full",
              decides,
              hasAskRule(bot),
              bot.allowed.some((action) => mayNotAskAgain(action, bot.rules)),
            )}
          </p>
          <AllowedList
            asks={bot.permissions !== "full" && decides === undefined}
            bot={bot}
            label={ALLOWED_LABEL}
            className="facts b-rules"
            testId="bot-allowed"
            off={off}
            onRemove={(action) => run(() => remove(action))}
          />
          {allowedAsked && <p className="b-hint">{allowedAsked}</p>}
          {changed.allowed && <p className="b-hint">{changed.allowed}</p>}
        </>
      )}
      <h4 className="b-group">Add a rule</h4>
      <div ref={pick} className="b-actions b-rule-add">
        <Select
          label="Rule to add"
          labelShown={false}
          testId="bot-rule-pick"
          roomy
          value={choice}
          none="Choose…"
          choices={choices}
          disabled={off}
          onChoose={(next) => {
            setChoice(next);
            setKind("deny");
          }}
        />
        {ask && line && (
          <Select
            label="Rule"
            labelShown={false}
            testId="bot-rule-kind"
            roomy
            value={kind}
            choices={(line.asks ? (["deny", "ask"] as const) : (["deny"] as const)).map((each) => ({
              value: each,
              ...RULE_KINDS[each],
            }))}
            disabled={off}
            onChoose={(next) => setKind(next === "ask" ? "ask" : "deny")}
          />
        )}
        <button
          type="button"
          className="button"
          data-size="sm"
          disabled={off || !selected}
          onClick={add}
        >
          Add
        </button>
      </div>
      {preview && (
        <div className="b-note" role="status">
          <div className="b-row-main">
            <span>{preview.summary}</span>
            {preview.detail && <small>{preview.detail}</small>}
          </div>
        </div>
      )}
      {cantAsk && <p className="b-hint">{cantAsk}</p>}
      {ruled && bot.tools === undefined && <p className="b-hint">{toolsLater(name)}</p>}
      {filesShown && (
        <>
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
          {(unread !== null || entries?.length === 0) && (
            <div className="b-actions">
              <p className="b-hint" role="status">
                {unread === null ? folderEmpty(name) : folderUnread(name, unread)}
              </p>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                onClick={() => setTries((count) => count + 1)}
              >
                Try again
              </button>
            </div>
          )}
          <div className="b-actions" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              // Nothing chosen allows no change at all: not before there is something to choose from.
              disabled={
                off || !entries?.length || (picked === null && bot.rules?.writeOnly !== undefined)
              }
              onClick={saveFiles}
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
        </>
      )}
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
