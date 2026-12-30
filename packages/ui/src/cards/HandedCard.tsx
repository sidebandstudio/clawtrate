// A person's message this task sent straight to another bot (`TranscriptItem.handedTo`): one
// Messaged card in the person's place, drawn from the engine's record of the message, of what has
// become of the task it opened, and of the answer that came back, an item of the conversation that
// has no row of its own there (`withoutCardAnswers`). While that bot works, its task's
// row in the list says whether it waits on the person: its questions and approvals are answered
// here (BotRequests.tsx).
import type { HandedTo, Task, TranscriptItem } from "@clawtrate/core";
import { Fragment, type ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useClawtrateSelector } from "../bridge.tsx";
import { linkPieces } from "../hand-to.ts";
import { itemText } from "../message-words.ts";
import { SentLinksContext, ThreadLinkChip } from "../ThreadLink.tsx";
import { writtenBy } from "../whose.ts";
import { BotRequests, useOpenWhile, WAITING_WORD } from "./BotRequests.tsx";
import { useCardEnv, type CardEnv } from "./context.tsx";
import { BotWords, LineSummary, NoteItem, rememberReturn, useLanded } from "./MessagedCard.tsx";
import {
  botFor,
  clockOf as clock,
  conversationLine,
  firstLineOf,
  listedTask,
  spokenLine,
} from "./model.ts";
import { Glyph } from "./parts.tsx";

/** What the card says has become of the message. */
type HandedKey =
  | "paused"
  | "working"
  | "question"
  | "approval"
  | "replied"
  | "failed"
  | "stopped"
  | "no-reply"
  | "settled";

const WORDS: Record<HandedKey, [string, "accent" | "warn" | "danger" | null]> = {
  paused: ["Paused", null],
  working: ["Working", "accent"],
  question: [WAITING_WORD, "warn"],
  approval: [WAITING_WORD, "warn"],
  replied: ["Replied", "accent"],
  failed: ["Failed", "danger"],
  stopped: ["Stopped", null],
  "no-reply": ["Finished", null],
  settled: ["Sent", null],
};

export const HANDED_WORDS = {
  /** A bot's own message to another reads "Messaged": the person's is told apart. */
  messaged: (who: string) => `${who} messaged`,
  you: "You",
  sent: "sent",
  replied: "replied",
  failed: (bot: string) => `${bot}'s run for this message failed.`,
  stopped: (bot: string) => `${bot}'s run for this message was stopped before it replied.`,
  noReply: (bot: string) => `${bot}'s run finished without a reply.`,
  open: (bot: string) => `Open in ${bot}`,
  /** Said once that bot's task shows the answer. */
  shown: "Showing the answer",
  /** Shown when that task has it no more, or further back than the app keeps. */
  notThere: "That answer can't be shown here. This task is open at its latest message.",
} as const;

/** What a task's status is while something works in it, or is about to. */
const WORKS: ReadonlySet<Task["status"]> = new Set(["queued", "running", "waiting"]);

function keyOf(handed: HandedTo, task: Task | undefined): HandedKey {
  if (handed.answer) return "replied";
  // What can still be answered comes before how the run ended: a request may outlive its run.
  if (handed.state === "open" && task?.waitingFor) return task.waitingFor;
  if (handed.end) return handed.end;
  if (handed.state !== "open") return "settled";
  if (task?.teamHeld) return "paused";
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
  // With a team, someone else's message names them where the person's own says You.
  const sender = writtenBy(item) ?? HANDED_WORDS.you;
  const domId = `card-handed-${item.id.replace(/[^\w-]/g, "_")}`;
  const waiting = key === "question" || key === "approval";
  const { ref, open } = useOpenWhile(waiting, env.taskKey, `handed:${item.id}`);
  // Only a task the list here holds is opened: one this person may not use is never offered.
  const canOpen = task !== undefined && env.openTask !== null;
  const openTheirs = (from: Element) => {
    rememberReturn(env.taskKey, env.bot?.id ?? null, domId, from);
    // At the answer itself, whatever that bot did in the task since.
    const theirs = handed.answer?.theirId;
    env.openTask!(to.id, handed.taskKey, theirs === undefined ? undefined : { messageId: theirs });
  };
  const openButton = canOpen && (
    <button
      type="button"
      className="button"
      data-size="sm"
      title={HANDED_WORDS.open(to.name)}
      onClick={(event) => openTheirs(event.currentTarget)}
    >
      {HANDED_WORDS.open(to.name)}
    </button>
  );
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
          {answer && <BotWords text={itemText(answer)} open={open} />}
        </div>
      </li>
    );
  } else if (key === "paused") {
    cameBack = (
      <NoteItem lead={<Avatar bot={to} />} who={to.name}>
        <p className="exchange-note">This message waits until {to.name} resumes on this team.</p>
      </NoteItem>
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
  } else if (waiting) {
    cameBack = (
      <NoteItem lead={<Avatar bot={to} state="waiting" />} who={to.name}>
        {open && <BotRequests taskKey={handed.taskKey} bot={to} env={env} />}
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

  const receipt = (
    <details
      ref={ref}
      className="peer-line"
      open={open}
      data-target="bot"
      data-state={key}
      data-connection={lost ? "lost" : undefined}
      data-live={live ? "" : undefined}
      data-landed={key !== "paused" && landed.on ? "" : undefined}
      id={domId}
      data-testid="handed-card"
    >
      <LineSummary
        bot={to}
        face={live ? "working" : waiting ? "waiting" : "idle"}
        verb={HANDED_WORDS.messaged(sender)}
        who={to.name}
        first={first}
        word={shownWord}
        tone={tone}
        name={spokenLine(`${HANDED_WORDS.messaged(sender)} ${to.name}`, first, shownWord)}
        onLanded={landed.end}
      />
      <div className="card peer-line-body">
        {openButton && <div className="card-actions">{openButton}</div>}
        <ol className="exchange">
          <li className="exchange-item">
            <span className="exchange-you" aria-hidden="true" />
            <div>
              <div className="exchange-meta">
                <b>{sender}</b>
                <span>{HANDED_WORDS.sent}</span>
                {item.timestamp !== null && <time>{clock(item.timestamp)}</time>}
              </div>
              {pieces.length > 0 && (
                <div className="exchange-text">
                  <SentLinksContext.Provider
                    value={{
                      links: item.links ?? [],
                      messageId: item.cantChange ? null : (item.messageId ?? null),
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
      </div>
    </details>
  );
  // The disclosure stays mounted as the answer comes: once it has, its task opens from the folded line.
  return (
    <div className="peer-line peer-send">
      {receipt}
      {!open && key === "replied" && openButton}
    </div>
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
