import { publicEncrypt, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  googleGroup,
  isConnectionRefusal,
  isGoogleScope,
  scopeUrl,
  type GoogleGroup,
  type GoogleScope,
} from "@clawtrate/engine/wire";
import type { OwnerCalls } from "./phone-wifi.ts";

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

/** Keep the browser and redirect on this Mac. No credential passes through the renderer. */
export async function signInGoogle(
  engine: OwnerCalls,
  request: SignIn,
  destination: Destination,
  stop: AbortSignal,
  browser: Browser = systemBrowser,
) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(300_000)]);
  const state = randomBytes(32).toString("base64url");
  const reply = Promise.withResolvers<string | null | false>();
  const cancelled = Promise.withResolvers<false>();
  let spent = false;
  let host = "";
  let attempt: string | undefined;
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
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("Return to Clawtrate.");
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
    const start = (await engine.call(kind, { ...payload, port: address.port })) as Start;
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
    await Promise.race([browser.open(url.href), cancelled.promise]);
    const code = await reply.promise;
    if (code === null) return { kind: "cancelled" } as const;
    if (!code) throw new Error();
    signal.throwIfAborted();
    if (
      destination.remote &&
      !(await Promise.race([destination.confirmHandover(), cancelled.promise]))
    )
      return { kind: "cancelled" } as const;
    signal.throwIfAborted();
    const sealed = publicEncrypt(
      { key: start.publicKey, oaepHash: "sha256" },
      Buffer.from(code),
    ).toString("base64");
    const result = (await engine.call("connection.finish", { id: attempt, sealed })) as {
      connectionId: string;
    };
    attempt = undefined;
    return { kind: "connected", connectionId: result.connectionId } as const;
  } catch (error) {
    if (
      !signal.aborted &&
      error &&
      typeof error === "object" &&
      "kind" in error &&
      isConnectionRefusal(error.kind)
    )
      return { kind: error.kind } as const;
    return signal.aborted ? ({ kind: "cancelled" } as const) : ({ kind: "failed" } as const);
  } finally {
    signal.removeEventListener("abort", cancel);
    server.close();
    server.closeAllConnections();
    cancel();
  }
}

export async function disconnectGoogle(
  engine: OwnerCalls,
  connectionId: string,
  confirm: () => Promise<boolean>,
) {
  if (!(await confirm())) return false;
  await engine.call("connection.disconnect", { connectionId, confirmed: true });
  return true;
}

/** Only the desktop host gets these operations. They are never window session commands. */
export function googleHost(engine: OwnerCalls, browser: Browser = systemBrowser) {
  return {
    signIn: (request: SignIn, destination: Destination, stop: AbortSignal) =>
      signInGoogle(engine, request, destination, stop, browser),
    disconnect: (id: string, confirm: () => Promise<boolean>) =>
      disconnectGoogle(engine, id, confirm),
  };
}
