// Whether Codex is signed in, its limits and its models; and the one sign-in it starts, the device
// way for a person at another computer, whose short code and page are handed over and nothing
// comes back.

import type { AgentModel, DeviceSignIn, DeviceSignInStart } from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { LIMITS_READ_MS, MODELS_READ_MS } from "../models.ts";
import type { AgentTransport } from "../transport.ts";
import type { Account } from "./protocol/v2/Account.ts";
import type { GetAccountRateLimitsResponse } from "./protocol/v2/GetAccountRateLimitsResponse.ts";
import type { GetAccountResponse } from "./protocol/v2/GetAccountResponse.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import { readCodexModels } from "./models.ts";
import { handshake, Rpc, RpcError, SYSTEM_CLOCK } from "./rpc.ts";
import type { CodexProcess } from "./transport.ts";

export interface CodexAccount {
  /** As Codex names it in its answer to `initialize`; absent where that has none. */
  readonly version: string | undefined;
  readonly signedIn: boolean;
  readonly account: Account | null;
  /** Null when Codex has none to give, as with an API key or no sign-in, or wasn't asked. */
  readonly limits: RateLimitSnapshot | null;
  /** Null when Codex gave no list: not signed in, an older Codex, an error, or none in time. */
  readonly models: AgentModel[] | null;
  /** What Codex called itself, its version in it, as it said it. */
  readonly userAgent: unknown;
}

/** The version in the name Codex gives itself. Shown and kept, so nothing but a version is one. */
const versionIn = (userAgent: unknown): string | undefined =>
  typeof userAgent === "string"
    ? /^[^/]*\/(\d+\.\d+\.\d+(?:-[\w.]+)?)(?:\s|$)/u.exec(userAgent)?.[1]
    : undefined;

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
  readLimits: () => boolean = () => true,
): Promise<CodexAccount> {
  const rpc = new Rpc(transport, { notification() {}, request() {}, exit() {} }, clock);
  try {
    const { userAgent } = (await handshake(rpc, version)) ?? {};
    const { account, requiresOpenaiAuth } = documented(
      await rpc.request<GetAccountResponse>("account/read", {}),
    );
    const signedIn = account !== null || !requiresOpenaiAuth;
    // A slow answer, or one of another shape, is none: it never holds the look up or fails it.
    const limits =
      signedIn && readLimits()
        ? await Promise.race([
            rpc
              .request<Partial<GetAccountRateLimitsResponse> | null>(
                "account/rateLimits/read",
                undefined,
              )
              .then((answer) => answer?.rateLimits ?? null)
              .catch(() => null),
            clock.sleep(LIMITS_READ_MS).then(() => null),
          ])
        : null;
    // The models are waited for only `MODELS_READ_MS`; the look's end stops the program.
    const models = signedIn
      ? await Promise.race([
          readCodexModels(rpc).catch(() => null),
          clock.sleep(MODELS_READ_MS).then(() => null),
        ])
      : null;
    return { version: versionIn(userAgent), signedIn, account, limits, models, userAgent };
  } finally {
    rpc.detach();
  }
}

/** The longest short code taken, trimmed. */
export const DEVICE_CODE_MAX_CHARS = 256;

/**
 * Codex's words when the device way is not on for the account. As T3 Code reads them
 * (`apps/server/src/provider/CodexCliAuth.ts`, commit c1c461d0; MIT, Copyright (c) 2026 T3
 * Tools Inc.).
 */
const DEVICE_OFF =
  /device code login is not enabled|device code request failed with status 40[34]/iu;
/** Codex's words when a login ended because its code ran out. */
const EXPIRED = /expired/iu;

/** The three typed fields of `account/login/start`'s device answer; anything else is none. */
function deviceAnswer(answer: unknown): { loginId: string; code: string; url: string } | undefined {
  const { type, loginId, userCode, verificationUrl } = (answer ?? {}) as Record<string, unknown>;
  if (type !== "chatgptDeviceCode" || typeof loginId !== "string") return undefined;
  if (typeof userCode !== "string" || typeof verificationUrl !== "string") return undefined;
  const code = userCode.trim();
  if (code === "" || code.length > DEVICE_CODE_MAX_CHARS) return undefined;
  if (!verificationUrl.startsWith("https://")) return undefined;
  return { loginId, code, url: verificationUrl };
}

/**
 * Over a fresh `codex app-server`: the handshake, then `account/login/start` the device way. It
 * owns the program from here: on any answer but a start it ends it, and at once when `signal`
 * says to stop before the start is answered. Nothing Codex says is kept or passed on but the three
 * fields and how the login ended.
 */
export async function startCodexDeviceSignIn(
  process: CodexProcess,
  version = "0.0.0",
  clock: Clock = SYSTEM_CLOCK,
  signal?: AbortSignal,
): Promise<DeviceSignInStart> {
  /** Set once the start's answer names the login: completions are matched against it. */
  const login: { id?: string } = {};
  let pending = true;
  let finish!: (end: "completed" | "expired" | "failed") => void;
  const ended = new Promise<"completed" | "expired" | "failed">((resolve) => (finish = resolve));
  /** Completions that came before the start's answer named its login. */
  const early: unknown[] = [];
  const completed = (params: unknown): void => {
    const { loginId: id, success, error } = (params ?? {}) as Record<string, unknown>;
    if (id !== login.id || typeof success !== "boolean") return;
    pending = false;
    finish(
      success
        ? "completed"
        : typeof error === "string" && EXPIRED.test(error)
          ? "expired"
          : "failed",
    );
  };
  const rpc = new Rpc(
    process.transport,
    {
      notification(method, params) {
        if (method !== "account/login/completed") return;
        if (login.id === undefined) early.push(params);
        else completed(params);
      },
      request() {},
      exit() {
        pending = false;
        finish("failed");
      },
    },
    clock,
  );
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    rpc.detach();
    process.stop();
  };
  let answer: unknown;
  signal?.addEventListener("abort", end, { once: true });
  try {
    if (signal?.aborted) end();
    await handshake(rpc, version);
    answer = await rpc.request("account/login/start", { type: "chatgptDeviceCode" });
  } catch (error) {
    end();
    const off = error instanceof RpcError && DEVICE_OFF.test(error.message);
    return { failed: off ? "device-off" : "could-not-start" };
  } finally {
    signal?.removeEventListener("abort", end);
  }
  const given = deviceAnswer(answer);
  if (given === undefined) {
    end();
    return { failed: "could-not-start" };
  }
  login.id = given.loginId;
  const { loginId } = given;
  for (const params of early.splice(0)) completed(params);
  let stopping: Promise<void> | undefined;
  const signIn: DeviceSignIn = {
    url: given.url,
    code: given.code,
    ended,
    // Its own listener: `end` stops the one that reads what Codex says.
    exited: new Promise((resolve) => void process.transport.onExit(() => resolve())),
    stop: () =>
      (stopping ??= (async () => {
        if (pending) {
          pending = false;
          await rpc.request("account/login/cancel", { loginId }).catch(() => undefined);
        }
        end();
        finish("failed");
      })()),
  };
  return { started: signIn };
}
