// Whether Codex is signed in, and its limits. Reads only: it never starts a sign-in.

import type { AgentTransport } from "../transport.ts";
import type { Account } from "./protocol/v2/Account.ts";
import type { GetAccountRateLimitsResponse } from "./protocol/v2/GetAccountRateLimitsResponse.ts";
import type { GetAccountResponse } from "./protocol/v2/GetAccountResponse.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import { handshake, Rpc } from "./rpc.ts";

export interface CodexAccount {
  readonly signedIn: boolean;
  readonly account: Account | null;
  /** Null when Codex has none to give, as with an API key or no sign-in. */
  readonly limits: RateLimitSnapshot | null;
}

/** Over a fresh `codex app-server`'s transport; the caller ends the program afterwards. */
export async function readCodexAccount(
  transport: AgentTransport,
  version = "0.0.0",
): Promise<CodexAccount> {
  const rpc = new Rpc(transport, { notification() {}, request() {}, exit() {} });
  try {
    await handshake(rpc, version);
    const { account, requiresOpenaiAuth } = await rpc.request<GetAccountResponse>(
      "account/read",
      {},
    );
    const signedIn = account !== null || !requiresOpenaiAuth;
    const limits = signedIn
      ? await rpc.request<GetAccountRateLimitsResponse>("account/rateLimits/read", undefined).then(
          ({ rateLimits }) => rateLimits,
          () => null,
        )
      : null;
    return { signedIn, account, limits };
  } finally {
    rpc.detach();
  }
}
