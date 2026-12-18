// Calls for the fixture, as the engine client folds them into a task (`Transcript.calls`, each
// message's `callId` and a cut reply's `heardUpTo`): one on now, one ended with its subject, one
// ended mid-sentence with its last reply cut, one ended with no subject yet (its first words stand
// in), and one rated. Invented content only. With a state whose engine keeps calls, the five call
// commands are answered here as the engine would; without, each is refused as an engine from
// before calls refuses it.
import type {
  BridgeCommand,
  ClawtrateState,
  TaskCall,
  Transcript,
  TranscriptItem,
} from "@clawtrate/core";
import { OPEN_TASK } from "./data.ts";

const MINUTE = 60_000;
const BOT = "otto";

type CallCommand = Extract<
  BridgeCommand,
  { type: "startCall" | "endCall" | "sendSpoken" | "heard" | "callFeedback" }
>;
const CALL_TYPES: ReadonlySet<BridgeCommand["type"]> = new Set([
  "startCall",
  "endCall",
  "sendSpoken",
  "heard",
  "callFeedback",
]);
const isCall = (command: BridgeCommand): command is CallCommand => CALL_TYPES.has(command.type);

/** As the engine client refuses a call's command on an engine that keeps none. */
const NOT_AVAILABLE = () =>
  Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });

function said(id: string, at: number, words: string, callId: string): TranscriptItem {
  return {
    id,
    role: "user",
    timestamp: at,
    blocks: [{ kind: "text", text: words }],
    model: null,
    messageId: id,
    callId,
  };
}

function reply(
  id: string,
  at: number,
  words: string,
  callId: string,
  heardUpTo?: number,
): TranscriptItem {
  return {
    id,
    role: "assistant",
    timestamp: at,
    blocks: [{ kind: "text", text: words, messageId: id }],
    model: null,
    messageId: id,
    runId: `turn-${id}`,
    callId,
    ...(heardUpTo === undefined ? {} : { heardUpTo }),
  };
}

function call(id: string, startedAt: number, ended: Partial<TaskCall> = {}): TaskCall {
  return {
    id,
    botId: BOT,
    startedAt,
    endedAt: null,
    ended: null,
    incomplete: false,
    subject: null,
    speech: "local",
    voice: null,
    pace: 1,
    feedback: null,
    ...ended,
  };
}

/**
 * The incomplete call's last reply, kept whole, and how far the person heard it: its connection
 * dropped mid-sentence, after "archive disk".
 */
export const CUT_REPLY =
  "The oldest backups are from March. I can move them to the archive disk tonight, which frees about 300 GB.";
export const CUT_HEARD = CUT_REPLY.indexOf(" tonight");

/** The five calls and their messages, oldest first, ending `now`. */
export function fixtureCalls(now: number): { calls: TaskCall[]; items: TranscriptItem[] } {
  const at = (minutesAgo: number) => now - minutesAgo * MINUTE;
  const calls = [
    call("call-subject", at(50), {
      endedAt: at(48),
      ended: "hung-up",
      subject: "Which folders fill the media box",
      voice: "Ava",
    }),
    call("call-cut", at(40), { endedAt: at(39), ended: "disconnected", incomplete: true }),
    call("call-floor", at(30), { endedAt: at(29), ended: "hung-up" }),
    call("call-rated", at(20), {
      endedAt: at(18),
      ended: "hung-up",
      subject: "Log rotation on rack-2",
      pace: 1.25,
      feedback: "good",
    }),
    call("call-live", at(2)),
  ];
  const items = [
    said("call-subject-1", at(50), "What's filling the media box?", "call-subject"),
    reply(
      "call-subject-2",
      at(49),
      "Mostly the camera imports folder, about 410 GB of it.",
      "call-subject",
    ),
    said("call-cut-1", at(40), "How old are the backups?", "call-cut"),
    reply("call-cut-2", at(39.5), CUT_REPLY, "call-cut", CUT_HEARD),
    said(
      "call-floor-1",
      at(30),
      "Check whether the nightly copy finished, then tell me how long it took",
      "call-floor",
    ),
    reply("call-floor-2", at(29.5), "It finished at 3:12, in 41 minutes.", "call-floor"),
    said("call-rated-1", at(20), "Is log rotation on rack-2 done?", "call-rated"),
    reply("call-rated-2", at(19), "Yes, it finished a minute ago.", "call-rated"),
    said("call-live-1", at(1), "How much space is free now?", "call-live"),
    reply("call-live-2", at(0.5), "About 120 GB, after the cleanup.", "call-live"),
  ];
  return { calls, items };
}

