// An app's engine client as it was released, run from that release's own sources (copied beside
// them by older-clients.connected.ts): it says hello as that app did, follows one task, and answers
// lines on stdin with JSON lines on stdout. Nothing here is the current client's.
//   askable      the subscriptions the app can ask
//   ask <json>   the app's answer or refusal, leaving stdin open for another question or Stop
//   askstop      stop the question on this connection
//   look         what the conversation draws: history, the outbox, and each run, with whether it is
//                drawn as stopped by a restart (`restarted`, which offers to send its message again)
//   stop <run>   the app's Stop of a run
//   again <id>   the app's Try again of a message; refused by the app itself before anything is
//                sent, it says so by the release's own refusal (`NOT_TO_RETRY`), not by its words
//   limits       the subscription windows on the wire and in the released app
//   sent         frames the app sent and the codes the engine sent back on refused questions
//   state        what the app holds of the bots: their ids, the accounts, each bot's tasks, the
//                agents' rows, and any error its code threw
//   send <text>  the app's send of a message in the task it follows; answered with its id
//   details      what its conversation holds that names another task or bot: each call's tool and
//                whether it is drawn as a Messaged card, each message's linked threads, each
//                message from another bot with the sender it names, and whether the app lists the
//                task it follows, and under which bot; and the name of each file its messages hand
//   remove <id> remove a bot from a paired copy of this release
//   connections  the account flag and grants seen on the wire
//   connection   the client's connection status, when it next tries, and any error its code threw
//   tick <ms>    moves the client's own clock on, with `manual` as the fourth argument: then it
//                dials without waiting to be let in, and every wait it has is on that clock
//   words        each item its conversation draws: its role and the words of its text blocks, and
//                any error its code threw
//   briefs       each bot reply's brief as the app keeps it beside its words (null for none, as an
//                app from before briefs keeps none), with the paths its bounds cut there
//   retime <json>  the app's edit of a routine's time, as its editor saves it: `{ id, expr }`, the
//                routine read whole, its cron schedule given `expr`, and every other field as read;
//                answered with the save's outcome and the routine as the app read it first
//   pause <id>   the app's switch turning a routine off, as its list sends it; answered with the
//                outcome and the routine as the app read it first
//   cards <words>  each request card the task shows: its words and what it offers, and whether the
//                words given appear anywhere the app holds
//   undo <id>    a command newer than this release, sent as its client sends any: Undo on a routine
//                line; answered with what the app reads of a refusal
//   decline      Deny on the task's waiting approval card, pressed on a paired copy of this
//                release, as a phone or another computer; answered with the card's id
//   attach <name>  a message the app sends with a file of that name; answered with its id
//   takeback <id>  the app's Edit of a waiting message; answered with its words and file names
//   resend       the app's send of what it took back, its files with it; answered with its id
//   search <words>  the app's search of every bot's messages for the words: each hit's message, the
//                bot it is under and who the app takes to have sent it (its role)
//   press <allow|deny>  the same on this very copy, joined as a device; answered with the refusal
//                it shows, null for none
//   leave <id>   what the app sends as it leaves the machine: this copy's own device <id> is
//                removed there; answered with the refusal, null for none
import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import { NOT_TO_RETRY } from "./packages/engine-client/src/commands/retry.ts";
import { createEngineClient, createEngineSession } from "./packages/engine-client/src/index.ts";

