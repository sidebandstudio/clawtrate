// Kiro's and GitHub Copilot's sign-in by a page and a short code, and Copilot's own that opens its
// page. The programs are shell scripts written here that print what a real sign-in prints up to its
// code; every address and code is made up, and no account is behind any.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { printedCode, printedPage, startPrintedSignIn } from "../../src/acp/device-sign-in.ts";
import { lacksKeyStore } from "../../src/acp/key-store.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { spawnProgram } from "../../src/name.ts";
import type { DeviceSignIn, DeviceSignInStart, SignInAccount } from "../../src/index.ts";

const KIRO_PAGE = "https://view.awsapps.com/start/#/device?user_code=MADE-UPAA";
const KIRO_PRINTS = [
  "",
  "Confirm the following code in the browser",
  "Code: MADE-UPAA",
  "",
  `Open this URL: ${KIRO_PAGE}`,
];
const COPILOT_PAGE = "https://github.com/login/device";
const COPILOT_PRINTS = [`To authenticate, visit ${COPILOT_PAGE} and enter code MADE-UPBB.`];

/**
 * An adapter whose program is a script that writes down its arguments, prints `lines` on `stream`,
 * then waits for the file `go` and exits with what it holds. Asked with `account`, where given.
 */
function scripted(
  agent: AcpAgent,
  lines: readonly string[],
  { stream = 1, account }: { stream?: 1 | 2; account?: SignInAccount } = {},
) {
  const folder = tempDir("acp-sign-in-");
  const at = (name: string) => join(folder, name);
  writeFileSync(at("print"), lines.map((line) => `${line}\n`).join(""));
  const script = [
    "#!/bin/sh",
    `printf '%s' "$*" > '${at("args")}'`,
    `if IFS= read -r given; then printf 'given' > '${at("given")}'; fi`,
    `/bin/cat '${at("print")}' >&${stream}`,
    `while [ ! -e '${at("go")}' ]; do /bin/sleep 0.02; done`,
    `exit "$(/bin/cat '${at("go")}')"`,
    "",
  ].join("\n");
  writeFileSync(at(agent.program), script);
  chmodSync(at(agent.program), 0o755);
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  return {
    adapter: new AcpAdapter({ agent, version: "0.0.0-test" }),
    input: {
      env: { PATH: folder },
      cwd: folder,
      signal: stop.signal,
      ...(account === undefined ? {} : { account }),
    },
    exit: (status: number) => writeFileSync(at("go"), String(status)),
    read: (name: string) => (existsSync(at(name)) ? readFileSync(at(name), "utf8") : undefined),
  };
}

function startedOf(answer: DeviceSignInStart): DeviceSignIn {
  if (!("started" in answer)) throw new Error(`not started: ${answer.failed}`);
  onTestFinished(() => answer.started.stop());
  return answer.started;
}

describe("the printed page and code", () => {
  it("#5467: takes a page only on its own host, over https, with no user, password or port", () => {
    expect(printedPage(`Open this URL: ${KIRO_PAGE}`, "view.awsapps.com")).toBe(KIRO_PAGE);
    expect(printedPage(`visit ${COPILOT_PAGE}.`, "github.com")).toBe(COPILOT_PAGE);
    for (const other of [
      "http://github.com/login/device",
      "https://github.com.example.test/login/device",
      "https://example.test/github.com",
      "https://github.com:8443/login/device",
      "github.com/login/device",
      "",
    ])
      expect(printedPage(`visit ${other} and`, "github.com"), other).toBeUndefined();
    const page = "https://example.com/device";
    expect(printedPage(`visit ${page} and`, "example.com")).toBe(page);
    const withUser = "https://someone@example.com/device";
    expect(printedPage(`visit ${withUser} and`, "example.com")).toBeUndefined();
  });

  it("#5467: takes a code only where the program names one", () => {
    expect(printedCode("Code: MADE-UPAA")).toBe("MADE-UPAA");
    expect(printedCode("visit the page and enter code MADE-UPBB.")).toBe("MADE-UPBB");
    for (const other of ["Confirm the following code in the browser", "Code: ", "MADE-UPAA", ""])
      expect(printedCode(other), other).toBeUndefined();
  });
});

