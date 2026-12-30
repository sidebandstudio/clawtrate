// The rows of a bot team's open chat (#4322), each from the engine's record: what the lead asked as
// one line, every bot's answer whole under its name, what a bot asks the person, a run that ended
// with no answer, and what a Stop found. The lead's answer that closes a message others answered
// too is the one row in a box, and names them.
import {
  type Bot,
  type Run,
  type TeamAsk,
  type TeamClosing,
  type TeamItem,
  type TeamPart,
  teamRowOf,
} from "@clawtrate/core";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useView } from "../actions/view-state.ts";
import { Avatar } from "../Avatar.tsx";
import { BotFiles } from "../BotFiles.tsx";
import { useClawtrateSelector } from "../bridge.tsx";
import { ApprovalCardView } from "../cards/ApprovalCard.tsx";
import { BotRequests } from "../cards/BotRequests.tsx";
import { CardEnvContext, useCardEnv } from "../cards/context.tsx";
import { rememberReturn } from "../cards/MessagedCard.tsx";
import { listedTask } from "../cards/model.ts";
import { QuestionCardView } from "../cards/QuestionCard.tsx";
import { clockTime } from "../format.ts";
import { ChevronIcon } from "../icons.tsx";
import { RunEnding } from "../LiveTurn.tsx";
import { runDuration } from "../live.ts";
import { Markdown } from "../Markdown.tsx";
import { Pictures } from "../Pictures.tsx";
import { fileSender } from "../work/file-sender.ts";
import { useBotOf, useTeamChat } from "./context.ts";
import { actionsWord, OPEN_CHAT_WORDS as W, TEAM_FACES } from "./words.ts";
import "./open-chat.css";

/** Another bot's answer taller than this shows its first lines until the rest is asked for. */
const FOLD_PX = 194;

type Row = Exclude<TeamPart, { kind: "to" }>;

/** `children`: the row as any chat draws it, which the lead's own words are. */
export function TeamRow({ item, children }: { item: TeamItem; children?: ReactNode }) {
  const part = item.team as Row;
  switch (part.kind) {
    case "lead":
      return (
        <LeadRow item={item} part={part}>
          {children}
        </LeadRow>
      );
    case "asked":
      return <AskedLine asks={part.asks} />;
    case "answer":
      return <AnswerRow item={item} part={part} />;
    case "request":
      return <SettledRequest item={item} part={part} />;
    case "needs":
      return <NeedsRow item={item} ask={part.ask} />;
    case "ended":
      return <EndedRow item={item} ask={part.ask} />;
    case "stopped":
      return <StoppedRow item={item} rows={part.rows} />;
  }
}

/** A bot's words in the open, its face beside them for as long as they last. */
function Said({
  bot,
  item,
  meta,
  closing = false,
  children,
}: {
  bot: Bot;
  item: TeamItem;
  /** Its name and time; null under a name that stands already. */
  meta: ReactNode;
  closing?: boolean;
  children: ReactNode;
}) {
  const { found } = useTeamChat();
  const row = teamRowOf(item);
  return (
    <article
      className="team-said"
      aria-label={bot.name}
      data-item={item.id}
      data-team-row={row}
      data-words=""
      data-under={meta === null ? "" : undefined}
      data-closing={closing ? "" : undefined}
      data-found={found === row ? "" : undefined}
    >
      {meta === null ? <span /> : <Avatar bot={bot} />}
      <div className="team-body">
        {closing ? (
          <div className="team-closing">
            {meta}
            {children}
          </div>
        ) : (
          <>
            {meta}
            {children}
          </>
        )}
      </div>
    </article>
  );
}

function Meta({
  bot,
  at,
  ref,
  children,
}: {
  bot: Bot;
  at: number | null;
  ref?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <h2 className="team-meta" tabIndex={-1} ref={ref}>
      <bdi>{bot.name}</bdi>
      {at !== null && <time>{clockTime(at)}</time>}
      {children}
    </h2>
  );
}

/**
 * The way to what a bot did for the chat: that very task, where the list here holds it. `at`: where
 * in the chat it stands, as one task can have several; the way back has the focus on the same one.
 */
