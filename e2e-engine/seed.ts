// What a spec needs made before its page opens, made by the engine itself: a viewer of the web host,
// whose engine client is the owner, sends the command a screen sends.

import {
  applyStatePatch,
  type BridgeServerMessage,
  type ClawtrateState,
  type NewRoutine,
  type Routine,
  type RoutineSchedule,
} from "../packages/core/src/index.ts";

/** One command over the bridge of the host at `url` (its startup link), with the host's state. */
export function command<T>(url: string, make: (state: ClawtrateState) => object): Promise<T> {
  const { host, search } = new URL(url);
  const socket = new WebSocket(`ws://${host}/bridge${search}`);
  let latest: ClawtrateState | null = null;
  let sent = false;
  return new Promise<T>((resolve, reject) => {
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as BridgeServerMessage;
      // Sent once the host's client is on its engine, which a host just started may not be yet.
      if (message.type !== "result") {
        if (message.type === "patch") {
          if (latest === null) return;
          latest = applyStatePatch(latest, message.patch);
        } else {
          latest = message.state;
        }
        if (sent || latest.connection.status !== "connected") return;
        sent = true;
        socket.send(JSON.stringify({ type: "command", id: "seed", command: make(latest) }));
      } else if (message.id === "seed") {
        if (message.ok) resolve(message.value as T);
        else reject(new Error(message.error));
      }
    };
    socket.onerror = () => reject(new Error("the host's bridge refused the socket"));
  }).finally(() => socket.close());
}

/**
 * A bot named `name`, made by a client that sends no choice of its own: it asks before changes, or
 * with `full` works without asking.
 */
export async function seedBot(url: string, name: string, permissions?: "full"): Promise<string> {
  const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "gpt-5",
    effort: null,
    job: "Looks after the garden.",
    ...(permissions && { permissions }),
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  return botId;
}

/** A task of the bot `botId` named `label`, made as New task makes one; its id. */
export async function seedTask(url: string, botId: string, label: string): Promise<string> {
  const { key } = await command<{ key: string }>(url, () => ({ type: "newTask", botId, label }));
  return key;
}

/** The host's connection, as a screen reads it, read with the archived tasks of `botId`. */
export async function seedConnection(
  url: string,
  botId: string,
): Promise<ClawtrateState["connection"]> {
  let connection: ClawtrateState["connection"] | null = null;
  await command(url, (state) => {
    connection = state.connection;
    return { type: "listArchived", botId };
  });
  return connection!;
}

/** The task `key` archived, as its menu's Archive does. */
export async function seedArchive(url: string, key: string): Promise<void> {
  await command(url, ({ connection }) => ({
    type: "archiveTask",
    key,
    stop: false,
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
}

/** The task `key` deleted, as its menu's Delete does. */
export async function seedDelete(url: string, key: string): Promise<void> {
  await command(url, ({ connection }) => ({
    type: "deleteTask",
    key,
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
}

/** A file of the bot's memory as the engine holds it: its text and hash, null when it has none. */
export async function seedReadMemory(
  url: string,
  botId: string,
  path: string,
): Promise<{ content: string; hash: string | null }> {
  return command(url, () => ({ type: "readMemory", botId, path }));
}

/** A file of the bot's memory written, as another editor writes it, held to the hash it read. */
export async function seedWriteMemory(
  url: string,
  botId: string,
  path: string,
  content: string,
): Promise<void> {
  const { hash } = await seedReadMemory(url, botId, path);
  await command(url, ({ connection }) => ({
    type: "writeMemory",
    botId,
    path,
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
    expectedHash: hash,
    content,
  }));
}

/** One bridge command of any kind from another viewer of the host, as a screen sends it; its answer. */
export function seedCommand<T>(
  url: string,
  make: (stamp: { gatewayId: string | null; target: number }, state: ClawtrateState) => object,
): Promise<T> {
  return command<T>(url, (state) =>
    make({ gatewayId: state.connection.gatewayId, target: state.connection.target }, state),
  );
}

/** A schedule as the routine editor writes one: only the fields its kind uses. */
export const schedule = (fields: Partial<RoutineSchedule> & Pick<RoutineSchedule, "kind">) =>
  ({ expr: null, tz: null, everyMs: null, at: null, name: null, ...fields }) as RoutineSchedule;

/** A routine of the bot `botId`, made as the editor's Save makes one; as the engine keeps it. */
export async function seedRoutine(
  url: string,
  input: Partial<NewRoutine> & Pick<NewRoutine, "botId" | "name" | "schedule">,
): Promise<Routine> {
  const made = await seedCommand<{ status: string; routine?: Routine }>(url, (stamp) => ({
    type: "createRoutine",
    key: `seed-${input.name}`,
    stamp,
    input: { text: "Say hello", target: "isolated", delivery: "none", ...input },
  }));
  if (made.routine === undefined) throw new Error(`the engine did not make ${input.name}`);
  return made.routine;
}

/** A 1×1 PNG, as a picture's data URL. */
export const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/**
 * A bot named `name` with every setting a copy or a file carries: a picture, a label, an effort,
 * its job (its SOUL.md) and its own AGENTS.md, each written as its screens write them.
 */
export async function seedFullBot(
  url: string,
  name: string,
  { label, job, agents }: { label: string; job: string; agents: string },
): Promise<string> {
  const stamp = ({ connection }: ClawtrateState) => ({
    gatewayId: connection.gatewayId,
    target: connection.target,
  });
  const { botId } = await command<{ botId: string }>(url, (state) => ({
    type: "createBot",
    name,
    avatar: PNG,
    account: null,
    provider: "codex",
    model: "gpt-5",
    effort: "high",
    job,
    stamp: stamp(state),
  }));
  await command(url, (state) => ({
    type: "setBotLabel",
    botId,
    label,
    seen: null,
    stamp: stamp(state),
  }));
  const [read] = await command<{ hash: string | null }[]>(url, (state) => ({
    type: "readBotInstructions",
    botId,
    stamp: stamp(state),
  }));
  await command(url, (state) => ({
    type: "writeBotInstruction",
    botId,
    name: "AGENTS.md",
    content: agents,
    expectedHash: read!.hash,
    stamp: stamp(state),
  }));
  return botId;
}
