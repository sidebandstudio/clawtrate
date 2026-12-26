// The background update check's side of the engine: what its control socket says, and a device of
// the check's own on its socket, which makes a bot and a chat, lists the devices and answers one
// that waits. Nothing here needs GitHub's Mac: test/background-update.test.ts runs it against an
// engine in a folder of its own.

import { connect } from "node:net";
import { join } from "node:path";

export type Frame = Record<string, unknown>;

/** What the control socket says of the engine; `start` is made anew at each start. */
export interface EngineStatus {
  port: number;
  engineId: string;
  version: string;
  sharing: boolean;
  devices: number;
  start: string;
}

/** Asks the engine in `home` how it is, as `clawtrate-engine status` does; null when none answers. */
export function askStatus(home: string, ms = 5_000): Promise<EngineStatus | null> {
  return new Promise((resolve) => {
    const socket = connect(join(home, "control.sock"));
    let text = "";
    const done = (status: EngineStatus | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(status);
    };
    const timer = setTimeout(() => done(null), ms);
    socket.on("connect", () => socket.write('{"request":"status"}\n'));
    socket.on("data", (data) => (text += String(data)));
    socket.on("error", () => done(null));
    socket.on("close", () => {
      try {
        const said = JSON.parse(text) as EngineStatus & { ok?: boolean };
        done(said.ok === true ? said : null);
      } catch {
        done(null);
      }
    });
  });
}

/** A device as `devices.list` gives it. */
export interface ListedDevice {
  id: string;
  name: string;
  connected: boolean;
}

export interface JoinRequest {
  id: string;
  name: string;
}

/** The words of a chat as the engine's record holds them. */
export interface Chat {
  botId: string;
  taskId: string;
  messages: { id: string; role: string; text: string }[];
}

/** A device's connection. Every wait on it ends, and says what it waited for. */
export async function openSession(port: number, hello: Frame, ms = 30_000) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  let shell: Frame | undefined;
  let first: Frame | undefined;
  let ended: string | undefined;
  const answers = new Map<string, Frame>();
  const tasks = new Map<string, Frame>();
  const watching = new Set<() => void>();
  const look = () => {
    for (const each of [...watching]) each();
  };
  socket.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as Frame;
    if (frame.t === "shell") shell = frame;
    else if (frame.t === "result" || frame.t === "answer") answers.set(String(frame.id), frame);
    else if (frame.t === "task.snapshot") tasks.set(String(frame.taskId), frame);
    else if (frame.t === "refused") ended = `refused (${String(frame.reason)})`;
    else first ??= frame;
    look();
  });
  for (const kind of ["close", "error"] as const) {
    socket.addEventListener(kind, () => {
      ended ??= "closed";
      look();
    });
  }
  /** What `find` finds, looked for again at each frame. */
  const until = <T>(what: string, limit: number, find: () => T | undefined): Promise<T> =>
    new Promise((resolve, reject) => {
      const settle = (act: () => void) => {
        clearTimeout(timer);
        watching.delete(check);
        act();
      };
      const check = () => {
        const found = find();
        if (found !== undefined) settle(() => resolve(found));
        else if (ended !== undefined) {
          settle(() => reject(new Error(`the engine's connection ${ended} before ${what}`)));
        }
      };
      const timer = setTimeout(
        () => settle(() => reject(new Error(`timed out waiting for ${what} (${limit / 1000} s)`))),
        limit,
      );
      watching.add(check);
      check();
    });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the engine's socket did not open")), ms);
    socket.addEventListener("open", () => (clearTimeout(timer), resolve()), { once: true });
    socket.addEventListener("error", () => reject(new Error("the engine's socket did not open")), {
      once: true,
    });
  });
  const send = (frame: Frame) => socket.send(JSON.stringify(frame));
  send({ t: "hello", protocol: 1, ...hello });
  const welcome = await until("the welcome", ms, () => first);
  if (welcome.t !== "welcome") throw new Error(`the engine answered ${String(welcome.t)}`);
  send({ t: "follow", stream: "shell" });
  let ids = 0;
  const ask = async (t: "command" | "call" | "read", kind: string, payload: Frame) => {
    const id = `check-${++ids}`;
    send({ t, id, kind, payload });
    const answer = await until(`the answer to ${kind}`, ms, () => answers.get(id));
    if (answer.ok !== true) throw new Error(`${kind} was refused: ${String(answer.reason)}`);
    return answer;
  };
  return {
    welcome,
    until,
    shell: () => shell,
    command: async (kind: string, payload: Frame) =>
      (await ask("command", kind, payload)).made as string[],
    call: async (kind: string, payload: Frame) => (await ask("call", kind, payload)).value,
    read: async (kind: string, payload: Frame) => (await ask("read", kind, payload)).value,
    /** The task as the record holds it now. */
    async task(taskId: string): Promise<Frame> {
      tasks.delete(taskId);
      send({ t: "follow", stream: "task", taskId });
      return until("the chat", ms, () => tasks.get(taskId));
    },
    close: () => socket.close(),
  };
}
export type Session = Awaited<ReturnType<typeof openSession>>;

