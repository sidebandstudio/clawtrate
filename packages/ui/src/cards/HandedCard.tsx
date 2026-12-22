// A person's message this task sent straight to another bot (`TranscriptItem.handedTo`): one
// Messaged card in the person's place, drawn from the engine's record of the message, of what has
// become of the task it opened, and of the answer that came back, an item of the conversation that
// has no row of its own there (`withoutCardAnswers`). While that bot works, its task's
// row in the list says whether it waits on the person: its questions and approvals are answered
// here, read through the task held open to look at, as a brief answers a question. An email and
// access to a Mac open that task. The card opens by itself while that bot waits and folds once it is
// answered, unless the person opened or folded it.
import type {
  ApprovalCard,
  Bot,
  ClawtrateState,
  HandedTo,
  Task,
  TranscriptItem,
} from "@clawtrate/core";
import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";
import { useView } from "../actions/view-state.ts";
import { Avatar } from "../Avatar.tsx";
import { useClawtrateSelector } from "../bridge.tsx";
import { useHeldTask } from "../brief/BriefReply.tsx";
import { linkPieces } from "../hand-to.ts";
import { Markdown } from "../Markdown.tsx";
import { itemText } from "../message-words.ts";
import { SentLinksContext, ThreadLinkChip } from "../ThreadLink.tsx";
import { ApprovalCardView } from "./ApprovalCard.tsx";
import { CardEnvContext, useCardEnv, type CardEnv } from "./context.tsx";
import { LineSummary, NoteItem, rememberReturn, useLanded } from "./MessagedCard.tsx";
import { botFor, clockOf as clock, conversationLine, firstLineOf, spokenLine } from "./model.ts";
import { Glyph } from "./parts.tsx";
import { cardDomId, pendingCards, refKey } from "./placement.ts";
import { QuestionCardView } from "./QuestionCard.tsx";

/** What the card says has become of the message. */
type HandedKey =
  | "working"
  | "question"
  | "approval"
  | "replied"
  | "failed"
  | "stopped"
  | "no-reply"
  | "settled";

const WORDS: Record<HandedKey, [string, "accent" | "warn" | "danger" | null]> = {
  working: ["Working", "accent"],
  question: ["Waiting for you", "warn"],
  approval: ["Waiting for you", "warn"],
  replied: ["Replied", "accent"],
  failed: ["Failed", "danger"],
  stopped: ["Stopped", null],
  "no-reply": ["Finished", null],
  settled: ["Sent", null],
};

export const HANDED_WORDS = {
  /** A bot's own message to another reads "Messaged": the person's is told apart. */
  messaged: "You messaged",
  you: "You",
  sent: "sent",
  replied: "replied",
  approval: (bot: string) => `${bot} needs your approval.`,
  failed: (bot: string) => `${bot} received it, and its run for this message then failed.`,
  stopped: (bot: string) => `${bot}'s run for this message was stopped before it replied.`,
  noReply: (bot: string) => `${bot}'s run finished without a reply.`,
  open: (bot: string) => `Open in ${bot}`,
} as const;

/** The task the message opened, as the list here holds it: absent where it isn't listed. */
const listedTask = (state: ClawtrateState, botId: string, key: string): Task | undefined =>
  state.tasksByBot[botId]?.find((task) => task.key === key);

/** What a task's status is while something works in it, or is about to. */
const WORKS: ReadonlySet<Task["status"]> = new Set(["queued", "running", "waiting"]);

function keyOf(handed: HandedTo, task: Task | undefined): HandedKey {
  if (handed.answer) return "replied";
  // What can still be answered comes before how the run ended: a request may outlive its run.
  if (handed.state === "open" && task?.waitingFor) return task.waitingFor;
  if (handed.end) return handed.end;
  if (handed.state !== "open") return "settled";
  // Its run stopped and no end came with it: at a plan's limit, it can still be tried again, or the
  // person went on in that task instead. Nothing works on the message, whatever came of that task.
  return task === undefined || WORKS.has(task.status) ? "working" : "settled";
}