const [url, credential, taskId, mode] = process.argv.slice(2);
// A clock this driver moves only when told, for a client whose waits a test counts.
let time = 0;
const timers = new Set();
const manual = {
  now: () => time,
  elapsed: () => time,
  after(ms, fn) {
    const timer = { at: time + ms, fn };
    timers.add(timer);
    return () => timers.delete(timer);
  },
};
const tick = (ms) => {
  time += ms;
  for (;;) {
    const due = [...timers].filter((timer) => timer.at <= time).sort((a, b) => a.at - b.at)[0];
    if (due === undefined) return;
    timers.delete(due);
    due.fn();
  }
};
const sent = [];
const refusalKinds = [];
let reads, asks, offered, grants, windows;
// What the app's own code threw where nothing caught it: an app that throws shows nothing more.
const thrown = [];
process.on("uncaughtException", (error) => thrown.push(String(error)));
process.on("unhandledRejection", (error) => thrown.push(String(error)));
const client = createEngineClient({
  credential,
  ...(mode === "manual" && { clock: manual }),
  open(at) {
    const socket = new WebSocket(at);
    // Observe the codes on the wire without changing what the released client receives.
    const questions = new Set();
    const lists = new Set();
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data));
      if (frame.t === "welcome") offered = frame.connections;
      if (frame.t === "shell") grants = frame.connections?.[0]?.grants;
      if (frame.t === "shell")
        windows = frame.subscriptions.find((row) => row.id === "codex")?.limits?.windows;
      if (frame.t === "answer" && lists.delete(frame.id) && frame.ok) asks = frame.value.asks;
      if (frame.t === "answer" && questions.delete(frame.id) && !frame.ok)
        refusalKinds.push(frame.kind);
    });
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      const frame = JSON.parse(data);
      if (frame.kind === "agent.ask") questions.add(frame.id);
      if (frame.kind === "agent.ask.subscriptions") lists.add(frame.id);
      if (frame.kind === "connection.understands") reads = frame.payload.agents;
      sent.push({ t: frame.t, ...(frame.kind === undefined ? {} : { kind: frame.kind }) });
      send(data);
    };
    return socket;
  },
});
const session = createEngineSession(client);
// The window that attaches files, given the store a host gives it; only the lines on files use it.
let filing = null;
const files = async () => {
  if (filing) return filing;
  const { AttachmentStore } = await import("@clawtrate/core");
  const store = new AttachmentStore({ newId: () => crypto.randomUUID() });
  const window = createEngineSession(client, { attachments: store });
  await window.apply({ type: "openSession", key: taskId });
  return (filing = { store, window, taken: null });
};
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const look = () => {
  const transcript = client.state.transcripts[taskId];
  if (transcript === undefined) return null;
  return {
    status: transcript.status,
    history: transcript.items.map((item) => item.id),
    outbox: transcript.outbox.map((message) => message.id),
    runs: transcript.runs.map((run) => ({
      id: run.id,
      state: run.state,
      anchor: run.anchorItemId,
      restarted: run.restarted === true,
    })),
  };
};

