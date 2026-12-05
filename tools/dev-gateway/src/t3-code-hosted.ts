// The hosted T3 Code check (.github/workflows/t3-code.yml): Clawtrate's T3 Code entry against a
// real, published T3 Code server and a real OpenClaw gateway, on a throwaway GitHub-hosted runner.
// It never runs anywhere else: it starts T3 Code, and refuses to run outside a GitHub-hosted job.
//
//   node tools/dev-gateway/src/t3-code-hosted.ts
//
// with T3_BIN at the npm launcher of the T3 Code version under test and OPENCLAW_BIN at the
// OpenClaw under test. Each step prints one line, `PASS <step>` or `FAIL <step>: <why>`, and the
// result is written as JSON to T3_CHECK_RESULT. Nothing it prints or writes holds a token, a
// cookie, a code or a sign-in address: T3 Code's own output, which holds its pairing token, goes
// to a file only this process reads, inside the run's temporary folder, removed at the end.
//
// The steps, in order: T3 Code starts with a home of its own and no provider account; its two
// public sign-in documents name it; a project and a thread made by its own host commands; a
// development gateway (scripted provider) with exactly the entry Clawtrate's Connect writes,
// switched off, then on; the gateway's sign-in link, refused and then approved on T3 Code's own
// page by Chromium as a person with no T3 Code session would; a bot's call to the listed tool,
// read back from T3 Code; the sign-in still used after the entry is switched off and on again; a
// callback refused while the entry is off; a failed exchange; and a signed-in browser's approval
// at Supervised, which T3 Code holds below the thread's full access, so its send is refused; and,
// with T3 Code published at another name over HTTPS (as Tailscale Serve publishes it), its sign-in
// is at that name, and the gateway signs in there: its link, a browser's approval, the return, and
// a call that shows the sign-in.
// Before 2026.12.1 the paired app gets no link: on the pin the host CLI (`openclaw mcp login`)
// signs in and a bot sends; on later versions the CLI is refused while the gateway runs.

import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium, type Browser, type Page } from "@playwright/test";
import { ACCOUNT_CLIENTS } from "./account-checks.ts";
import { instancePorts, openInstance, openOperator } from "./cli.ts";
import { HOSTED_T3_INSTANCE, OpenclawRunner, onHostedRunner } from "./env.ts";
import type { OperatorSession } from "./operator.ts";
import { OPENCLAW_VERSIONS, PINNED_OPENCLAW, type OpenclawVersion } from "./versions.ts";
// Through the package's entry: loaded first on its own, t3-code.ts meets a cycle in core.
import {
  connectPatch,
  readProof,
  T3_CHECK_TOOL,
  T3_INCLUDED_TOOL,
  T3_SERVER,
  t3Entry,
} from "../../../packages/core/src/index.ts";

type Json = Record<string, unknown>;
const rec = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const INSTANCE = HOSTED_T3_INSTANCE;
const CLI = join(import.meta.dirname, "cli.ts");
const READY_MS = 180_000;
const T3_BIN = process.env.T3_BIN ?? "";

/** What a line may show: no query, fragment or long opaque value, so no code, state or token. */
export function clean(text: string): string {
  return text
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/g, "$1?…")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "…")
    .slice(0, 400);
}

type Step = { name: string; ok: boolean; ms: number; note?: string };
const steps: Step[] = [];
const answers: Json = {};

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const value = await run();
    steps.push({ name, ok: true, ms: Date.now() - started });
    console.log(`PASS ${name} (${Date.now() - started} ms)`);
    return value;
  } catch (error) {
    const note = clean(error instanceof Error ? error.message : String(error));
    steps.push({ name, ok: false, ms: Date.now() - started, note });
    console.log(`FAIL ${name}: ${note}`);
    throw error;
  }
}