describe("the sign-in by a page and a code", () => {
  const DEVICE = "login --use-device-flow";
  for (const [agent, account, lines, args, url, code] of [
    [KIRO, "google", KIRO_PRINTS, `${DEVICE} --social google`, KIRO_PAGE, "MADE-UPAA"],
    [KIRO, "github", KIRO_PRINTS, `${DEVICE} --social github`, KIRO_PAGE, "MADE-UPAA"],
    [KIRO, "builder-id", KIRO_PRINTS, `${DEVICE} --license free`, KIRO_PAGE, "MADE-UPAA"],
    [COPILOT, undefined, COPILOT_PRINTS, "login --device-code", COPILOT_PAGE, "MADE-UPBB"],
  ] as const)
    for (const stream of [1, 2] as const)
      it(`#5467: ${agent.name}${account ? ` with ${account}` : ""} hands over its page and code, printed on output ${stream}, and completes as it ends well`, async () => {
        const program = scripted(agent, lines, {
          stream,
          ...(account === undefined ? {} : { account }),
        });
        const signIn = startedOf(await program.adapter.deviceSignIn!(program.input));
        expect({ url: signIn.url, code: signIn.code }).toEqual({ url, code });
        expect(program.read("args")).toBe(args);
        // Its input is closed from the start: nothing it asks there is ever answered.
        expect(program.read("given")).toBeUndefined();
        program.exit(0);
        await expect(signIn.ended).resolves.toBe("completed");
        await signIn.exited;
      });

  it("#5467: a program that ends with an error failed, whatever it printed", async () => {
    const lines = [...KIRO_PRINTS, "Logged in with Builder ID"];
    const program = scripted(KIRO, lines, { account: "builder-id" });
    const signIn = startedOf(await program.adapter.deviceSignIn!(program.input));
    program.exit(1);
    await expect(signIn.ended).resolves.toBe("failed");
  });

  it("#5467: Kiro names its three kinds of account and starts nothing until it is told one; Copilot has none", async () => {
    const program = scripted(KIRO, KIRO_PRINTS);
    expect(program.adapter.signInAccounts).toEqual(["google", "github", "builder-id"]);
    await expect(program.adapter.deviceSignIn!(program.input)).resolves.toEqual({
      failed: "could-not-start",
    });
    expect(program.read("args")).toBeUndefined();
    expect(scripted(COPILOT, []).adapter.signInAccounts).toBeUndefined();
  });

  it("#5467: a stop ends the program, waiting for its code or not there yet", async () => {
    const waiting = scripted(COPILOT, COPILOT_PRINTS);
    const signIn = startedOf(await waiting.adapter.deviceSignIn!(waiting.input));
    await signIn.stop();
    await signIn.exited;
    await expect(signIn.ended).resolves.toBe("failed");

    const early = scripted(COPILOT, ["Requesting a code"]);
    const stop = new AbortController();
    const answer = early.adapter.deviceSignIn!({ ...early.input, signal: stop.signal });
    stop.abort();
    await expect(answer).resolves.toEqual({ failed: "could-not-start" });
  });

  it("#5467: starts none without its program, a page on its host and a code in time", async () => {
    const missing = {
      env: { PATH: tempDir("acp-none-") },
      cwd: "/",
      signal: AbortSignal.any([]),
      account: "google",
    } as const;
    const adapter = new AcpAdapter({ agent: KIRO, version: "0.0.0-test" });
    await expect(adapter.deviceSignIn!(missing)).resolves.toEqual({ failed: "not-found" });

    const elsewhere = scripted(COPILOT, [
      "To authenticate, visit https://example.test/device and enter code MADE-UPBB",
    ]);
    const launch = {
      command: join(elsewhere.input.cwd, "copilot"),
      args: ["login"],
      cwd: elsewhere.input.cwd,
      env: elsewhere.input.env,
    };
    const { signal } = elsewhere.input;
    await expect(
      startPrintedSignIn(spawnProgram, launch, "Copilot", "github.com", signal, 200),
    ).resolves.toEqual({ failed: "could-not-start" });

    const ending = scripted(KIRO, ["error: no network"], { account: "google" });
    ending.exit(1);
    await expect(ending.adapter.deviceSignIn!(ending.input)).resolves.toEqual({
      failed: "could-not-start",
    });
  });
});

describe("the sign-in that opens its page here", () => {
  it("#5467: is Copilot's own login, never by a code; Kiro and OpenCode have none", async () => {
    const { adapter, input } = scripted(COPILOT, []);
    await expect(adapter.signInLaunch!(input)).resolves.toEqual({
      command: join(input.cwd, "copilot"),
      args: ["login"],
      cwd: input.cwd,
      env: input.env,
    });
    await expect(adapter.signInLaunch!({ ...input, away: true })).resolves.toBeUndefined();
    const of = (agent: AcpAgent) => new AcpAdapter({ agent, version: "0.0.0-test" });
    expect(of(KIRO).signInLaunch).toBeUndefined();
    expect(of(OPENCODE).signInLaunch).toBeUndefined();
    expect(of(OPENCODE).deviceSignIn).toBeUndefined();
  });
});

describe("whether a computer has a key store", () => {
  /** A stand-in for the tool that lists the names on the person's message bus. */
  const tool = (lines: readonly string[], status = 0) => {
    const path = join(tempDir("bus-"), "busctl");
    const print = lines.map((line) => `printf '%s\\n' '${line}'`);
    writeFileSync(path, ["#!/bin/sh", ...print, `exit ${status}`, ""].join("\n"));
    chmodSync(path, 0o755);
    return path;
  };
  const input = () => ({ env: {}, cwd: tempDir("bus-cwd-"), signal: AbortSignal.any([]) });
  const lacks = (path: string, platform: NodeJS.Platform = "linux") =>
    lacksKeyStore(spawnProgram, input(), platform, path);
  const OTHER = "org.freedesktop.systemd1   812 systemd";

  it("#5467: on Linux it has one by its name on the bus, running or not, and none without it or a bus", async () => {
    await expect(lacks(tool([OTHER, "org.freedesktop.secrets 901 keyring"]))).resolves.toBe(false);
    await expect(lacks(tool([OTHER, "org.freedesktop.secrets - - (activatable)"]))).resolves.toBe(
      false,
    );
    await expect(lacks(tool([OTHER, "org.freedesktop.secrets.other 1 x"]))).resolves.toBe(true);
    await expect(lacks(tool([], 1))).resolves.toBe(true);
  });

  it("#5467: it isn't said to have none on another system or where that can't be told", async () => {
    await expect(lacks(tool([OTHER]), "darwin")).resolves.toBe(false);
    await expect(lacks(join(tempDir("bus-none-"), "busctl"))).resolves.toBe(false);
    const of = (agent: AcpAgent) => new AcpAdapter({ agent, version: "0.0.0-test" });
    expect(of(COPILOT).lacksKeyStore).toBeDefined();
    expect(of(KIRO).lacksKeyStore).toBeUndefined();
  });
});
