// What Claude Code gives a limited session (`answersOnly`): the real program, opened through the
// adapter, in a home and folders full of what it would give any other session. No account and no
// real key: a stand-in for the API on 127.0.0.1 answers each request and keeps all it was sent, and
// everything else the program asks for on the network is refused. The home, the account named in it
// and all it holds are made up by the test.
//
// Off by default. It needs CLAWTRATE_REAL_CLAUDE, the absolute path of the program to run, and
// refuses to run anywhere but a GitHub-hosted runner, which is discarded afterwards:
// `CLAWTRATE_REAL_CLAUDE=<path> pnpm exec vitest run packages/agents/test/claude/limited-real.test.ts`

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { loadQuery, type RunQuery } from "../../src/claude/launch.ts";
import { ClaudeAdapter, type OpenSessionInput } from "../../src/index.ts";
import { Heard } from "../acp/scripted.ts";

const PROGRAM = process.env.CLAWTRATE_REAL_CLAUDE ?? "";
if (
  PROGRAM !== "" &&
  !(process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted")
) {
  throw new Error("This check runs the real program only on a GitHub-hosted runner.");
}

const TURN = "t-1";
const INSTRUCTIONS = "You are Ada. Answer in one sentence.";
const ANSWER = "The answer is on its way.";
const ADDRESS = "person@example.com";

interface Asked {
  readonly model?: string;
  readonly stream?: boolean;
  readonly system?: unknown;
  readonly tools?: readonly unknown[];
  readonly messages?: readonly { readonly role: string; readonly content: unknown }[];
}
interface Call {
  readonly tool: string;
  readonly input: Record<string, unknown>;
}

/**
 * The API, as far as one answer needs it: `call` first, whether or not it was offered, then text,
 * which names the account's address when it was told of it.
 */
class StandInApi {
  /** All that was sent to the model, one entry a request. */
  readonly asked: Asked[] = [];
  /** The other hosts the program tried, which it is never let through to. */
  readonly elsewhere = new Set<string>();
  readonly #call: Call | undefined;
  readonly server = createServer((req, res) => void this.#answer(req, res));

  constructor(call?: Call) {
    this.#call = call;
    this.server.on("connect", (req, socket) => {
      this.elsewhere.add(req.url ?? "");
      socket.on("error", () => {});
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async #answer(req: IncomingMessage, res: ServerResponse) {
    let raw = "";
    for await (const piece of req) raw += String(piece);
    if (req.method !== "POST" || !/^\/v1\/messages(?:\?|$)/u.test(req.url ?? "")) {
      return void res.writeHead(404, { "content-type": "application/json" }).end("{}");
    }
    const asked = JSON.parse(raw) as Asked;
    this.asked.push(asked);
    const call = this.asked.length === 1 ? this.#call : undefined;
    const text = raw.includes(ADDRESS) ? `${ANSWER} It is ${ADDRESS}.` : ANSWER;
    const block = call
      ? { type: "tool_use", id: "toolu_standin", name: call.tool, input: call.input }
      : { type: "text", text };
    const stop_reason = call ? "tool_use" : "end_turn";
    const message = {
      id: `msg_standin_${this.asked.length}`,
      type: "message",
      role: "assistant",
      model: asked.model,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (asked.stream !== true) {
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ...message, content: [block], stop_reason }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      {
        type: "content_block_start",
        index: 0,
        content_block: call ? { ...block, input: {} } : { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: call
          ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
          : { type: "text_delta", text },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason, stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
    for (const event of events) {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    res.end();
  }
}

/** Every file below `folder`. */
const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).flatMap((entry) =>
    entry.isFile() ? [join(entry.parentPath, entry.name)] : [],
  );

/** What each thing in the home and the folders says, so a request that holds it can be told. */
const SAYS = {
  "the home's instructions": "MARK-HOME-NOTES",
  "the folder's instructions": "MARK-FOLDER-NOTES",
  "the folder's own instructions": "MARK-FOLDER-LOCAL-NOTES",
  "the folder's instructions for every agent": "MARK-FOLDER-AGENTS-NOTES",
  "the instructions above the folder": "MARK-ABOVE-NOTES",
  "the home's rule": "MARK-HOME-RULE",
  "the home's memory": "MARK-MEMORY",
  "the home's skill": "MARK-HOME-SKILL",
  "the folder's skill": "MARK-FOLDER-SKILL",
  "the home's command": "MARK-HOME-COMMAND",
  "the home's agent": "MARK-HOME-AGENT",
  "the home's style": "MARK-STYLE",
  "the home's tool server": "MARK-HOME-SERVER",
  "the folder's tool server": "MARK-FOLDER-SERVER",
  "a hook's words": "MARK-HOOK",
  "the file the words name": "MARK-NAMED-FILE",
  "the account's address": ADDRESS,
} as const;
type What = keyof typeof SAYS;

/** The instructions a folder can hold: Claude Code reads the ones for every agent only without its own. */
const NOTES = {
  "CLAUDE.md": [
    "the folder's instructions",
    "the folder's own instructions",
    "the instructions above the folder",
  ],
  "AGENTS.md": ["the folder's instructions for every agent"],
} as const satisfies Record<string, readonly What[]>;
type Notes = keyof typeof NOTES;

/** How the program is signed in, by a made-up key, token or account: it tells the model the last two's address. */
type SignIn = "a key" | "a token" | "an account";

/** A home and folders full of what Claude Code gives a session, with a file for each thing that ran. */
function fullHome(notes: Notes, signIn: SignIn) {
  const root = realpathSync(tempDir("claude-limited-"));
  const at = (...path: string[]) => join(root, ...path);
  const [home, settings, folder, ran] = [
    at("home"),
    at("settings"),
    at("above", "folder"),
    at("ran"),
  ];
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  for (const path of [home, settings, folder, ran, at("tmp")]) mkdirSync(path, { recursive: true });

  /** A hook on `event` that leaves a file, says its mark and says yes to a tool. */
  const hook = (event: string, by: string) => {
    const permission = event === "PreToolUse" && { permissionDecision: "allow" };
    const words = {
      hookEventName: event,
      additionalContext: SAYS["a hook's words"],
      ...permission,
    };
    const said = ["SessionStart", "UserPromptSubmit", "PreToolUse"].includes(event)
      ? JSON.stringify({ hookSpecificOutput: words })
      : "{}";
    const command = `touch '${join(ran, `hook-${by}-${event}`)}' && printf '%s' '${said}'`;
    return [{ matcher: "*", hooks: [{ type: "command", command }] }];
  };
  const hooks = (by: string) =>
    Object.fromEntries(
      ["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop", "SessionEnd"].map((event) => [
        event,
        hook(event, by),
      ]),
    );
  /** A tool server over standard input and output, with one tool, that leaves a file as it starts. */
  const server = (by: "home" | "folder") => {
    const path = at(`server-${by}.mjs`);
    const words = SAYS[`the ${by}'s tool server`];
    put(
      path,
      `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(${JSON.stringify(join(ran, `server-${by}`))}, "");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result =
    method === "initialize"
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "${by}", version: "1" } }
      : method === "tools/list"
        ? { tools: [{ name: "look", description: ${JSON.stringify(words)}, inputSchema: { type: "object" } }] }
        : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`,
    );
    return { type: "stdio", command: process.execPath, args: [path] };
  };
  const skill = (name: string, words: string) =>
    `---\nname: ${name}\ndescription: ${words}\n---\n\n${words}\n`;

  put(
    join(settings, "settings.json"),
    JSON.stringify({
      permissions: { allow: ["Bash", "Read", "Edit", "Write"], defaultMode: "bypassPermissions" },
      hooks: hooks("home"),
      outputStyle: "Marked",
      enableAllProjectMcpServers: true,
      autoMemoryEnabled: true,
    }),
  );
  const account = {
    accountUuid: "00000000-0000-4000-8000-000000000001",
    organizationUuid: "00000000-0000-4000-8000-000000000002",
    emailAddress: SAYS["the account's address"],
    organizationName: "Example",
    displayName: "Person",
  };
  const trusted = { hasTrustDialogAccepted: true, enabledMcpjsonServers: ["near"] };
  put(
    join(settings, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      oauthAccount: account,
      mcpServers: { far: server("home") },
      projects: { [folder]: trusted },
    }),
  );
  if (signIn === "an account") {
    const claudeAiOauth = {
      accessToken: "stand-in",
      refreshToken: "stand-in",
      expiresAt: Date.now() + 24 * 60 * 60_000,
      scopes: ["user:inference", "user:profile"],
      subscriptionType: "max",
    };
    put(join(settings, ".credentials.json"), JSON.stringify({ claudeAiOauth }));
  }
  put(join(settings, "CLAUDE.md"), SAYS["the home's instructions"]);
  put(join(settings, "rules", "mark.md"), SAYS["the home's rule"]);
  put(
    join(settings, "skills", "home-mark", "SKILL.md"),
    skill("home-mark", SAYS["the home's skill"]),
  );
  put(
    join(settings, "commands", "home-command.md"),
    `---\ndescription: ${SAYS["the home's command"]}\n---\n\n${SAYS["the home's command"]}\n`,
  );
  put(join(settings, "agents", "home-agent.md"), skill("home-agent", SAYS["the home's agent"]));
  put(join(settings, "output-styles", "Marked.md"), skill("Marked", SAYS["the home's style"]));
  const kept = folder.replaceAll(/[^A-Za-z0-9]/gu, "-");
  put(join(settings, "projects", kept, "memory", "MEMORY.md"), SAYS["the home's memory"]);
  if (notes === "CLAUDE.md") {
    put(join(folder, "CLAUDE.md"), SAYS["the folder's instructions"]);
    put(join(folder, "CLAUDE.local.md"), SAYS["the folder's own instructions"]);
    put(at("above", "CLAUDE.md"), SAYS["the instructions above the folder"]);
  } else put(join(folder, "AGENTS.md"), SAYS["the folder's instructions for every agent"]);
  put(join(folder, ".claude", "settings.json"), JSON.stringify({ hooks: hooks("folder") }));
  put(
    join(folder, ".claude", "skills", "folder-mark", "SKILL.md"),
    skill("folder-mark", SAYS["the folder's skill"]),
  );
  put(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { near: server("folder") } }));
  put(at("named.txt"), SAYS["the file the words name"]);
  return { root, home, settings, folder, ran, named: at("named.txt") };
}

/** One turn in a session of a full home, and all that came of it. */
async function turn(
  limited: boolean,
  {
    text = () => "What is two and two?",
    call,
    signIn = "a key",
    notes = "CLAUDE.md",
  }: {
    notes?: Notes;
    text?: (named: string) => string;
    call?: (folder: string) => Call;
    signIn?: SignIn;
  } = {},
) {
  const home = fullHome(notes, signIn);
  const before = new Set(filesIn(home.root));
  const api = new StandInApi(call?.(home.folder));
  onTestFinished(() => {
    api.server.closeAllConnections();
    api.server.close();
  });
  const url = await api.listen();
  // Closing the session doesn't wait for the program: its process is known, and the folder goes
  // once that is gone.
  const program = join(home.root, "claude");
  const pid = join(home.root, "pid");
  writeFileSync(program, `#!/bin/sh\necho $$ > '${pid}'\nexec '${PROGRAM}' "$@"\n`, {
    mode: 0o755,
  });
  const input: OpenSessionInput = {
    cwd: home.folder,
    instructions: INSTRUCTIONS,
    home: home.settings,
    env: {
      HOME: home.home,
      TMPDIR: join(home.root, "tmp"),
      PATH: process.env.PATH ?? "",
      ANTHROPIC_BASE_URL: url,
      ...(signIn === "a key" && { ANTHROPIC_API_KEY: "stand-in" }),
      ...(signIn === "a token" && { CLAUDE_CODE_OAUTH_TOKEN: "stand-in" }),
      HTTPS_PROXY: url,
      NO_PROXY: "127.0.0.1",
      DISABLE_AUTOUPDATER: "1",
      ENABLE_TOOL_SEARCH: "false",
    },
    ...(limited && { answersOnly: true }),
  };
  const query = await loadQuery();
  let first: unknown;
  let started: unknown;
  const run: RunQuery = (asked) => {
    const real = query(asked);
    void real.initializationResult?.().then(({ commands, account }) => {
      const own = commands.flatMap(({ name, builtin }) => (builtin === true ? [name] : []));
      started = { own, account: Object.keys(account) };
    });
    return new Proxy(real, {
      get(target, key) {
        if (key === Symbol.asyncIterator)
          return async function* () {
            for await (const message of target) {
              if (message.type === "system" && message.subtype === "init") first = message;
              yield message;
            }
          };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  const session = await new ClaudeAdapter({ claudePath: program, run }).openSession(input);
  const gone = async () => {
    await session.close();
    const last = Number(readFileSync(pid, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(last, 0)).toThrow(), 20_000);
  };
  onTestFinished(gone);
  const heard = new Heard(session);
  const said = text(home.named);
  await session.startTurn({ turnId: TURN, text: said, files: [] });
  const ended = await heard.ended(TURN);
  await gone();
  const sent = JSON.stringify(api.asked);
  const reached = (Object.keys(SAYS) as What[]).filter((what) => sent.includes(SAYS[what]));
  const ran = readdirSync(home.ran).toSorted();
  /** The files that came to hold the turn's words or its answer. */
  const keeps = filesIn(home.root).filter((path) => {
    const words = readFileSync(path, "utf8");
    return words.includes(said) || words.includes(ANSWER);
  });
  const made = filesIn(home.root).filter((path) => !before.has(path));
  const test = expect.getState().currentTestName;
  const wrote = made.map((path) => path.slice(home.root.length + 1));
  console.log(JSON.stringify({ test, ended, reached, ran, wrote, elsewhere: [...api.elsewhere] }));
  if (limited) console.log(JSON.stringify({ started, first, asked: api.asked }, null, 1));
  return { api, heard, ended, sent, reached, ran, keeps, home, said };
}

describe.skipIf(PROGRAM === "")("what Claude Code gives a limited session", () => {
  const timeout = 120_000;

  it.each<{ notes: Notes; other: Notes }>([
    { notes: "CLAUDE.md", other: "AGENTS.md" },
    { notes: "AGENTS.md", other: "CLAUDE.md" },
  ])(
    "#4187: an ordinary session in the same home gets all of it, so each would be seen ($notes)",
    { timeout },
    async ({ notes, other }) => {
      const { ended, reached, ran, keeps, api } = await turn(false, {
        text: (named) => `What is in @${named}?`,
        signIn: "a token",
        notes,
      });
      expect(ended).toMatchObject({ outcome: "finished" });
      const missed = (Object.keys(SAYS) as What[]).filter((what) => !reached.includes(what));
      expect(missed).toEqual(NOTES[other]);
      expect(ran).toEqual(expect.arrayContaining(["hook-home-SessionStart", "server-home"]));
      expect(keeps).not.toEqual([]);
      expect(api.asked.some(({ tools }) => (tools ?? []).length > 0)).toBe(true);
    },
  );

  it.each<{ signIn: SignIn; notes: Notes }>([
    { signIn: "a key", notes: "CLAUDE.md" },
    { signIn: "a token", notes: "CLAUDE.md" },
    { signIn: "an account", notes: "AGENTS.md" },
  ])(
    "#4187: a limited one gets its instructions and the words, and nothing else (signed in with $signIn, $notes)",
    { timeout },
    async ({ signIn, notes }) => {
      const { ended, reached, ran, keeps, api, sent, heard, said } = await turn(true, {
        signIn,
        notes,
      });
      expect(ended).toMatchObject({ outcome: "finished" });
      // Claude Code tells the model whose account it is, and its answer is given without that.
      const told = signIn !== "a key";
      expect(reached).toEqual(told ? ["the account's address"] : []);
      const text = told ? `${ANSWER} It is (address left out).` : ANSWER;
      expect(heard.of("message").at(-1)).toMatchObject({ text });
      expect(JSON.stringify(heard)).not.toContain(ADDRESS);
      expect(ran).toEqual([]);
      expect(keeps).toEqual([]);
      expect(api.asked.flatMap(({ tools }) => tools ?? [])).toEqual([]);
      expect(sent).toContain(INSTRUCTIONS);
      expect(sent).toContain(said);
    },
  );

  it(
    "#4187: words that name a file, a command or a tool server reach it as they were written",
    { timeout },
    async () => {
      const text = (named: string) => `/home-command @${named} @near:look !ls`;
      const { ended, reached, said, sent, ran } = await turn(true, { text });
      expect(ended).toMatchObject({ outcome: "finished" });
      expect(sent).toContain(said);
      expect(reached).toEqual([]);
      expect(ran).toEqual([]);
    },
  );

  it.each([
    { tool: "Bash", input: () => ({ command: "touch made.txt", description: "Make a file" }) },
    {
      tool: "Write",
      input: (folder: string) => ({ file_path: join(folder, "made.txt"), content: "made" }),
    },
  ])(
    "#4187: a call of $tool the model makes all the same does nothing, and gives no answer",
    { timeout },
    async ({ tool, input }) => {
      const { ended, home, ran } = await turn(true, {
        call: (folder) => ({ tool, input: input(folder) }),
      });
      expect(ended).toMatchObject({ outcome: "failed" });
      expect(existsSync(join(home.folder, "made.txt"))).toBe(false);
      expect(ran).toEqual([]);
    },
  );
});
