// The computers that run the engine's bots: a work code for another to join
// (`machine.code.create`), and one removed (`machine.remove`). Each needs `manage`; what the engine
// answers is checked field by field, and anything else reads as failed. The computers themselves
// come with the shell (`fold/shell.ts`).
import type { WorkCode } from "@clawtrate/core";
import { PIN_PATTERN } from "../link.ts";
import { keyMissing } from "../requests.ts";
import type { Handlers } from "../session.ts";

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function codeOf(value: unknown): WorkCode {
  const { code, expiresAt, host, pin, key, engineId } = (value ?? {}) as Record<string, unknown>;
  if (!isText(code) || typeof expiresAt !== "number" || !isText(engineId))
    return { kind: "failed" };
  if (!(host === null || isText(host)) || !(pin === undefined || isText(pin)))
    return { kind: "failed" };
  if (key !== undefined && !(isText(key) && PIN_PATTERN.test(key))) return { kind: "failed" };
  const shown = { ...(pin === undefined ? {} : { pin }), ...(key === undefined ? {} : { key }) };
  return { kind: "made", code, expiresAt, host, ...shown, engineId };
}

export const WORK_MACHINE_COMMANDS = {
  async workCode(_command, { client }) {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client
      .call("machine.code.create", {})
      .then(codeOf, (error) => keyMissing(error) ?? { kind: "failed" });
  },
  async workMachineRemove({ machineId }, { client }) {
    if (!client.state.connection.canManage) return { kind: "failed" };
    return client.call("machine.remove", { machineId }).then(
      () => ({ kind: "removed" }),
      () => ({ kind: "failed" }),
    );
  },
} satisfies Handlers;
