// What the iPhone's chat shows of your messages while core's outbox holds them, a new task's
// first message while core creates the task, how a run you stopped ended, the composer's words
// and sizes, a new task's route, and drafts (#54, #56).

import {
  emptyActivity,
  initialState,
  newRun,
  type ClawtrateState,
  MAX_ERROR_JSON_CHARS,
  type OutgoingMessage,
  type OutgoingStatus,
  type QuestionCard,
  type Run,
  type Task,
  type TaskCreation,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { deferred, memoryStorage, sleep } from "./fixtures/waits.ts";
import { createDrafts, DRAFTS_KEY, draftKey, MAX_DRAFTS } from "../src/drafts.ts";
import { back, current, newTask, panesFor, settled, startedTask } from "../src/navigation.ts";
import {
  composerView,
  FIELD_LINES,
  fieldMaxHeight,
  refusalWords,
  sendWait,
} from "../src/presentation/composer.ts";
import {
  creationRow,
  outgoingLabel,
  outgoingRow,
  spokenState,
  withOutgoing,
  type OutgoingRow,
} from "../src/presentation/outbox.ts";
import type { ChatRow } from "../src/transcript.ts";

const KEY = "agent:otto:disk";
const waiting = (id: string) =>
  ({ id, status: "pending", questions: [{ id: "q" }] }) as unknown as QuestionCard;

function message(status: OutgoingStatus, extra: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    id: `m-${status}`,
    text: `A message ${status}`,
    mode: "new",
    status,
    runId: null,
    messageSeq: null,
    leftAt: null,
    createdAt: 1,
    error: null,
    attachments: [],
    ...extra,
  };
}

function transcript(extra: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 1,
    ...extra,
  };
}

const run = (state: Run["state"], extra: Partial<Run> = {}): Run => ({
  ...newRun("run-1", { state, origin: "local", bound: true }, 1),
  ...extra,
});

/** What a row says and offers, in one line. */
const said = (row: OutgoingRow<string>) =>
  [
    row.accepted ? "yours" : "waiting",
    row.caption,
    row.reason,
    row.tone,
    row.actions.map((action) => `${action.label}=${action.command}`).join(","),
  ]
    .filter(Boolean)
    .join(" | ");

