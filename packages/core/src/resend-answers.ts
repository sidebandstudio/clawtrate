// What the gateway answers a `chat.send` under a message id it already holds (#1299), told by the
// error's code, flag and `details.reason`, never by its sentence.
//
// OpenClaw 2026.11.12 reads the earlier input's state before it gives back the first send's answer:
// - stopped or cancelled before it ran: `INVALID_REQUEST` with `details.reason:
//   "chat-input-cancelled"` (and `endCause: "user-stop"` for a Stop), given only for an input
//   that was cancelled and never consumed. The id can't go again.
// - still queued, its delivery not confirmable: `UNAVAILABLE`, `retryable: true`. In the same case
//   2026.11.11 answered `ok`.
// 2026.10.6, 2026.11.10 and 2026.11.11 give neither. 2026.11.10 and 2026.11.11 do answer a resend
// whose first send is still being admitted `UNAVAILABLE`, `retryable: true` too ("retry the same
// request"), and the gateway may run it, so it is the same case.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { asRecord } from "./mapping.ts";

/** The gateway says the earlier input under this id was stopped before it ran. */
export function stoppedBeforeItRan(error: unknown): boolean {
  return (
    error instanceof GatewayProtocolRequestError &&
    error.gatewayCode === "INVALID_REQUEST" &&
    asRecord(error.details)?.reason === "chat-input-cancelled"
  );
}

/**
 * The gateway asks for the same send again: it can't say now what became of it. A restart's
 * refusal (`gateway-restarting`) is one too; it says no more than the others of whether the gateway
 * holds the message, so the message keeps what was known of it.
 */
export function askedToSendAgain(error: unknown): boolean {
  return (
    error instanceof GatewayProtocolRequestError &&
    error.gatewayCode === "UNAVAILABLE" &&
    error.retryable === true
  );
}
