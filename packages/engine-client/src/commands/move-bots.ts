// Moving this computer's bots to the engine it joined (`move-bots.ts` in core). Each needs
// `manage`; the engine's own words come through for a refusal, and anything else reads as failed.
import type { MoveAllow, MoveMachine, MoveStart } from "@clawtrate/core";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

const refusedOr = (error: unknown): { kind: "refused"; reason: string } | { kind: "failed" } =>
  error instanceof EngineRefusal ? { kind: "refused", reason: error.reason } : { kind: "failed" };

function machineOf(value: unknown): MoveMachine | null {
  const { id, name, connected } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || typeof name !== "string") return null;
  return typeof connected === "boolean" ? { id, name, connected } : null;
}

export const MOVE_COMMANDS = {
  async moveBots({ botIds }, { client }): Promise<MoveStart> {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client.call("bots.move", { botIds }).then((value) => {
      const { moveId } = (value ?? {}) as { moveId?: unknown };
      return typeof moveId === "string" ? { kind: "started", moveId } : { kind: "failed" };
    }, refusedOr);
  },
  async moveMachines(_command, { client }) {
    if (!client.state.connection.canManage) return { kind: "failed" };
    const value = await client.read("machines.list", {}).catch(() => null);
    const machines = Array.isArray(value) ? value.map(machineOf) : [null];
    return machines.every((each) => each !== null)
      ? { kind: "listed", machines: machines as MoveMachine[] }
      : { kind: "failed" };
  },
  async moveAllow({ machineId, bots }, { client }): Promise<MoveAllow> {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client
      .call("machine.move.allow", { machineId, bots })
      .then(() => ({ kind: "allowed" }), refusedOr);
  },
} satisfies Handlers;
