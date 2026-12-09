// Whether Codex is signed in, its limits and its models. Reads only: it never starts a sign-in.

import type { AgentModel } from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { MODELS_READ_MS } from "../models.ts";
import type { AgentTransport } from "../transport.ts";
import type { Account } from "./protocol/v2/Account.ts";
import type { GetAccountRateLimitsResponse } from "./protocol/v2/GetAccountRateLimitsResponse.ts";
import type { GetAccountResponse } from "./protocol/v2/GetAccountResponse.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import { readCodexModels } from "./models.ts";
import { handshake, Rpc, SYSTEM_CLOCK } from "./rpc.ts";

export interface CodexAccount {
  readonly signedIn: boolean;
  readonly account: Account | null;
  /** Null when Codex has none to give, as with an API key or no sign-in. */
  readonly limits: RateLimitSnapshot | null;
  /** Null when Codex gave no list: not signed in, an older Codex, an error, or none in time. */
  readonly models: AgentModel[] | null;
}

/** The answer to `account/read` as Codex documents it; anything else is not an answer. */
function documented(answer: unknown): GetAccountResponse {
  const { account, requiresOpenaiAuth } = (answer ?? {}) as Record<string, unknown>;
  const isAccount =
    account === null ||
    (typeof account === "object" && typeof Reflect.get(account, "type") === "string");
  if (!isAccount || typeof requiresOpenaiAuth !== "boolean") {
    throw new Error("Codex answered account/read with what it does not document");
  }
  return answer as GetAccountResponse;
}

/**
 * Over a fresh `codex app-server`'s transport; the caller ends the program afterwards. Rejects
 * when Codex ends, does not answer, or answers the account's read with what it does not document.
 */
export async function readCodexAccount(
  transport: AgentTransport,
  version = "0.0.0",
  clock: Clock = SYSTEM_CLOCK,
): Promise<CodexAccount> {
  const rpc = new Rpc(transport, { notification() {}, request() {}, exit() {} }, clock);
  try {
    await handshake(rpc, version);
    const { account, requiresOpenaiAuth } = documented(
      await rpc.request<GetAccountResponse>("account/read", {}),
    );
    const signedIn = account !== null || !requiresOpenaiAuth;
    const limits = signedIn
      ? await rpc.request<GetAccountRateLimitsResponse>("account/rateLimits/read", undefined).then(
          ({ rateLimits }) => rateLimits,
          () => null,
        )
      : null;
    // The models are waited for only `MODELS_READ_MS`; the look's end stops the program.
    const models = signedIn
      ? await Promise.race([
          readCodexModels(rpc).catch(() => null),
          clock.sleep(MODELS_READ_MS).then(() => null),
        ])
      : null;
    return { signedIn, account, limits, models };
  } finally {
    rpc.detach();
  }
}
