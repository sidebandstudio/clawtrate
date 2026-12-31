import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { memoryKeychain } from "../src/connections/keychain.ts";
import type { GoogleToken } from "../src/connections/google.ts";
import { scopeUrl, type GoogleScope } from "../src/wire/frames.ts";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...pair.publicKey.export({ format: "jwk" }), alg: "RS256", use: "sig", kid: "test" };
const encoded = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");

/** The largest message Gmail's upload address takes: `mediaUpload.maxSize` of its send. */
export const MAX_UPLOAD_BYTES = 36_700_160;

/** The subject a recipient reads in `raw`, Gmail's form of a message: unfolded and decoded. */
export function subjectRead(raw: string): string {
  const message = Buffer.from(raw, "base64url").toString("utf8");
  const [header = ""] = /^Subject: .*(?:\r\n .*)*/m.exec(message) ?? [];
  return header
    .slice("Subject: ".length)
    .replace(/\r\n /g, " ")
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_, word: string) =>
      Buffer.from(word, "base64").toString("utf8"),
    );
}

/** Both the browser and the token client stay on this test's loopback server. */
export async function googleServer() {
  const clientId = randomUUID();
  /** Made up, as every value here is. */
  const clientSecret = "made-up-client-secret-" + randomUUID();
  const keychain = memoryKeychain<GoogleToken>();
  const fake = {
    address: "test@example.com",
    subject: randomUUID(),
    claims: {} as Record<string, unknown>,
    badSignature: false,
    noIdToken: false,
    paths: [] as string[],
    granted: undefined as GoogleScope[] | undefined,
    consent: true,
    expires: 3600,
    /** For these two, 0 drops the connection, as a network failure does. */
    refreshStatus: 200,
    revokeStatus: 200,
    authorizations: [] as URLSearchParams[],
    exchanges: 0,
    refreshes: 0,
    revocations: 0,
    /** The sign-ins it was asked to revoke. */
    revoked: [] as string[],
    secrets: [] as string[],
    beforeRevoke: async () => {},
    /** Runs before the code a browser brought back is exchanged. */
    beforeExchange: async () => {},
    /** Runs before a refresh is answered, and before a Calendar or Gmail request is answered. */
    beforeRefresh: async () => {},
    beforeApi: async () => {},
    /** Calendar and Gmail stand-ins. A list is answered whole, whatever its request asks. */
    events: [] as Record<string, unknown>[],
    messages: [] as Record<string, unknown>[],
    /** A message part's text Gmail stores apart, by its attachment id, as base64url. */
    stored: {} as Record<string, string>,
    drafts: [] as string[],
    /** Drops the connection once a draft is saved, before any answer, as a network failure does. */
    dropDraft: false,
    /**
     * Each message Gmail's send took, raw, and what it answers: the sent message by default. One
     * sent to the upload address is kept in the same form.
     */
    sent: [] as string[],
    sendAnswer: undefined as Record<string, unknown> | undefined,
    /** Drops the connection once a send is taken, before any answer, as a network failure does. */
    dropSend: false,
    /** Takes a send and never answers it, as while Gmail has not answered yet. */
    holdSend: false,
    apiStatus: 200,
    /** Each Calendar or Gmail request, as its method and path, and the Calendar tool it calls. */
    api: [] as string[],
    /** What each Calendar call gave its tool. */
    calendarInputs: [] as Record<string, unknown>[],
    /** Answers every Calendar call in place of the stand-in's own answer; a string goes as it is. */
    calendarAnswer: undefined as { status?: number; type?: string; body: unknown } | undefined,
  };
  let code = "";
  /** The account each refresh token signs in, and each account's newest access token, by subject. */
  const offline = new Map<string, string>();
  const access = new Map<string, string>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    fake.paths.push(url.pathname);
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    };
    const bad = () =>
      send(400, { error: "invalid_request", error_description: fake.secrets.join(" ") });
    if (url.pathname === "/authorize") {
      const query = url.searchParams;
      if (
        query.get("client_id") !== clientId ||
        query.get("code_challenge_method") !== "S256" ||
        !query.get("code_challenge") ||
        query.get("response_type") !== "code" ||
        query.get("prompt") !== "consent" ||
        query.get("access_type") !== "offline" ||
        !query.get("state") ||
        !query.get("nonce") ||
        !query.get("scope")?.startsWith("openid email ") ||
        query.has("client_secret")
      )
        return bad();
      const redirect = new URL(query.get("redirect_uri")!);
      if (redirect.hostname !== "127.0.0.1" || redirect.protocol !== "http:") return bad();
      fake.authorizations.push(query);
      redirect.searchParams.set("state", query.get("state")!);
      code = "returned-" + randomUUID();
      fake.secrets.push(code);
      if (fake.consent) redirect.searchParams.set("code", code);
      else redirect.searchParams.set("error", "access_denied");
      res.writeHead(302, { location: redirect.href }).end();
      return;
    }
    if (url.pathname === "/keys") return send(200, { keys: [key] });
    if (url.pathname === "/mcp/v1") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { jsonrpc, id, method, params } = JSON.parse(body || "{}") as {
        jsonrpc?: string;
        id?: number;
        method?: string;
        params?: { name: string; arguments: Record<string, unknown> };
      };
      fake.api.push(`${req.method} ${url.pathname} ${params?.name}`);
      const result = (data: object, status = 200) => send(status, { jsonrpc, id, result: data });
      const failed = (text: string, status?: number) =>
        result({ content: [{ type: "text", text }], isError: true }, status);
      const held = [...access.values()].map((token) => `Bearer ${token}`);
      if (!held.includes(req.headers.authorization ?? "")) return failed("Unauthorized", 401);
      await fake.beforeApi();
      if (fake.apiStatus !== 200) return failed(fake.secrets.join(" "), fake.apiStatus);
      // As Google's pages say a call is made, and only the tools the engine may call.
      if (
        req.method !== "POST" ||
        url.search ||
        req.headers.accept !== "application/json, text/event-stream" ||
        req.headers["content-type"] !== "application/json" ||
        jsonrpc !== "2.0" ||
        id === undefined ||
        method !== "tools/call" ||
        !params
      )
        return send(400, {});
      fake.calendarInputs.push(params.arguments);
      if (fake.calendarAnswer) {
        const { status = 200, type = "application/json", body: said } = fake.calendarAnswer;
        res.writeHead(status, { "Content-Type": type });
        return void res.end(typeof said === "string" ? said : JSON.stringify(said));
      }
      const given = (structuredContent: object) =>
        result({
          content: [{ type: "text", text: JSON.stringify(structuredContent) }],
          structuredContent,
        });
      if (params.name === "list_events")
        return given({ summary: fake.address, timeZone: "UTC", events: fake.events });
      if (params.name !== "get_event") return failed("Unknown tool");
      const found = fake.events.find((each) => each.id === params.arguments.eventId);
      if (!found) return failed("The requested event could not be found or has been deleted.");
      // As Google gives one event alone: its times in UTC, with the zone it was made in beside them.
      const inUtc = (time: unknown) => {
        const { dateTime } = (time ?? {}) as { dateTime?: string };
        if (dateTime === undefined) return time;
        return {
          ...(time as object),
          dateTime: new Date(dateTime).toISOString().replace(".000", ""),
        };
      };
      return given({ ...found, start: inUtc(found.start), end: inUtc(found.end) });
    }
    if (/^\/(?:gmail|upload\/gmail)\//.test(url.pathname)) {
      fake.api.push(`${req.method} ${url.pathname}`);
      const held = [...access.values()].map((token) => `Bearer ${token}`);
      if (!held.includes(req.headers.authorization ?? "")) return send(401, {});
      await fake.beforeApi();
      if (fake.apiStatus !== 200) return send(fake.apiStatus, { error: fake.secrets.join(" ") });
      const tail = url.pathname.split("/").at(-1)!;
      const find = (items: Record<string, unknown>[]) => {
        const item = items.find((each) => each.id === decodeURIComponent(tail));
        return item ? send(200, item) : send(404, {});
      };
      if (req.method === "GET" && url.pathname === "/gmail/v1/users/me/messages")
        return send(200, {
          messages: fake.messages.map(({ id }) => ({ id })),
          ...(fake.messages.length > Number(url.searchParams.get("maxResults")) && {
            nextPageToken: "next",
          }),
        });
      const apart = /^\/gmail\/v1\/users\/me\/messages\/[^/]+\/attachments\/([^/]+)$/.exec(
        url.pathname,
      );
      if (req.method === "GET" && apart) {
        const data = fake.stored[decodeURIComponent(apart[1]!)];
        return data === undefined ? send(404, {}) : send(200, { data, size: data.length });
      }
      if (req.method === "GET" && url.pathname.startsWith("/gmail/v1/users/me/messages/"))
        return find(fake.messages);
      const upload = url.pathname === "/upload/gmail/v1/users/me/messages/send";
      if (
        req.method === "POST" &&
        (upload || url.pathname === "/gmail/v1/users/me/messages/send")
      ) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks);
        if (upload) {
          // As Gmail's discovery document says its upload takes one: the message itself.
          if (url.search !== "?uploadType=media") return send(400, {});
          if (!req.headers["content-type"]?.startsWith("message/")) return send(400, {});
          if (body.length > MAX_UPLOAD_BYTES) return send(413, {});
          fake.sent.push(body.toString("base64url"));
        } else fake.sent.push((JSON.parse(body.toString()) as { raw: string }).raw);
        if (fake.dropSend) return void req.socket.destroy();
        if (fake.holdSend) return;
        return send(200, fake.sendAnswer ?? { id: "sent-" + fake.sent.length, threadId: "thread" });
      }
      if (req.method === "POST" && url.pathname === "/gmail/v1/users/me/drafts") {
        let body = "";
        for await (const chunk of req) body += chunk;
        fake.drafts.push((JSON.parse(body) as { message: { raw: string } }).message.raw);
        if (fake.dropDraft) return void req.socket.destroy();
        return send(200, { id: "draft-" + fake.drafts.length });
      }
      return send(404, {});
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    if (req.method !== "POST" || url.search) return bad();
    if (url.pathname === "/revoke") {
      if (form.has("client_secret")) return bad();
      if (!offline.has(form.get("token") ?? "")) return bad();
      fake.revocations++;
      fake.revoked.push(form.get("token")!);
      await fake.beforeRevoke();
      if (fake.revokeStatus === 0) return void req.socket.destroy();
      return send(fake.revokeStatus, { error: "invalid_token" });
    }
    if (url.pathname !== "/token" || form.get("client_id") !== clientId) return bad();
    // Google's own answer to a desktop client's code or refresh without it.
    if (!form.get("client_secret"))
      return send(400, {
        error: "invalid_request",
        error_description: "client_secret is missing.",
      });
    if (form.get("client_secret") !== clientSecret) return bad();
    const query = fake.authorizations.at(-1)!;
    let refresh: string | undefined;
    let subject: string = fake.subject;
    const renewing = form.get("grant_type") === "refresh_token";
    if (renewing) {
      const known = offline.get(form.get("refresh_token") ?? "");
      if (known === undefined) return bad();
      subject = known;
      fake.refreshes++;
      await fake.beforeRefresh();
      if (fake.refreshStatus === 0) return void req.socket.destroy();
      if (fake.refreshStatus !== 200)
        return send(fake.refreshStatus, {
          error: fake.refreshStatus === 401 ? "invalid_token" : "invalid_grant",
          error_description: fake.secrets.join(" "),
        });
    } else {
      fake.exchanges++;
      await fake.beforeExchange();
      const verifier = form.get("code_verifier") ?? "";
      fake.secrets.push(verifier);
      if (
        form.get("grant_type") !== "authorization_code" ||
        !code ||
        form.get("code") !== code ||
        form.get("redirect_uri") !== query.get("redirect_uri") ||
        verifier.length < 43 ||
        createHash("sha256").update(verifier).digest("base64url") !== query.get("code_challenge")
      )
        return bad();
      code = "";
      refresh = "offline-" + randomUUID();
      offline.set(refresh, subject);
      fake.secrets.push(refresh);
    }
    const token = "access-" + randomUUID();
    access.set(subject, token);
    fake.secrets.push(token);
    let idToken: string | undefined;
    if (!renewing && !fake.noIdToken) {
      const header = encoded({ alg: "RS256", kid: key.kid });
      const payload = encoded({
        iss: "https://accounts.google.com",
        aud: clientId,
        sub: subject,
        exp: Math.floor(Date.now() / 1000) + 300,
        nonce: query.get("nonce"),
        email: fake.address,
        email_verified: true,
        ...fake.claims,
      });
      const data = header + "." + payload;
      const signature = sign("RSA-SHA256", Buffer.from(data), pair.privateKey);
      if (fake.badSignature) signature[0] = signature[0]! ^ 1;
      idToken = data + "." + signature.toString("base64url");
      fake.secrets.push(idToken);
    }
    send(200, {
      id_token: idToken,
      access_token: token,
      token_type: "Bearer",
      expires_in: fake.expires,
      ...(!renewing && { refresh_token: refresh }),
      scope: fake.granted?.map(scopeUrl).join(" ") ?? (renewing ? undefined : query.get("scope")),
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const testOrigin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  async function redirect(url: string) {
    if (new URL(url).origin !== testOrigin) throw new Error();
    const response = await fetch(url, { redirect: "manual" });
    const location = new URL(response.headers.get("location")!);
    if (location.hostname !== "127.0.0.1") throw new Error();
    return location;
  }
  return {
    fake,
    /** An access token this server takes, for a test of Google's addresses with no sign-in. */
    token() {
      const token = "access-" + randomUUID();
      access.set(fake.subject, token);
      return token;
    },
    google: { testOrigin, clientId, clientSecret, groups: ["mail", "calendar"] as const, keychain },
    redirect,
    browser: {
      testOrigin,
      async open(url: string) {
        const result = await fetch(await redirect(url), { redirect: "error" });
        if (!result.ok) throw new Error();
      },
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