function expect(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Error(why);
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${ms / 1000} s`);
    await sleep(250);
  }
}

/** T3 Code's own command, on its own home; its output is returned, never printed. */
function t3(home: string, args: string[]): { status: number | null; out: string } {
  const run = spawnSync(T3_BIN, [...args, "--base-dir", home], {
    env: { ...process.env, T3CODE_HOME: home },
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: run.status, out: `${run.stdout ?? ""}${run.stderr ?? ""}` };
}

function json(text: string): Json {
  const start = text.indexOf("{");
  return rec(JSON.parse(text.slice(start, text.lastIndexOf("}") + 1)));
}

/** One config write held to the read it was built from, then read until the gateway applied it. */
async function patch(op: OperatorSession, value: Json, replacePaths: string[] = []) {
  const read = rec(await op.request("config.get", {}));
  await op.request("config.patch", {
    raw: JSON.stringify(value),
    baseHash: read.hash,
    ...(replacePaths.length > 0 ? { replacePaths } : {}),
  });
  return until("the gateway applying the settings", 30_000, async () => {
    const after = rec(await op.request("config.get", {}));
    return after.configRevisionHash === undefined ||
      after.appliedConfigHash === after.configRevisionHash
      ? after
      : null;
  });
}

const entryOf = (read: Json) => rec(rec(rec(read.config).mcp).servers)[T3_SERVER];

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    const answer = await run();
    return `answered ${clean(JSON.stringify(answer))}`;
  } catch (error) {
    return `refused: ${clean(error instanceof Error ? error.message : String(error))}`;
  }
}

/** A bot's turn that calls the listed tool: its last reply and the tool's result as the bot saw it. */
async function botSend(op: OperatorSession, threadId: string, marker: string) {
  const key = `agent:main:t3-hosted-${randomUUID()}`;
  await op.request("sessions.messages.subscribe", { key });
  const sent = rec(await op.send(key, `#t3-send ${threadId} ${marker}`));
  const end = rec(await op.terminal(String(sent.runId), 120_000));
  expect(end.state === "final", `the bot's turn ended ${String(end.state)}`);
  const history = rec(await op.request("chat.history", { sessionKey: key, limit: 20 }));
  const text = (message: Json) =>
    typeof message.content === "string"
      ? message.content
      : (Array.isArray(message.content) ? message.content : [])
          .map((part) => String(rec(part).text ?? ""))
          .join("");
  const messages = (Array.isArray(history.messages) ? history.messages : []).map(rec);
  return {
    reply: text(messages.filter((message) => message.role === "assistant").at(-1) ?? {}),
    toolResult: text(
      messages.filter((message) => !["user", "assistant"].includes(String(message.role))).at(-1) ??
        {},
    ),
  };
}

/** The thread's messages as T3 Code itself shows them. */
function threadTexts(home: string, threadId: string): { thread: Json; texts: string[] } {
  const shown = t3(home, ["thread", "show", threadId, "--json", "--messages", "50"]);
  expect(shown.status === 0, `t3 thread show failed: ${clean(shown.out)}`);
  const read = json(shown.out);
  const messages = Array.isArray(read.messages) ? read.messages : [];
  answers.lastThreadMessage = clean(JSON.stringify(messages.at(-1) ?? null));
  const texts = messages.map((m) => String(rec(m).text ?? ""));
  return { thread: rec(read.thread), texts };
}

/** The approval page as a person sees it: what it asks for, before anything is pressed. */
async function readApprovalPage(page: Page) {
  await page.getByRole("heading", { name: /^Connect / }).waitFor({ timeout: 60_000 });
  await sleep(1_000); // the page keeps Approve off for its first 700 ms
  const approve = page.locator("form button[type=submit]");
  return {
    heading: await page.getByRole("heading", { name: /^Connect / }).innerText(),
    codeField: (await page.getByLabel("Sign-in code").count()) > 0,
    level: (
      await page
        .getByRole("radio", { checked: true })
        .first()
        .innerText()
        .catch(() => "")
    ).split("\n")[0],
    approveLabel: await approve.innerText(),
    approveEnabled: await approve.isEnabled(),
  };
}

/**
 * T3 Code's authorize page. A navigation interrupted by another, or timed out, is looked at where
 * the page is now: once it has settled, it is gone to again, once, if it isn't this link's page.
 */
async function openAuthorize(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url);
    return;
  } catch {
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  }
  const now = new URL(page.url());
  const wanted = new URL(url);
  const there =
    now.origin === wanted.origin &&
    now.pathname === wanted.pathname &&
    now.searchParams.get("state") === wanted.searchParams.get("state");
  if (!there) await page.goto(url);
}

/** Choose a level on the approval page, press Approve, and land on the gateway's own page. */
async function approveAt(page: Page, level: string, redirectUrl: string): Promise<string> {
  await page.getByRole("radio", { name: new RegExp(`^${level}`) }).click();
  const approve = page.locator("form button[type=submit]");
  await until("Approve to switch on", 30_000, async () =>
    (await approve.isEnabled()) ? true : null,
  ).catch(async (error: unknown) => {
    // What the page showed, so a failure here says why.
    const shown = {
      heading: await page
        .getByRole("heading")
        .first()
        .innerText({ timeout: 1_000 })
        .catch(() => ""),
      codeField: (await page.getByLabel("Sign-in code").count()) > 0,
      approveLabel: await approve.innerText({ timeout: 1_000 }).catch(() => ""),
      approveEnabled: await approve.isEnabled({ timeout: 1_000 }).catch(() => false),
    };
    throw new Error(`${String(error)}; the page showed ${clean(JSON.stringify(shown))}`);
  });
  await Promise.all([
    page.waitForURL((url) => url.href.startsWith(redirectUrl), { timeout: 60_000 }),
    approve.click(),
  ]);
  return heading(page);
}

