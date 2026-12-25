import { publicEncrypt, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  googleGroup,
  isConnectionRefusal,
  isGoogleScope,
  scopeUrl,
  type GoogleGroup,
  type GoogleScope,
  type ConnectionRefusal,
} from "@clawtrate/engine/wire";
import type { OwnerCalls } from "./phone-wifi.ts";
import { RETURN_HEADERS, RETURN_PAGE } from "./return-page.ts";

type Destination = { remote: false } | { remote: true; confirmHandover(): Promise<boolean> };

type SignIn =
  | { kind: "connection.connect"; groups: readonly GoogleGroup[] }
  | { kind: "connection.reconnect"; connectionId: string; groups: readonly GoogleGroup[] }
  | ({
      kind: "connection.scope.add" | "connection.scope.remove";
      connectionId: string;
    } & ({ group: GoogleGroup } | { scope: GoogleScope }));

type Browser = {
  open(url: string): Promise<void>;
  testOrigin?: string;
};

const systemBrowser: Browser = {
  async open(url) {
    const { shell } = await import("electron");
    await shell.openExternal(url);
  },
};

type Start = {
  id: string;
  challenge: string;
  nonce: string;
  clientId: string;
  loginHint?: string;
  scopes: GoogleScope[];
  publicKey: string;
};

function returnCode(url: string, state: string) {
  if (!url.startsWith("/?")) return;
  const params = new URLSearchParams(url.slice(2));
  if (
    params.get("state") !== state ||
    [...params.keys()].some((key) => params.getAll(key).length !== 1) ||
    params.has("error") === params.has("code")
  )
    return;
  if (params.has("error")) return params.get("error") === "access_denied" ? null : false;
  return params.get("code") || undefined;
}

/**
 * How a sign-in ended. `cancelled`: the owner's Cancel, Google's own denial or a declined handover.
 * `timed-out`: this host's five minutes ran out first. `browser-unavailable`: the browser could
 * not be opened. `already-connected`: Connect verified an account the engine already keeps, by
 * its row. `unknown`: the answer to the finishing write was lost, or Cancel or the time limit came
 * before it, so read the account again before saying what happened. None of them carries an address,
 * a Google identity or a provider's words.
 */
export type GoogleSignInResult =
  | { kind: "connected" | "already-connected"; connectionId: string }
  | {
      kind:
        | "cancelled"
        | "timed-out"
        | "browser-unavailable"
        | "unknown"
        | "failed"
        | Exclude<ConnectionRefusal, "already-connected">;
    };