function OpenTheirs({
  ask,
  bot,
  words,
  at = "row",
}: {
  ask: TeamAsk;
  bot: Bot;
  words?: string;
  at?: "row" | "asked" | "end" | "needs";
}) {
  const env = useCardEnv();
  const id = `team-open-${at}-${ask.taskKey}`;
  const listed = useClawtrateSelector(
    (state) => listedTask(state, bot.id, ask.taskKey) !== undefined,
  );
  const canOpen = listed && env.openTask !== null && env.bots.some((each) => each.id === bot.id);
  if (!canOpen) return words === undefined ? null : <span>{words}</span>;
  return (
    <button
      type="button"
      id={id}
      aria-label={words === undefined ? undefined : `${words} by ${bot.name}. ${W.open(bot.name)}`}
      onClick={(event) => {
        rememberReturn(env.taskKey, env.bot?.id ?? null, id, event.currentTarget);
        env.openTask!(bot.id, ask.taskKey);
      }}
    >
      {words ?? W.open(bot.name)}
    </button>
  );
}

function LeadRow({
  item,
  part,
  children,
}: {
  item: TeamItem;
  part: Extract<TeamPart, { kind: "lead" }>;
  children: ReactNode;
}) {
  const { lead } = useTeamChat();
  return (
    <Said
      bot={lead}
      item={item}
      meta={part.head ? <Meta bot={lead} at={item.timestamp} /> : null}
      closing={part.closing !== undefined}
    >
      {children}
      {part.closing && <Closing row={teamRowOf(item)} closing={part.closing} />}
    </Said>
  );
}

/** Who else answered, each a way to that answer, and who didn't. */
function Closing({
  row: from,
  closing: { answered, out, later },
}: {
  row: string;
  closing: TeamClosing;
}) {
  const { goTo } = useTeamChat();
  const botOf = useBotOf();
  const pills = (list: TeamClosing["answered"]) =>
    list.map(({ botId, row }) => {
      const bot = botOf(botId);
      return (
        <button
          key={row}
          type="button"
          aria-label={W.goTo(bot.name)}
          onClick={() => goTo(row, from)}
        >
          <Avatar bot={bot} />
          <bdi>{bot.name}</bdi>
        </button>
      );
    });
  return (
    <div className="team-also">
      <span>{W.also}</span>
      {pills(answered)}
      {out.length > 0 && (
        <span className="team-out">{W.out(out.map((botId) => botOf(botId).name))}</span>
      )}
      {later.length > 0 && (
        <>
          <span>{W.later}</span>
          {pills(later)}
        </>
      )}
    </div>
  );
}

