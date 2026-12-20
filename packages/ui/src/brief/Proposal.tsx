// A bot's proposal of a brief on a schedule (`engineLine` `brief-proposed`), drawn as a card to
// check, change and turn on, or to cancel. Nothing is scheduled until the person presses: Turn on
// is the Repeat card's own create, with its held attempt, so a press again after a lost answer is
// the same create; Save change is the routine's own guarded edit. What the card shows after comes
// from the engine's record of the chat's brief routine, the same on every app on the engine.
import {
  BRIEF_READS,
  gatewayStamp,
  type BriefRead,
  type ClawtrateBridge,
  type EngineLine,
  type Routine,
  type RoutineWrite,
} from "@clawtrate/core";
import { useContext, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { RepeatIcon } from "../icons.tsx";
import { zoneCity } from "../routines/schedule.ts";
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
  repeats,
  useHourClock,
  writeNote,
  type Choice,
  type CreateAnswer,
  type Creation,
} from "./Repeat.tsx";
import "./brief.css";

type Proposed = Extract<EngineLine, { kind: "brief-proposed" }>;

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

/** "weekdays at 8:00 AM New York", from the proposal as the bot gave it. */
export function proposedWords({ days, time, timeZone }: Proposed): string {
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

// Cancel leaves nothing in the record. Each app keeps the proposals it cancelled while it runs, by
// engine, so the card stays closed when the chat is opened again; a new proposal comes open.
const MAX_CANCELLED = 256;
const cancelled = new WeakMap<ClawtrateBridge, Set<string>>();

function cancelledHere(bridge: ClawtrateBridge, key: string): boolean {
  return cancelled.get(bridge)?.has(key) ?? false;
}

function cancel(bridge: ClawtrateBridge, key: string) {
  const kept = cancelled.get(bridge) ?? new Set<string>();
  cancelled.set(bridge, kept);
  kept.add(key);
  if (kept.size > MAX_CANCELLED) kept.delete(kept.values().next().value!);
}

/** A line under the card's place: a proposal settled, cancelled or one this app can't turn on. */
function Said({ id, children }: { id: string; children: string }) {
  return (
    <p className="rproposal-said" data-testid={id}>
      {children}
    </p>
  );
}

/** Only the newest proposal in a chat is a card; an earlier one says what it proposed. */
export function BriefProposal({ line, bot }: { line: Proposed; bot: string }) {
  const env = useContext(CardEnvContext);
  if (!env) return null;
  const newest = env.transcript.items.findLast(
    (item) => item.engineLine?.kind === "brief-proposed",
  )?.engineLine;
  const name = env.bots.find((each) => each.id === line.botId)?.name ?? bot;
  if (newest !== line)
    return (
      <div className="rproposal" data-testid="proposal">
        <Said id="proposal-earlier">{`${name} proposed ${proposedWords(line)}.`}</Said>
      </div>
    );
  return <ProposalHere env={env} line={line} name={name} />;
}

function ProposalHere({ env, line, name }: { env: CardEnv; line: Proposed; name: string }) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const now = useHourClock();
  const key = JSON.stringify([env.connection.gatewayId, line.proposalId]);
  const [closed, setClosed] = useState(() => cancelledHere(bridge, key));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // What a press made or saved, until the list shows it.
  const [made, setMade] = useState<Routine | null>(null);
  const pressing = useRef(false);
  const { routines, status } = state.routines;
  const listed = routines.filter((each) => briefHere(each, line.routineId, env.taskKey));
  const kept = listed.find((each) => each.enabled) ?? listed[0];
  const routine = kept ?? (made && briefHere(made, line.routineId, env.taskKey) ? made : null);
  const loaded = status === "loaded";

  const wrap = (children: ReactNode) => (
    <div className="rproposal" data-testid="proposal">
      {children}
    </div>
  );

  // Settled by the record: for a new brief, the chat has one; for a change, the routine has changed
  // since it was proposed (this card's own save among them), or already is as proposed.
  const change = line.routineId !== null;
  const proposedChoice: Choice = {
    botId: line.botId,
    days: line.days,
    time: line.time,
    tz: line.timeZone,
    phone: line.phone ?? routine?.deliver?.phone ?? true,
  };
  const open =
    routine !== null &&
    change &&
    routine.id === line.routineId &&
    routine.change === line.change &&
    Object.keys(changesFrom(routine, proposedChoice, now)).length > 0;
  const settled = routine !== null && !open;
  if (settled) {
    if (!routine.enabled) return wrap(<Said id="proposal-paused">{pausedLine(name)}</Said>);
    if (!repeats(routine)) return null;
    return wrap(
      <div className="rrepeat-on" data-testid="proposal-on">
        <RepeatIcon className="rrepeat-on-icon" />
        <OnLine routine={routine} bot={name} now={now} />
      </div>,
    );
  }
  if (closed)
    return wrap(
      <Said id="proposal-cancelled">
        {change ? "Cancelled. The brief stays as it was." : "Cancelled. Nothing was set up."}
      </Said>,
    );
  // A change to a routine deleted since, or to one whose schedule this card can't hold.
  if (change && loaded && routine === null)
    return wrap(<Said id="proposal-gone">The brief this changes was deleted.</Said>);
  if (change && routine !== null && choiceOf(routine, now) === null)
    return wrap(
      <Said id="proposal-cant">{`${name} proposed ${proposedWords(line)}. Change it in Routines.`}</Said>,
    );
  // Offer nothing this app can't do: only an engine whose brief routines name their chat, to one
  // that may change it.
  if (!env.connection.briefRoutines || !env.connection.canAdmin || (change && !routine?.change))
    return wrap(
      <Said id="proposal-cant">
        {`${name} proposed ${proposedWords(line)}. It can't be turned on from here.`}
      </Said>,
    );

  const stamp = () => gatewayStamp(env.connection);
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
      const attempt = createBrief(env, entry, owns, line.routineId, choice, input, name, () => {})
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
      if ("made" in answer) setMade(answer.made);
      else if ("error" in answer) setNote(answer.error);
    } finally {
      letGo();
    }
  };

  /** Save change: only what changes, held to the routine as it was proposed against. */
  const save = async (target: Routine, choice: Choice) => {
    const edit = changesFrom(target, choice, Date.now());
    if (!Object.keys(edit).length || !line.change || !hold()) return;
    let result: RoutineWrite;
    try {
      result = await env.invoke({
        type: "updateBriefRoutine",
        id: target.id,
        edit,
        ifChange: line.change,
        stamp: stamp(),
      });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    } finally {
      letGo();
    }
    if (result.status === "saved") return setMade(result.routine);
    setNote(writeNote("save", result));
    // Unanswered or refused, the list says what the routine is now.
    await env.invoke({ type: "refreshRoutines" }).catch(() => undefined);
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
  return wrap(
    <RepeatCard
      env={env}
      start={proposedChoice}
      editing={change ? routine : null}
      bots={env.bots}
      routines={routines}
      ownChat
      now={now}
      busy={busy || !loaded}
      checking={!loaded}
      held={busy}
      note={note}
      onClose={() => undefined}
      onTurnOn={(choice) => void turnOn(choice)}
      onSave={(choice) => routine && void save(routine, choice)}
      onTurnOff={() => undefined}
      proposal={{
        title: change ? "Change this brief" : "A brief on a schedule",
        confirm: change ? "Save change" : "Turn on",
        ...(change && routine
          ? {
              lead: (
                <div className="rproposal-now" data-testid="proposal-now">
                  <OnLine routine={routine} bot={name} now={now} />
                </div>
              ),
            }
          : {}),
        rows,
        onCancel: () => {
          cancel(bridge, key);
          setClosed(true);
        },
      }}
    />,
  );
}