if (mode === "manual") {
  void client.connect({ url }).catch((error) => thrown.push(String(error)));
} else {
  await client.connect({ url });
  await session.apply({ type: "openSession", key: taskId });
}
out({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  const [what, arg] = line.split(" ");
  try {
    if (what === "remove") {
      const { code } = await client.call("device.code.create", {});
      const phone = createEngineClient({
        pair: { code, name: "Phone" },
        onPaired() {},
        open: (at) => new WebSocket(at),
      });
      try {
        const ready = new Promise((resolve) => phone.onShell(resolve));
        await phone.connect({ url });
        await ready;
        await phone.command("bot.remove", { botId: arg });
        out({ removed: arg });
      } finally {
        phone.stop();
      }
    } else if (what === "decline" || what === "allow") {
      const { code } = await client.call("device.code.create", {});
      const phone = createEngineClient({
        pair: { code, name: "Phone" },
        onPaired() {},
        open: (at) => new WebSocket(at),
      });
      try {
        const ready = new Promise((resolve) => phone.onShell(resolve));
        await phone.connect({ url });
        await ready;
        const held = createEngineSession(phone);
        await held.apply({ type: "openSession", key: taskId });
        const waiting = () =>
          phone.state.transcripts[taskId]?.approvals?.find((card) => card.status === "pending");
        for (let tries = 0; waiting() === undefined; tries++) {
          if (tries > 400) throw new Error("No approval card waits on the paired copy.");
          await new Promise((done) => setTimeout(done, 25));
        }
        const card = waiting();
        await held.apply({
          type: "resolveApproval",
          key: taskId,
          approvalId: card.id,
          decision: what === "allow" ? "allow-once" : "deny",
          expiresInDays: null,
        });
        out({ [what === "allow" ? "allowed" : "declined"]: card.id, thrown });
      } finally {
        phone.stop();
      }
    } else if (what === "press") {
      const waiting = () =>
        client.state.transcripts[taskId]?.approvals?.find((card) => card.status === "pending");
      for (let tries = 0; waiting() === undefined; tries++) {
        if (tries > 400) throw new Error("No approval card waits.");
        await new Promise((done) => setTimeout(done, 25));
      }
      const pressed = { type: "resolveApproval", key: taskId, approvalId: waiting().id };
      const decision = arg === "allow" ? "allow-once" : "deny";
      const refused = await session
        .apply({ ...pressed, decision, expiresInDays: null })
        .then(() => null, String);
      out({ pressed: arg, refused, thrown });
    } else if (what === "leave") {
      const refused = await client
        .call("device.revoke", { deviceId: arg })
        .then(() => null, String);
      out({ left: refused === null, refused, thrown });
    } else if (what === "connection") {
      const { status, retryAt } = client.state.connection;
      out({ connection: { status, retryAt: retryAt ?? null, now: time }, thrown });
    } else if (what === "tick") {
      tick(Number(arg));
      out({ ticked: time });
    } else if (what === "askable") out(await session.apply({ type: "listAskableSubscriptions" }));
    else if (what === "ask") {
      const question = JSON.parse(line.slice("ask ".length));
      void session.apply({ type: "askAgent", ...question }).then(
        (end) => out(end),
        (error) => out({ error: String(error) }),
      );
    } else if (what === "askstop") {
      await session.apply({ type: "stopAskingAgent" });
      out({ done: true });
    } else if (what === "search") {
      const found = await session.apply({
        type: "searchMessages",
        query: line.slice("search ".length),
        botId: null,
      });
      out({
        hits: found.hits.map(({ messageId, botId, role }) => ({ messageId, botId, role })),
        thrown,
      });
    } else if (what === "earlier") {
      await session.apply({ type: "loadEarlier", key: taskId });
      out({ look: look() });
    } else if (what === "look") out({ look: look() });
    else if (what === "connections") out({ offered, grants });
    else if (what === "limits") out({ windows, providers: client.state.usage?.limits.providers });
    else if (what === "sent") out({ sent, refusalKinds, reads, asks });
    else if (what === "state") {
      const { state } = client;
      out({
        state: {
          bots: state.bots.map((bot) => bot.id),
          accounts: state.accounts.accounts.map((account) => account.id),
          tasks: Object.fromEntries(
            Object.entries(state.tasksByBot).map(([botId, tasks]) => [
              botId,
              tasks.map((task) => task.key),
            ]),
          ),
          agents: (state.engineAgents ?? []).map((row) => row.agent),
          thrown,
        },
      });
    } else if (what === "details") {
      const transcript = client.state.transcripts[taskId];
      const calls = [];
      const walk = (value) => {
        if (Array.isArray(value)) return value.forEach(walk);
        if (value === null || typeof value !== "object") return;
        if (typeof value.toolName === "string")
          calls.push({
            tool: value.toolName,
            card: value.raw !== null && value.raw !== undefined,
            messaged: value.messaged ?? null,
            ...(value.toolCallId === "stopped-typing" && { typing: value.result?.text ?? null }),
          });
        Object.values(value).forEach(walk);
      };
      walk(transcript?.runs ?? []);
      const listedUnder = Object.entries(client.state.tasksByBot).find(([, tasks]) =>
        tasks.some((task) => task.key === taskId),
      )?.[0];
      out({
        details: {
          calls,
          links: [...(transcript?.items ?? []), ...(transcript?.outbox ?? [])].flatMap(
            (item) => item.links ?? [],
          ),
          senders: (transcript?.interSession ?? []).map((each) => ({
            label: each.senderLabel,
            agent: each.senderAgentId,
            from: each.sourceSessionKey,
          })),
          listedUnder: listedUnder ?? null,
          files: (transcript?.items ?? []).flatMap((item) =>
            (item.files ?? []).map((file) => file.name),
          ),
          thrown,
        },
      });
    } else if (what === "stopall") {
      const running = (client.state.transcripts[taskId]?.runs ?? []).filter(
        (run) => run.state === "running" || run.state === "queued",
      );
      for (const run of running)
        await session.apply({ type: "stopRun", key: taskId, runId: run.id });
      out({ stopped: running.map((run) => run.id) });
    } else if (what === "send") {
      const text = line.slice("send ".length);
      const sentMessage = await session.apply({
        type: "sendMessage",
        key: taskId,
        text,
        mode: "auto",
        attachmentIds: [],
      });
      out({ sent: sentMessage });
    } else if (what === "attach") {
      const { store, window } = await files();
      const data = Buffer.from(arg).toString("base64");
      const file = store.add({ fileName: arg, mimeType: "text/plain" }, arg.length, () => data);
      const command = { type: "sendMessage", key: taskId, text: "Read it", mode: "queue" };
      out({ sent: await window.apply({ ...command, attachmentIds: [file.id] }), thrown });
    } else if (what === "takeback") {
      const held = await files();
      held.taken = await held.window.apply({
        type: "takeBackMessage",
        key: taskId,
        messageId: arg,
      });
      const { text, attachments } = held.taken;
      out({ text, files: attachments.map((file) => file.fileName), thrown });
    } else if (what === "resend") {
      const { window, taken } = await files();
      const command = { type: "sendMessage", key: taskId, text: taken.text, mode: "queue" };
      const attachmentIds = taken.attachments.map((file) => file.id);
      out({ sent: await window.apply({ ...command, attachmentIds }), thrown });
    } else if (what === "words") {
      const items = client.state.transcripts[taskId]?.items ?? [];
      const words = items.map((item) => ({
        role: item.role,
        text: item.blocks
          .filter((block) => block.kind === "text")
          .map((block) => block.text)
          .join("\n"),
      }));
      out({ words, thrown });
    } else if (what === "briefs") {
      const items = client.state.transcripts[taskId]?.items ?? [];
      const briefs = items
        .filter((item) => item.role === "assistant")
        .map((item) => ({
          brief: item.routineBrief ?? null,
          cut: (item.cut ?? []).filter((path) => path.startsWith("routineBrief")),
        }));
      out({ briefs, thrown });
    } else if (what === "retime") {
      const { id, expr } = JSON.parse(line.slice("retime ".length));
      // Read only here: a release from before routines has none of it.
      const { fieldsOf, gatewayStamp } = await import("@clawtrate/core");
      const routine = await session.apply({ type: "readRoutine", id });
      const original = fieldsOf(routine);
      const edit = { ...original, schedule: { ...original.schedule, expr } };
      const saved = await session.apply({
        type: "updateRoutine",
        id,
        stamp: gatewayStamp(client.state.connection),
        original,
        edit,
        expected: original,
      });
      out({ retimed: saved, read: routine, thrown });
    } else if (what === "pause") {
      const { gatewayStamp } = await import("@clawtrate/core");
      const routine = await session.apply({ type: "readRoutine", id: arg });
      const paused = await session.apply({
        type: "setRoutineEnabled",
        id: arg,
        enabled: false,
        listedOn: client.state.routines.listedOn,
        stamp: gatewayStamp(client.state.connection),
      });
      out({ paused, read: routine, thrown });
    } else if (what === "undo") {
      await client.command("checkin.line.undo", { messageId: arg });
      out({ undone: arg });
    } else if (what === "cards") {
      const words = line.slice("cards ".length);
      const transcript = client.state.transcripts[taskId];
      out({
        cards: [
          ...(transcript?.questions ?? []).map((card) => ({
            words: card.questions[0]?.question ?? null,
            offers: card.questions[0]?.options.map((option) => option.label) ?? [],
          })),
          ...(transcript?.approvals ?? []).map((card) => ({
            words: card.plugin?.title ?? null,
            offers: card.allowedDecisions,
          })),
        ],
        held: JSON.stringify(client.state).includes(words),
        thrown,
      });
    } else if (what === "approve") {
      const card = (client.state.transcripts[taskId]?.approvals ?? []).find(
        (each) => each.status === "pending",
      );
      await session.apply({
        ...{ type: "resolveApproval", key: taskId, approvalId: card.id },
        ...{ decision: arg, expiresInDays: null },
      });
      out({ approved: arg, thrown });
    } else if (what === "choose") {
      const label = line.slice("choose ".length);
      const card = (client.state.transcripts[taskId]?.questions ?? []).find(
        (each) => each.status === "pending",
      );
      const { id, options } = card.questions[0];
      const option = options.find((each) => each.label === label).index;
      await session.apply({
        type: "answerQuestion",
        key: taskId,
        questionId: card.id,
        answers: { [id]: [{ option }] },
      });
      out({ chosen: label, thrown });
    } else if (what === "stop") {
      await session.apply({ type: "stopRun", key: taskId, runId: arg });
      out({ done: true });
    } else if (what === "again") {
      try {
        await session.apply({ type: "sendAgain", key: taskId, messageId: arg });
        out({ done: true });
      } catch (error) {
        out({
          refused:
            error instanceof Error && error.message === NOT_TO_RETRY ? "not-to-retry" : "other",
        });
      }
    } else out({ error: `Unknown line: ${line}` });
  } catch (error) {
    out({ error: error instanceof Error ? error.message : String(error) });
  }
}
client.stop();
