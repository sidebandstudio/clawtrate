// "Set up a task" in Settings › Connections: a job, then the bot and account for it, then each
// access the bot is missing there, turned on together once the owner has seen them. It starts no
// task and makes no routine: what it changes is the same access the account's page shows.

import type { Bot, GoogleAccount, GoogleOffer, HelloStamp } from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Select } from "../bots/parts.tsx";
import { BotIcon, CheckIcon, MailIcon, PlugIcon, PlusIcon, SparkleIcon } from "../icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsRow,
  SettingsSwitchRow,
} from "../settings/parts.tsx";
import { ICONS, Sheet } from "./AccountPage.tsx";
import { NO_OFFER, SignInDialog, type SignInFor } from "./ConnectGoogle.tsx";
import { AddPermissionRow } from "./connect-parts.tsx";
import { CalendarMark, GmailMark } from "./parts.tsx";
import { firstTaskBot } from "./task-access.ts";
import {
  choicesFor,
  failedWords,
  fits,
  JOBS,
  jobsFor,
  missingFor,
  rowAdded,
  shortOf,
  TASK_WORDS,
  type Job,
  type Missing,
  type TaskFailed,
} from "./task-words.ts";
import { ABILITY_WORDS, ACCESS_WORDS, allowedFor } from "./words.ts";
import "./task.css";

const MARKS: Record<Job, ReactNode> = { draft: <GmailMark />, calendar: <CalendarMark /> };

/** Under the connected apps: the row that opens it, and the one that asks a bot in its chat. */
export function GetStarted({
  onTask,
  onAsk,
  foot,
}: {
  /** Absent where no job can be set up. */
  onTask: (() => void) | null;
  /** Absent where no chat can be opened. */
  onAsk: (() => void) | null;
  foot: string | undefined;
}) {
  return (
    <SettingsGroup heading={TASK_WORDS.start} foot={foot}>
      <SettingsCard>
        {onTask && (
          <SettingsOpenRow
            icon={<SparkleIcon />}
            title={TASK_WORDS.title}
            line={TASK_WORDS.titleLine}
            testId="connections-start"
            onOpen={onTask}
          />
        )}
        {onAsk && (
          <SettingsOpenRow
            icon={<PlugIcon />}
            title={TASK_WORDS.other}
            line={TASK_WORDS.otherLine}
            testId="connections-other-app"
            onOpen={onAsk}
          />
        )}
      </SettingsCard>
    </SettingsGroup>
  );
}

type Step =
  | { step: "jobs" }
  | { step: "pick"; job: Job; changed?: true; failed?: TaskFailed | null }
  | {
      step: "review";
      job: Job;
      /** Reading was chosen with it. */
      reads: boolean;
      botId: string;
      accountId: string;
      /**
       * What the list was drawn from and the engine's state then: a press goes with that state, so
       * the engine refuses one on anything changed since. Null takes the list as it is now. `name` is
       * the bot's as shown, which can change as another bot comes or goes.
       */
      drawn: { list: string; name: string; reviewed: number } | null;
      note: { text: string; tone: "ok" | "warn" } | null;
      /** What a press asked for and why it didn't all go through. */
      failed: TaskFailed | null;
    };

