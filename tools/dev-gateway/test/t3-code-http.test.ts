// T3 Code's HTTP stand-in (t3-code-http.ts): a sign-in as the gateway makes one, from the
// discovery documents to a tool call that carries its token, and how an instance gets it. It
// listens on a port the system picks, on loopback.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "node:http";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  devConfig,
  main,
  openInstance,
  sandboxProblems,
  start,
  stop,
  T3_CODE_ADDRESS_FILE,
} from "../src/cli.ts";
import { standInPort, startT3CodeHttp, T3_APPROVE_LABEL } from "../src/t3-code-http.ts";
import { liveProcess, seedInstance, stopChildren, tempDir, testInstance } from "./fixtures.ts";

const PORTS = { gatewayPort: 19400, providerPort: 19410 };
const STAND_IN = "http://127.0.0.1:19409/mcp";
const CALLBACK = "http://127.0.0.1:19400/oauth/mcp/callback";

const closing: (() => Promise<void>)[] = [];
const temps: string[] = [];
afterAll(stopChildren);
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function standIn() {
  const started = await startT3CodeHttp(0);
  closing.push(started.close);
  return started;
}

const json = async (response: Response) => (await response.json()) as Record<string, unknown>;
const mcp = (url: string, token: string | null, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

/** A sign-in up to the approve page's press: the code the stand-in sent back, and its verifier. */
async function approve(origin: string) {
  const client = await json(
    await fetch(`${origin}/oauth/mcp/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "OpenClaw", redirect_uris: [CALLBACK] }),
    }),
  );
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${origin}/oauth/mcp/authorize`);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: String(client.client_id),
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "state-1",
    resource: `${origin}/mcp`,
  }))
    authorize.searchParams.set(key, value);
  const toPage = await fetch(authorize, { redirect: "manual" });
  expect(toPage.status).toBe(302);
  const page = new URL(toPage.headers.get("location")!, origin);
  expect(page.pathname).toBe("/connect-agent");
  const html = await (await fetch(page)).text();
  expect(html).toContain(`>${T3_APPROVE_LABEL}</button>`);
  const back = await fetch(page, {
    method: "POST",
    body: new URLSearchParams(page.searchParams),
    redirect: "manual",
  });
  const callback = new URL(back.headers.get("location")!);
  expect(`${callback.origin}${callback.pathname}`).toBe(CALLBACK);
  expect(callback.searchParams.get("state")).toBe("state-1");
  expect(callback.searchParams.get("iss")).toBe(origin);
  return { client: String(client.client_id), code: callback.searchParams.get("code")!, verifier };
}

