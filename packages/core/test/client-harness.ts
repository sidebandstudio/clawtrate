// Shared set-up for gateway tests: a gateway that grants what a paired device
// asks for, and the frames and records it sends.

import type { GatewayStamp } from "../src/types.ts";
import { FakeGateway, helloOk } from "./fake-gateway.ts";

export const URL_A = "ws://127.0.0.1:19001";
export const URL_B = "ws://127.0.0.1:19002";
export const KEY = "agent:otto:disk-space";
/**
 * A screen's stamp (`GatewayStamp`): a gateway's identity and the host's target, given as a
 * number or read from the client the screen belongs to. The host starts its target from the
 * clock; each Connect, Disconnect or new pairing raises it.
 */
export const stampOn = (
  gatewayId: string | null,
  from: number | { state: { connection: { target: number } } } = 0,
): GatewayStamp => ({
  gatewayId,
  target: typeof from === "number" ? from : from.state.connection.target,
});

type ConnectParams = { scopes: string[]; auth?: { deviceToken?: string } };

export function grantingGateway(): FakeGateway {
  const gateway = new FakeGateway();
  gateway.connectReply = (params) => {
    const { scopes, auth } = params as ConnectParams;
    return { ok: true, payload: helloOk(scopes, auth?.deviceToken ?? "device-token") };
  };
  let run = 0;
  gateway.handlers["chat.send"] = () => ({ runId: `run-${(run += 1)}`, status: "started" });
  gateway.handlers["chat.abort"] = () => ({ ok: true, aborted: true, runIds: [] });
  gateway.handlers["question.list"] = () => ({ questions: [] });
  for (const method of ["exec.approval.list", "plugin.approval.list", "openclaw.approval.list"]) {
    gateway.handlers[method] = () => [];
  }
  return gateway;
}

/** A granting gateway that says who it is, as every real one does: a file send waits for that. */
export function identifiedGateway(deviceId = "gateway"): FakeGateway {
  const gateway = grantingGateway();
  gateway.handlers["gateway.identity.get"] = () => ({ deviceId });
  return gateway;
}

export const agentEvent = (
  runId: string,
  seq: number,
  stream: string,
  data: Record<string, unknown>,
  sessionKey = KEY,
) => ({ runId, seq, stream, ts: 1_000 + seq, sessionKey, data });

export const questionRecord = (id: string, runId: string, sessionKey = KEY) => ({
  id,
  questions: [
    {
      questionId: "color",
      header: "Color",
      question: "Which?",
      options: [{ label: "Blue" }, { label: "Red" }],
      isOther: true,
    },
  ],
  agentId: "otto",
  sessionKey,
  runId,
  createdAtMs: 1,
  expiresAtMs: 9_000_000_000_000,
  status: "pending",
});

export const sentTexts = (gateway: FakeGateway) =>
  gateway.calls("chat.send").map((params) => (params as { message: string }).message);
