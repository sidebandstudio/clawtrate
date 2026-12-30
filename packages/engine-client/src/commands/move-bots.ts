// Moving this computer's bots to the engine it joined (`move-bots.ts` in core). Each needs
// `manage`; the engine's own words come through for a refusal, and anything else reads as failed.
import type { MoveAllow, MoveStart } from "@clawtrate/core";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

const refusedOr = (error: unknown): { kind: "refused"; reason: string } | { kind: "failed" } =>
  error instanceof EngineRefusal ? { kind: "refused", reason: error.reason } : { kind: "failed" };

export const MOVE_COMMANDS = {
  async moveBots({ botIds }, { client }): Promise<MoveStart> {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client.call("bots.move", { botIds }).then((value) => {
      const { moveId } = (value ?? {}) as { moveId?: unknown };
      return typeof moveId === "string" ? { kind: "started", moveId } : { kind: "failed" };
    }, refusedOr);
  },
  async moveAllow({ machineId, bots, linkId }, { client }): Promise<MoveAllow> {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client
      .call("machine.move.allow", { machineId, bots, ...(linkId !== undefined && { linkId }) })
      .then(() => ({ kind: "allowed" }), refusedOr);
  },
} satisfies Handlers;