describe("your messages while core's outbox holds them (F-075, F-287)", () => {
  it("each state reads as the desktop's: in your colour once accepted, with Resend and Delete where delivery failed or isn't known", () => {
    const online = (status: OutgoingStatus, extra?: Partial<OutgoingMessage>) =>
      said(outgoingRow(message(status, extra), true));
    expect(online("sending")).toBe("waiting | Sending");
    expect(online("awaiting-access")).toBe("waiting | Sending");
    expect(online("sent")).toBe("yours");
    expect(online("sent", { mode: "steer" })).toBe("yours | Telling it now…");
    // Once it joined the run it is your message like any other, with no caption.
    expect(online("sent", { mode: "steer", steer: "joined" })).toBe("yours");
    expect(online("checking")).toBe(
      "waiting | No answer from the gateway yet. Checking whether it was sent…",
    );
    expect(online("unknown")).toBe(
      "waiting | Not known whether the gateway received it | Resend=retryMessage,Delete=deleteMessage",
    );
    expect(online("unconfirmed")).toBe(
      "yours | The gateway took it, but its history doesn't show it | Resend=retryMessage,Delete=deleteMessage",
    );
    expect(online("failed", { error: "Budget exhausted" })).toBe(
      "waiting | Failed to send | Budget exhausted | danger | Resend=retryMessage,Delete=deleteMessage",
    );
    expect(online("failed", { mode: "queue", error: "Busy" })).toBe(
      "waiting | Couldn't start | Busy | danger | Try again=retryMessage,Delete=deleteMessage",
    );
    expect(online("not-sent")).toBe("waiting | Not sent | Send=retryMessage,Remove=deleteMessage");
    expect(online("not-sent", { notSentReason: "files-unavailable" })).toBe(
      "waiting | Not sent | Remove=deleteMessage",
    );
    expect(online("queued")).toBe("waiting | Sends when it's done | Cancel=cancelQueued");
    // The phone draws no question: the row says where it is answered.
    expect(online("held")).toBe(
      "waiting | Held until you answer | Answer it in Clawtrate on your computer. | Edit=takeBackMessage,Cancel=cancelQueued",
    );
    // On its way to the engine, which has never seen its id: nothing to press until it has it.
    expect(online("held", { id: "sending:1", onItsWay: true })).toBe(
      "waiting | Held until you answer | Answer it in Clawtrate on your computer.",
    );
  });

  it("a message stopped before it ran says why and offers Send again through the existing retry", () => {
    const stopped = message("not-sent", {
      notSentReason: "stopped-before-it-ran",
      error: "The earlier send was aborted.",
    });
    expect(said(outgoingRow(stopped, true))).toBe(
      "waiting | Not sent | Stopped before it reached the bot. Send it again if you still want it. | Send again=retryMessage,Remove=deleteMessage",
    );
    expect(outgoingRow(stopped, true, false).actions).toEqual([
      { label: "Remove", command: "deleteMessage" },
    ]);
  });

  it.each([
    ["unknown", "Not known whether the gateway received it"],
    ["unconfirmed", "The gateway took it, but its history doesn't show it"],
  ] as const)(
    "an earlier delivery marked %s keeps its words and resend path",
    (earlierDelivery, words) => {
      const earlier = message(earlierDelivery, {
        earlierDelivery,
        error: "Send the same message again.",
      });
      const row = outgoingRow(earlier, true);
      expect(row.caption).toBe(words);
      expect(outgoingLabel(row)).toContain(words);
      expect(row.reason).toBeNull();
      expect(row.actions).toEqual([
        { label: "Resend", command: "retryMessage" },
        { label: "Delete", command: "deleteMessage" },
      ]);
      expect(outgoingRow({ ...earlier, status: "sending" }, true).caption).toBe("Sending");
    },
  );

  it("VoiceOver hears each message's own state: Sending, Sends when reconnected, then Sent once the gateway accepted it or history holds it", () => {
    const status = (each: OutgoingMessage, connected = true) => outgoingRow(each, connected).status;
    expect(status(message("sending"))).toBe("Sending");
    expect(status(message("sending"), false)).toBe("Sends when reconnected");
    expect(status(message("sent"))).toBe("Sent");
    expect(status(message("sent", { mode: "steer" }))).toBe("Sent");
    expect(status(message("unconfirmed"))).toBe("Sent");
    expect(status(message("failed"))).toBe("Failed to send");
    expect(status(message("held"))).toBe(
      "Held until you answer. Answer it in Clawtrate on your computer.",
    );
    // What it says next: its state while the outbox has it.
    expect(spokenState(message("checking"), true, "Sending", true)).toBe(
      "No answer from the gateway yet. Checking whether it was sent…",
    );
    // Gone on its way: history holds it. Gone after it failed or waited: you took it away.
    for (const was of ["Sending", "Sends when reconnected"])
      expect(spokenState(undefined, true, was, true)).toBe("Sent");
    for (const was of ["Failed to send", "Sends when it's done", "Not sent"])
      expect(spokenState(undefined, true, was, true)).toBeNull();
    // Gone while the task's history isn't loaded from its gateway: nothing is said yet.
    for (const was of ["Sending", "Sends when reconnected"])
      expect(spokenState(undefined, true, was, false)).toBe(was);
  });

  it("says nothing more of a cancelled message: never Sending, so never Sent once it leaves the outbox", () => {
    expect(spokenState(message("cancelled"), true, "Sends when it's done", true)).toBeNull();
    expect(spokenState(message("cancelled"), false, "Held until you answer", true)).toBeNull();
  });

  it("reads a caption with the message when it says more than the state, and an ordinary one once", () => {
    const label = (each: OutgoingMessage) => outgoingLabel(outgoingRow(each, true));
    expect(label(message("unconfirmed"))).toBe(
      "A message unconfirmed, Sent. The gateway took it, but its history doesn't show it",
    );
    expect(label(message("sent", { mode: "steer" }))).toBe("A message sent, Sent. Telling it now…");
    expect(label(message("sending"))).toBe("A message sending, Sending");
    expect(label(message("failed"))).toBe("A message failed, Failed to send");
    expect(label(message("held"))).toBe(
      "A message held, Held until you answer. Answer it in Clawtrate on your computer.",
    );
    expect(label(message("sent"))).toBe("A message sent, Sent");
  });

  it("where the connection doesn't write, keeps only what takes a message away", () => {
    const readOnly = (status: OutgoingStatus, extra?: Partial<OutgoingMessage>) =>
      said(outgoingRow(message(status, extra), true, false));
    expect(readOnly("failed", { error: "Busy" })).toBe(
      "waiting | Failed to send | Busy | danger | Delete=deleteMessage",
    );
    expect(readOnly("failed", { mode: "queue" })).toBe(
      "waiting | Couldn't start | danger | Delete=deleteMessage",
    );
    expect(readOnly("not-sent")).toBe("waiting | Not sent | Remove=deleteMessage");
    expect(readOnly("unknown")).toBe(
      "waiting | Not known whether the gateway received it | Delete=deleteMessage",
    );
    expect(readOnly("queued")).toBe("waiting | Sends when it's done | Cancel=cancelQueued");
    const shown = withOutgoing(
      [],
      transcript({ outbox: [message("failed")] }),
      true,
      "Otto",
      false,
    );
    expect(shown.map((row) => (row.kind === "outgoing" ? said(row) : row.kind))).toEqual([
      "waiting | Failed to send | danger | Delete=deleteMessage",
    ]);
  });

  it("F-280, F-421: a queued one offers Tell it now only while its run goes on, not while it stops; held, Edit; where the connection doesn't write, only Cancel", () => {
    const shelf = (state: Run["state"], status: OutgoingStatus, writes = true) =>
      withOutgoing(
        [],
        transcript({ runs: [run(state)], outbox: [message(status, { mode: "queue" })] }),
        true,
        "Otto",
        writes,
      ).map((row) => (row.kind === "outgoing" ? said(row) : row.kind));
    expect(shelf("running", "queued")).toEqual([
      "waiting | Sends when it's done | Tell it now=sendQueuedNow,Cancel=cancelQueued",
    ]);
    expect(shelf("stopping", "queued")).toEqual([
      "waiting | Sends when it's done | Cancel=cancelQueued",
    ]);
    expect(shelf("running", "queued", false)).toEqual([
      "waiting | Sends when it's done | Cancel=cancelQueued",
    ]);
    expect(shelf("running", "held", false)).toEqual([
      "waiting | Held until you answer | Answer it in Clawtrate on your computer. | Cancel=cancelQueued",
    ]);
  });

  it("#3800: a message sent during a reply says the Mac's words: Telling it now…, Sends when it's done and Tell it now, on screen and to VoiceOver", () => {
    const steer = outgoingRow(message("sent", { mode: "steer" }), true);
    expect(steer.caption).toBe("Telling it now…");
    expect(outgoingLabel(steer)).toBe("A message sent, Sent. Telling it now…");
    const [waiting] = withOutgoing(
      [],
      transcript({ runs: [run("running")], outbox: [message("queued", { mode: "queue" })] }),
      true,
      "Otto",
    );
    expect(waiting).toMatchObject({
      caption: "Sends when it's done",
      status: "Sends when it's done",
      actions: [
        { label: "Tell it now", command: "sendQueuedNow" },
        { label: "Cancel", command: "cancelQueued" },
      ],
    });
    expect(outgoingLabel(waiting as OutgoingRow)).toBe("A message queued, Sends when it's done");
  });

  it("F-287: one written offline is marked to send after reconnect, until it has gone", () => {
    for (const status of ["sending", "awaiting-access"] as const)
      expect(said(outgoingRow(message(status), false))).toBe("waiting | Sends when reconnected");
    expect(said(outgoingRow(message("sent"), false))).toBe("yours");
  });

  it("#6527: one on its way says the Mac's words: Still sending… with Take back once it has gone unanswered, Sending again… after a reconnect, Taking it back… with nothing to press", () => {
    const going = (extra: Partial<OutgoingMessage>, still = false) =>
      said(
        outgoingRow(
          message("sending", { onItsWay: true, ...extra }),
          true,
          true,
          false,
          false,
          undefined,
          undefined,
          still,
        ),
      );
    expect(going({})).toBe("waiting | Sending");
    expect(going({}, true)).toBe("waiting | Still sending… | Take back=cancelQueued");
    expect(going({ carried: "waiting" })).toBe(
      "waiting | Sends when reconnected | Take back=cancelQueued",
    );
    expect(going({ carried: "again" })).toBe("waiting | Sending again…");
    expect(going({ takingBack: true }, true)).toBe("waiting | Taking it back…");
    expect(going({ carried: "waiting", takingBack: true })).toBe("waiting | Taking it back…");
    // VoiceOver hears Sent once one sent again is in the chat.
    expect(spokenState(undefined, true, "Sending again…", true)).toBe("Sent");
  });
});

