// The link a sign-in on this computer prints: which lines give one, and how the program is started
// and read. No agent program runs: a fake child stands in for it, and every address is made up.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { setUpStarter } from "../src/agents/setup.ts";
import { SIGN_IN_LINKS } from "../src/agents/sign-in-link.ts";

const CLAUDE = "https://claude.com/cai/oauth/authorize?code=true&state=made-up-7f3c";
const CODEX =
  "https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=made-up-91d2";
const AGENTS = [
  ["claude", CLAUDE],
  ["codex", CODEX],
] as const;
const RED = "\u001B[31m";
const PLAIN = "\u001B[0m";

describe.each(AGENTS)("the link %s prints", (agent, link) => {
  const { pick } = SIGN_IN_LINKS[agent]!;

  it("#8994: is taken where it stands alone on its line, in colour or not", () => {
    for (const line of [
      link,
      `  ${link}\r`,
      `${RED}${link}${PLAIN}`,
      `\u001B[1;4m${link}\u001B[0m\r`,
    ])
      expect(pick(line)).toBe(link);
  });

  it("#8994: is none on another host, one that starts or ends like the maker's, another port or name, or without https", () => {
    const { host } = new URL(link);
    for (const other of [
      `${host}.example.com`,
      `not${host}`,
      `not-${host}`,
      `${host}:8443`,
      `someone@${host}`,
      `${host}@example.com`,
      `example.com/${host}`,
      "example.com",
      "localhost",
    ])
      expect(pick(link.replace(host, other)), other).toBeUndefined();
    expect(pick(link.replace("https:", "http:"))).toBeUndefined();
    expect(pick(link.replace("https:", "HTTP:"))).toBeUndefined();
    expect(pick(link.replace("https://", ""))).toBeUndefined();
  });

  it("#8994: is none with other text around it, or where another page of the maker's stands", () => {
    for (const line of [
      `Go to ${link}`,
      `${link} to sign in`,
      `<${link}>`,
      `"${link}"`,
      `${link} ${link}`,
      `${link}\u0007`.replace("\u0007", " \u0000x"),
      link.replace("/oauth/authorize", "/docs"),
      link.replace("/oauth/authorize", "/oauth/authorize/more"),
      "",
    ])
      expect(pick(line), line).toBeUndefined();
    expect(pick(`${link}${"a".repeat(20_000)}`)).toBeUndefined();
    // Short as printed, but too long as the address it stands for.
    expect(pick(`${link}${"é".repeat(9_000)}`)).toBeUndefined();
  });
});

it("#8994: Claude Code's link is also taken after its own words on that line, and after no others", () => {
  const { pick } = SIGN_IN_LINKS.claude!;
  expect(pick(`If the browser didn't open, visit: ${CLAUDE}`)).toBe(CLAUDE);
  expect(pick(`If the browser didn’t open, visit: ${CLAUDE}`)).toBe(CLAUDE);
  expect(pick(`If the browser didn't open, visit: https://example.com/oauth/authorize`)).toBe(
    undefined,
  );
  expect(pick(`Please visit: ${CLAUDE}`)).toBeUndefined();
  expect(pick(`Note: If the browser didn't open, visit: ${CLAUDE}`)).toBeUndefined();
});

it("#8994: Codex's link is only one that leads back to its own server on this computer", () => {
  const { pick } = SIGN_IN_LINKS.codex!;
  const back = (address: string) => {
    const url = new URL(CODEX);
    url.searchParams.set("redirect_uri", address);
    return url.href;
  };
  expect(pick(back("http://127.0.0.1:1457/auth/callback"))).toBeDefined();
  for (const other of [
    "https://example.com/auth/callback",
    "http://localhost.example.com/auth/callback",
    "http://localhost:1455/elsewhere",
    "",
  ])
    expect(pick(back(other)), other).toBeUndefined();
  // And to one place only.
  const second = encodeURIComponent("https://example.com/auth/callback");
  expect(pick(`${CODEX}&redirect_uri=${second}`)).toBeUndefined();
  expect(pick(CODEX.replace("?", `?redirect_uri=${second}&`))).toBeUndefined();
});

