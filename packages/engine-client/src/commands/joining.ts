// A yes or a no to a device waiting to join the engine (`joining.ts` in core). It needs `manage`;
// the engine's own words come through for a refusal, and anything else reads as failed.
import type { JoinAnswer } from "@clawtrate/core";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

export const JOIN_COMMANDS = {
  async answerJoin({ requestId, yes }, { client }): Promise<JoinAnswer> {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client.call("device.join.answer", { requestId, yes }).then(
      () => ({ kind: "answered" }),
      (error: unknown) =>
        error instanceof EngineRefusal
          ? { kind: "refused", reason: error.reason }
          : { kind: "failed" },
    );
  },
} satisfies Handlers;
