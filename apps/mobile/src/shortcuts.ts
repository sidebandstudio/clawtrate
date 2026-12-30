import { DEVICE_SESSION_ENDED } from "@clawtrate/engine-client";
import { draftKey } from "./drafts.ts";
import { machineLabel } from "./machine.ts";
import { shortcutId, tappedRoute } from "./navigation.ts";
import type { Runtime } from "./runtime.ts";

type Request = { engineId: string; botId: string; text?: string };
type Choice = { engineId: string; botId: string; name: string; computer?: string };
export type Shortcuts = {
  read(): string;
  write(names: string): void;
  take(): Promise<Request[]>;
  addListener(event: "onShortcut", listener: () => void): { remove(): void };
};

const pending = (botId: string) => `shortcut:${botId}`;

export function shortcutChoices(machines: readonly Runtime[], saved: Choice[]) {
  const choices = machines.flatMap((machine) => {
    const { connection, discovery, bots } = machine.client.store.get();
    const engineId = machine.engineSession?.engineId ?? connection.gatewayId;
    if (!engineId || connection.error?.code === DEVICE_SESSION_ENDED) return [];
    const read = discovery.botsRead;
    const current =
      connection.status === "connected" &&
      connection.gatewayId === engineId &&
      read?.gatewayId === engineId &&
      read.target === connection.target &&
      read.connectedAt === connection.connectedAt;
    const listed = current
      ? bots.map((bot) => ({ botId: shortcutId(bot), name: bot.name }))
      : saved.filter((each) => each.engineId === engineId);
    return listed.map(({ botId, name }) => ({ machine, engineId, botId, name }));
  });
  const counts = new Map<string, number>();
  for (const { name } of choices)
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  return choices.map(({ machine, ...bot }) =>
    counts.get(bot.name.toLowerCase())! > 1 ? { ...bot, computer: machineLabel(machine) } : bot,
  );
}

export function followShortcuts(native: Shortcuts, machines: readonly Runtime[]) {
  let previous = "";
  const refresh = () => {
    try {
      previous ||= native.read();
      const next = JSON.stringify(shortcutChoices(machines, JSON.parse(previous)));
      if (next !== previous) native.write(next);
      previous = next;
    } catch {
      // Protected data can be unavailable until unlock. Retry on the next update.
      previous = "";
    }
  };
  refresh();
  const stops = machines.map(({ client, drafts }) => {
    let last = client.store.get();
    const restore = () => {
      const state = client.store.get();
      const engineId = state.connection.gatewayId;
      if (!engineId) return;
      for (const bot of state.bots) {
        const botId = shortcutId(bot);
        const key = draftKey(state.connection, pending(botId));
        if (!drafts.get(key)) continue;
        const route = tappedRoute({ engineId, botId, write: true }, state);
        if (route?.name === "task")
          drafts.append(draftKey(state.connection, route.key), drafts.get(key), key);
      }
    };
    void drafts.ready.then(restore);
    return client.store.subscribe(() => {
      const state = client.store.get();
      if (
        state.bots === last.bots &&
        state.connection === last.connection &&
        state.discovery === last.discovery
      )
        return;
      last = state;
      refresh();
      restore();
    });
  });
  return () => stops.forEach((stop) => stop());
}

export async function receiveShortcut(machine: Runtime, shortcut: Request) {
  const { engineId, botId, text } = shortcut;
  const { drafts, client } = machine;
  if (!text?.trim()) return;
  await drafts.reload();
  const state = client.store.get();
  const route = tappedRoute({ engineId, botId, write: true }, state);
  if (route && route.name !== "task") return;
  // An offline computer hasn't told us the key of the main chat yet.
  drafts.append(
    draftKey(
      { gatewayId: engineId, target: state.connection.target },
      route?.key ?? pending(botId),
    ),
    text,
  );
}
