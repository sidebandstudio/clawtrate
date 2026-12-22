// Core's state with no client behind it, for the phone's tests that draw a screen from it: a
// connection that can write, a bot's tasks and their transcripts as the test writes them, in a
// store the screens read and the test changes as a run goes on (fixtures/run-model.ts builds
// what goes in it). Nothing here reads a gateway or an engine.

import {
  createStore,
  initialState,
  type Bot,
  type ClawtrateState,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";

/** Connected, able to write, answer and approve, with what else `fields` gives. */
export function connected(fields: Partial<ClawtrateState> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId: "gateway-test",
      target: 1,
      canOperate: true,
      canAnswer: true,
      canApprove: true,
      connectedAt: 1,
      hello: 1,
      paired: true,
    },
    ...fields,
  };
}

/** A bot named `name` with the id `id`, as the screens list one. */
export const plainBot = (id: string, name: string, fields: Partial<Bot> = {}): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
  ...fields,
});

/** A store of `state` as a client keeps it, for the runtime's `client` and the screens. */
export function plainClient(state: ClawtrateState) {
  const store = createStore(state);
  return {
    store,
    get state() {
      return store.get();
    },
    /** The transcript of `key` changed by `change`. */
    transcript(key: string, change: (transcript: Transcript) => Transcript) {
      store.update((now) => ({
        ...now,
        transcripts: { ...now.transcripts, [key]: change(now.transcripts[key]!) },
      }));
    },
    /** The run `id` of `key`'s transcript changed by `change`, with the transcript's live text. */
    run(key: string, id: string, change: (run: Run) => Run) {
      this.transcript(key, (transcript) => {
        const runs = transcript.runs.map((each) => (each.id === id ? change(each) : each));
        const live = runs.find((each) => each.id === id && each.state === "running");
        return {
          ...transcript,
          runs,
          live: live ? { runId: live.id, text: live.text } : transcript.live,
        };
      });
    },
    /** The task's row in its bot's list changed by `change`. */
    task(botId: string, key: string, change: (task: Task) => Task) {
      store.update((now) => ({
        ...now,
        tasksByBot: {
          ...now.tasksByBot,
          [botId]: (now.tasksByBot[botId] ?? []).map((each) =>
            each.key === key ? change(each) : each,
          ),
        },
      }));
    },
    stop() {},
  };
}
export type PlainClient = ReturnType<typeof plainClient>;
