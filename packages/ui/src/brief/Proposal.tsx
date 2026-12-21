// A bot's proposal of a brief on a schedule (`engineLine` `brief-proposed`), drawn as a card to
// check, change and turn on, or to cancel. Nothing is scheduled until the person presses: Turn on
// is the Repeat card's own create, with its held attempt, so a press again after a lost answer is
// the same create; Save change is the routine's own guarded edit. Each press shows the engine what
// the card showed, and the write the engine takes keeps that on the card's line as its receipt: what
// the card says after is that receipt, the same on every app on the engine, never the routines now.
import {
  BRIEF_READS,
  gatewayStamp,
  type BriefRead,
  type ProposalPress,
  type Routine,
  type RoutineWrite,
} from "@clawtrate/core";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { viewerZone, zoneCity } from "../routines/schedule.ts";
import {
  briefHere,
  chatCreates,
  changesFrom,
  choiceOf,
  createBrief,
  errorText,
  newRoutine,
  OnLine,
  pausedLine,
  RepeatCard,
  useHourClock,
  writeNote,
  type Choice,
  type CreateAnswer,
  type Creation,
} from "./Repeat.tsx";
import {
  cancelProposal,
  newestProposal,
  proposalKey,
  useCancelled,
  type Proposed,
} from "./proposals.ts";
import "./brief.css";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What a brief reads, by kind, as the card names it. */
const READ_WORDS: Record<BriefRead["kind"], string> = {
  overnight: "your bots' work since the last brief",
  questions: "questions waiting on you",
  tasks: "tasks that need you",
  routines: "routines due today",
};

