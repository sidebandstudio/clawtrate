// A call in the fixture mode, on scripted sources: no microphone, recognizer or voice. With
// `callspeech=` in the address the host listens and speaks on the device, and the composer offers
// Call where the engine keeps calls (`calls=` in call-scene.ts):
//   &callspeech=on              the person's words come when a check calls `clawtrateCallSpeech.say()`
//   &callspeech=refused         the system refuses the microphone on the first press
//   &callspeech=speech-refused  the system refuses speech recognition
//   &callspeech=failed          the microphone stops on its own 3 s after the call is on
//   &callspeech=language        the language the person chose is gone from the device
//   &callspeech=voice-failed    the voice can't read a reply
//   &callspeech=later           the device answers late: Call comes once a check calls
//                               `clawtrateCallSpeech.offer()`
// The bot answers each thing said on the call as the engine would: its turn runs for WORK_MS, then
// its reply is the task's message, tagged with the call.
// The device's voices are VOICES; `&voices=unread`: they can't be read.
//   &callbot=silent             its turn runs and ends with no reply
//   &callbot=two                it answers with two replies, a moment apart
//   &callbot=refuse             the engine refuses to start the call
import {
  newRun,
  scriptedCallSpeech,
  scriptedVoice,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ScriptedCallSpeech,
  type ScriptedVoice,
  type VoiceSource,
} from "@clawtrate/core";
import { LANGUAGE_GONE } from "./speech.ts";

/** How long the bot's turn runs after the person says something, before its reply is kept. */
export const WORK_MS = 1_800;

/** What the person says in the checks, and what the bot answers. Invented content only. */
export const SAID = {
  free: "How much space is free on the media box",
  move: "Move the oldest imports to the archive disk",
} as const;
export const REPLIES: Record<string, string> = {
  [SAID.free]:
    "About 120 GB, after this morning's cleanup. The camera imports folder is the biggest.",
  [SAID.move]: "Done. I moved the March and April imports to the archive disk, which freed 180 GB.",
};
const ANYTHING_ELSE = "Okay.";

/** The scripted device's voices. */
export const VOICES = ["Ava", "Samantha", "Tom", "Zoe"];

export function fixtureCallSpeech(
  params: URLSearchParams,
  bridge: ClawtrateBridge & { setState(edit: (state: ClawtrateState) => ClawtrateState): void },
): { speech: ScriptedCallSpeech; voice: ScriptedVoice } | null {
  const scene = params.get("callspeech");
  if (!scene) return null;
  const speech = scriptedCallSpeech(
    scene === "refused"
      ? { refuse: "microphone" }
      : scene === "speech-refused"
        ? { refuse: "speech" }
        : scene === "failed"
          ? { failAfter: { ms: 3_000, message: "The microphone was disconnected." } }
          : scene === "language"
            ? { failAfter: { ms: 0, ...LANGUAGE_GONE } }
            : {},
  );
  const voice = scriptedVoice(
    scene === "voice-failed" ? { fail: "The voice stopped working." } : {},
  );
  // The voices Settings offers, and a sample of one: read by the same scripted voice.
  Object.assign(voice, {
    voices: () =>
      params.get("voices") === "unread"
        ? Promise.reject(new Error("The voices couldn’t be read."))
        : Promise.resolve(VOICES),
    sample: voice.speak,
  } satisfies Partial<VoiceSource>);
  if (scene === "later") {
    let on = false;
    const changed = new Set<() => void>();
    Object.assign(speech, {
      offered: {
        on: () => on,
        subscribe(listener: () => void) {
          changed.add(listener);
          return () => void changed.delete(listener);
        },
      },
      offer() {
        on = true;
        for (const listener of [...changed]) listener();
      },
    });
  }
  const bot = params.get("callbot");
  bridge.callSpeech = speech;
  // Dictate keeps a source of its own where the address gives it one.
  bridge.speech ??= speech;
  bridge.voice = voice;
  let made = 0;
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = ((command: BridgeCommand) => {
    if (command.type === "startCall" && bot === "refuse")
      return Promise.reject(new Error("The engine couldn't start the call."));
    const answer = invoke(command);
    // The bot's turn starts from the message said in the call, and comes with it, as the engine's.
    if (command.type === "sendSpoken") {
      startTurn(command.key, command.callId);
      void answer.then(
        () => answerOnCall(command.key, command.callId, command.text),
        () => dropTurn(command.key),
      );
    }
    return answer;
  }) as ClawtrateBridge["invoke"];
  const edit = (change: (state: ClawtrateState) => ClawtrateState) => bridge.setState(change);
  /** What was said was refused: the bot's turn never started. */
  function dropTurn(key: string) {
    const runId = `fixture-call-turn-${made + 1}`;
    edit((state) => {
      const held = state.transcripts[key];
      if (!held) return state;
      const runs = held.runs.filter((run) => run.id !== runId);
      return { ...state, transcripts: { ...state.transcripts, [key]: { ...held, runs } } };
    });
  }
  /** The bot's turn for what is said next: running from now. */
  function startTurn(key: string, callId: string) {
    const runId = `fixture-call-turn-${made + 1}`;
    edit((state) => {
      const held = state.transcripts[key];
      const said = held?.items.at(-1);
      if (!held || said?.role !== "user" || said.callId !== callId) return state;
      const run = newRun(
        runId,
        { state: "running", origin: "gateway", bound: true, anchorItemId: said.id },
        Date.now(),
      );
      return {
        ...state,
        transcripts: { ...state.transcripts, [key]: { ...held, runs: [...held.runs, run] } },
      };
    });
  }
  /** The end of the bot's turn for what was said: its reply tagged with the call, or none. */
  function answerOnCall(key: string, callId: string, said: string) {
    const id = `fixture-call-reply-${++made}`;
    const runId = `fixture-call-turn-${made}`;
    setTimeout(() => {
      edit((state) => {
        const held = state.transcripts[key];
        if (!held) return state;
        const on = held.calls?.find((call) => call.id === callId);
        const runs = held.runs.filter((run) => run.id !== runId);
        // A call that ended meanwhile still gets its reply, as the engine keeps the turn's end.
        const words = Object.hasOwn(REPLIES, said) ? REPLIES[said]! : ANYTHING_ELSE;
        const reply = (n: number, text: string) => ({
          id: `${id}-${n}`,
          role: "assistant" as const,
          timestamp: Date.now(),
          blocks: [{ kind: "text" as const, text, messageId: `${id}-${n}` }],
          model: null,
          messageId: `${id}-${n}`,
          runId,
          ...(on ? { callId } : {}),
        });
        const replies =
          bot === "silent"
            ? []
            : bot === "two"
              ? [reply(1, words), reply(2, "Anything else on the media box?")]
              : [reply(1, words)];
        // The task's row says it moved and has something unread, as the engine's list does.
        const at = Date.now();
        const tasksByBot = Object.fromEntries(
          Object.entries(state.tasksByBot).map(([botId, tasks]) => [
            botId,
            tasks.map((task) =>
              task.key === key && replies.length ? { ...task, updatedAt: at, unread: true } : task,
            ),
          ]),
        );
        return {
          ...state,
          tasksByBot,
          transcripts: {
            ...state.transcripts,
            [key]: { ...held, runs, items: [...held.items, ...replies] },
          },
        };
      });
    }, WORK_MS);
  }
  return { speech, voice };
}