/** "Pip asked June and Otto": one line for what a run asked at once, open to each request's words. */
function AskedLine({ asks }: { asks: readonly TeamAsk[] }) {
  const { lead } = useTeamChat();
  const botOf = useBotOf();
  const bots = [...new Set(asks.map(({ botId }) => botId))].map(botOf);
  const words = W.asked(
    lead.name,
    bots.map(({ name }) => name),
  );
  const spoken = `${lead.name} asked ${bots.map(({ name }) => name).join(", ")}. ${W.showAsked}`;
  return (
    <details className="peer-line team-asked" data-testid="team-asked">
      <summary aria-label={spoken}>
        <Faces bots={bots} />
        <span className="team-asked-words">{words}</span>
        <ChevronIcon className="chevron" />
      </summary>
      <div className="card peer-line-body">
        <ol className="exchange">
          {asks.map((ask) => {
            const bot = botOf(ask.botId);
            return (
              <li className="exchange-item" key={ask.taskKey}>
                <Avatar bot={lead} />
                <div>
                  <div className="exchange-meta">
                    <b>{lead.name}</b>
                    <span>{W.askedOne(bot.name)}</span>
                    <time>{clockTime(ask.at)}</time>
                  </div>
                  {ask.text === null ? (
                    <p className="exchange-note team-open">
                      <OpenTheirs ask={ask} bot={bot} at="asked" />
                    </p>
                  ) : (
                    <div className="exchange-text">
                      <Markdown text={ask.textCut ? `${ask.text}…` : ask.text} reply />
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </details>
  );
}

/** The bots' faces side by side; past `TEAM_FACES`, how many more. */
export function Faces({ bots }: { bots: readonly Bot[] }) {
  return (
    <span className="team-faces" aria-hidden="true">
      {bots.slice(0, TEAM_FACES).map((bot) => (
        <Avatar key={bot.id} bot={bot} />
      ))}
      {bots.length > TEAM_FACES && <span>+{bots.length - TEAM_FACES}</span>}
    </span>
  );
}

function AnswerRow({
  item,
  part,
}: {
  item: TeamItem;
  part: Extract<TeamPart, { kind: "answer" }>;
}) {
  const { lead, taskKey } = useTeamChat();
  const bot = useBotOf()(part.ask.botId);
  const { ask, text, pictures, files } = part;
  const actions = ask.stand?.actions ?? 0;
  const meta = (
    <Meta bot={bot} at={item.timestamp}>
      {actions > 0 ? (
        <OpenTheirs ask={ask} bot={bot} words={actionsWord(actions)} />
      ) : (
        // One cut short has it after its words.
        !part.cut && <OpenTheirs ask={ask} bot={bot} />
      )}
      {part.late && (
        <span className="team-late">
          {W.late(ask.runId === null ? null : lead.name, clockTime(ask.at))}
        </span>
      )}
    </Meta>
  );
  return (
    <Said bot={bot} item={item} meta={meta}>
      {text.trim() !== "" && (
        // What a person asked of one bot is its whole answer: only what the lead gathered folds.
        <Folded view={teamRowOf(item)} bot={bot.name} folds={ask.runId !== null}>
          <Markdown text={text} reply />
        </Folded>
      )}
      {part.cut && (
        <p className="exchange-note team-open">
          <OpenTheirs ask={ask} bot={bot} at="end" />
        </p>
      )}
      <Pictures taskKey={ask.taskKey} openTask={taskKey} pictures={pictures} />
      <BotFiles
        taskKey={ask.taskKey}
        openTask={taskKey}
        files={files}
        sender={fileSender(ask.botId, bot.name)}
        sentAt={item.timestamp}
      />
    </Said>
  );
}

function Folded({
  view,
  bot,
  folds,
  children,
}: {
  view: string;
  bot: string;
  folds: boolean;
  children: ReactNode;
}) {
  const { taskKey, holdPlace } = useTeamChat();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useView<boolean>(taskKey, `whole:${view}`, false);
  useLayoutEffect(() => {
    const words = box.current?.firstElementChild;
    if (!folds || !words) return;
    // A few lines past the fold aren't worth a press.
    const measure = () => setLong(words.scrollHeight > FOLD_PX * 1.25);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(words);
    return () => observer.disconnect();
  }, [folds]);
  const folded = long && !open;
  return (
    <>
      <div className="msg" data-role="assistant">
        <div ref={box} id={id} className="bubble" data-folded={folded ? "" : undefined}>
          {children}
        </div>
      </div>
      {long && (
        <button
          type="button"
          className="team-more"
          aria-expanded={open}
          aria-controls={id}
          aria-label={W.answerOf(bot, !open)}
          onClick={({ currentTarget }) => {
            holdPlace();
            setOpen(!open);
            // Folded from its end, the answer's place is above: the button comes along.
            if (open)
              requestAnimationFrame(() => currentTarget.scrollIntoView({ block: "nearest" }));
          }}
        >
          {open ? "Show less" : "Show all"}
          <ChevronIcon />
        </button>
      )}
    </>
  );
}

/** The card's env as its bot's own task has it, for a card drawn from the chat. */
function useTheirEnv(ask: TeamAsk, bot: Bot) {
  const env = useCardEnv();
  return { ...env, taskKey: ask.taskKey, bot, runOf: () => undefined };
}

/**
 * The task whose waiting row held the focus as it went, for the row of what was chosen, drawn in
 * the same commit: the bot's name over it has the focus then.
 */
let focusLeaving: string | null = null;

function SettledRequest({
  item,
  part: { ask, entry },
}: {
  item: TeamItem;
  part: Extract<TeamPart, { kind: "request" }>;
}) {
  const bot = useBotOf()(ask.botId);
  const env = useTheirEnv(ask, bot);
  const domId = `team-${entry.id.replace(/[^\w-]/g, "_")}`;
  const name = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (focusLeaving === ask.taskKey) name.current?.focus({ preventScroll: true });
  }, [ask.taskKey]);
  return (
    <Said bot={bot} item={item} meta={<Meta bot={bot} at={item.timestamp} ref={name} />}>
      <CardEnvContext.Provider value={env}>
        {entry.kind === "approval" ? (
          <ApprovalCardView card={entry.card} domId={domId} />
        ) : (
          <QuestionCardView card={entry.card} domId={domId} answerOnly />
        )}
      </CardEnvContext.Provider>
    </Said>
  );
}

/** What a bot asks the person, answered here in the card its own task draws. */
function NeedsRow({ item, ask }: { item: TeamItem; ask: TeamAsk }) {
  const env = useCardEnv();
  const bot = useBotOf()(ask.botId);
  const name = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const row = name.current?.closest(".team-said");
    // Still on the page here: layout cleanups run before it goes.
    return () => {
      if (!row?.contains(document.activeElement)) return;
      focusLeaving = ask.taskKey;
      queueMicrotask(() => (focusLeaving = null));
    };
  }, [ask.taskKey]);
  return (
    <Said
      bot={bot}
      item={item}
      meta={
        <Meta bot={bot} at={null} ref={name}>
          <OpenTheirs ask={ask} bot={bot} at="needs" />
        </Meta>
      }
    >
      <BotRequests taskKey={ask.taskKey} bot={bot} env={env} />
    </Said>
  );
}

function EndedRow({ item, ask }: { item: TeamItem; ask: TeamAsk }) {
  const env = useCardEnv();
  const bot = useBotOf()(ask.botId);
  const { stand } = ask;
  // Its card while that is how it stands: tried again or answered since, the engine's words of then.
  const failed = stand?.state === "failed" && stand.run !== null ? stand.run : null;
  const told = item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join(" ");
  const words =
    stand?.state === "stopped"
      ? W.halted(bot.name)
      : told || (stand?.state === "no-reply" ? W.noAnswer(bot.name) : W.notAnswered(bot.name));
  return (
    <Said bot={bot} item={item} meta={<Meta bot={bot} at={item.timestamp} />}>
      {failed ? (
        <RunEnding
          // Nothing is sent again from here: its answer would not come back to this chat.
          run={{ ...failed, anchorItemId: null }}
          bot={bot}
          transcript={{ ...env.transcript, sessionKey: ask.taskKey, items: [], runs: [failed] }}
          taskKey={ask.taskKey}
        />
      ) : (
        <p className="team-quiet">{words}</p>
      )}
    </Said>
  );
}

/** What a Stop found of each bot, the lead first, and the way to the answers there were. */
function StoppedRow({
  item,
  rows,
}: {
  item: TeamItem;
  rows: Extract<TeamPart, { kind: "stopped" }>["rows"];
}) {
  const { lead, goTo, entries, chat } = useTeamChat();
  const env = useCardEnv();
  const botOf = useBotOf();
  const id = useId();
  const standOf = new Map(
    chat.items.flatMap(({ team }) =>
      team?.kind === "asked" ? team.asks.map((ask) => [ask.taskKey, ask.stand] as const) : [],
    ),
  );
  const words = ({ taskKey, runId, was, row }: (typeof rows)[number]): string => {
    const stand = standOf.get(taskKey);
    const run: Run | null | undefined =
      taskKey === env.taskKey ? env.runOf(runId) : stand?.run?.id === runId ? stand.run : null;
    if (was === "answered") {
      const answer = entries.find((each) => each.kind === "answer" && each.taskKey === taskKey);
      const at = answer?.at ?? chat.items.find((each) => teamRowOf(each) === row)?.timestamp;
      return at == null ? "Had answered" : `Had answered at ${clockTime(at)}`;
    }
    if (was === "queued") return "Stopped before it began";
    if (was === "waiting") {
      // What is read of the team holds nothing the lead itself asked.
      if (taskKey === env.taskKey) return "Stopped while it waited for you";
      const asked = entries.findLast((each) => each.kind !== "answer" && each.taskKey === taskKey);
      const what = asked?.kind === "question" ? "question" : "request";
      return `Stopped while it waited for you. Its ${what} is closed`;
    }
    const after = run && runDuration(run);
    const count = taskKey === env.taskKey ? 0 : (stand?.actions ?? 0);
    return `Stopped${after ? ` after ${after}` : ""}${count ? ` · ${actionsWord(count)}` : ""}`;
  };
  const shown = rows.toSorted((a, b) => Number(b.botId === lead.id) - Number(a.botId === lead.id));
  return (
    <section
      className="team-list"
      data-testid="team-stopped"
      data-item={item.id}
      aria-labelledby={id}
    >
      <h2 id={id} tabIndex={-1}>
        {W.stoppedTitle} <time>{clockTime(item.timestamp)}</time>
      </h2>
      <ul>
        {shown.map((each) => {
          const bot = botOf(each.botId);
          const { row } = each;
          const inside = (
            <>
              <Avatar bot={bot} />
              <bdi>{bot.name}</bdi>
              <small>{words(each)}</small>
            </>
          );
          return (
            <li key={`${each.taskKey}:${each.runId}`}>
              {each.was === "answered" && row !== null ? (
                <button type="button" onClick={() => goTo(row)}>
                  {inside}
                </button>
              ) : (
                <div>{inside}</div>
              )}
            </li>
          );
        })}
      </ul>
      <p>{W.notUndone}</p>
    </section>
  );
}