const CARD = "connections-task";
const inCard = (selector: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${CARD}"] ${selector}`);

export function SetUpTaskDialog({
  accounts,
  bots,
  first,
  start = null,
  offer,
  reviewed,
  stamp,
  busy,
  onAllow,
  onView,
  onGone,
  onClose,
}: {
  accounts: readonly GoogleAccount[];
  bots: readonly Bot[];
  /** The bot chosen as it opens. */
  first: string | null;
  /** Opens on this job for this bot, and on the account just signed in to where there is one. */
  start?: { job: Job; botId: string; accountId: string | null } | null;
  offer: GoogleOffer | undefined;
  reviewed: number;
  stamp: HelloStamp;
  busy: boolean;
  /**
   * Turns on what the job lists for the bot, held to the state at `seen`, and shows the account's
   * page if the card is still open then. Answers what went wrong, or null.
   */
  onAllow: (
    account: GoogleAccount,
    bot: Bot,
    job: Job,
    reads: boolean,
    missing: readonly Missing[],
    seen: number,
    open: () => boolean,
  ) => Promise<string | null>;
  onView: (account: GoogleAccount, bot: Bot) => void;
  /** Nothing is left to set up: it closes itself, with what the last Allow left to say. */
  onGone: (failed: TaskFailed | null) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<Step>(() => {
    if (!start || !jobsFor(accounts, offer).includes(start.job)) return { step: "jobs" };
    const { job, botId } = start;
    const usable = choicesFor(accounts, job, offer).filter(({ needs }) => needs === null);
    const on =
      usable.find(({ account }) => account.id === start.accountId) ??
      (usable.length === 1 ? usable[0] : undefined);
    const bot = bots.find(({ id }) => id === botId);
    // With one account and a bot that can use it there is nothing to choose.
    return on && bot && bot.google?.access === undefined
      ? {
          ...{ step: "review", job, reads: false, botId, accountId: on.account.id },
          ...{ drawn: null, note: null, failed: null },
        }
      : { step: "pick", job };
  });
  /** The first one that can once a job is opened, then whichever the person chooses. */
  const [botId, setBotId] = useState<string | null>(start?.botId ?? null);
  const [accountId, setAccountId] = useState<string | null>(start?.accountId ?? null);
  /** The bot and account reading was turned on for: no other pair takes that choice over. */
  const [readsOn, setReadsOn] = useState<string | null>(null);
  const [adding, setAdding] = useState<Extract<SignInFor, { kind: "add" }> | null>(null);
  /** The list a press sent, drawn until it is answered. */
  const [sent, setSent] = useState<readonly Missing[] | null>(null);
  const open = useRef(true);
  const heading = useRef<HTMLElement | null>(null);
  useEffect(() => {
    open.current = true;
    heading.current = inCard("h2");
    return () => {
      open.current = false;
    };
  }, []);

  const jobs = jobsFor(accounts, offer);
  const none = jobs.length === 0 || bots.length === 0;
  const gone = useRef(() => {});
  useEffect(() => {
    gone.current = () => onGone((step.step !== "jobs" && step.failed) || null);
  });
  // Nothing left to set up, as when the last account needs to sign in again. A sign-in under way
  // says how it ended first.
  useEffect(() => {
    if (none && !sent && !adding) gone.current();
  }, [none, sent, adding]);

  /** Another step, with the keyboard on its title, or on what opened the step it came from. */
  const to = (next: Step, focus = "h2") => {
    flushSync(() => setStep(next));
    (inCard(focus) ?? inCard("h2"))?.focus();
  };

  const on = step.step === "review" ? accounts.find(({ id }) => id === step.accountId) : undefined;
  const who = step.step === "review" ? bots.find(({ id }) => id === step.botId) : undefined;
  const ready =
    step.step === "review" && on && who && fits(on, step.job, offer, step.reads)
      ? { on, who }
      : null;
  const now =
    ready && step.step === "review"
      ? missingFor(ready.on, ready.who, step.job, offer, step.reads)
      : [];
  const list = shortOf(now);
  if (step.step === "review" && !sent && !adding) {
    if (!ready)
      setStep({
        ...{ step: "pick", job: step.job, failed: step.failed },
        // A bot that is gone is said by the step itself, until another is chosen.
        ...(who && { changed: true }),
      });
    else if (step.drawn?.list !== list || step.drawn.name !== ready.who.name) {
      // After a press that failed, a row may go as its change shows late. A row that comes is a
      // change the owner hasn't seen, whatever was said before. With none left, nothing failed.
      const more = step.drawn !== null && rowAdded(step.drawn.list, list);
      setStep({
        ...step,
        drawn: { list, name: ready.who.name, reviewed },
        note:
          more || (step.drawn && !step.failed)
            ? { text: TASK_WORDS.changed, tone: "warn" }
            : step.note,
        failed: more || list === "" ? null : step.failed,
      });
    }
  }
  if (step.step === "pick" && !jobs.includes(step.job) && !none) setStep({ step: "jobs" });
  // What held the keyboard went with the step or the list before: it goes to the title.
  useEffect(() => {
    const held = document.activeElement;
    if (!adding && (held === null || held === document.body || held.tagName === "DIALOG"))
      inCard("h2")?.focus();
  }, [step.step, list, adding]);

  const wordsOf = (failed: TaskFailed) =>
    failedWords(
      failed,
      accounts.find(({ id }) => id === failed.accountId),
      bots.find(({ id }) => id === failed.botId),
    );

  let title: string = TASK_WORDS.title;
  let body: ReactNode;
  if (step.step === "jobs")
    body = (
      <>
        <p className="cx-card-line">{TASK_WORDS.pick}</p>
        <SettingsCard>
          {jobs.map((job) => (
            <SettingsOpenRow
              key={job}
              icon={MARKS[job]}
              tile
              title={JOBS[job].name}
              line={JOBS[job].line}
              page={`task-${job}`}
              onOpen={() => {
                setBotId((id) => id ?? firstTaskBot(bots, first)?.id ?? null);
                to({ step: "pick", job });
              }}
            />
          ))}
        </SettingsCard>
      </>
    );
  else if (step.step === "pick") {
    const { job } = step;
    title = JOBS[job].name;
    const choices = choicesFor(accounts, job, offer);
    const usable = choices.filter(({ needs }) => needs === null);
    const account = (usable.find((each) => each.account.id === accountId) ?? usable[0])?.account;
    // Once the one chosen is gone none is, however many are left: the owner says who gets access.
    const bot = bots.find(({ id }) => id === botId);
    const blocked = bot?.google?.access !== undefined;
    const pair = `${bot?.id} ${account?.id}`;
    const mayRead = job === "draft" && account && fits(account, job, offer, true);
    const alreadyReads = account && bot && allowedFor(account, bot.id).includes("read");
    const reads = mayRead === true && !alreadyReads && readsOn === pair;
    const cannotReview =
      !bot || (blocked && account && missingFor(account, bot, job, offer, reads).length > 0);
    // That the access changed is what the note says, unless some of it is on.
    const said = step.failed ? wordsOf(step.failed) : null;
    const failed = said === TASK_WORDS.changed ? null : said;
    body = (
      <>
        {failed && <Failed text={failed} />}
        {step.changed && <Note text={TASK_WORDS.chooseAgain} tone="warn" />}
        {!bot && <Note text={ACCESS_WORDS.botGone} tone="warn" />}
        {blocked && <Note text={ACCESS_WORDS.taskBlocked(bot.name, job)} tone="warn" />}
        <SettingsCard>
          <SettingsRow icon={<BotIcon />} title={ACCESS_WORDS.bot}>
            <Select
              label={ACCESS_WORDS.bot}
              labelShown={false}
              field={{ className: "cx-pick cx-bot-pick" }}
              whole
              value={bot?.id ?? ""}
              none={ACCESS_WORDS.chooseBot}
              choices={bots.map(({ id, name }) => ({ value: id, label: name }))}
              onChoose={setBotId}
            />
          </SettingsRow>
          <SettingsRow icon={<MailIcon />} title={TASK_WORDS.account}>
            <Select
              label={TASK_WORDS.account}
              labelShown={false}
              field={{ className: "cx-pick" }}
              value={account?.id ?? ""}
              choices={choices.map(({ account: { id, address }, needs }) => ({
                value: id,
                label: address,
                ...(needs === null ? {} : { disabled: true, note: needs }),
              }))}
              roomy
              onChoose={setAccountId}
            />
          </SettingsRow>
        </SettingsCard>
        {mayRead && (
          <SettingsCard>
            {alreadyReads ? (
              <SettingsRow
                icon={ICONS.read}
                title={ABILITY_WORDS.read.name}
                line={TASK_WORDS.readsLine}
              >
                {TASK_WORDS.alreadyOn}
              </SettingsRow>
            ) : (
              <SettingsSwitchRow
                icon={ICONS.read}
                title={ABILITY_WORDS.read.name}
                line={TASK_WORDS.readsLine}
                testId="task-reads"
                on={reads}
                disabled={(!bot || blocked) && !reads}
                onToggle={() => setReadsOn(reads ? null : pair)}
              />
            )}
          </SettingsCard>
        )}
        <p className="cx-card-line">{TASK_WORDS.adds}</p>
        <Foot onBack={() => to({ step: "jobs" }, `[data-page="task-${job}"]`)}>
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-next=""
            aria-disabled={cannotReview || undefined}
            onClick={() => {
              if (!bot || !account || cannotReview) return;
              to({
                step: "review",
                job,
                reads,
                botId: bot.id,
                accountId: account.id,
                drawn: null,
                note: null,
                failed: null,
              });
            }}
          >
            {TASK_WORDS.review}
          </button>
        </Foot>
      </>
    );
  } else if (ready) {
    const { on: account, who: bot } = ready;
    const blocked = bot.google?.access !== undefined;
    const missing = sent ?? now;
    const adds = missing.some(({ add }) => add !== null);
    title = TASK_WORDS.review;
    const allow = async () => {
      if (busy || blocked || sent || !step.drawn) return;
      const asked = missing.map(({ ability }) => ability);
      setSent(missing);
      setStep({ ...step, note: null, failed: null });
      const text = await onAllow(
        account,
        bot,
        step.job,
        step.reads,
        missing,
        step.drawn.reviewed,
        () => open.current,
      );
      if (!open.current) return;
      setSent(null);
      if (text !== null)
        setStep({
          ...step,
          drawn: null,
          note: null,
          failed: { accountId: account.id, botId: bot.id, asked, text },
        });
    };
    body = (
      <>
        <p className="cx-card-line cx-task-for">
          {bot.name} · {account.address}
        </p>
        {blocked && <Note text={ACCESS_WORDS.taskBlocked(bot.name, step.job)} tone="warn" />}
        {step.note && <Note {...step.note} />}
        {step.failed && <Failed text={wordsOf(step.failed)} />}
        {missing.length > 0 ? (
          <>
            <SettingsCard testId="task-missing">
              {missing.map(({ ability, line, renew, add }) =>
                add ? (
                  <AddPermissionRow
                    key={ability}
                    name={ABILITY_WORDS[ability].name}
                    icon={ICONS[ability]}
                    info={null}
                    line={line}
                    testId={`task-${ability}`}
                    busy={busy || blocked}
                    onAdd={() => setAdding({ kind: "add", accountId: account.id, group: add })}
                  />
                ) : (
                  <SettingsRow
                    key={ability}
                    icon={ICONS[ability]}
                    title={ABILITY_WORDS[ability].name}
                    line={renew ? <span className="cx-renew">{line}</span> : line}
                    testId={`task-${ability}`}
                  >
                    <PlusIcon className="cx-task-plus" />
                  </SettingsRow>
                ),
              )}
            </SettingsCard>
            <p className="cx-card-line">{TASK_WORDS.sending}</p>
          </>
        ) : (
          <p className="cx-task-on" data-testid="task-all-on">
            <CheckIcon />
            {TASK_WORDS.allOn(bot.name)}
          </p>
        )}
        <Foot
          onBack={() => {
            if (!sent) to({ step: "pick", job: step.job }, "[data-next]");
          }}
        >
          {missing.length === 0 ? (
            <button
              type="button"
              className="button"
              data-variant="primary"
              onClick={() => onView(account, bot)}
            >
              {TASK_WORDS.view}
            </button>
          ) : (
            // Each access has to be held by the sign-in first: until then, adding it is the step.
            !adds && (
              <button
                // Another list is another button: a press begun on the last one turns nothing on.
                key={`${bot.name}\n${shortOf(missing)}`}
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={busy || blocked || undefined}
                aria-busy={sent !== null || undefined}
                onClick={() => void allow()}
              >
                {TASK_WORDS.allow}
              </button>
            )
          )}
        </Foot>
      </>
    );
  }

  return (
    <>
      <Sheet title={title} testId={CARD} onClose={onClose}>
        <div className="cx-task">{body}</div>
      </Sheet>
      {adding && (
        <SignInDialog
          of={adding}
          offer={offer ?? NO_OFFER}
          accounts={accounts}
          reviewed={reviewed}
          stamp={stamp}
          fallbackFocus={heading}
          onDone={(_id, text) => {
            setAdding(null);
            setStep((held) =>
              held.step === "review"
                ? { ...held, drawn: null, note: text === null ? null : { text, tone: "ok" } }
                : held,
            );
          }}
          onAgain={() => setAdding(null)}
          onShow={onClose}
          onClose={() => setAdding(null)}
        />
      )}
    </>
  );
}

const Note = ({ text, tone }: { text: string; tone: "ok" | "warn" }) => (
  <p className="cx-task-note" data-tone={tone} role="alert" data-testid="task-note">
    {text}
  </p>
);

const Failed = ({ text }: { text: string }) => (
  <p className="form-error cx-task-note" role="alert" data-testid="task-failed">
    {text}
  </p>
);

const Foot = ({ onBack, children }: { onBack: () => void; children: ReactNode }) => (
  <div className="b-actions cx-foot">
    <button type="button" className="button" onClick={onBack}>
      {TASK_WORDS.back}
    </button>
    {children}
  </div>
);