/** Pairs with a code and says it runs on another computer, as a person's second device does. */
export async function pairSecond(port: number, code: string) {
  const session = await openSession(port, { pair: { code, name: "Second device" } });
  const { id, token } = session.welcome.device as { id: string; token: string };
  // A device counts once it connects with its session: the pairing connection's own never does.
  session.close();
  const second = await openSession(port, { credential: token });
  await second.call("device.here", { here: false });
  return { id, token, session: second };
}

/** The bot and the chat with words in it that the check looks for in the window. */
export const BOT_NAME = "Ada";
export const CHAT_TITLE = "Plan the garden";
export const SAID = "What grows in the shade?";
/** What stand-in-codex.mjs answers every message with. */
export const REPLY = "The stand-in agent answered.";

const wordsOf = (task: Frame) =>
  (task.messages as { id: string; role: string; text?: unknown }[]).map(({ id, role, text }) => ({
    id,
    role,
    text: String(text ?? ""),
  }));

/** Makes the bot and its chat, sends its message and waits for the stand-in agent's answer. */
export async function makeChat(session: Session, ms = 120_000): Promise<Chat> {
  const [botId] = await session.command("bot.create", {
    name: BOT_NAME,
    job: "Helps.",
    agent: "codex",
    // The stand-in agent can't ask before changes.
    permissions: "full",
  });
  await session.until("the bot to be ready", ms, () =>
    (session.shell()?.bots as Frame[] | undefined)?.some(
      (bot) => bot.id === botId && bot.status === "ready",
    )
      ? true
      : undefined,
  );
  const [taskId] = await session.command("task.create", { botId, title: CHAT_TITLE });
  await session.command("message.send", { taskId, text: SAID });
  const deadline = Date.now() + ms;
  for (;;) {
    const messages = wordsOf(await session.task(taskId!));
    if (messages.some((message) => message.text.includes(REPLY))) {
      return { botId: botId!, taskId: taskId!, messages };
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for the stand-in agent's answer (${ms / 1000} s)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** What of `chat` the engine's record no longer holds as it was; empty when all of it is there. */
export async function chatChanges(session: Session, chat: Chat): Promise<string[]> {
  const shell = await session.until("the bots", 30_000, () => session.shell());
  const bots = shell.bots as Frame[];
  const changes: string[] = [];
  if (!bots.some((bot) => bot.id === chat.botId && bot.name === BOT_NAME)) {
    changes.push("the bot is gone from the engine's record");
  }
  if (bots.length !== 1) changes.push(`the engine's record has ${bots.length} bots, not 1`);
  const now = wordsOf(await session.task(chat.taskId));
  if (JSON.stringify(now) !== JSON.stringify(chat.messages)) {
    changes.push("the chat's words in the engine's record changed");
  }
  return changes;
}

/** Every device but the check's own. */
export async function otherDevices(session: Session, own: string): Promise<ListedDevice[]> {
  const listed = (await session.read("devices.list", {})) as ListedDevice[];
  return listed.filter((device) => device.id !== own);
}

/** The devices that wait for a yes. */
export const waitingOn = (session: Session): JoinRequest[] =>
  (session.shell()?.joining as { requests?: JoinRequest[] } | undefined)?.requests ?? [];

/** The one device that waits, answered yes. */
export async function sayYes(session: Session, ms: number): Promise<JoinRequest> {
  const request = await session.until(
    "a device to wait for a yes",
    ms,
    () => waitingOn(session)[0],
  );
  await session.call("device.join.answer", { requestId: request.id, yes: true });
  return request;
}
