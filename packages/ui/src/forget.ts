import { GATEWAY_CHANGED_MESSAGE } from "@clawtrate/core";
/** What a forget that was refused says. */
export function forgetFailure(failure: unknown): string {
  // The host's own wording can wrap the core's message, so it is looked for, not compared.
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.includes(GATEWAY_CHANGED_MESSAGE)
    ? GATEWAY_CHANGED_MESSAGE
    : "Could not forget this gateway.";
}