/** "Your bots' work since the last brief, questions waiting on you and routines due today." */
export function readsWords(reads: readonly BriefRead["kind"][]): string {
  const parts = BRIEF_READS.filter((kind) => reads.includes(kind)).map((kind) => READ_WORDS[kind]);
  if (parts.length === 0) return "Nothing.";
  const text =
    parts.length < 2 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

/** "weekdays at 8:00 AM New York": a proposal as the bot gave it, or a routine's days and time. */
export function proposedWords({
  days,
  time,
  timeZone,
}: Pick<Proposed, "days" | "time" | "timeZone">): string {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    hour: "numeric",
    minute: "2-digit",
  }).format(Date.UTC(2000, 0, 1, hour, minute));
  const sorted = [...days].sort((a, b) => a - b);
  const names = sorted.map((day) => DAY_NAMES[day] ?? "");
  const when =
    sorted.length === 7
      ? "every day"
      : sorted.join() === "1,2,3,4,5"
        ? "weekdays"
        : names.length < 2
          ? names.join("")
          : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${when} at ${clock} ${zoneCity(timeZone)}`;
}

/** What is said on a day with nothing new, and on a day the brief can't be written. */
export const QUIET_WORDS = "A short brief says so. If it can't run, this chat says why instead.";

/** A line in the card's place: a receipt of what was done, or why there is nothing to do here. */
function Said({ id, children }: { id: string; children: string }) {
  return (
    <p className="rproposal-said" data-testid={id}>
      {children}
    </p>
  );
}

function Wrap({ children }: { children: ReactNode }) {
  return (
    <div className="rproposal" data-testid="proposal">
      {children}
    </div>
  );
}

/**
 * A card a press was taken on is its receipt, wherever it is in the chat, as the engine keeps it on
 * the card: what that press wrote, never what the routines say now. Of the rest, only the newest
 * proposal in a chat is a card; an earlier one says what it proposed.
 */
export function BriefProposal({
  line,
  bot,
  messageId,
}: {
  line: Proposed;
  bot: string;
  messageId: string | undefined;
}) {
  const env = useContext(CardEnvContext);
  if (!env) return null;
  const name = env.bots.find((each) => each.id === line.botId)?.name ?? bot;
  const { receipt } = line;
  if (receipt)
    return (
      <Wrap>
        {receipt.did === "changed" ? (
          <Said id="proposal-changed">{`Changed to ${proposedWords(receipt)}.`}</Said>
        ) : (
          <Said id="proposal-turned-on">{`Turned on for ${proposedWords(receipt)}.`}</Said>
        )}
      </Wrap>
    );
  if (newestProposal(env.transcript.items) !== line)
    return (
      <Wrap>
        <Said id="proposal-earlier">{`${name} proposed ${proposedWords(line)}.`}</Said>
      </Wrap>
    );
  return <ProposalHere env={env} line={line} name={name} messageId={messageId} />;
}

function ProposalHere({
  env,
  line,
  name,
  messageId,
}: {
  env: CardEnv;
  line: Proposed;
  name: string;
  messageId: string | undefined;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const now = useHourClock();
  const key = proposalKey(env.connection.gatewayId, line);
  const closed = useCancelled(bridge, key);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A press the engine took: the card waits for the receipt that write left on it.
  const [pressTaken, setTaken] = useState(false);
  const pressing = useRef(false);
  const { routines, revision } = state.routines;
  const stamp = () => gatewayStamp(env.connection);

  // Which brief this chat has comes only from a read: the routine a change names, by its id; else
  // the bot's routines, for one kept in this chat (made since a new one was proposed: the card is
  // then a change to it). The shared list is capped, so it never says which brief this is, nor
  // that one was deleted. A new list, or a press answered, only reads again: each answer newer
  // than the last one kept stands, so a list that changes meanwhile never holds the card back.
  const [answered, setAnswered] = useState(0);
  const named = line.routineId;
  const identity = JSON.stringify([stamp(), line.botId, named, env.taskKey]);
  const [read, setRead] = useState<{ identity: string; routine: Routine | null } | null>(null);
  const asked = useRef(0);
  const newest = useRef(0);
  const readKey = env.connected
    ? JSON.stringify([identity, revision, env.connection.hello, answered])
    : null;
  useEffect(() => {
    if (readKey === null) return;
    const order = ++asked.current;
    const reading = async (): Promise<Routine | null> => {
      if (named !== null) {
        const one = await env.invoke({ type: "readRoutine", id: named, stamp: stamp() });
        return one && briefHere(one, named, env.taskKey) ? one : null;
      }
      const all = await env.invoke({ type: "readBotRoutines", botId: line.botId });
      const here = all.routines.filter((each) => briefHere(each, null, env.taskKey));
      return here.find((each) => each.enabled) ?? here[0] ?? null;
    };
    reading().then(
      (routine) => {
        if (order < newest.current) return;
        newest.current = order;
        setRead({ identity, routine });
      },
      () => undefined,
    );
    // The key says what it reads; `env` and the rest are new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey]);
  const shown = read?.identity === identity ? read : null;
  const routine = shown?.routine ?? null;
  const change = routine !== null;

  if (closed)
    return (
      <Wrap>
        <Said id="proposal-cancelled">
          {line.routineId !== null
            ? "Cancelled. The brief stays as it was."
            : "Cancelled. Nothing was set up."}
        </Said>
      </Wrap>
    );
  // An engine from before receipts would take a press and leave the card without one: none here.
  if (env.connection.proposalReceipts !== true)
    return (
      <Wrap>
        <Said id="proposal-older">{`${name} proposed ${proposedWords(line)}.`}</Said>
        <Said id="proposal-update">Update the engine to turn this on from chat.</Said>
      </Wrap>
    );
  // Nothing is drawn until a read says which brief this chat has: the card starts from it.
  if (shown === null) return null;
  // A change to a routine its own read says is gone, or to one whose schedule the card can't hold.
  if (named !== null && routine === null)
    return (
      <Wrap>
        <Said id="proposal-gone">The brief this changes was deleted.</Said>
      </Wrap>
    );
  if (routine !== null && choiceOf(routine, now) === null)
    return (
      <Wrap>
        <Said id="proposal-cant">{`${name} proposed ${proposedWords(line)}. Change it in Routines.`}</Said>
      </Wrap>
    );
  // Offer nothing this app can't do: only an engine whose brief routines name their chat, to one
  // that may change it.
  if (
    !env.connection.briefRoutines ||
    !env.connection.canAdmin ||
    messageId === undefined ||
    (change && !routine.change)
  )
    return (
      <Wrap>
        <Said id="proposal-cant">
          {`${name} proposed ${proposedWords(line)}. It can't be turned on from here.`}
        </Said>
      </Wrap>
    );

  const hold = () => {
    if (pressing.current) return false;
    pressing.current = true;
    setBusy(true);
    setNote(null);
    return true;
  };
  const letGo = () => {
    pressing.current = false;
    setBusy(false);
  };
  /** What a press shows the engine, for the receipt it keeps on this card once it takes the write. */
  const card = messageId;
  const pressOf = (choice: Choice): ProposalPress => ({
    messageId: card,
    proposalId: line.proposalId,
    days: [...choice.days].sort((a, b) => a - b),
    time: choice.time,
    timeZone: choice.tz === "auto" ? viewerZone() : choice.tz,
  });

  /** Turn on: the Repeat card's create, its attempt held for this chat and bot. */
  const turnOn = async (choice: Choice) => {
    if (!hold()) return;
    try {
      const chat = chatCreates(bridge, JSON.stringify([env.connection.gatewayId, env.taskKey]));
      const pending = chat.bots.get(line.botId);
      // Join an attempt still under way: only its owner may send another command id.
      if (pending?.running) return void (await pending.running);
      const entry: Creation = { opening: null };
      if (pending?.commandId && env.connection.gatewayId !== null)
        entry.commandId = pending.commandId;
      chat.bots.set(line.botId, entry);
      const owns = () => chat.bots.get(line.botId) === entry;
      const input = newRoutine(choice, name, env.taskKey, Date.now());
      // What a read shows of this chat's routines is the record's to say here: nothing is kept.
      const attempt = createBrief(
        env,
        entry,
        owns,
        line.routineId,
        choice,
        input,
        name,
        () => {},
        () => 0,
        pressOf(choice),
      )
        // The rest of what is said comes from the record.
        .catch((error): CreateAnswer => ({
          error: `Couldn't turn it on: ${errorText(error)}`,
          retry: true,
        }));
      entry.running = attempt.then(() => undefined);
      const answer = await attempt;
      if (!owns()) return;
      delete entry.running;
      // A lost answer keeps its command id, so a press again is the same create.
      if (!("retry" in answer && answer.retry && entry.commandId)) chat.bots.delete(line.botId);
      // Made: its receipt is on this card. Another brief already here: read again, the card is a
      // change to it.
      if ("made" in answer) setTaken(true);
      else if ("error" in answer) setNote(answer.error);
      setAnswered((count) => count + 1);
    } finally {
      letGo();
    }
  };

  /** Save change: only what changes, held to the routine as the card shows it. */
  const save = async (target: Routine, choice: Choice) => {
    const edit = changesFrom(target, choice, Date.now());
    if (!Object.keys(edit).length || !target.change || !hold()) return;
    let result: RoutineWrite;
    try {
      result = await env.invoke({
        type: "updateBriefRoutine",
        id: target.id,
        edit,
        ifChange: target.change,
        proposal: pressOf(choice),
        stamp: stamp(),
      });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    } finally {
      letGo();
    }
    if (result.status === "saved") return setTaken(true);
    setNote(writeNote("save", result));
    // Unanswered or refused: read again what the routine is now.
    setAnswered((count) => count + 1);
  };

  const proposedChoice: Choice = {
    botId: line.botId,
    days: line.days,
    time: line.time,
    tz: line.timeZone,
    phone: line.phone ?? routine?.deliver?.phone ?? true,
  };
  const reads = routine?.reads?.map((each) => each.kind) ?? [...BRIEF_READS];
  const rows = (
    <>
      <div className="rrepeat-field">
        <span className="rrepeat-label">Reads</span>
        <p className="rproposal-text" data-testid="proposal-reads">
          {readsWords(reads)}
        </p>
      </div>
      <div className="rrepeat-field">
        <span className="rrepeat-label">Nothing new</span>
        <p className="rproposal-text" data-testid="proposal-quiet">
          {QUIET_WORDS}
        </p>
      </div>
    </>
  );
  return (
    <Wrap>
      <RepeatCard
        env={env}
        start={proposedChoice}
        editing={routine}
        bots={env.bots}
        routines={routines}
        ownChat
        now={now}
        busy={busy || pressTaken}
        checking={false}
        held={busy || pressTaken}
        note={note}
        onClose={() => undefined}
        onTurnOn={(choice) => void turnOn(choice)}
        onSave={(choice) => routine && void save(routine, choice)}
        onTurnOff={() => undefined}
        proposal={{
          title: change ? "Change this brief" : "A brief on a schedule",
          confirm: change ? "Save change" : "Turn on",
          ...(routine
            ? {
                lead: (
                  <div className="rproposal-now" data-testid="proposal-now">
                    {routine.enabled ? (
                      <OnLine routine={routine} bot={name} now={now} />
                    ) : (
                      <p>{pausedLine(name)}</p>
                    )}
                  </div>
                ),
              }
            : {}),
          rows,
          onCancel: () => cancelProposal(bridge, key),
        }}
      />
    </Wrap>
  );
}
