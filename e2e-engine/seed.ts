// What a spec needs made before its page opens, made by the engine itself: a viewer of the web host,
// whose engine client is the owner, sends the command a screen sends.

import type { BridgeServerMessage, ClawtrateState } from "../packages/core/src/index.ts";

/** One command over the bridge of the host at `url` (its startup link), with the host's state. */
function command<T>(url: string, make: (state: ClawtrateState) => object): Promise<T> {
  const { host, search } = new URL(url);
  const socket = new WebSocket(`ws://${host}/bridge${search}`);
  let sent = false;
  return new Promise<T>((resolve, reject) => {
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as BridgeServerMessage;
      // Sent once the host's client is on its engine, which a host just started may not be yet.
      if (message.type !== "result") {
        if (sent || message.state.connection.status !== "connected") return;
        sent = true;
        socket.send(JSON.stringify({ type: "command", id: "seed", command: make(message.state) }));
      } else if (message.id === "seed") {
        if (message.ok) resolve(message.value as T);
        else reject(new Error(message.error));
      }
    };
    socket.onerror = () => reject(new Error("the host's bridge refused the socket"));
  }).finally(() => socket.close());
}

/** A bot named `name`, made as New bot makes one. */
export async function seedBot(url: string, name: string): Promise<string> {
  const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "gpt-5",
    effort: null,
    job: "Looks after the garden.",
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