describe("where your messages go among the chat's rows", () => {
  const history: ChatRow = { kind: "bot", id: "a-1", text: "Earlier answer" };
  const live: ChatRow = { kind: "bot", id: "live:run-1", text: "Writing…" };
  const running: ChatRow = {
    kind: "running",
    id: "running",
    text: "Thinking",
    name: "Otto",
    tone: "live",
    state: "thinking",
    badge: null,
    shimmer: true,
    callId: null,
  };
  const ids = (rows: ReturnType<typeof withOutgoing>) => rows.map((row) => row.id);

  it("each before the reply of the run it started, a steer after the reply it joined, those that wait last", () => {
    const shown = withOutgoing(
      [history, live, running],
      transcript({
        runs: [run("running")],
        outbox: [
          message("sent", { id: "first", runId: "run-1" }),
          message("sent", { id: "steer", mode: "steer", runId: "run-1" }),
          message("queued", { id: "later", mode: "queue" }),
          message("cancelled", { id: "gone" }),
        ],
      }),
      true,
      "Otto",
    );
    expect(ids(shown)).toEqual(["a-1", "first", "live:run-1", "steer", "running", "later"]);
  });

  it("with two runs' replies waiting for history, each steer right after its own run's reply, and each message before its run's", () => {
    const ended: ChatRow = { kind: "bot", id: "live:run-1", text: "The first answer." };
    const next: ChatRow = { kind: "bot", id: "live:run-2", text: "Writing…" };
    const shown = (rows: ChatRow[], second: Run["state"]) =>
      ids(
        withOutgoing(
          rows,
          transcript({
            runs: [run("completed", { id: "run-1" }), run(second, { id: "run-2" })],
            outbox: [
              message("sent", { id: "first", runId: "run-1" }),
              message("sent", { id: "steer-1", mode: "steer", runId: "run-1" }),
              message("sent", { id: "second", runId: "run-2" }),
              message("sent", { id: "steer-2", mode: "steer", runId: "run-2" }),
            ],
          }),
          true,
          "Otto",
        ),
      );
    const placed = ["a-1", "first", "live:run-1", "steer-1", "second", "live:run-2", "steer-2"];
    // The second run goes on: its steer after the rest, before the line that says what it does.
    expect(shown([history, ended, next, running], "running")).toEqual([...placed, "running"]);
    // Both ended: each after its own reply.
    expect(shown([history, ended, next], "completed")).toEqual(placed);
  });

  it("F-616: an ended run without live text keeps its joined steer and stop note before the next run", () => {
    const prompt = message("sent", { id: "first", runId: "run-1" });
    const steer = message("sent", { id: "steer", mode: "steer", runId: "run-1", steer: "joined" });
    const next = message("sent", { id: "second", runId: "run-2" });
    const reply: ChatRow = { kind: "bot", id: "live:run-2", text: "The second answer." };
    const ended = run("stopped", { messageId: prompt.id, outcomeKnown: true });

    for (const second of ["running", "completed"] as const) {
      const status = second === "running" ? [running] : [];
      for (const first of [[prompt], []]) {
        const shown = withOutgoing(
          [history, reply, ...status],
          transcript({
            runs: [ended, run(second, { id: "run-2", messageId: next.id })],
            outbox: [...first, steer, next],
          }),
          true,
          "Otto",
        );
        expect(ids(shown)).toEqual([
          "a-1",
          ...first.map((message) => message.id),
          "steer",
          "ending:run-1",
          "second",
          "live:run-2",
          ...status.map((row) => row.id),
        ]);
      }
    }
  });

  it("with nothing running, after history", () => {
    const shown = withOutgoing(
      [history],
      transcript({ outbox: [message("sending", { id: "next" })] }),
      false,
      "Otto",
    );
    expect(ids(shown)).toEqual(["a-1", "next"]);
  });
});

describe("a new task's first message while core creates the task (F-282)", () => {
  const creation = (
    status: TaskCreation["status"],
    extra: Partial<TaskCreation> = {},
  ): TaskCreation => ({
    id: "c-1",
    botId: "otto",
    text: "Start a report",
    label: null,
    status,
    createdAt: 1,
    error: null,
    key: null,
    gatewayBootId: null,
    gatewayId: null,
    ...extra,
  });
  const row = (each: TaskCreation, connected = true, writes = true) =>
    said(creationRow(each, connected, writes));

  it("says what became of it, and always offers a way on", () => {
    expect(row(creation("creating"))).toBe("waiting | Sending");
    expect(row(creation("creating"), false)).toBe("waiting | Sends when reconnected");
    expect(row(creation("checking"))).toBe(
      "waiting | No answer from the gateway yet. Checking whether the task was created…",
    );
    // Refused: Send again asks under the same key; Dismiss frees its place.
    expect(row(creation("failed", { error: "No room for tasks" }))).toBe(
      "waiting | Couldn't start | No room for tasks | danger | Send again=retryCreation,Dismiss=dismissCreation",
    );
    // Not known: core's warning about a second task, and the task list to look first.
    const warning =
      "Whether the task was created could not be established. Check the task list: retrying may create a second task.";
    expect(row(creation("unknown", { error: warning }))).toBe(
      `waiting | Not known whether the task was created | ${warning} | Show tasks=showTasks,Dismiss=dismissCreation`,
    );
    // Created after its answer was lost: the task is offered.
    expect(row(creation("created", { key: "agent:otto:fresh" }))).toBe(
      "yours | Started as a new task | Open=openTask,Dismiss=dismissCreation",
    );
    expect(creationRow(creation("creating"), true, true).status).toBe("Sending");
  });

  it("where the connection doesn't write, Send again gives way and Dismiss stays", () => {
    expect(row(creation("failed", { error: "Busy" }), true, false)).toBe(
      "waiting | Couldn't start | Busy | danger | Dismiss=dismissCreation",
    );
  });
});

describe("a refusal's words (F-075)", () => {
  const same = (text: string) => text;

  it("are cut as core cuts a failed message's reason, never inside a character", () => {
    expect(refusalWords(new Error("No room for tasks"), same)).toBe("No room for tasks");
    expect(refusalWords("plain", same)).toBe("plain");
    const long = refusalWords(new Error("x".repeat(5_000)), same);
    expect(JSON.stringify(long).length).toBe(MAX_ERROR_JSON_CHARS);
    const emoji = refusalWords(new Error("😀".repeat(2_000)), same);
    expect(JSON.stringify(emoji).length).toBeLessThanOrEqual(MAX_ERROR_JSON_CHARS);
    expect(emoji).toBe("😀".repeat(emoji.length / 2));
    // An escaped character counts as JSON writes it.
    const quoted = refusalWords(new Error('"'.repeat(2_000)), same);
    expect(JSON.stringify(quoted).length).toBeLessThanOrEqual(MAX_ERROR_JSON_CHARS);
    expect(quoted.length).toBe((MAX_ERROR_JSON_CHARS - 2) / 2);
  });

  it("are scrubbed before they are cut, so a credential across the cut shows none of itself", () => {
    const token = "device-token-7f3a9c2e";
    const scrub = (text: string) => text.replaceAll(token, "•••");
    const words = refusalWords(
      new Error(`${"x".repeat(MAX_ERROR_JSON_CHARS - 12)}${token} ${"more ".repeat(20)}`),
      scrub,
    );
    expect(words).not.toContain(token.slice(0, 6));
    expect(words).toContain("•••");
    expect(JSON.stringify(words).length).toBeLessThanOrEqual(MAX_ERROR_JSON_CHARS);
  });
});

