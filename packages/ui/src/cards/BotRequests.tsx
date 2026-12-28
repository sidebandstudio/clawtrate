// What another bot waits on the person for, answered in the card that messaged it: a person's
// message handed to that bot (HandedCard.tsx), or a bot's own message to it (MessagedCard.tsx).
// Its questions and approvals are read through its task held open to look at, as a brief answers a
// question. An email and access to a Mac open that task. The card opens by itself while that bot
// waits and folds once it is answered, unless the person opened or folded it.
import { takesAnswer, waitsForWords, type ApprovalCard, type Bot } from "@clawtrate/core";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useView } from "../actions/view-state.ts";
import { useClawtrateSelector } from "../bridge.tsx";
import { useHeldTask } from "../brief/BriefReply.tsx";
import { allowedOn, engineMachine, machineName } from "../format.ts";
import { ApprovalCardView } from "./ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "./context.tsx";
import { mailShown, mailWords, mayDecline, maySend } from "./mail-words.ts";
import { whoAllows } from "./model.ts";
import { cardDomId, openCards, refKey } from "./placement.ts";
import { QuestionCardView } from "./QuestionCard.tsx";
import { RequestBoundary } from "./RequestBoundary.tsx";

/** What a card's line says while its bot waits on the person. */
export const WAITING_WORD = "Waiting for you";

const needsApproval = (bot: string) => `${bot} needs your approval.`;

/**
 * A card that is open while its bot waits for the person, until they open or fold it: that then
 * stays, also over a switch to another task and back. `view` is the card's key in that state.
 */
export function useOpenWhile(
  waiting: boolean,
  taskKey: string,
  view: string,
): {
  ref: RefObject<HTMLDetailsElement | null>;
  open: boolean;
} {
  const [left, setLeft] = useView<"open" | "folded" | "">(taskKey, view, "");
  const open = left === "" ? waiting : left === "open";
  const ref = useRef<HTMLDetailsElement>(null);
  const drawn = useRef(open);
  useLayoutEffect(() => {
    drawn.current = open;
    // Folded with the focus on what it hid, such as "Open in …": the line has it.
    const line = ref.current?.querySelector<HTMLElement>(":scope > summary");
    const focused = document.activeElement;
    if (!open && line && focused !== line && ref.current!.contains(focused))
      line.focus({ preventScroll: true });
  }, [open]);
  // Only a state that isn't the one drawn is the person's. Read as it changes, not on `toggle`,
  // which comes a task later: a change the engine sent in between can draw the card their way, and
  // their fold would be lost (#4324). Watched before the card can be clicked.
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const seen = new MutationObserver(() => {
      if (card.open !== drawn.current) setLeft(card.open ? "open" : "folded");
    });
    seen.observe(card, { attributeFilter: ["open"] });
    return () => seen.disconnect();
  }, [setLeft]);
  return { ref, open };
}

/**
 * What the other bot waits on the person for, the oldest first, each as its own task draws it: read
 * through that task held open to look at, answered with the card's own write to that task. A
 * task that can't be read here leaves "Open in …" to it. `runId`: only what that run asks.
 */
export function BotRequests({
  taskKey,
  bot,
  env,
  runId,
}: {
  taskKey: string;
  bot: Bot;
  env: CardEnv;
  runId?: string;
}) {
  const transcript = useClawtrateSelector((state) => state.transcripts[taskKey]);
  const error = useHeldTask(taskKey, transcript === undefined);
  const needsYou = <p className="exchange-note">{needsApproval(bot.name)}</p>;
  if (error !== null || transcript?.status === "error") return needsYou;
  if (!transcript || transcript.status === "loading")
    return <p className="exchange-note">Loading…</p>;
  const asking: CardEnv = {
    ...env,
    taskKey,
    bot,
    transcript,
    runOf: (id) => transcript.runs.find((run) => run.id === id),
  };
  // All of them, as in a chat: one this connection may not answer says so itself.
  const refs = openCards(transcript);
  return (
    <CardEnvContext.Provider value={asking}>
      {refs.map((ref) => {
        const domId = `handed-${cardDomId(ref)}`;
        const question = transcript.questions.find((each) => each.id === ref.id);
        const approval = transcript.approvals.find((each) => each.id === ref.id);
        if (runId !== undefined && (question ?? approval)?.runId !== runId) return null;
        return (
          <BotRequest key={refKey(ref)}>
            <RequestBoundary
              shows={question ?? approval}
              asks={ref.kind === "question" ? "question" : "approval"}
              bot={bot.name}
              waits={waitsForWords((question ?? approval)!)}
              domId={domId}
              elsewhere
            >
              {ref.kind === "question" ? (
                <QuestionCardView card={question!} domId={domId} answerOnly />
              ) : answeredThere(approval!) ? (
                <p className="exchange-note">{thereLine(approval!, bot, env)}</p>
              ) : (
                <ApprovalCardView card={approval!} domId={domId} />
              )}
            </RequestBoundary>
          </BotRequest>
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
  card.action?.mail !== undefined ||
  card.action?.computer !== undefined ||
  card.action?.macBlocked !== undefined;

/**
 * What such an approval says here: an email someone else has to send says who can, as its card does,
 * and that this person can still decline it there when they may.
 */
function thereLine(card: ApprovalCard, bot: Bot, env: CardEnv): string {
  const mail = card.action?.mail;
  const machine = engineMachine(env.connection);
  if (!mail)
    return takesAnswer(card)
      ? needsApproval(bot.name)
      : whoAllows(card, allowedOn(env.connection) ?? machineName(env.connection));
  if (maySend(env.connection.scopes, card)) return needsApproval(bot.name);
  const shown = mailShown(card, mail);
  const { line } = mailWords(shown, mail, bot.name, false, machine, card);
  return shown === "waiting" && mayDecline(card, false, env.connection.canApprove)
    ? `${line} You can still choose Don't send in ${bot.name}.`
    : line;
}

/**
 * One request: when it goes with focus inside it, focus goes to the line of the card it was in, or,
 * in a bot team's open chat, to the name of the bot over it.
 */
function BotRequest({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    // Still on the page here: layout cleanups run before it goes.
    return () => {
      if (!element?.contains(document.activeElement)) return;
      const line =
        element.closest("details")?.querySelector("summary") ??
        element.closest(".team-said")?.querySelector<HTMLElement>(".team-meta");
      line?.focus({ preventScroll: true });
    };
  }, []);
  return <div ref={box}>{children}</div>;
}