const exchange = (origin: string, signIn: Awaited<ReturnType<typeof approve>>) =>
  fetch(`${origin}/oauth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: signIn.code,
      redirect_uri: CALLBACK,
      client_id: signIn.client,
      code_verifier: signIn.verifier,
    }),
  });

describe("T3 Code's HTTP stand-in", () => {
  it("signs a client in as T3 Code does, and answers its tool calls only with the token", async () => {
    const t3 = await standIn();
    // Without a token: T3 Code's challenge, naming where its sign-in is described.
    const refused = await mcp(t3.url, null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${t3.origin}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(
      await json(await fetch(`${t3.origin}/.well-known/oauth-protected-resource/mcp`)),
    ).toEqual(expect.objectContaining({ resource: t3.url, authorization_servers: [t3.origin] }));
    const signIn = await approve(t3.origin);
    const token = await json(await exchange(t3.origin, signIn));
    expect(token).toEqual(expect.objectContaining({ token_type: "Bearer" }));
    // A code is good once.
    expect((await exchange(t3.origin, signIn)).status).toBe(400);
    const listed = await json(
      await mcp(t3.url, String(token.access_token), {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      }),
    );
    expect(JSON.stringify(listed)).toContain("t3_thread_send");
    await mcp(t3.url, String(token.access_token), {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "t3_thread_send", arguments: { threadId: "t-1", message: "a private line" } },
    });
    // What happened, as a check reads it: counts and tool names, never a code, a token or what
    // a call carried.
    const log = await json(await fetch(`${t3.origin}/stand-in/log`));
    expect(log).toEqual({
      registered: 1,
      approved: 1,
      tokens: 1,
      calls: ["t3_thread_send"],
      refused: 1,
      served: 2,
    });
    expect(JSON.stringify(log)).not.toContain(String(token.access_token));
    expect(JSON.stringify(log)).not.toContain("a private line");
    // Withdrawn, as T3 Code's Settings would: the token is refused from then on.
    await fetch(`${t3.origin}/stand-in/revoke`, { method: "POST" });
    const after = await mcp(t3.url, String(token.access_token), {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/list",
    });
    expect(after.status).toBe(401);
    expect(after.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("refuses a code for a verifier that isn't the one its challenge was made from", async () => {
    const t3 = await standIn();
    const signIn = await approve(t3.origin);
    const wrong = await exchange(t3.origin, {
      ...signIn,
      verifier: randomBytes(32).toString("base64url"),
    });
    expect(await json(wrong)).toEqual(expect.objectContaining({ error: "invalid_grant" }));
  });
});

describe("--with-t3-code-sign-in", () => {
  it("is refused on the default instance and beside --with-t3-code, before anything is touched", async () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-t3-http-")));
    temps.push(home);
    const inst = () => openInstance(null, { home, runRoot: join(home, "run") });
    await expect(start(inst(), { t3CodeSignIn: true })).rejects.toThrow(
      "the default instance never offers T3 Code's tools; use --instance <name>",
    );
    const named = openInstance("probe", { home, runRoot: join(home, "run") });
    await expect(start(named, { t3CodeSignIn: true, t3Code: true })).rejects.toThrow(
      "--with-t3-code-sign-in leaves the t3code entry to the app; not with --with-t3-code",
    );
    expect(readdirSync(home)).toEqual([]);
  });

  it("is a start option only", async () => {
    for (const command of ["status", "stop", "seed", "reset"]) {
      await expect(
        main([command, "--instance", "probe", "--with-t3-code-sign-in"], {}),
      ).rejects.toThrow(`--with-t3-code-sign-in is a start option; ${command} does not take it`);
    }
  });

  it("offers T3 Code's tools and takes the app's entry, off or on, only at the instance's stand-in", () => {
    const options = { t3CodeSignIn: true };
    const config = devConfig("t", PORTS, undefined, [], options);
    expect(Object.keys(config.mcp.servers)).toEqual(["coder"]);
    expect(config.tools.allow).toContain("t3code__*");
    const entry = (more: Record<string, unknown>) => {
      const written = structuredClone(config);
      (written.mcp.servers as Record<string, unknown>).t3code = {
        enabled: false,
        url: STAND_IN,
        transport: "streamable-http",
        auth: "oauth",
        toolFilter: { include: ["t3_thread_send"] },
        ...more,
      };
      return written;
    };
    expect(sandboxProblems(config, PORTS, undefined, [], options)).toEqual([]);
    expect(sandboxProblems(entry({}), PORTS, undefined, [], options)).toEqual([]);
    expect(sandboxProblems(entry({ enabled: true }), PORTS, undefined, [], options)).toEqual([]);
    // Anywhere else, T3 Code's usual port included, it breaks the contract.
    for (const url of ["http://127.0.0.1:3773/mcp", "https://code.example.invalid/mcp"])
      expect(sandboxProblems(entry({ url }), PORTS, undefined, [], options)).not.toEqual([]);
    expect(sandboxProblems(entry({}), PORTS)).toEqual(
      expect.arrayContaining(["mcp.servers.t3code is not allowed"]),
    );
  });

  it("listens on its instance's own port or one the system picks, never T3 Code's own", async () => {
    expect(standInPort("19409", PORTS.providerPort)).toBe(19409);
    for (const asked of ["3773", "19408", "19429", "0", "", "19409x"])
      expect(() => standInPort(asked, PORTS.providerPort)).toThrow(/own port/);
    // A scripted model outside the named range has no block, even where the sum would be 3773.
    expect(() => standInPort("3773", 3774)).toThrow(/own port/);
    // Refused before any listen: a double stands in for the listen, so nothing is bound.
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(() => {
      throw new Error("listened");
    });
    try {
      await expect(startT3CodeHttp(3773)).rejects.toThrow(/own port/);
      expect(listen).not.toHaveBeenCalled();
    } finally {
      listen.mockRestore();
    }
  });

  it("leaves no address behind once its run is stopped", async () => {
    const home = tempDir("clawtrate-t3-home-");
    const runRoot = tempDir("clawtrate-t3-run-");
    const inst = testInstance(home, runRoot, "t3stale");
    const address = join(inst.runDir, T3_CODE_ADDRESS_FILE);
    // A run that is stopped, and a stop with nothing running, as a start without the flag
    // makes before anything else.
    seedInstance(home, "t3stale", { runRoot, gateway: liveProcess(), provider: liveProcess() });
    for (let round = 0; round < 2; round += 1) {
      writeFileSync(address, `${STAND_IN}\n`);
      await stop(inst);
      expect(existsSync(address)).toBe(false);
    }
  });
});