describe("where Send goes", () => {
  const T = 7;
  const stamp = (gatewayId: string | null, target = T) => ({ gatewayId, target });
  const at = (
    gatewayId: string | null,
    listed: string | null = gatewayId,
    status: ClawtrateState["connection"]["status"] = "connected",
  ) => ({
    connection: { ...initialState.connection, status, gatewayId, target: T },
    discovery: {
      ...initialState.discovery,
      tasksRead: listed === null ? null : { gatewayId: listed, target: T, connectedAt: 1 },
    },
  });

  it("only to the gateway the screen was opened on, once its list came from it; else it says why it waits", () => {
    expect(sendWait(stamp("gw-1"), at("gw-1"))).toBeNull();
    // Another gateway named itself at the same address, or another connection is up.
    expect(sendWait(stamp("gw-1"), at("gw-2"))).toBe("elsewhere");
    expect(sendWait(stamp("gw-1", T + 1), at("gw-1"))).toBe("elsewhere");
    // The list shown came from another gateway, or from this one before it named itself.
    expect(sendWait(stamp("gw-2"), at("gw-2", "gw-1"))).toBe("waiting");
    expect(sendWait(stamp("gw-1"), at("gw-1", null))).toBe("waiting");
    // Connected, and the gateway hasn't said who it is: Retry asks again.
    expect(sendWait(stamp("gw-1"), at(null, "gw-1"))).toBe("naming");
    expect(sendWait(stamp(null), at(null, null))).toBe("naming");
    // Offline, once named: what is written goes to core's outbox.
    expect(sendWait(stamp("gw-1"), at("gw-1", "gw-1", "reconnecting"))).toBeNull();
    expect(sendWait(stamp(null), at(null, null, "reconnecting"))).toBe("waiting");
  });
});

describe("the composer's words and size", () => {
  const during = (state: Run["state"] | null, connected = true) =>
    composerView(transcript({ runs: state ? [run(state)] : [] }), "Otto", connected).placeholder;

  it("F-068: the placeholder is Ask Otto on iPhone; a run's forms are the desktop's", () => {
    expect(during(null)).toBe("Ask Otto");
    expect(during("running")).toBe("Ask Otto");
    // The phone draws no question or approval yet: it says where they are answered.
    expect(during("waiting")).toBe("Answer on your computer, or ask Otto");
    expect(during("stopping")).toBe("Queue a message for Otto");
    expect(during(null, false)).toBe("Offline. Messages send when you reconnect.");
    expect(composerView(undefined, "Otto", true).placeholder).toBe("Ask Otto");
  });

  it("offers Stop only for the run going on, and Stopping while it stops", () => {
    const view = (state: Run["state"]) =>
      composerView(transcript({ runs: [run(state)] }), "Otto", true);
    expect(view("running").stoppable?.id).toBe("run-1");
    expect(view("stopping")).toMatchObject({ stoppable: null, stopping: true });
    expect(composerView(transcript({ runs: [run("running")] }), "Otto", false).stoppable).toBe(
      null,
    );
  });

  it("the field grows to six lines, at most 30% of the window, and never below one line, at every text size", () => {
    const line = 24;
    expect(fieldMaxHeight(1, 844)).toBe(line * FIELD_LINES);
    expect(fieldMaxHeight(3.12, 844)).toBeCloseTo(844 * 0.3);
    expect(fieldMaxHeight(3.12, 200)).toBeCloseTo(line * 3.12);
    expect(fieldMaxHeight(3.12, 669, 1)).toBeCloseTo(line * 3.12);
    for (const scale of [0.82, 1, 1.35, 2, 3.12])
      expect(fieldMaxHeight(scale, 844)).toBeLessThanOrEqual(Math.max(line * scale, 844 * 0.3));
  });
});

describe("a new task's route", () => {
  const bot = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const made: Task = { ...startedTask("otto", "agent:otto:fresh"), title: "Start a report" };
  const state = (tasks: Task[] = []): ClawtrateState => ({
    ...initialState,
    bots: [bot],
    tasksByBot: { otto: tasks },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
  });

  it("opens as the bot's chat, goes back to its tasks, and is the task once the list has it", () => {
    const fresh = { name: "new", botId: "otto", key: null } as const;
    expect(panesFor(fresh, false)).toEqual({ list: null, chat: "task" });
    expect(panesFor(fresh, true)).toEqual({ list: "bot", chat: "task" });
    expect(back(fresh)).toEqual({ name: "bot", botId: "otto" });
    const created = { ...fresh, key: "agent:otto:fresh" };
    // Not listed yet: the chat stays, with the new task as this device knows it.
    expect(current(created, state())).toEqual(created);
    expect(startedTask("otto", "agent:otto:fresh")).toMatchObject({
      key: "agent:otto:fresh",
      botId: "otto",
      title: "New task",
      status: "idle",
    });
    expect(current(created, state([made]))).toEqual({
      name: "task",
      botId: "otto",
      key: "agent:otto:fresh",
    });
    expect(current(created, { ...state(), bots: [] })).toEqual({ name: "home" });
  });

  it("once listed, is that task's route for good: a list that later drops it goes back to the list", () => {
    const made = { name: "new", botId: "otto", key: "agent:otto:fresh" } as const;
    expect(settled(made, state())).toBe(made);
    const kept = settled(made, state([made && startedTask("otto", made.key)]));
    expect(kept).toEqual({ name: "task", botId: "otto", key: "agent:otto:fresh" });
    // Not the chat of a task this device made up.
    expect(current(kept, state())).toEqual({ name: "bot", botId: "otto" });
    const open = { name: "task", botId: "otto", key: "agent:otto:fresh" } as const;
    expect(settled(open, state())).toBe(open);
  });
  it("New task pressed again while that bot's new task is open keeps it, so its creation still opens its task there", () => {
    const open = newTask({ name: "bot", botId: "otto" }, "otto");
    expect(open).toEqual({ name: "new", botId: "otto", key: null });
    expect(newTask(open, "otto")).toBe(open);
    // Another bot's, or a new task already created: a new one.
    expect(newTask(open, "pip")).toEqual({ name: "new", botId: "pip", key: null });
    const made = { name: "new", botId: "otto", key: "agent:otto:fresh" } as const;
    expect(newTask(made, "otto")).toEqual({ name: "new", botId: "otto", key: null });
  });
});

