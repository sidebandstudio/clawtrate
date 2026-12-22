// The computers that run the engine's bots: listed (`machines.list`), a work code for another to
// join (`machine.code.create`), and one removed (`machine.remove`). Each needs `manage`; what the
// engine answers is checked field by field, and anything else reads as failed.
import type { WorkCode, WorkMachine } from "@clawtrate/core";
import type { Handlers } from "../session.ts";

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function machineOf(value: unknown): WorkMachine | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, name, lastSeenAt, connected, bots } = value as Record<string, unknown>;
  if (!isText(id) || typeof name !== "string" || typeof lastSeenAt !== "number") return null;
  if (typeof connected !== "boolean" || !Array.isArray(bots)) return null;
  const listed: WorkMachine["bots"] = [];
  for (const bot of bots as unknown[]) {
    const { id: botId, subscription } = (bot ?? {}) as Record<string, unknown>;
    if (!isText(botId) || !(subscription === null || isText(subscription))) return null;
    listed.push({ id: botId, subscription });
  }
  return { id, name, lastSeenAt, connected, bots: listed };
}

function codeOf(value: unknown): WorkCode {
  const { code, expiresAt, host, pin, engineId } = (value ?? {}) as Record<string, unknown>;
  if (!isText(code) || typeof expiresAt !== "number" || !isText(engineId))
    return { kind: "failed" };
  if (!(host === null || isText(host)) || !(pin === undefined || isText(pin)))
    return { kind: "failed" };
  return { kind: "made", code, expiresAt, host, ...(pin === undefined ? {} : { pin }), engineId };
}

export const WORK_MACHINE_COMMANDS = {
  async workMachines(_command, { client }) {
    if (!client.state.connection.canAdmin) return { kind: "failed" };
    const value = await client.read("machines.list", {}).catch(() => null);
    if (!Array.isArray(value)) return { kind: "failed" };
    const machines = value.map(machineOf);
    return machines.every((each) => each !== null)
      ? { kind: "listed", machines: machines as WorkMachine[] }
      : { kind: "failed" };
  },
  async workCode(_command, { client }) {
    if (!client.state.connection.canAdmin) return { kind: "failed" };
    return codeOf(await client.call("machine.code.create", {}).catch(() => null));
  },
  async workMachineRemove({ machineId }, { client }) {
    if (!client.state.connection.canAdmin) return { kind: "failed" };
    return client.call("machine.remove", { machineId }).then(
      () => ({ kind: "removed" }),
      () => ({ kind: "failed" }),
    );
  },
} satisfies Handlers;
