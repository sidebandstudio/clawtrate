// A bot's check-ins (automation.md section 13): each bot's block, read from
// its heartbeat job, and with admin the dialog that sets it. The Routines
// view shows the one bot's block above its routines and each group head's
// cadence in the list across bots; Settings shows every bot's blocks as a
// section of its own.
//
// The dialog that changes check-ins is mounted only while the connection holds
// admin, whatever opened it; below admin a row opens the same words with no
// control that writes (`CheckInsView`), and admin is asked for only by the
// access bar's button. Its draft (draft.ts) lives in
// the section, not the dialog, so admin that drops and returns finds it again,
// for the same gateway, by its identity, and bot only. A save's outcome is
// shown only in the dialog whose draft made it (`checkIns.save.id`).
//
// A gateway that keeps check-ins as routines (OpenClaw 2026.11.10, `model`
// "routines") has no setting here to read or change: each block says so and
// leads to the bot's routines, and nothing opens the dialog.

import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  cannotKeep,
  CHECKIN_BOT_DELETED,
  MAX_CHECKIN_PROMPT_CHARS,
  randomId,
  sameStamp,
  type Bot,
  type CheckInsState,
  type CheckInRead,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { Avatar } from "../Avatar.tsx";
import { Deferred } from "../PanelBoundary.tsx";
import { CheckIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { AdminBar, GrantedBar, Note, Select, useGranted } from "../bots/parts.tsx";
import { clock } from "../bots/words.ts";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { draftToSave, openDraft, rebase, type Draft } from "./draft.ts";
import {
  AS_ROUTINES,
  choiceWords,
  promptKind,
  DEFAULT_PROMPT,
  EVERY_CHOICES,
  sentence,
  stateWords,
  type Choice,
} from "./words.ts";
import "./check-ins.css";

/** The gateway's scheduler off: said once on the page, and first in every bot's dialog. */
const SCHEDULER_OFF = "The gateway's scheduler is off, so scheduled check-ins don't run.";
/** Kept as routines, where each row opens a bot's routines. */
const CHOOSE_A_BOT = "Choose a bot to open its routines.";

const CHOICES: Array<[Choice, string]> = [
  ["off", "Off"],
  ["daily", "Daily"],
  ["asneeded", "As needed"],
  ["every", "Every…"],
];

export function useCheckInsSection({
  active,
  checkIns,
  bots,
  connection,
  info,
  announce,
  toNav,
  openRoutines = null,
}: {
  /** The section is the one shown: entering it, and the connection coming back, read again. */
  active: boolean;
  checkIns: CheckInsState | undefined;
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  toNav: ReactNode;
  /** Opens a bot's routines; null where they are already shown. */
  openRoutines?: ((botId: string) => void) | null;
}): SectionView {
  const bridge = useBridge();
  const [draft, setDraft] = useState<Draft | null>(null);
  const granted = useGranted(connection);
  const admin = connection.canAdmin;
  const connected = connection.status === "connected";
  const asRoutines = checkIns?.model === "routines";
  const refresh = () => void bridge.send({ type: "refreshCheckIns" }).catch(() => {});
  // The bots are listed after the connection is: a reconnect reads again once they arrive.
  const roster = bots.map((bot) => bot.id).join("\n");

  useEffect(() => {
    if (active && connected) void bridge.send({ type: "refreshCheckIns" }).catch(() => {});
  }, [bridge, active, connected, roster]);
  // The window comes back to the front: read again, quietly; the rows change only if the answer does.
  useEffect(() => {
    if (!active || !connected) return;
    const back = () => {
      if (document.visibilityState === "visible")
        void bridge.send({ type: "refreshCheckIns" }).catch(() => {});
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [bridge, active, connected]);
  // The bot whose check-ins are shown to a connection that can only read them.
  const [viewing, setViewing] = useState<string | null>(null);
  const viewingBot = bots.find((bot) => bot.id === viewing);

  const jobOf = (botId: string) => checkIns?.jobs.find((job) => job.botId === botId);
  const editingBot = bots.find((bot) => bot.id === draft?.botId);
  // A draft belongs to where it was read, the gateway and the host's target; no other shows it.
  const draftHere =
    draft !== null &&
    connected &&
    !asRoutines &&
    sameStamp(draft.stamp, checkIns?.stamp) &&
    editingBot;

  const edit = (bot: Bot) => {
    const next = checkIns && openDraft(checkIns, bot.id);
    if (next) setDraft(next);
  };
  // A bot's dialog opens on what is shown and reads that bot again, so its next attempt is now's.
  const openBot = (bot: Bot) => {
    void bridge.send({ type: "refreshCheckIns", botId: bot.id }).catch(() => {});
    if (admin) edit(bot);
    else setViewing(bot.id);
  };

  let body: ReactNode;
  if (!checkIns || (checkIns.status === "loading" && checkIns.jobs.length === 0)) {
    body = <p className="ci-faint">Reading check-ins…</p>;
  } else if (checkIns.status === "error") {
    body = (
      <>
        <div className="form-error" role="alert">
          <strong>Couldn't read check-ins</strong>
          {checkIns.error}
        </div>
        <div className="ci-intro">
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={!connected}
            onClick={refresh}
          >
            Try again
          </button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <p className="ci-intro">
          A bot that checks in gets a turn on a schedule to look for anything that needs you. The
          gateway can skip a scheduled attempt.
        </p>
        {checkIns.scheduler === false && (
          <Note tone="warn" testId="scheduler-off">
            <p>
              <b>The gateway's scheduler is off,</b> so scheduled check-ins don't run.
            </p>
          </Note>
        )}
        {asRoutines && (
          <p className="ci-intro" data-testid="check-ins-routines">
            {openRoutines ? `${AS_ROUTINES} ${CHOOSE_A_BOT}` : AS_ROUTINES}
          </p>
        )}
        {/* One card, a row a bot: its creature, its name whole, how often it checks in, and a
            chevron: the row opens its schedule (or, kept as routines, its routines). Inside a
            bot's routines, kept as routines, the sentence stands alone. */}
        {!(asRoutines && !openRoutines) && (
          <ul className="settings-card ci-list" data-testid="check-ins">
            <Deferred
              render={() =>
                bots.map((bot) => {
                  if (!checkIns.readBotIds?.includes(bot.id)) return null;
                  const state = asRoutines
                    ? null
                    : stateWords(jobOf(bot.id), checkIns.scheduler === false);
                  const open = asRoutines
                    ? openRoutines && (() => openRoutines(bot.id))
                    : checkIns.stamp?.gatewayId != null
                      ? () => openBot(bot)
                      : null;
                  const inner = (
                    <>
                      <Avatar bot={bot} className="ci-avatar" />
                      <span className="ci-name" id={`ci-${bot.id}`}>
                        {bot.name}
                      </span>
                      {state && (
                        <span className="ci-state" id={`ci-state-${bot.id}`}>
                          {state}
                        </span>
                      )}
                      {open && <ChevronIcon className="ci-chevron" />}
                    </>
                  );
                  return (
                    <li key={bot.id} data-testid="check-in" data-bot={bot.id}>
                      {open ? (
                        <button
                          type="button"
                          className="ci-row"
                          aria-label={
                            asRoutines
                              ? `${bot.name}'s routines`
                              : admin
                                ? `Change ${bot.name}'s check-ins`
                                : `${bot.name}'s check-ins`
                          }
                          aria-describedby={state ? `ci-state-${bot.id}` : undefined}
                          data-testid={asRoutines ? "check-in-routines" : undefined}
                          onClick={open}
                        >
                          {inner}
                        </button>
                      ) : (
                        <div className="ci-row">{inner}</div>
                      )}
                    </li>
                  );
                })
              }
            />
          </ul>
        )}
      </>
    );
  }

  return {
    title: "Check-ins",
    back: toNav,
    body: (
      <>
        {body}
        {admin && checkIns && draftHere && (
          <CheckInsDialog
            bot={editingBot}
            bots={bots}
            checkIns={checkIns}
            draft={draft}
            change={(next) =>
              setDraft((each) =>
                each ? { ...each, ...(typeof next === "function" ? next(each) : next) } : each,
              )
            }
            refresh={() => bridge.invoke({ type: "refreshCheckIns", botId: editingBot.id })}
            announce={announce}
            onClose={() => setDraft(null)}
          />
        )}
        {!admin && checkIns && viewingBot && !asRoutines && connected && (
          <CheckInsView bot={viewingBot} checkIns={checkIns} onClose={() => setViewing(null)} />
        )}
      </>
    ),
    foot: granted ? (
      <GrantedBar />
    ) : admin || asRoutines ? null : (
      <AdminBar connection={connection} info={info} need="Changing check-ins needs admin access." />
    ),
  };
}

function CheckInsDialog({
  bot,
  bots,
  checkIns,
  draft,
  change,
  refresh,
  announce,
  onClose,
}: {
  bot: Bot;
  bots: readonly Bot[];
  checkIns: CheckInsState;
  draft: Draft;
  change: (next: Partial<Draft> | ((draft: Draft) => Partial<Draft>)) => void;
  refresh: () => Promise<CheckInRead | null>;
  announce: (text: string) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const setting = checkIns.settings?.find((each) => each.botId === bot.id);
  const { choice, every, prompt, saveId, refused, base, touched } = draft;
  // The id of a save sent but not yet published by the host; it blocks a second click in the same frame.
  const submitting = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const groupRef = useRef<HTMLUListElement>(null);
  const save = checkIns.save?.id === saveId ? checkIns.save : null;
  // Once the host publishes this save, its status decides, even before the command settles.
  const saving = save ? save.status === "saving" : pending;
  const unpublished = () => submitting.current !== null && checkIns.save?.id !== submitting.current;
  const waitingForBase = save?.status === "conflict" && draft.rebased !== save.id;
  const deleted = save?.status === "conflict" && save.error === CHECKIN_BOT_DELETED;
  const [checking, setChecking] = useState(false);
  const setChoice = (next: Choice) =>
    change({ choice: next, touched: { ...touched, every: true } });

  // After a conflict, wait for the snapshot that shows what changed.
  const rebaseOn =
    save && draft.rebased !== save.id && checkIns.status === "ready" && save.status === "conflict"
      ? save.id
      : null;
  useEffect(() => {
    if (rebaseOn) change({ ...rebase(draft, checkIns), rebased: rebaseOn });
  }, [rebaseOn, draft, checkIns, change]);

  useEffect(() => {
    if (save?.status !== "saved") return;
    announce("Check-ins saved");
    void bridge.send({ type: "dismissCheckInSave", saveId: save.id }).catch(() => {});
    onClose();
  }, [save?.status, save?.id, announce, bridge, onClose]);

  const ended =
    refused !== null ||
    save?.status === "failed" ||
    save?.status === "unknown" ||
    save?.status === "conflict";
  const outcomeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ended) outcomeRef.current?.scrollIntoView({ block: "nearest" });
  }, [ended, save?.status, draft.rebased]);

  // While a save is under way the dialog waits for its answer, Escape included.
  const close = () => {
    if (saving || unpublished()) return;
    if (saveId) void bridge.send({ type: "dismissCheckInSave", saveId }).catch(() => {});
    onClose();
  };
  const submit = () => {
    if (saving || unpublished() || waitingForBase) return;
    const id = randomId();
    submitting.current = id;
    setPending(true);
    change({ saveId: id, refused: null });
    bridge
      .send({ type: "saveCheckIn", saveId: id, botId: bot.id, ...draftToSave(draft) })
      .catch((error: unknown) => {
        const refused = error instanceof Error ? error.message : String(error);
        change((current) => (current.saveId === id ? { refused } : {}));
      })
      .finally(() => {
        // A later save owns the lock now; this one's late answer must not release it.
        if (submitting.current !== id) return;
        submitting.current = null;
        setPending(false);
      });
  };
  // Reads only: whether the change landed is the gateway's to say, and saving again is the person's.
  const check = () => {
    if (!save) return;
    setChecking(true);
    void refresh()
      .then((fresh) => {
        if (fresh && sameStamp(fresh.stamp, draft.stamp))
          change((current) =>
            current.saveId === save.id ? { ...rebase(current, fresh), rebased: save.id } : current,
          );
      })
      .catch(() => {})
      .finally(() => setChecking(false));
  };

  const onKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const index = CHOICES.findIndex(([value]) => value === choice);
    let next: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight")
      next = (index + 1) % CHOICES.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft")
      next = (index - 1 + CHOICES.length) % CHOICES.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = CHOICES.length - 1;
    if (next === null || saving) return;
    event.preventDefault();
    const value = CHOICES[next]![0];
    setChoice(value);
    groupRef.current?.querySelector<HTMLElement>(`[data-value="${value}"]`)?.focus();
  };

  const kept = base.kept;
  const blocked = cannotKeep(bot.id, checkIns.settings, checkIns.defaults);
  const names =
    kept.map((each) => bots.find((one) => one.id === each.botId)?.name ?? each.botId).join(", ") +
    (checkIns.defaults?.inheritedCut ? " and others" : "");
  const many = kept.length > 1 || checkIns.defaults?.inheritedCut;
  const selfByDefault =
    setting === undefined && checkIns.defaults?.inherited.includes(bot.id) === true;
  const everyChoices = EVERY_CHOICES.some((each) => each.value === every)
    ? EVERY_CHOICES
    : [...EVERY_CHOICES, { value: every, label: `${every} (as set now)` }];
  const inheritedPrompt = checkIns.defaults?.prompt ?? null;
  // Said from what is known of the prompt in effect, never from its wording.
  const kind = promptKind(prompt.trim() === "" ? null : prompt, checkIns.defaults);
  const fallback = promptKind(null, checkIns.defaults);
  const typed = kind === "own";
  const checkedHere = save?.status === "unknown" && draft.rebased === save.id;
  const title = `${bot.name}'s check-ins`;
  // What the list's row leaves out: the scheduler off, which every dialog says first; else why
  // this bot doesn't check in, or when it next does. A bot switched off is said by the Off choice
  // and its note already.
  const job = checkIns.jobs.find((each) => each.botId === bot.id);
  const now =
    checkIns.scheduler === false
      ? SCHEDULER_OFF
      : job && !job.enabled
        ? null
        : stateWords(job, false) === "Off"
          ? sentence(bot.name, job, checkIns.settings, checkIns.defaults)
          : job?.enabled && job.nextRunAtMs !== null
            ? `Next scheduled attempt ${clock(job.nextRunAtMs)}`
            : null;

  return (
    <Dialog kind="create" labelledBy="ci-title" onClose={close} testId="check-ins-dialog">
      <div className="b-sheet">
        <header className="b-head">
          <h2 id="ci-title" tabIndex={-1}>
            {title}
          </h2>
          <button type="button" className="icon-button b-close" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="b-body ci-body">
          {now && (
            <p className="ci-hint" data-testid="check-in-text">
              {now}
            </p>
          )}
          <ul
            className="b-choices"
            role="radiogroup"
            aria-label="Check-ins"
            ref={groupRef}
            onKeyDown={onKey}
          >
            {CHOICES.map(([value, label]) => (
              <li key={value}>
                <button
                  type="button"
                  className="b-choice"
                  role="radio"
                  aria-checked={choice === value}
                  aria-disabled={saving || undefined}
                  tabIndex={choice === value ? 0 : -1}
                  data-value={value}
                  data-b-focus={choice === value ? "" : undefined}
                  onClick={() => !saving && setChoice(value)}
                >
                  <span className="b-choice-text">
                    <span className="b-choice-title">{label}</span>
                    <span className="b-choice-sub">{choiceWords(value, bot.name, kind)}</span>
                  </span>
                  <CheckIcon className="b-tick" />
                </button>
              </li>
            ))}
          </ul>
          {choice === "every" && (
            <div className="ci-every">
              <span>Every</span>
              <Select
                label="How often"
                value={every}
                choices={everyChoices}
                onChoose={(next) => change({ every: next, touched: { ...touched, every: true } })}
                disabled={saving}
                testId="ci-every"
              />
            </div>
          )}
          {choice === "off" && (
            <p className="ci-hint" data-testid="off-note">
              {bot.name} still reports when a command it started in the background finishes: Off
              stops only the schedule, and the gateway starts that turn.
            </p>
          )}
          <details className="ci-prompt" open={Boolean(base.was.prompt || prompt) || undefined}>
            <summary>What to check</summary>
            <div>
              <span className="ci-label">
                <label htmlFor="ci-prompt-field">Prompt</label>
                <InfoTip id="ci-prompt-hint" about="Prompt" />
              </span>
              <textarea
                id="ci-prompt-field"
                className="input"
                rows={4}
                value={prompt}
                readOnly={base.promptCut || saving}
                maxLength={MAX_CHECKIN_PROMPT_CHARS}
                placeholder={
                  inheritedPrompt ?? (fallback === "builtin" ? DEFAULT_PROMPT : undefined)
                }
                aria-describedby={[
                  typed ? "ci-prompt-note" : null,
                  base.promptCut ? "ci-prompt-cut" : null,
                  "ci-prompt-hint",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onChange={(event) =>
                  change({ prompt: event.target.value, touched: { ...touched, prompt: true } })
                }
              />
              <InfoCard id="ci-prompt-hint">
                {fallback === "default"
                  ? "Empty uses the prompt the gateway sets for every bot."
                  : fallback === "builtin"
                    ? "Empty uses the gateway's built-in prompt, which asks the bot to reply NO_REPLY when nothing needs attention."
                    : "Empty uses the gateway's own prompt."}{" "}
                Up to {MAX_CHECKIN_PROMPT_CHARS.toLocaleString("en-US")} characters.
              </InfoCard>
              {typed && (
                <p className="ci-hint" id="ci-prompt-note" data-testid="prompt-note">
                  {fallback === "builtin"
                    ? `This prompt replaces the gateway's own, which asks ${bot.name} to reply NO_REPLY when nothing needs attention.`
                    : "This prompt replaces the gateway's default for this bot."}{" "}
                  Whether {bot.name} stays quiet depends on what this prompt asks.
                </p>
              )}
              {/* Why it can't be edited: status, so it stays in view. */}
              {base.promptCut && (
                <p className="ci-hint" id="ci-prompt-cut">
                  This prompt is longer than Clawtrate edits. Saving leaves it as it is.
                </p>
              )}
            </div>
          </details>
          {blocked && (
            <Note tone="warn" testId="catch-blocked">
              <p>
                <b>Can't save here.</b> {blocked} Saving would have to give each bot that checks in
                through the default a setting of its own, so Save is off.
              </p>
            </Note>
          )}
          {kept.length > 0 && !blocked && (
            <Note testId="catch-note">
              <p>
                {names} {many ? "check" : "checks"} in now through the gateway's default. Once any
                bot has a setting of its own, only those bots check in, so saving also gives {names}{" "}
                a setting of its own with the same cadence.
              </p>
            </Note>
          )}
          {selfByDefault && (
            <Note testId="catch-self">
              <p>
                {bot.name} checks in now through the gateway's default. Saving gives {bot.name} a
                setting of its own.
              </p>
            </Note>
          )}
          <div ref={outcomeRef} role="alert">
            {(refused || save?.status === "failed") && (
              <Note tone="danger" testId="save-failed">
                <p>
                  <b>Couldn't save.</b> {refused ?? save?.error} Nothing changed.
                </p>
              </Note>
            )}
            {save?.status === "conflict" && (
              <Note tone="warn" testId="save-conflict">
                <p>
                  <b>Not saved.</b> {save.error}
                  {!deleted &&
                    " Your changes are kept; the rest of this dialog, and the check-ins behind it, show what the gateway has now. Save again to apply your changes over it."}
                </p>
              </Note>
            )}
            {save?.status === "unknown" && !checkedHere && (
              <Note tone="warn" testId="save-unknown">
                <p>
                  <b>Not confirmed.</b> {save.error} The gateway may have applied it. Check reads
                  what it has now and changes nothing; saving again is a separate change.
                </p>
              </Note>
            )}
            {checkedHere && (
              <Note testId="save-checked">
                <p>
                  <b>Checked.</b> This dialog now starts from what the gateway has, and keeps the
                  changes of yours it doesn't have. Save sends those.
                </p>
              </Note>
            )}
          </div>
        </div>
        <footer className="b-foot">
          <div className="b-actions">
            <button type="button" className="button" data-variant="quiet" onClick={close}>
              Cancel
            </button>
            {save?.status === "unknown" && !checkedHere && (
              <button type="button" className="button" disabled={checking} onClick={check}>
                {checking ? "Checking…" : "Check"}
              </button>
            )}
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={saving || waitingForBase || deleted || blocked !== null}
              onClick={submit}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </footer>
      </div>
    </Dialog>
  );
}

/**
 * A bot's check-ins to a connection that can only read them: what the admin dialog says, with no
 * control that writes, and one button to close it.
 */
function CheckInsView({
  bot,
  checkIns,
  onClose,
}: {
  bot: Bot;
  checkIns: CheckInsState;
  onClose: () => void;
}) {
  const job = checkIns.jobs.find((each) => each.botId === bot.id);
  const top =
    checkIns.scheduler === false
      ? SCHEDULER_OFF
      : job?.enabled && job.nextRunAtMs !== null
        ? `Next scheduled attempt ${clock(job.nextRunAtMs)}`
        : null;
  return (
    <Dialog kind="create" labelledBy="ci-title" onClose={onClose} testId="check-ins-view">
      <div className="b-sheet">
        <header className="b-head">
          <h2 id="ci-title" tabIndex={-1} data-b-focus="">
            {bot.name}&apos;s check-ins
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body ci-body">
          {top && (
            <p className="ci-hint" data-testid="check-in-top">
              {top}
            </p>
          )}
          <p className="ci-view-text" data-testid="check-in-text">
            {sentence(bot.name, job, checkIns.settings, checkIns.defaults)}
          </p>
        </div>
        <footer className="b-foot">
          <div className="b-actions">
            <button type="button" className="button" onClick={onClose}>
              Close
            </button>
          </div>
        </footer>
      </div>
    </Dialog>
  );
}