describe("drafts (F-073)", () => {
  const A = draftKey({ gatewayId: "gw-1", target: 1 }, KEY);
  /** What the drafts store keeps, as written. */
  const stored = (storage: ReturnType<typeof memoryStorage>) =>
    JSON.parse(storage.data.get(DRAFTS_KEY) ?? "null") as {
      drafts: Record<string, string>;
      held: Array<[string, string]>;
      returned: string[];
      lost?: string[];
    } | null;
  /** Core's state as the drafts follow it, changed by the test. */
  function core(gatewayId: string | null = "gw-1", target = 1, gatewayUrl: string | null = null) {
    let now: ClawtrateState = {
      ...initialState,
      connection: { ...initialState.connection, gatewayId, target, gatewayUrl },
    };
    const listeners = new Set<() => void>();
    return {
      get: () => now,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      change(next: (state: ClawtrateState) => ClawtrateState) {
        now = next(now);
        for (const listener of listeners) listener();
      },
    };
  }
  const outbox =
    (...messages: OutgoingMessage[]) =>
    (state: ClawtrateState) => ({
      ...state,
      transcripts: { [KEY]: transcript({ outbox: messages }) },
    });

  it("belong to one task on one gateway, by its identity; before it names itself, to the connection", () => {
    expect(draftKey({ gatewayId: "gw-1", target: 1 }, KEY)).toBe(`gw-1|${KEY}`);
    expect(draftKey({ gatewayId: "gw-1", target: 2 }, KEY)).toBe(A);
    expect(draftKey({ gatewayId: "gw-2", target: 1 }, KEY)).not.toBe(A);
    // Never by its address, which another gateway can answer at.
    expect(draftKey({ gatewayId: null, target: 1 }, KEY)).toBe(`#1|${KEY}`);
    expect(draftKey({ gatewayId: null, target: 2 }, KEY)).not.toBe(
      draftKey({ gatewayId: null, target: 1 }, KEY),
    );
  });

  it("are kept over a launch, and an empty one is gone from the store", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    drafts.set(A, "Half a thought");
    await sleep(0);
    const again = createDrafts(storage);
    expect(again.get(A)).toBe("");
    await again.ready;
    expect(again.get(A)).toBe("Half a thought");
    again.set(A, "");
    await sleep(0);
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
  });

  it("#5919: words typed before the kept ones are read go after them; only Delete takes a kept one away", async () => {
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "kept", other: "also kept", sent: "kept too", gone: "deleted" },
      }),
    });
    const drafts = createDrafts(storage);
    drafts.set(A, "typed");
    drafts.set("other", "typed, then cleared");
    drafts.set("other", "");
    drafts.set("sent", "sent before the read");
    drafts.hold("sent", "sent before the read");
    void drafts.drop("gone");
    drafts.set("third", "new");
    await drafts.ready;
    await sleep(0);
    expect(drafts.get(A)).toBe("kept\ntyped");
    expect(drafts.get("other")).toBe("also kept");
    expect(drafts.get("sent")).toBe("kept too");
    expect(drafts.get("gone")).toBe("");
    expect(stored(storage)!.drafts).toEqual({
      [A]: "kept\ntyped",
      other: "also kept",
      sent: "kept too",
      third: "new",
    });
    // Newest last, so the oldest gives way first.
    expect(Object.keys(stored(storage)!.drafts)).toEqual([A, "other", "sent", "third"]);
  });

  it("#5919: a Keychain that couldn't be read at launch is read again at the next write, and drafts are saved from then on", async () => {
    const storage = memoryStorage({ [DRAFTS_KEY]: JSON.stringify({ drafts: { other: "kept" } }) });
    let refused = 0;
    const drafts = createDrafts({
      ...storage,
      get: (key) => (refused++ === 0 ? Promise.reject(new Error("locked")) : storage.get(key)),
    });
    await drafts.ready;
    expect(drafts.get("other")).toBe("");
    drafts.set(A, "Typed after");
    await sleep(0);
    expect(drafts.get("other")).toBe("kept");
    expect(stored(storage)!.drafts).toEqual({ other: "kept", [A]: "Typed after" });
  });

  it("#5919: reload reads a Keychain that failed at launch, and writes again a change the Keychain refused", async () => {
    const storage = memoryStorage({ [DRAFTS_KEY]: JSON.stringify({ drafts: { other: "kept" } }) });
    let locked = true;
    const drafts = createDrafts({
      get: (key) => (locked ? Promise.reject(new Error("locked")) : storage.get(key)),
      set: (key, value) => (locked ? Promise.reject(new Error("locked")) : storage.set(key, value)),
      delete: storage.delete,
    });
    await drafts.ready;
    locked = false;
    await drafts.reload();
    expect(drafts.get("other")).toBe("kept");
    locked = true;
    drafts.set(A, "Last words");
    await sleep(0);
    expect(stored(storage)!.drafts).toEqual({ other: "kept" });
    locked = false;
    await drafts.reload();
    await sleep(0);
    expect(stored(storage)!.drafts).toEqual({ other: "kept", [A]: "Last words" });
  });

  it("#5919: answer bars closed with no words don't count among the fifty drafts, so they never push one out", async () => {
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    drafts.set(A, "A real draft");
    const closed = (i: number) => draftKey({ gatewayId: "gw-1", target: 1 }, `closed-${i}`);
    for (let i = 0; i <= MAX_DRAFTS; i += 1)
      drafts.set(closed(i), "", undefined, undefined, { separateFor: `question-${i}` });
    expect(drafts.get(A)).toBe("A real draft");
    // They give way among themselves, so they never pile up.
    expect(drafts.separateFor(closed(0))).toBeNull();
    expect(drafts.separateFor(closed(MAX_DRAFTS))).toBe(`question-${MAX_DRAFTS}`);
  });

  it("#8271: another question's answer behind an empty box is never pushed out by closed answer bars", async () => {
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    const cards = ["first", "second"].map(waiting);
    drafts.set(A, "Only the first", undefined, undefined, "first");
    drafts.switchAnswer(A, cards, "second");
    for (let i = 0; i <= MAX_DRAFTS; i += 1)
      drafts.set(`gw-1|closed-${i}`, "", undefined, undefined, { separateFor: `question-${i}` });
    drafts.switchAnswer(A, cards, "first");
    expect(drafts.get(A)).toBe("Only the first");
  });

  it("#8271: words an earlier version closed over a question are never offered as another's answer", async () => {
    const drafts = createDrafts(
      memoryStorage({
        [DRAFTS_KEY]: JSON.stringify({
          drafts: { [A]: "Older words" },
          answers: { [A]: { separateFor: "older" } },
        }),
      }),
    );
    await drafts.ready;
    const [first, second] = ["first", "second"].map(waiting);
    drafts.switchAnswer(A, [first!, second!], "second");
    drafts.switchAnswer(A, [first!, { ...second!, status: "answered" }], null);
    expect(drafts.get(A)).toBe("Older words");
    expect(drafts.separateFor(A)).not.toBeNull();
  });

  it("are written one at a time, the latest last, so an earlier write never wins", async () => {
    const storage = memoryStorage();
    const writes: string[] = [];
    const first = deferred<void>();
    let held = true;
    const drafts = createDrafts({
      ...storage,
      set: async (key, value) => {
        writes.push(value);
        if (held) {
          held = false;
          await first.promise;
        }
        await storage.set(key, value);
      },
    });
    await drafts.ready;
    drafts.set(A, "W");
    drafts.set(A, "Wh");
    drafts.set(A, "What");
    expect(writes).toHaveLength(1);
    first.resolve();
    await sleep(0);
    expect(writes.map((value) => JSON.parse(value).drafts[A])).toEqual(["W", "What"]);
    expect(stored(storage)!.drafts).toEqual({ [A]: "What" });
  });

  it("F-061: early words and chips keep one order when saved drafts arrive", async () => {
    const saved = deferred<string | null>();
    const drafts = createDrafts({ ...memoryStorage(), get: () => saved.promise });
    drafts.setChip("early-chip", {
      kind: "skill",
      name: "notes",
      description: "",
      insert: "/notes",
    });
    drafts.set("later-words", "The newest draft");
    for (let i = 0; i < MAX_DRAFTS - 2; i += 1) drafts.set(`draft-${i}`, "Draft");
    saved.resolve(null);
    await drafts.ready;
    drafts.set("one-more", "One more draft");
    expect(drafts.get("later-words")).toBe("The newest draft");
    expect(drafts.chip("early-chip")).toBeNull();
  });

  it("keep the newest fifty, live on when the store fails, and ignore a kept value that isn't drafts", async () => {
    for (const value of ["not json", JSON.stringify({ [A]: "flat" }), "[]"]) {
      const odd = createDrafts(memoryStorage({ [DRAFTS_KEY]: value }));
      await odd.ready;
      expect(odd.get(A), value).toBe("");
    }
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    for (let i = 0; i <= MAX_DRAFTS; i += 1) drafts.set(`task-${i}`, `draft ${i}`);
    expect(drafts.get("task-0")).toBe("");
    expect(drafts.get(`task-${MAX_DRAFTS}`)).toBe(`draft ${MAX_DRAFTS}`);
    const failing = createDrafts({
      get: () => Promise.reject(new Error("locked")),
      set: () => Promise.reject(new Error("locked")),
      delete: () => Promise.reject(new Error("locked")),
    });
    await failing.ready;
    failing.set(A, "still here");
    await sleep(0);
    expect(failing.get(A)).toBe("still here");
  });

  it("before the gateway names itself live in memory for that connection, and go to the gateway it names", async () => {
    const storage = memoryStorage();
    const state = core(null, 1);
    const drafts = createDrafts(storage, state);
    await drafts.ready;
    const unnamed = draftKey(state.get().connection, KEY);
    // Words sent meanwhile are kept once it has named itself, under its name.
    drafts.hold(unnamed, "Sent while it said who it is").sent(KEY, "m-1");
    state.change(outbox(message("sending", { id: "m-1" })));
    drafts.set(unnamed, "Typed while it said who it is");
    await sleep(0);
    expect(drafts.get(unnamed)).toBe("Typed while it said who it is");
    // Never written: another gateway at the address could open it.
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
    // Named: they are that gateway's, after what it kept.
    drafts.set(A, "Kept");
    state.change((s) => ({ ...s, connection: { ...s.connection, gatewayId: "gw-1" } }));
    expect(drafts.get(A)).toBe("Kept\nTyped while it said who it is");
    expect(drafts.get(unnamed)).toBe("");
    await sleep(0);
    expect(stored(storage)!.held).toEqual([[A, "Sent while it said who it is"]]);
    state.change(outbox());
    // A connection since replaced takes its own with it.
    state.change((s) => ({ ...s, connection: { ...s.connection, gatewayId: null, target: 2 } }));
    const second = draftKey(state.get().connection, KEY);
    drafts.set(second, "On the next one");
    state.change((s) => ({ ...s, connection: { ...s.connection, target: 3 } }));
    state.change((s) => ({ ...s, connection: { ...s.connection, gatewayId: "gw-2" } }));
    expect(drafts.get(second)).toBe("");
    expect(drafts.get(draftKey({ gatewayId: "gw-2", target: 3 }, KEY))).toBe("");
    await sleep(0);
    expect(stored(storage)!.drafts).toEqual({ [A]: "Kept\nTyped while it said who it is" });
  });

  it("keep words being sent until the gateway accepts them; after a launch they come back, marked, never sent", async () => {
    const storage = memoryStorage();
    const state = core();
    const drafts = createDrafts(storage, state);
    await drafts.ready;
    drafts.set(A, "Check the disk");
    const held = drafts.hold(A, "Check the disk");
    drafts.set(A, "");
    // Core holds the message in its outbox before Send has its id.
    state.change(outbox(message("sending", { id: "m-1", text: "Check the disk" })));
    held.sent(KEY, "m-1");
    await sleep(0);
    expect(stored(storage)).toEqual({ drafts: {}, held: [[A, "Check the disk"]], returned: [] });
    // iOS ends the app: the next launch puts them back ahead of the draft, never sending.
    const launched = memoryStorage({ [DRAFTS_KEY]: storage.data.get(DRAFTS_KEY)! });
    const again = createDrafts(launched, core());
    again.set(A, "typed since");
    await again.ready;
    expect(again.get(A)).toBe("Check the disk\ntyped since");
    expect(again.returned(A)).toBe(true);
    await sleep(0);
    expect(stored(launched)).toEqual({
      drafts: { [A]: "Check the disk\ntyped since" },
      held: [],
      returned: [A],
    });
    // Still marked over another launch, until sent or emptied.
    const third = createDrafts(launched);
    await third.ready;
    expect(third.returned(A)).toBe(true);
    third.set(A, "");
    expect(third.returned(A)).toBe(false);
    // In this launch: kept while it waits, fails or isn't known; gone once accepted.
    for (const status of ["queued", "held", "failed", "checking", "unknown", "not-sent"] as const) {
      state.change(outbox(message(status, { id: "m-1" })));
      expect(held.tracked()).toBe(false);
      await sleep(0);
      expect(stored(storage)?.held, status).toEqual([[A, "Check the disk"]]);
    }
    state.change(outbox(message("sent", { id: "m-1" })));
    await sleep(0);
    expect(stored(storage)).toBeNull();
    // Or once history holds it: the outbox lets it go.
    const next = drafts.hold(A, "And the logs");
    state.change(outbox(message("sending", { id: "m-2" })));
    next.sent(KEY, "m-2");
    await sleep(0);
    expect(stored(storage)?.held).toEqual([[A, "And the logs"]]);
    state.change(outbox());
    await sleep(0);
    expect(stored(storage)).toBeNull();
    // Refused by core: nothing went, and nothing is kept.
    drafts.hold(A, "Too long").release();
    await sleep(0);
    expect(stored(storage)).toBeNull();
  });

  it("keep a new task's first message through its creation, until the gateway accepts it in the new task", async () => {
    const storage = memoryStorage();
    const state = core();
    const drafts = createDrafts(storage, state);
    await drafts.ready;
    const slot = draftKey(state.get().connection, "new:otto");
    const held = drafts.hold(slot, "Start a report", "otto");
    const creation: TaskCreation = {
      id: "c-1",
      botId: "otto",
      text: "Start a report",
      label: null,
      status: "checking",
      createdAt: 1,
      error: null,
      key: null,
      gatewayBootId: null,
      gatewayId: "gw-1",
    };
    // Core's record of it, by core's own match: the record says what became of it.
    state.change((s) => ({ ...s, creations: [creation] }));
    expect(held.tracked()).toBe(true);
    await sleep(0);
    expect(stored(storage)?.held).toEqual([[slot, "Start a report"]]);
    // Created after its answer was lost: from now on its words are the new task's.
    const made = `agent:otto:fresh`;
    state.change((s) => ({
      ...s,
      creations: [{ ...creation, status: "created", key: made }],
      transcripts: { [made]: transcript({ outbox: [message("sending", { id: "c-1" })] }) },
    }));
    await sleep(0);
    expect(stored(storage)?.held).toEqual([[`gw-1|${made}`, "Start a report"]]);
    state.change((s) => ({
      ...s,
      creations: [],
      transcripts: { [made]: transcript({ outbox: [message("sent", { id: "c-1" })] }) },
    }));
    await sleep(0);
    expect(stored(storage)).toBeNull();
    // Refused before core made a record of it: not tracked, so its words go back to the field.
    const refused = drafts.hold(slot, "Another", "otto");
    state.change((s) => s);
    expect(refused.tracked()).toBe(false);
  });

  it("#1282: a task started from a chat's words that is refused later brings them back with the line about their files", async () => {
    const state = core();
    const lost = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({ drafts: { [A]: "Check the shelf" }, held: [], lost: [A] }),
    });
    const drafts = createDrafts(lost, state);
    await drafts.ready;
    const held = drafts.hold(A, "Check the shelf", "otto");
    held.backIfRefused();
    const creation: TaskCreation = {
      ...{ id: "c-1", botId: "otto", text: "Check the shelf", label: null, status: "checking" },
      ...{ createdAt: 1, error: null, key: null, gatewayBootId: null, gatewayId: "gw-1" },
    };
    state.change((s) => ({ ...s, creations: [creation] }));
    expect([drafts.get(A), drafts.lostFiles(A)]).toEqual(["", false]);
    state.change((s) => ({ ...s, creations: [{ ...creation, status: "failed", error: "Full" }] }));
    expect([drafts.get(A), drafts.lostFiles(A)]).toEqual(["Check the shelf", true]);
  });

  it("bring back a new task's first message whose creation core dropped before it asked the gateway, and nothing of a forgotten or dropped draft", async () => {
    const state = core();
    const drafts = createDrafts(memoryStorage(), state);
    await drafts.ready;
    const slot = draftKey(state.get().connection, "new:otto");
    const asked: TaskCreation = {
      id: "c-1",
      botId: "otto",
      text: "Start a report",
      label: null,
      status: "creating",
      createdAt: 1,
      error: null,
      key: null,
      gatewayBootId: null,
      gatewayId: null,
    };
    // Core makes the creation, then drops it before asking the gateway: its words come back.
    const held = drafts.hold(slot, "Start a report", "otto");
    state.change((s) => ({ ...s, creations: [asked] }));
    expect(held.tracked()).toBe(true);
    state.change((s) => ({ ...s, creations: [] }));
    expect(held.tracked()).toBe(false);
    held.back();
    expect([drafts.get(slot), drafts.lostFiles(slot)]).toEqual(["Start a report", false]);
    drafts.set(slot, "");
    // Dropped or forgotten meanwhile: nothing comes back.
    const dropped = drafts.hold(slot, "Start a report", "otto");
    void drafts.drop(slot);
    expect(dropped.tracked()).toBe(true);
    const forgotten = drafts.hold(slot, "Start a report", "otto");
    void drafts.forget();
    expect(forgotten.tracked()).toBe(true);
  });

  it.each([
    ["with the line about their files", false],
    ["without the line about their files once the box was emptied", true],
  ])(
    "#1282: a new task's words whose creation is gone before the gateway was asked come back %s",
    async (_, emptied) => {
      const state = core();
      const slot = draftKey(state.get().connection, "new:otto");
      const storage = memoryStorage({
        [DRAFTS_KEY]: JSON.stringify({
          ...{ drafts: { [slot]: "Start a report" }, held: [], lost: [slot] },
        }),
      });
      const drafts = createDrafts(storage, state);
      await drafts.ready;
      expect(drafts.lostFiles(slot)).toBe(true);
      const held = drafts.hold(slot, "Start a report", "otto");
      const creation: TaskCreation = {
        ...{ id: "c-1", botId: "otto", text: "Start a report", label: null, status: "creating" },
        ...{ createdAt: 1, error: null, key: null, gatewayBootId: null, gatewayId: null },
      };
      state.change((s) => ({ ...s, creations: [creation] }));
      state.change((s) => ({ ...s, creations: [] }));
      expect([held.tracked(), drafts.lostFiles(slot)]).toEqual([false, false]);
      if (emptied) {
        drafts.set(slot, "Another");
        drafts.set(slot, "");
      }
      held.back();
      expect([drafts.get(slot), drafts.lostFiles(slot)]).toEqual(["Start a report", !emptied]);
      // Kept with the draft, as any line about files.
      await sleep(0);
      expect(stored(storage)?.lost).toEqual(emptied ? undefined : [slot]);
    },
  );

  it.each(["dropped", "of a computer that is forgotten", "forgotten with all others"])(
    "#1282: a new task's words whose creation is gone stay away once their draft is %s",
    async (how) => {
      const state = core();
      const slot = draftKey(state.get().connection, "new:otto");
      const kept = { drafts: { [slot]: "Start a report" }, held: [], lost: [slot] };
      const drafts = createDrafts(memoryStorage({ [DRAFTS_KEY]: JSON.stringify(kept) }), state);
      await drafts.ready;
      const held = drafts.hold(slot, "Start a report", "otto");
      const creation: TaskCreation = {
        ...{ id: "c-1", botId: "otto", text: "Start a report", label: null, status: "creating" },
        ...{ createdAt: 1, error: null, key: null, gatewayBootId: null, gatewayId: null },
      };
      state.change((s) => ({ ...s, creations: [creation] }));
      state.change((s) => ({ ...s, creations: [] }));
      if (how === "dropped") await drafts.drop(slot);
      else if (how === "forgotten with all others") await drafts.forget();
      else await drafts.forgetGateway("gw-1");
      held.back();
      expect([drafts.get(slot), drafts.lostFiles(slot)]).toEqual(["", false]);
    },
  );

  it("hand sent words over in one store change: no write keeps them as both the draft and held", async () => {
    const storage = memoryStorage();
    const writes: string[] = [];
    const drafts = createDrafts({
      ...storage,
      set: async (key, value) => {
        writes.push(value);
        await storage.set(key, value);
      },
    });
    await drafts.ready;
    drafts.set(A, "Check the disk");
    await sleep(0);
    drafts.hold(A, "Check the disk");
    expect(drafts.get(A)).toBe("");
    await sleep(0);
    expect(writes.map((value) => JSON.parse(value) as unknown)).toEqual([
      { drafts: { [A]: "Check the disk" }, held: [], returned: [] },
      { drafts: {}, held: [[A, "Check the disk"]], returned: [] },
    ]);
  });

  it("let a held copy go once the gateway accepts it or it is cancelled, and when it is gone only where the task's history came from its gateway", async () => {
    const storage = memoryStorage();
    const state = core();
    const drafts = createDrafts(storage, state);
    await drafts.ready;
    const keep = () => stored(storage)?.held ?? [];
    drafts.hold(A, "Queued then cancelled").sent(KEY, "m-1");
    state.change(outbox(message("queued", { id: "m-1" })));
    await sleep(0);
    expect(keep()).toEqual([[A, "Queued then cancelled"]]);
    state.change(outbox(message("cancelled", { id: "m-1" })));
    await sleep(0);
    expect(keep()).toEqual([]);
    // Gone while the task's history isn't loaded, or was loaded before the gateway named itself:
    // that proves nothing, and the copy stays.
    drafts.hold(A, "On its way").sent(KEY, "m-2");
    state.change(outbox(message("sending", { id: "m-2" })));
    state.change((s) => ({ ...s, transcripts: {} }));
    state.change((s) => ({
      ...s,
      transcripts: { [KEY]: transcript({ status: "loading", items: [] }) },
    }));
    state.change((s) => ({ ...s, connection: { ...s.connection, gatewayId: null } }));
    state.change((s) => ({ ...s, transcripts: { [KEY]: transcript({ items: [] }) } }));
    state.change((s) => ({ ...s, connection: { ...s.connection, gatewayId: "gw-1" } }));
    await sleep(0);
    expect(keep()).toEqual([[A, "On its way"]]);
    // Loaded from its gateway, with no such message: history holds it.
    state.change((s) => ({ ...s, transcripts: { [KEY]: transcript({ items: [] }) } }));
    await sleep(0);
    expect(keep()).toEqual([]);
  });

  it("bring two unsettled messages of one task back in the order they were sent, ahead of the draft", async () => {
    const kept = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "typed since" },
        held: [
          [A, "First"],
          [A, "Second"],
        ],
        returned: [],
      }),
    });
    const drafts = createDrafts(kept);
    await drafts.ready;
    expect(drafts.get(A)).toBe("First\nSecond\ntyped since");
    expect(drafts.returned(A)).toBe(true);
  });

  it("bring back two unsettled messages with the same words, both, in order", async () => {
    const kept = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: {},
        held: [
          [A, "Continue"],
          [A, "Check the disk"],
          [A, "Continue"],
        ],
        returned: [],
      }),
    });
    const drafts = createDrafts(kept);
    await drafts.ready;
    expect(drafts.get(A)).toBe("Continue\nCheck the disk\nContinue");
  });

  it("#1894: a refused send brings task A back ahead of task B when A had left the list", async () => {
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    drafts.set(A, "Consult these", undefined, ["a", "b"]);
    const send = drafts.hold(A, drafts.get(A));
    send.linked(["b"], "Consult these");
    expect(drafts.taskKeys(A)).toEqual(["a"]);
    send.back();
    expect(drafts.taskKeys(A)).toEqual(["a", "b"]);
  });

  it("#1894: a refused send's tasks come back in the draft's order, with a task added since last", async () => {
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    drafts.set(A, "Consult these", undefined, ["a", "b", "c", "d"]);
    const send = drafts.hold(A, drafts.get(A));
    send.linked(["b", "d"], "Consult these");
    drafts.set(A, "", undefined, [...drafts.taskKeys(A), "e"]);
    send.back();
    expect(drafts.taskKeys(A)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("F-389: an unnamed address cannot use the preceding address's private draft slot", async () => {
    const urlA = "wss://first.example.test";
    const urlB = "wss://second.example.test";
    const state = core("gw-1", 1, urlA);
    const drafts = createDrafts(memoryStorage(), state);
    await drafts.ready;
    drafts.set(A, "Private to the first address");
    state.change((s) => ({ ...s, connection: { ...s.connection, target: 2 } }));
    state.change((s) => ({
      ...s,
      connection: { ...s.connection, gatewayUrl: urlB, gatewayId: null },
      transcripts: { [KEY]: transcript({ outbox: [] }) },
    }));
    const slot = drafts.place(state.get().connection, KEY).key;
    expect(slot).not.toBe(A);
    expect(drafts.get(slot)).toBe("");
    drafts.set(slot, "Only on the second address");
    expect(drafts.get(A)).toBe("Private to the first address");
  });

  it("while a connection says who its gateway is again, are still the gateway's it last confirmed in this launch", () => {
    const state = core(null, 1);
    const drafts = createDrafts(memoryStorage(), state);
    const unnamed = { gatewayId: null, target: 1 };
    // Before the first confirmation: the connection's own.
    expect(drafts.place(unnamed, KEY)).toEqual({ key: `#1|${KEY}` });
    state.change((s) => ({ ...s, connection: { ...s.connection, gatewayId: "gw-1" } }));
    expect(drafts.place(state.get().connection, KEY)).toEqual({ key: A });
    // Saying who it is again: the confirmed gateway's.
    expect(drafts.place(unnamed, KEY)).toEqual({ key: A });
    // Back as another: that one's, at once.
    expect(drafts.place({ gatewayId: "gw-2", target: 1 }, KEY)).toEqual({ key: `gw-2|${KEY}` });
    // Another connection (a Connect, a Disconnect, a switch) starts unconfirmed.
    expect(drafts.place({ gatewayId: null, target: 2 }, KEY)).toEqual({ key: `#2|${KEY}` });
    // So does one after Use another gateway.
    drafts.forget();
    expect(drafts.place(unnamed, KEY)).toEqual({ key: `#1|${KEY}` });
  });

  it("are all forgotten with the gateway, also before the kept ones are read", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage, core());
    await drafts.ready;
    drafts.set(A, "Half a thought");
    drafts.hold(A, "On its way").sent(KEY, "m-1");
    drafts.forget();
    expect(drafts.get(A)).toBe("");
    await sleep(0);
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
    drafts.set(A, "kept");
    await sleep(0);
    const read = deferred<void>();
    const early = createDrafts({
      ...storage,
      get: async (key) => {
        await read.promise;
        return storage.get(key);
      },
    });
    early.forget();
    read.resolve();
    await early.ready;
    expect(early.get(A)).toBe("");
  });

  it("forgotten, settle once the store keeps none of them, and say when it couldn't delete them, to be tried again", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage, core());
    await drafts.ready;
    // A write on its way: forgetting settles only once the deletion after it has landed.
    const first = deferred<void>();
    let sets = 0;
    const set = storage.set.bind(storage);
    storage.set = async (key, value) => {
      if ((sets += 1) === 1) await first.promise;
      return set(key, value);
    };
    drafts.set(A, "Half a thought");
    let settled = false;
    const forgetting = drafts.forget().then(() => void (settled = true));
    await sleep(0);
    expect(settled).toBe(false);
    first.resolve();
    await forgetting;
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
    // A deletion that fails rejects, and the next try deletes them.
    drafts.set(A, "Another");
    await sleep(0);
    const remove = storage.delete.bind(storage);
    storage.delete = async () => {
      throw new Error("Keychain unavailable");
    };
    await expect(drafts.forget()).rejects.toThrow();
    expect(storage.data.has(DRAFTS_KEY)).toBe(true);
    storage.delete = remove;
    await expect(drafts.forget()).resolves.toBeUndefined();
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
  });
});