export function HandedCard({ item, handed }: { item: TranscriptItem; handed: HandedTo }) {
  const env = useCardEnv();
  const task = useClawtrateSelector((state) => listedTask(state, handed.botId, handed.taskKey));
  const to = botFor(env.bots, handed.botId, "The bot");
  const key = keyOf(handed, task);
  const [word, tone] = WORDS[key];
  const lost = env.connection.status !== "connected";
  const live = key === "working" && !lost;
  const landed = useLanded(key === "working");
  const answerId = handed.answer?.messageId;
  const answer = env.transcripts[env.taskKey]?.items.find((each) => each.id === answerId);
  const pieces = linkPieces(itemText(item));
  // The words, or the linked tasks' titles in a message of links alone.
  const words = pieces.filter((piece) => typeof piece === "string").join("");
  const titles = pieces.flatMap((piece) => (typeof piece === "string" ? [] : [piece.title]));
  const first = firstLineOf(words) || titles.join(" ");
  const domId = `card-handed-${item.id.replace(/[^\w-]/g, "_")}`;
  // Open while the other bot waits for the person, until they open or fold it: that then stays, also
  // over a switch to another task and back.
  const waiting = key === "question" || key === "approval";
  const [left, setLeft] = useView<"open" | "folded" | "">(env.taskKey, `handed:${item.id}`, "");
  const open = left === "" ? waiting : left === "open";
  const card = useRef<HTMLDetailsElement>(null);
  // Folded with the focus on what it hid, such as "Open in …": the line has it.
  useLayoutEffect(() => {
    const line = card.current?.querySelector<HTMLElement>(":scope > summary");
    const focused = document.activeElement;
    if (!open && line && focused !== line && card.current!.contains(focused))
      line.focus({ preventScroll: true });
  }, [open]);
  // Only a task the list here holds is opened: one this person may not use is never offered.
  const canOpen = task !== undefined && env.openTask !== null;
  const openTheirs = (from: Element) => {
    rememberReturn(env.taskKey, env.bot?.id ?? null, domId, from);
    env.openTask!(to.id, handed.taskKey);
  };
  const shownWord = lost && key === "working" ? `Last seen ${word.toLowerCase()}` : word;

  let cameBack: ReactNode;
  if (key === "replied") {
    cameBack = (
      <li className="exchange-item">
        <Avatar bot={to} />
        <div>
          <div className="exchange-meta">
            <b>{to.name}</b>
            <span>{HANDED_WORDS.replied}</span>
            <time>{clock(handed.answer!.at)}</time>
          </div>
          {answer && (
            <div className="exchange-text">
              <Markdown text={itemText(answer)} reply />
            </div>
          )}
        </div>
      </li>
    );
  } else if (key === "working") {
    const phrase = livePhrase(env, handed.taskKey);
    cameBack = (
      <li className="exchange-item" data-testid="recipient-live">
        <span className="exchange-presence">
          <Avatar bot={to} />
          <Glyph state="working" />
        </span>
        <div>
          <div className="exchange-meta exchange-live">
            <b>{to.name}</b>
            <span>
              · {lost ? `Last seen ${(phrase ?? "working").toLowerCase()}` : (phrase ?? "Working")}
            </span>
          </div>
        </div>
      </li>
    );
  } else if (key === "question" || key === "approval") {
    cameBack = (
      <NoteItem lead={<Avatar bot={to} state="waiting" />} who={to.name}>
        {open && <HandedRequests taskKey={handed.taskKey} bot={to} env={env} />}
      </NoteItem>
    );
  } else {
    const note =
      key === "failed"
        ? HANDED_WORDS.failed(to.name)
        : key === "stopped"
          ? HANDED_WORDS.stopped(to.name)
          : key === "no-reply"
            ? HANDED_WORDS.noReply(to.name)
            : conversationLine(to.name, handed.state === "open" ? undefined : handed.state);
    cameBack = (
      <NoteItem lead={<Avatar bot={to} />} who={to.name}>
        <p className="exchange-note">{note}</p>
      </NoteItem>
    );
  }

  return (
    <details
      ref={card}
      className="peer-line"
      open={open}
      data-target="bot"
      data-state={key}
      data-connection={lost ? "lost" : undefined}
      data-live={live ? "" : undefined}
      data-landed={landed.on ? "" : undefined}
      id={domId}
      data-testid="handed-card"
      onToggle={(event) => {
        // Fires for the card's own opening too: only a state that isn't ours is the person's.
        const now = event.currentTarget.open;
        if (now !== open) setLeft(now ? "open" : "folded");
      }}
    >
      <LineSummary
        bot={to}
        face={live ? "working" : key === "question" || key === "approval" ? "waiting" : "idle"}
        verb={HANDED_WORDS.messaged}
        who={to.name}
        first={first}
        word={shownWord}
        tone={tone}
        name={spokenLine(`${HANDED_WORDS.messaged} ${to.name}`, first, shownWord)}
        onLanded={landed.end}
      />
      <div className="card peer-line-body">
        <ol className="exchange">
          <li className="exchange-item">
            <span className="exchange-you" aria-hidden="true" />
            <div>
              <div className="exchange-meta">
                <b>{HANDED_WORDS.you}</b>
                <span>{HANDED_WORDS.sent}</span>
                {item.timestamp !== null && <time>{clock(item.timestamp)}</time>}
              </div>
              {pieces.length > 0 && (
                <div className="exchange-text">
                  <SentLinksContext.Provider
                    value={{
                      links: item.links ?? [],
                      messageId: item.messageId ?? null,
                      taskKey: env.taskKey,
                    }}
                  >
                    {pieces.map((piece, i) => (
                      <Fragment key={i}>
                        {typeof piece === "string" ? piece : <ThreadLinkChip {...piece} />}
                      </Fragment>
                    ))}
                  </SentLinksContext.Provider>
                </div>
              )}
            </div>
          </li>
          {cameBack}
        </ol>
        {canOpen && (
          <div className="card-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={(event) => openTheirs(event.currentTarget)}
            >
              {HANDED_WORDS.open(to.name)}
            </button>
          </div>
        )}
      </div>
    </details>
  );
}