/** The first heading of the page the browser landed on: the gateway's own page after a callback. */
async function heading(page: Page): Promise<string> {
  await page.waitForLoadState("domcontentloaded");
  return (
    await page
      .locator("h1")
      .first()
      .innerText()
      .catch(() => "")
  ).trim();
}

/** A log's last lines about MCP sign-in and the network, each made safe to show. */
function logLines(file: string): string[] {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => /mcp|oauth|ssrf|blocked|refused|proxy|tls|cert|beyond loopback/i.test(line))
      .slice(-15)
      .map(clean);
  } catch {
    return [];
  }
}

/**
 * T3 Code at `https://<the runner's own address>:<a port of 49152 or above>`: a proxy to its
 * loopback port that forwards the name as it came and says it took HTTPS, with a leaf certificate
 * from a throwaway authority made in `dir`. What it was asked for is kept, paths alone.
 */
async function httpsFront(dir: string, t3Port: number) {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((one) => one && one.family === "IPv4" && !one.internal)?.address;
  expect(address, "the runner has no address beyond loopback");
  const file = (name: string) => join(dir, name);
  const openssl = (args: string) => {
    const made = spawnSync("openssl", args.split(" "), { encoding: "utf8" });
    expect(made.status === 0, `openssl failed: ${clean(made.stderr ?? "")}`);
  };
  const ca = file("front-ca.pem");
  openssl(
    `req -x509 -newkey rsa:2048 -nodes -days 1 -sha256 -subj /CN=t3-check-authority -keyout ${file("front-ca-key.pem")} -out ${ca} -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign`,
  );
  openssl(
    `req -newkey rsa:2048 -nodes -sha256 -subj /CN=${address} -keyout ${file("front-key.pem")} -out ${file("front.csr")}`,
  );
  writeFileSync(
    file("front.cnf"),
    `subjectAltName=IP:${address}\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n`,
  );
  openssl(
    `x509 -req -in ${file("front.csr")} -CA ${ca} -CAkey ${file("front-ca-key.pem")} -set_serial ${Date.now()} -days 1 -sha256 -extfile ${file("front.cnf")} -out ${file("front.pem")}`,
  );
  const seen: string[] = [];
  const server = createHttpsServer(
    { key: readFileSync(file("front-key.pem")), cert: readFileSync(file("front.pem")) },
    (request, response) => {
      seen.push(`${request.method} ${request.url?.split("?")[0]}`);
      const forwarded = httpRequest(
        {
          host: "127.0.0.1",
          port: t3Port,
          method: request.method,
          path: request.url,
          headers: { ...request.headers, "x-forwarded-proto": "https" },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      forwarded.on("error", () => response.destroy());
      request.pipe(forwarded);
    },
  );
  server.on("tlsClientError", (error) => seen.push(`TLS ${clean(error.message)}`));
  let port = 0;
  for (let tries = 0; port === 0 && tries < 20; tries += 1) {
    const wanted = 49152 + Math.floor(Math.random() * 16_000);
    port = await new Promise<number>((resolve) => {
      server.once("error", () => resolve(0));
      server.listen(wanted, address, () => resolve(wanted));
    });
  }
  expect(port !== 0, "no port for T3 Code's other name");
  const origin = `https://${address}:${port}`;
  return {
    origin,
    ca,
    seen,
    document: (path: string) =>
      new Promise<Json>((resolve, reject) => {
        const asked = httpsRequest(`${origin}${path}`, { ca: readFileSync(ca) }, (answer) => {
          let body = "";
          answer.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
          answer.on("end", () => resolve(rec(JSON.parse(body))));
        });
        asked.on("error", reject);
        asked.end();
      }),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function main(): Promise<number> {
  // Linux as well as the runner's own variables: a shell on a developer's Mac can set those two,
  // and this must never start T3 Code there.
  if (!onHostedRunner()) {
    console.error(
      "The hosted T3 Code check runs only on a GitHub-hosted Linux runner: it starts T3 Code.",
    );
    return 2;
  }
  if (!T3_BIN) {
    console.error("T3_BIN names no T3 Code launcher.");
    return 2;
  }
  const scratch = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "t3-hosted-"));
  const home = join(scratch, "t3-home");
  const repo = join(scratch, "project");
  const privateLog = join(scratch, "t3-serve.log");
  const children: ChildProcess[] = [];
  let browser: Browser | null = null;
  let op: OperatorSession | null = null;
  let gatewayStarted = false;
  let cliLogin: AbortController | null = null;
  let front: Awaited<ReturnType<typeof httpsFront>> | null = null;
  try {
    // 1. T3 Code, with a home of its own and no provider account.
    const t3Version = await step("T3 Code installs", async () => {
      const shown = t3(home, ["--version"]);
      expect(shown.status === 0, `t3 --version failed: ${clean(shown.out)}`);
      return shown.out.trim().split("\n").at(-1)!;
    });
    answers.t3Version = t3Version;
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const pairingUrl = await step("T3 Code is ready", async () => {
      const out = openSync(privateLog, "w", 0o600);
      const child = spawn(
        T3_BIN,
        ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", home],
        { env: { ...process.env, T3CODE_HOME: home }, stdio: ["ignore", out, out] },
      );
      closeSync(out);
      children.push(child);
      const started = Date.now();
      const url = await until("T3 Code's ready line", READY_MS, async () => {
        if (child.exitCode !== null) throw new Error(`t3 serve exited with ${child.exitCode}`);
        const text = readFileSync(privateLog, "utf8");
        return text.includes("T3 Code server is ready.")
          ? (/^Pairing URL: (\S+)$/m.exec(text)?.[1] ?? null)
          : null;
      });
      answers.readyMs = Date.now() - started;
      return url;
    });

    // 2. Its public sign-in documents.
    await step("T3 Code's sign-in documents name it", async () => {
      const get = async (path: string) => {
        const response = await fetch(`${origin}${path}`, { redirect: "manual" });
        expect(response.status === 200, `${path} answered ${response.status}`);
        return rec(await response.json());
      };
      const resource = await get("/.well-known/oauth-protected-resource/mcp");
      expect(resource.resource === `${origin}/mcp`, `resource is ${String(resource.resource)}`);
      expect(isDeepStrictEqual(resource.authorization_servers, [origin]), "issuer list differs");
      expect(
        resource.resource_name === "T3 Code",
        `resource_name is ${String(resource.resource_name)}`,
      );
      const issuer = await get("/.well-known/oauth-authorization-server");
      expect(issuer.issuer === origin, `issuer is ${String(issuer.issuer)}`);
      const endpoints = {
        authorization_endpoint: "authorize",
        token_endpoint: "token",
        registration_endpoint: "register",
        revocation_endpoint: "revoke",
      };
      for (const [field, path] of Object.entries(endpoints))
        expect(issuer[field] === `${origin}/oauth/mcp/${path}`, `${field} differs`);
      expect(isDeepStrictEqual(issuer.code_challenge_methods_supported, ["S256"]), "not S256 only");
      const unsigned = await fetch(`${origin}/mcp`, { method: "POST", body: "{}" });
      const challenge = unsigned.headers.get("www-authenticate") ?? "";
      expect(unsigned.status === 401, `an unsigned call answered ${unsigned.status}`);
      expect(challenge.includes(`${origin}/.well-known/oauth-protected-resource`), "no challenge");
      answers.documents = {
        protectedResource: resource,
        authorizationServer: issuer,
        unsignedChallenge: challenge,
      };
    });

    // 3. A project and a thread, by T3 Code's own host commands, with no provider account.
    const threadId = await step("T3 Code makes a project and a thread", async () => {
      spawnSync("git", ["init", "-q", repo]);
      writeFileSync(join(repo, "README.md"), "Hosted check project.\n");
      const added = t3(home, ["project", "add", repo, "--title", "Hosted check"]);
      expect(added.status === 0, `t3 project add failed: ${clean(added.out)}`);
      // No provider account here, so no project default model: an explicit one is tried after.
      const attempts: Json[] = [];
      let id = "";
      for (const model of [
        [],
        ["--provider", "codex", "--model", "gpt-5.5"],
        ["--provider", "claudeAgent", "--model", "claude-opus-5-5"],
      ]) {
        const started = t3(home, [
          "thread",
          "start",
          ...model,
          "--json",
          repo,
          "Hosted check thread.",
        ]);
        attempts.push({
          model: model.join(" "),
          status: started.status,
          // Its usage text, when it prints it, holds no secret: kept whole to name its flags.
          output: started.out.includes("USAGE")
            ? started.out.replace(/\s+/g, " ").slice(0, 2_000)
            : clean(started.out),
        });
        if (started.status === 0) {
          id = String(json(started.out).threadId ?? "");
          break;
        }
      }
      answers.threadStart = attempts;
      expect(id !== "", `t3 thread start made no thread: ${clean(JSON.stringify(attempts))}`);
      const { thread } = threadTexts(home, id);
      answers.thread = Object.fromEntries(
        Object.entries(thread).filter(([, value]) => typeof value !== "object"),
      );
      return id;
    });

    // 3b. T3 Code also published at another name, as Tailscale Serve publishes it: an HTTPS proxy
    // on the runner's own address that forwards the name as it came and says it took HTTPS. Its
    // certificate comes from a throwaway authority made here, which the gateway trusts and its
    // egress proxy lets through to that one address (`--ios-t3-proof-*`, this runner only).
    front = await step("T3 Code is published at another name", () => httpsFront(scratch, port));

    // 4. The gateway, with exactly the entry Clawtrate's Connect writes.
    await step("the gateway starts", async () => {
      const trust = ["--ios-t3-proof-ca", front!.ca, "--ios-t3-proof-origin", front!.origin];
      const run = spawnSync(
        process.execPath,
        [CLI, "start", "--instance", INSTANCE, "--no-seed", ...trust],
        {
          stdio: "inherit",
          timeout: 600_000,
        },
      );
      gatewayStarted = true;
      expect(run.status === 0, `the gateway did not start (${String(run.status)})`);
    });
    const inst = openInstance(INSTANCE);
    op = await openOperator(
      inst,
      "Clawtrate T3 Code check",
      [...ACCOUNT_CLIENTS.admin.scopes],
      [...ACCOUNT_CLIENTS.admin.caps],
    );
    answers.openclawVersion = op.serverVersion;
    const address = `${origin}/mcp`;
    await step("Clawtrate's entry is saved, switched off", async () => {
      const read = await patch(op!, connectPatch(address).patch);
      expect(
        isDeepStrictEqual(entryOf(read), t3Entry(address)),
        "the entry reads back differently",
      );
      // The bots get T3 Code's tools as the stand-in gives them (`--with-t3-code`).
      const allow = rec(rec(read.config).tools).allow;
      await patch(op!, { tools: { allow: [...(allow as string[]), `${T3_SERVER}__*`] } }, [
        "tools.allow",
      ]);
    });
    answers.signInWhileOff = await refusal(() =>
      op!.request("mcp.authLogin", { serverName: T3_SERVER }),
    );
    await step("the entry is switched on", async () => {
      const read = await patch(op!, { mcp: { servers: { [T3_SERVER]: { enabled: true } } } });
      expect(
        isDeepStrictEqual(entryOf(read), { ...t3Entry(address), enabled: true }),
        "entry differs",
      );
    });

    // A thread T3 Code starts runs in full access, and a grant below its level cannot send to it.
    const level = "Full access";
    // One send, read back from T3 Code itself.
    const send = async (name: string) => {
      const marker = `clawtrate-${randomUUID()}`;
      await step(name, async () => {
        // T3 Code's own read-back is the proof; what the bot saw is kept for the stand-in.
        const { reply, toolResult } = await botSend(op!, threadId, marker);
        answers[name] = { reply: clean(reply), toolResult: clean(toolResult) };
        const shown = await until("the message in T3 Code", 30_000, async () => {
          const { texts } = threadTexts(home, threadId);
          return texts.includes(marker) ? texts : null;
        });
        expect(shown.filter((text) => text === marker).length === 1, "not delivered exactly once");
      });
    };
    // 5a. Before 2026.12.1 the paired app gets no link; the pin's host CLI signs in instead.
    const version = String(op.serverVersion) as OpenclawVersion;
    if (OPENCLAW_VERSIONS.indexOf(version) < OPENCLAW_VERSIONS.indexOf("2026.12.1")) {
      await step("the paired app gets no sign-in link", async () => {
        const answer = await refusal(() => op!.request("mcp.authLogin", { serverName: T3_SERVER }));
        answers.linkRefusal = answer;
        expect(answer.startsWith("refused"), `the gateway ${answer}`);
      });
      let printed = "";
      const tap = ((command: string, args: readonly string[], options: SpawnOptions) => {
        const child = spawn(command, args, options);
        child.stdout?.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
        return child;
      }) as typeof spawn;
      const runner = new OpenclawRunner({
        instance: INSTANCE,
        stateDir: inst.stateDir,
        runFile: inst.runFile,
        checkout: inst.checkout,
        identify: inst.identify,
        spawnImpl: tap,
      });
      cliLogin = new AbortController();
      const signedIn = runner.run(["mcp", "login", T3_SERVER], { signal: cliLogin.signal });
      signedIn.catch(() => {});
      if (version !== PINNED_OPENCLAW) {
        await step("the host CLI refuses while the gateway runs", async () => {
          const result = await signedIn;
          answers.cliLogin = {
            status: result.status,
            output: clean(result.stdout + result.stderr),
          };
          expect(result.status !== 0, "the CLI signed in while the gateway ran");
        });
        return 0;
      }
      browser = await chromium.launch();
      await step("the host CLI signs in, approved in a signed-out browser", async () => {
        const url = await until("the CLI's sign-in link", 60_000, async () =>
          printed.includes(`Open this URL to authorize "${T3_SERVER}"`)
            ? (/^(http\S+\/oauth\/mcp\/authorize\?\S+)$/m.exec(printed)?.[1] ?? null)
            : null,
        );
        const redirectUrl = new URL(url).searchParams.get("redirect_uri") ?? "";
        answers.cliRedirect = redirectUrl;
        const context = await browser!.newContext({ colorScheme: "dark" });
        const page = await context.newPage();
        await openAuthorize(page, url);
        answers.signedOutPage = await readApprovalPage(page);
        const issued = t3(home, ["auth", "pairing", "create", "--json"]);
        expect(issued.status === 0, `t3 auth pairing create failed: ${clean(issued.out)}`);
        await page.getByLabel("Sign-in code").fill(String(json(issued.out).credential ?? ""));
        answers.cliLanded = await approveAt(page, level, redirectUrl);
        await context.close();
        const result = await signedIn;
        answers.cliLogin = { status: result.status, output: clean(result.stdout + result.stderr) };
        expect(result.status === 0, `the CLI exited ${String(result.status)}`);
      });
      await send(`a bot's ${T3_INCLUDED_TOOL} reaches the thread`);
      return 0;
    }

    // 5. The sign-in link (2026.12.1 and later).
    const link = await step("the gateway gives a sign-in link", async () => {
      const answer = rec(await op!.request("mcp.authLogin", { serverName: T3_SERVER }));
      const authorizationUrl = String(answer.authorizationUrl ?? "");
      const redirectUrl = String(answer.redirectUrl ?? "");
      const gatewayPort = instancePorts(inst).gatewayPort;
      answers.link = {
        status: answer.status,
        authorizationAt: clean(authorizationUrl.split("?")[0] ?? ""),
        redirectUrl: clean(redirectUrl.split("?")[0] ?? ""),
        usesPublicOrigin: answer.usesPublicOrigin,
        fields: Object.keys(answer).sort(),
      };
      expect(answer.status === "redirect", `the link's status is ${String(answer.status)}`);
      expect(authorizationUrl.startsWith(`${origin}/oauth/mcp/authorize?`), "not T3 Code's page");
      expect(
        redirectUrl === `http://127.0.0.1:${gatewayPort}/oauth/mcp/callback`,
        "not the gateway's own callback",
      );
      return { authorizationUrl, redirectUrl };
    });

    // 5b. T3 Code builds its sign-in addresses from the address it was asked at: asked at the
    // other name, its documents name that name; asked at loopback, loopback (above).
    await step("asked at another name, T3 Code's sign-in is at that name", async () => {
      const at = front!.origin;
      const [resource, issuer] = await Promise.all([
        front!.document("/.well-known/oauth-protected-resource/mcp"),
        front!.document("/.well-known/oauth-authorization-server"),
      ]);
      answers.otherName = {
        resourceAtThatName: resource.resource === `${at}/mcp`,
        issuerAtThatName: issuer.issuer === at,
        authorizeAtThatName: issuer.authorization_endpoint === `${at}/oauth/mcp/authorize`,
      };
      expect(
        resource.resource === `${at}/mcp`,
        `the resource is ${clean(String(resource.resource))}`,
      );
      expect(issuer.issuer === at, `the issuer is ${clean(String(issuer.issuer))}`);
      expect(
        issuer.authorization_endpoint === `${at}/oauth/mcp/authorize`,
        "the sign-in page is elsewhere",
      );
    });

    browser = await chromium.launch();
    const login = async () => {
      const answer = rec(await op!.request("mcp.authLogin", { serverName: T3_SERVER }));
      return {
        status: String(answer.status),
        authorizationUrl: String(answer.authorizationUrl ?? ""),
        redirectUrl: String(answer.redirectUrl ?? ""),
      };
    };
    const switchTo = (enabled: boolean) =>
      patch(op!, { mcp: { servers: { [T3_SERVER]: { enabled } } } });

    // 6. What a browser with no T3 Code session meets, a refusal there, then the fewest steps.
    const signedOut = await browser.newContext({ colorScheme: "dark" });
    const outPage = await signedOut.newPage();
    await step("a signed-out browser meets T3 Code's page", async () => {
      await openAuthorize(outPage, link.authorizationUrl);
      answers.signedOutPage = {
        ...(await readApprovalPage(outPage)),
        path: new URL(outPage.url()).pathname,
      };
    });
    await step("a refusal leaves the link unused", async () => {
      await Promise.all([
        outPage.waitForURL((url) => url.href.startsWith(link.redirectUrl), { timeout: 60_000 }),
        outPage.getByRole("button", { name: "Deny" }).click(),
      ]);
      answers.refusedLanded = await heading(outPage);
      const next = await login();
      expect(next.status === "redirect", `after a refusal the gateway answers ${next.status}`);
      expect(next.authorizationUrl === link.authorizationUrl, "a refusal used the link");
      await openAuthorize(outPage, link.authorizationUrl);
      await readApprovalPage(outPage);
    });
    await step("a signed-out browser approves with a sign-in code", async () => {
      const issued = t3(home, ["auth", "pairing", "create", "--json"]);
      expect(issued.status === 0, `t3 auth pairing create failed: ${clean(issued.out)}`);
      const credential = String(json(issued.out).credential ?? "");
      expect(credential !== "", "t3 auth pairing create gave no credential");
      await outPage.getByLabel("Sign-in code").fill(credential);
      const landed = await approveAt(outPage, level, link.redirectUrl);
      answers.signedOutApproval = { level, landed };
      expect(/connected/i.test(landed), `the gateway's page says "${landed}"`);
    });
    await signedOut.close();

    await send(`a bot's ${T3_INCLUDED_TOOL} reaches the thread`);

    // 8. T3 Code gives no refresh token, so the gateway's sign-in call always answers a link.
    await step("a signed-in gateway still answers a link", async () => {
      const next = await login();
      answers.signedInLogin = next.status;
      expect(next.status === "redirect", `the gateway answers ${next.status}`);
    });

    // 9. Switched off and on again: the same sign-in, with no new approval.
    await step("the entry is switched off and on again", async () => {
      await switchTo(false);
      await switchTo(true);
    });
    await send("the kept sign-in sends after off and on");

    // 10. A browser signed in to T3 Code, approving while the entry is off: the callback is refused.
    const owner = await browser.newContext({ colorScheme: "dark" });
    const page = await owner.newPage();
    await step("a signed-in browser meets T3 Code's page", async () => {
      await page.goto(pairingUrl);
      await until("T3 Code's session cookie", 30_000, async () =>
        (await owner.cookies()).length > 0 ? true : null,
      );
      const pending = await login();
      await openAuthorize(page, pending.authorizationUrl);
      answers.signedInPage = await readApprovalPage(page);
    });
    await step("the callback is refused while the entry is off", async () => {
      const { redirectUrl } = await login();
      await switchTo(false);
      const landed = await approveAt(page, level, redirectUrl);
      const shown = await page
        .locator("body")
        .innerText()
        .catch(() => "");
      answers.offLanded = { heading: landed, text: clean(shown.slice(0, 300)) };
      await switchTo(true);
      expect(!/connected/i.test(landed), `the gateway's page says "${landed}"`);
    });
    await send("the kept sign-in sends after a refused callback");

    // 11. A failed token exchange uses the link: the next call answers a new one.
    await step("a failed exchange uses the link", async () => {
      const used = await login();
      await page.route(
        (url) => url.href.startsWith(used.redirectUrl),
        (route) => {
          const url = new URL(route.request().url());
          url.searchParams.set("code", "not-a-code");
          return route.continue({ url: url.href });
        },
      );
      await openAuthorize(page, used.authorizationUrl);
      await readApprovalPage(page);
      const landed = await approveAt(page, level, used.redirectUrl);
      await page.unrouteAll();
      answers.failedExchangeLanded = landed;
      expect(/wasn.t completed/i.test(landed), `the gateway's page says "${landed}"`);
      const next = await login();
      expect(next.status === "redirect", `the gateway answers ${next.status}`);
      expect(next.authorizationUrl !== used.authorizationUrl, "the same link again");
    });

    // 12. The fewest steps for a person signed in to T3 Code: open the link, Approve. At
    // Supervised, below the thread's full access, T3 Code refuses the send.
    await step("a signed-in browser approves", async () => {
      const next = await login();
      await openAuthorize(page, next.authorizationUrl);
      await readApprovalPage(page);
      const landed = await approveAt(page, "Supervised", next.redirectUrl);
      answers.signedInApproval = { level: "Supervised", landed };
      expect(/connected/i.test(landed), `the gateway's page says "${landed}"`);
    });
    await owner.close();
    await step("a Supervised sign-in cannot send to a full-access thread", async () => {
      const marker = `clawtrate-${randomUUID()}`;
      const { toolResult } = await botSend(op!, threadId, marker);
      answers.supervisedSend = clean(toolResult);
      expect(toolResult.includes("runtime_mode_escalation_denied"), "T3 Code did not refuse it");
      expect(!threadTexts(home, threadId).texts.includes(marker), "the message reached the thread");
    });

    // 13. The owner's own case: the entry at an HTTPS name beyond loopback. The gateway's link is
    // at that name, a signed-out browser approves there, the return lands on the gateway, and one
    // call that runs nothing shows the gateway signed in at that name.
    const there = `${front.origin}/mcp`;
    const far = await step("the gateway asked at another name gives its link there", async () => {
      const read = await patch(op!, { mcp: { servers: { [T3_SERVER]: { url: there } } } });
      expect(rec(entryOf(read)).url === there, "the entry's address reads back differently");
      const answer = rec(
        await op!.request("mcp.authLogin", { serverName: T3_SERVER }).catch((error: unknown) => {
          answers.farLogin = {
            refused: clean(error instanceof Error ? error.message : String(error)),
            proxied: front!.seen,
            gatewayLog: logLines(join(inst.runDir, "gateway.log")),
            proxyLog: logLines(join(inst.runDir, "provider.log")),
          };
          throw error;
        }),
      );
      const authorizationUrl = String(answer.authorizationUrl ?? "");
      const redirectUrl = String(answer.redirectUrl ?? "");
      answers.farLogin = {
        status: answer.status,
        authorizationAt: clean(authorizationUrl.split("?")[0] ?? ""),
        redirectUrl: clean(redirectUrl.split("?")[0] ?? ""),
        proxied: front!.seen,
      };
      expect(answer.status === "redirect", `the link's status is ${String(answer.status)}`);
      expect(
        URL.parse(authorizationUrl)?.origin === front!.origin,
        "the link isn't at the name the gateway was asked at",
      );
      return { authorizationUrl, redirectUrl };
    });
    await step("a browser approves at the other name and the return lands", async () => {
      const context = await browser!.newContext({ colorScheme: "dark", ignoreHTTPSErrors: true });
      const farPage = await context.newPage();
      await openAuthorize(farPage, far.authorizationUrl);
      answers.farPage = await readApprovalPage(farPage);
      const issued = t3(home, ["auth", "pairing", "create", "--json"]);
      expect(issued.status === 0, `t3 auth pairing create failed: ${clean(issued.out)}`);
      await farPage.getByLabel("Sign-in code").fill(String(json(issued.out).credential ?? ""));
      const landed = await approveAt(farPage, level, far.redirectUrl);
      await context.close();
      answers.farLanded = landed;
      expect(/connected/i.test(landed), `the gateway's page says "${landed}"`);
    });
    await step("the gateway is signed in at the other name", async () => {
      const proof = await op!.request("tools.invoke", { name: T3_CHECK_TOOL });
      answers.farProof = clean(JSON.stringify(proof));
      expect(readProof(proof), "the gateway's call to T3 Code at the other name was refused");
    });
    return 0;
  } catch {
    return 1;
  } finally {
    cliLogin?.abort();
    front?.close();
    await browser?.close().catch(() => {});
    await op?.close().catch(() => {});
    if (gatewayStarted)
      spawnSync(process.execPath, [CLI, "reset", "--instance", INSTANCE], { stdio: "inherit" });
    for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
    await sleep(2_000);
    rmSync(scratch, { recursive: true, force: true });
    const result = { steps, answers };
    if (process.env.T3_CHECK_RESULT)
      writeFileSync(process.env.T3_CHECK_RESULT, `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify(result, null, 2));
  }
}

if (import.meta.main) process.exitCode = await main();