/** Keep the browser and redirect on this Mac. No credential passes through the renderer. */
export async function signInGoogle(
  engine: OwnerCalls,
  request: SignIn,
  destination: Destination,
  stop: AbortSignal,
  browser: Browser = systemBrowser,
): Promise<GoogleSignInResult> {
  const limit = AbortSignal.timeout(300_000);
  const signal = AbortSignal.any([stop, limit]);
  // The combined signal keeps the first reason even if both signals fire before we resume.
  const ended = () =>
    limit.aborted && signal.reason === limit.reason
      ? ({ kind: "timed-out" } as const)
      : ({ kind: "cancelled" } as const);
  const state = randomBytes(32).toString("base64url");
  const reply = Promise.withResolvers<string | null | false>();
  const cancelled = Promise.withResolvers<false>();
  let spent = false;
  let host = "";
  let attempt: string | undefined;
  let finishing = false;
  const server = createServer((req, res) => {
    const code =
      !spent && host && req.method === "GET" && req.headers.host === host
        ? returnCode(req.url ?? "", state)
        : undefined;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Connection", "close");
    if (code === undefined) return void res.writeHead(400).end();
    spent = true;
    res.writeHead(200, RETURN_HEADERS).end(RETURN_PAGE);
    reply.resolve(code);
  });
  const cancel = () => {
    cancelled.resolve(false);
    reply.resolve(null);
    if (attempt) {
      const id = attempt;
      attempt = undefined;
      void engine.call("connection.cancel", { id }).catch(() => {});
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error();
    host = "127.0.0.1:" + address.port;
    const { kind } = request;
    const payload = {
      ...("groups" in request
        ? { groups: request.groups }
        : "group" in request
          ? { group: request.group }
          : { scope: request.scope }),
      ...("connectionId" in request && { connectionId: request.connectionId }),
    };
    signal.throwIfAborted();
    const starting = engine.call(kind, { ...payload, port: address.port }) as Promise<Start>;
    const start = await Promise.race([starting, cancelled.promise]);
    if (!start) {
      // Cancel or the time limit came before the engine's answer: end that attempt once its id
      // comes. The engine cancels only by that id, so a later attempt stays as it is.
      void starting.then(
        ({ id }) => engine.call("connection.cancel", { id }).catch(() => {}),
        () => {},
      );
      return ended();
    }
    attempt = start.id;
    signal.throwIfAborted();
    if (
      !start.scopes.length ||
      !start.scopes.every(isGoogleScope) ||
      ("groups" in request && start.scopes.some((s) => !request.groups.includes(googleGroup(s))))
    )
      throw new Error();
    const origin = browser.testOrigin;
    if (origin !== undefined && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) throw new Error();
    const url = new URL(
      origin ? origin + "/authorize" : "https://accounts.google.com/o/oauth2/v2/auth",
    );
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: start.clientId,
      ...(start.loginHint && { login_hint: start.loginHint }),
      redirect_uri: "http://" + host + "/",
      access_type: "offline",
      prompt: "consent",
      nonce: start.nonce,
      scope: ["openid", "email", ...start.scopes.map(scopeUrl)].join(" "),
      code_challenge_method: "S256",
      code_challenge: start.challenge,
      state,
    }).toString();
    let unopened = false;
    await Promise.race([
      browser.open(url.href).catch(() => {
        unopened = true;
      }),
      cancelled.promise,
    ]);
    // The attempt ends below, in `finally`, so another press starts afresh.
    if (unopened && !spent && !signal.aborted) return { kind: "browser-unavailable" };
    const code = await reply.promise;
    if (code === null) return ended();
    if (!code) throw new Error();
    signal.throwIfAborted();
    if (
      destination.remote &&
      !(await Promise.race([destination.confirmHandover(), cancelled.promise]))
    )
      return ended();
    signal.throwIfAborted();
    const sealed = publicEncrypt(
      { key: start.publicKey, oaepHash: "sha256" },
      Buffer.from(code),
    ).toString("base64");
    finishing = true;
    const finished = engine.call("connection.finish", { id: attempt, sealed }) as Promise<{
      connectionId: string;
    }>;
    // An answer that came first is the outcome. Once Cancel or the time limit comes first, the
    // engine may have kept the account or not: say neither.
    const result = await Promise.race([finished, cancelled.promise]);
    if (!result) return { kind: "unknown" };
    attempt = undefined;
    return { kind: "connected", connectionId: result.connectionId };
  } catch (error) {
    const { name, kind, connectionId } = (error ?? {}) as {
      name?: unknown;
      kind?: unknown;
      connectionId?: unknown;
    };
    // The finishing write went and its answer didn't come: it may have been kept or not.
    if (finishing && name === "OutcomeUnknownError") return { kind: "unknown" };
    // A refusal of the finishing write is the engine's own answer, whatever came after it.
    if (!finishing && signal.aborted) return ended();
    if (kind === "already-connected" && typeof connectionId === "string")
      return { kind, connectionId };
    if (isConnectionRefusal(kind) && kind !== "already-connected") return { kind };
    return { kind: "failed" };
  } finally {
    signal.removeEventListener("abort", cancel);
    server.close();
    server.closeAllConnections();
    cancel();
  }
}