/** What the bot's running work says now, where this viewer holds its task. */
function livePhrase(env: CardEnv, taskKey: string): string | null {
  const run = env.transcripts[taskKey]?.runs.find(
    (each) => each.state === "running" || each.state === "waiting",
  );
  if (!run) return null;
  return [...run.steps].reverse().find((step) => step.status === "running")?.title ?? "Thinking";
}

/**
 * What the other bot waits on the person for, the oldest first, each as its own task draws it: read
 * through that task held open to look at, answered with the card's own write to that task. A
 * task that can't be read here leaves "Open in …" to it.
 */
function HandedRequests({ taskKey, bot, env }: { taskKey: string; bot: Bot; env: CardEnv }) {
  const transcript = useClawtrateSelector((state) => state.transcripts[taskKey]);
  const error = useHeldTask(taskKey, transcript === undefined);
  const needsYou = <p className="exchange-note">{HANDED_WORDS.approval(bot.name)}</p>;
  if (error !== null || transcript?.status === "error") return needsYou;
  if (!transcript || transcript.status === "loading")
    return <p className="exchange-note">Loading…</p>;
  const asking: CardEnv = {
    ...env,
    taskKey,
    bot,
    transcript,
    runOf: (runId) => transcript.runs.find((run) => run.id === runId),
  };
  // All of them, as in a chat: one this connection may not answer says so itself.
  const refs = pendingCards(transcript, { canApprove: true, canAnswer: true });
  return (
    <CardEnvContext.Provider value={asking}>
      {refs.map((ref) => {
        const domId = `handed-${cardDomId(ref)}`;
        const question = transcript.questions.find((each) => each.id === ref.id);
        const approval = transcript.approvals.find((each) => each.id === ref.id);
        return (
          <HandedRequest key={refKey(ref)}>
            {ref.kind === "question" ? (
              <QuestionCardView card={question!} domId={domId} answerOnly />
            ) : answeredThere(approval!) ? (
              needsYou
            ) : (
              <ApprovalCardView card={approval!} domId={domId} />
            )}
          </HandedRequest>
        );
      })}
    </CardEnvContext.Provider>
  );
}

/**
 * An approval answered only in its own task: what became of an email, also one Gmail didn't confirm,
 * shows only there, and access to a Mac is allowed "for this task", which here would name another.
 */
const answeredThere = (card: ApprovalCard): boolean =>
  card.action?.mail !== undefined || card.action?.computer !== undefined;

/** One request: when it goes with focus inside it, focus goes to the line of the card it was in. */
function HandedRequest({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    // Still on the page here: layout cleanups run before it goes.
    return () => {
      if (element?.contains(document.activeElement))
        element.closest("details")?.querySelector("summary")?.focus({ preventScroll: true });
    };
  }, []);
  return <div ref={box}>{children}</div>;
}