/** `state` on an engine that keeps calls, with the five calls in the open task. */
export function withCalls(state: ClawtrateState, now: number): ClawtrateState {
  const open = state.transcripts[OPEN_TASK];
  if (open === undefined) throw new Error("The fixture has no open task.");
  const { calls, items } = fixtureCalls(now);
  const transcript: Transcript = {
    ...open,
    items: [...open.items, ...items].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)),
    calls,
  };
  return {
    ...state,
    connection: { ...state.connection, engine: true, calls: true },
    transcripts: { ...state.transcripts, [OPEN_TASK]: transcript },
  };
}

/**
 * The five call commands, answered on the fixture's state as the engine would: refused with
 * `NotAvailable` unless the state's engine keeps calls. Undefined for any other command.
 */
export function callCommands() {
  let made = 0;
  return (
    command: BridgeCommand,
    get: () => ClawtrateState,
    set: (state: ClawtrateState) => void,
  ): Promise<unknown> | undefined => {
    if (!isCall(command)) return undefined;
    const state = get();
    if (state.connection.calls !== true) return Promise.reject(NOT_AVAILABLE());
    const held = state.transcripts[command.key];
    if (held === undefined) return Promise.reject(new Error("That task does not exist."));
    const calls = held.calls ?? [];
    const put = (change: Partial<Transcript>) =>
      set({
        ...state,
        transcripts: { ...state.transcripts, [command.key]: { ...held, ...change } },
      });
    const one = (callId: string) => calls.find((each) => each.id === callId);
    const changed = (callId: string, edit: Partial<TaskCall>) =>
      put({ calls: calls.map((each) => (each.id === callId ? { ...each, ...edit } : each)) });
    const now = Date.now();
    switch (command.type) {
      case "startCall": {
        if (calls.some((each) => each.ended === null))
          return Promise.reject(new Error("This chat already has a call on."));
        const id = `fixture-call-${++made}`;
        const voice = command.voice ?? null;
        put({ calls: [...calls, call(id, now, { voice, pace: command.pace ?? 1 })] });
        return Promise.resolve({ callId: id });
      }
      case "endCall": {
        const ending = one(command.callId);
        if (ending === undefined) return Promise.reject(new Error("That call does not exist."));
        if (ending.ended === null)
          changed(command.callId, {
            endedAt: now,
            ended: "hung-up",
            incomplete: command.incomplete === true,
          });
        return Promise.resolve();
      }
      case "sendSpoken": {
        const on = one(command.callId);
        if (on === undefined) return Promise.reject(new Error("That call does not exist."));
        if (on.ended !== null) return Promise.reject(new Error("That call has ended."));
        const id = `fixture-said-${++made}`;
        put({ items: [...held.items, said(id, now, command.text, command.callId)] });
        return Promise.resolve({ messageId: id });
      }
      case "heard": {
        const heard = held.items.find(
          (each) =>
            each.messageId === command.messageId &&
            each.role === "assistant" &&
            each.callId === command.callId,
        );
        if (heard === undefined)
          return Promise.reject(new Error("That message isn't a reply spoken on this call."));
        put({
          items: held.items.map((each) =>
            each === heard ? { ...each, heardUpTo: command.upTo } : each,
          ),
        });
        return Promise.resolve();
      }
      case "callFeedback": {
        if (one(command.callId) === undefined)
          return Promise.reject(new Error("That call does not exist."));
        changed(command.callId, { feedback: command.feedback });
        return Promise.resolve();
      }
    }
  };
}