/** How many emails wait on the account; with exactly one, its bot's name and its subject. */
export type DisconnectQuestion = { waiting: number; email?: { bot: string; subject: string } };

/**
 * What the engine says became of the account. `disconnected`: Google confirmed and the sign-in is
 * gone. `google-unconfirmed`: no bot can use it, but Google hasn't confirmed and the sign-in is
 * kept to try again. `removed-here`: gone from this computer only, so Google access may remain.
 * `credential-kept`: the sign-in could not be deleted and is still on this computer.
 */
const OUTCOMES = {
  disconnect: ["disconnected", "google-unconfirmed", "removed-here", "credential-kept"],
  forget: ["removed-here", "credential-kept"],
} as const;
type Removal = keyof typeof OUTCOMES;
export type RemovalOutcome<A extends Removal> = {
  kind: "cancelled" | (typeof OUTCOMES)[A][number];
};

/**
 * The question opens with what the engine says now: the account as the owner reviewed it
 * (`reviewed`, the shell's sequence) and how many emails wait on it. Only the socket that asked
 * may confirm, once, and only the action it asked about: an engine from before this, or another
 * connection, refuses it.
 */
async function confirmRemoval<A extends Removal>(
  engine: OwnerCalls,
  action: A,
  connectionId: string,
  reviewed: number,
  confirm: (question: DisconnectQuestion) => Promise<boolean>,
): Promise<RemovalOutcome<A>> {
  const { confirmation, waiting, email } = (await engine.call("connection.disconnect.ask", {
    connectionId,
    reviewed,
    action,
  })) as {
    confirmation?: unknown;
    waiting?: unknown;
    email?: { bot?: unknown; subject?: unknown };
  };
  if (
    typeof confirmation !== "string" ||
    typeof waiting !== "number" ||
    !Number.isSafeInteger(waiting) ||
    waiting < 0
  )
    throw new Error();
  const one =
    waiting === 1 && typeof email?.bot === "string" && typeof email.subject === "string"
      ? { bot: email.bot, subject: email.subject }
      : undefined;
  if (!(await confirm({ waiting, ...(one && { email: one }) }))) return { kind: "cancelled" };
  const { outcome } = (await engine.call(
    action === "disconnect" ? "connection.disconnect" : "connection.forget",
    { connectionId, reviewed, confirmation, confirmed: true },
  )) as { outcome?: unknown };
  const known: readonly string[] = OUTCOMES[action];
  if (typeof outcome !== "string" || !known.includes(outcome)) throw new Error();
  return { kind: outcome as (typeof OUTCOMES)[A][number] };
}

/** Stops the account's access at once, then asks Google to revoke it; tried again the same way. */
export const disconnectGoogle = (
  engine: OwnerCalls,
  connectionId: string,
  reviewed: number,
  confirm: (question: DisconnectQuestion) => Promise<boolean>,
) => confirmRemoval(engine, "disconnect", connectionId, reviewed, confirm);

/** Stops the account's access here at once and deletes the sign-in here alone, never asking Google. */
export const forgetGoogle = (
  engine: OwnerCalls,
  connectionId: string,
  reviewed: number,
  confirm: (question: DisconnectQuestion) => Promise<boolean>,
) => confirmRemoval(engine, "forget", connectionId, reviewed, confirm);

/** Only the desktop host gets these operations. They are never window session commands. */
export function googleHost(engine: OwnerCalls, browser: Browser = systemBrowser) {
  return {
    signIn: (request: SignIn, destination: Destination, stop: AbortSignal) =>
      signInGoogle(engine, request, destination, stop, browser),
    disconnect: (
      id: string,
      reviewed: number,
      confirm: (question: DisconnectQuestion) => Promise<boolean>,
    ) => disconnectGoogle(engine, id, reviewed, confirm),
    forget: (
      id: string,
      reviewed: number,
      confirm: (question: DisconnectQuestion) => Promise<boolean>,
    ) => forgetGoogle(engine, id, reviewed, confirm),
  };
}