/** The starter over a fake spawn; what it is told to read, and its three streams. */
function started(agent: "claude" | "codex") {
  const link = SIGN_IN_LINKS[agent]!;
  const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
  const written: string[] = [];
  stdin.on("data", (data: Buffer) => written.push(data.toString("utf8")));
  const calls: { stdio: unknown; windowsHide: unknown }[] = [];
  const child = Object.assign(new EventEmitter(), {
    ...{ pid: 1, kill: () => true, stdout, stderr },
    stdin: link.takesCode ? stdin : null,
  });
  const start = setUpStarter(((_command: string, _args: string[], options: never) => {
    calls.push(options);
    return child;
  }) as never);
  const launch = { command: "/x/program", args: ["login"], cwd: "/x", env: {} };
  const program = start(launch, { pick: link.pick, input: link.takesCode });
  return { program, child, stdout, stderr, written, calls };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a sign-in's program on this computer", () => {
  it("#8994: has both its outputs read, and an input only where its page can show a code", async () => {
    const claude = started("claude");
    expect(claude.calls).toMatchObject([{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true }]);
    claude.stdout.write(`${CLAUDE}\n`);
    await claude.program.address;
    expect(claude.program.write!("made-up\n")).toBe(true);
    expect(claude.program.write!("again\n")).toBe(false);
    await settle();
    expect(claude.written).toEqual(["made-up\n"]);
    const codex = started("codex");
    expect(codex.calls).toMatchObject([{ stdio: ["ignore", "pipe", "pipe"] }]);
    expect(codex.program.write).toBeUndefined();
  });

  it.each(AGENTS)(
    "#8994: %s's link is found on either output, in two pieces and in colour, and nothing after it is taken",
    async (agent, link) => {
      for (const on of ["stdout", "stderr"] as const) {
        const one = started(agent);
        const second = link.replace("made-up", "another");
        one[on].write(`Starting…\nhttps://example.com/oauth/authorize\n${RED}${link.slice(0, 40)}`);
        await settle();
        one[on].write(`${link.slice(40)}${PLAIN}\n${second}\n`);
        expect(await one.program.address).toBe(link);
        // What comes after is still taken off the pipe, so the program never waits for a reader.
        one[on].write(`${"x".repeat(200_000)}\n${second}\n`);
        await settle();
        expect(one[on].readableLength).toBe(0);
        expect(await one.program.address).toBe(link);
      }
    },
  );

  it.each(AGENTS)(
    "#8994: how the pipe cuts %s's output never decides whether its link counts",
    async (agent, link) => {
      const long = " ".repeat(20_000);
      const much = `${"x".repeat(1_000)}\n`.repeat(70);
      for (const [text, taken] of [
        [`${long}${link}\n`, undefined],
        [`${long}\n${link}\n`, link],
        [`${much}${link}\n`, undefined],
        [`${much.slice(0, 60_000)}\n${link}\n`, link],
      ] as const)
        for (const cuts of [[], [long.length], [50, text.length - 10], [text.length - 1]]) {
          const one = started(agent);
          let from = 0;
          for (const to of [...cuts, text.length]) {
            one.stdout.write(text.slice(from, to));
            await new Promise((resolve) => setImmediate(resolve));
            from = to;
          }
          one.stdout.end();
          one.stderr.end();
          expect(await one.program.address, `${text.length} at ${cuts.join()}`).toBe(taken);
        }
    },
  );

  it("#8994: gives none once it has ended, or both its outputs have, and takes no code then", async () => {
    const ended = started("claude");
    ended.child.emit("exit", 1, null);
    expect(await ended.program.address).toBeUndefined();
    expect(ended.program.write!("made-up\n")).toBe(false);
    const closed = started("codex");
    closed.stdout.end();
    closed.stderr.end("nothing here\n");
    expect(await closed.program.address).toBeUndefined();
  });
});
