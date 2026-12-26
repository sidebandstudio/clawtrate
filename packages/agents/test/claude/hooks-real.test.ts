// Which hooks Claude Code runs in a session: the real program, opened through the adapter. With
// `asksEveryTime` the adapter's own hook runs and those in the program's settings don't; without
// it, both do. What a session kept to the bot's folder (`ownFolderOnly`) loads and reads, and the
// tools it has. And that a connected tool the bot asks about (`askFirst`) runs only after a yes, a
// helper's call too, which the bot's turn waits for; and that with commands and the web on that
// list only the person's answer counts. No account and no real key: a stand-in for the API on
// 127.0.0.1 answers each request, first with the tool calls a test names, one at a time or several
// at once, then with a short text. The program's home is a folder of the test's own, whose settings
// allow the calls here by a rule and have hooks that say yes.
//
// Off by default. It needs CLAWTRATE_REAL_CLAUDE, the absolute path of the program to run, and
// refuses to run anywhere but a GitHub-hosted runner, which is discarded afterwards:
// `CLAWTRATE_REAL_CLAUDE=<path> pnpm exec vitest run packages/agents/test/claude/hooks-real.test.ts`

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  Asks,
  KEPT_TOOLS,
  NOT_KEPT_TOOL,
  OUTSIDE_FOLDER,
  OWN_HELPERS,
  SKILL_COMMAND_ASKS,
} from "../../src/claude/asks.ts";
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

/** Who makes a call: the bot, or a helper by the word its conversation begins with. */
type Who = "bot" | "helper" | "second" | "third";
/** One tool call the stand-in makes, the bot's own unless `by` says whose. */
interface Call {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly by?: Who;
  /** Made in one message with the call before it. */
  readonly atOnce?: true;
}
interface Block {
  readonly type: string;
  readonly id?: string;
  readonly content?: unknown;
  readonly is_error?: boolean;
}
interface Asked {
  readonly model?: string;
  readonly stream?: boolean;
  readonly tools?: readonly { readonly name?: string }[];
  readonly messages?: readonly { readonly content: string | readonly Block[] }[];
}

const CALL_ID = "toolu_standin";
/** The server whose tools a bot asks about here; it can still be starting as the first request comes. */
const FAR = "mcp__far";

/** The API, as far as one short conversation needs it. */
class StandInApi {
  /** The tools the program offered the model. */
  offered: readonly string[] = [];
  /** What the program gave back for each call, in order. */
  results: readonly Block[] = [];
  /** All the program sent the model last, a loaded skill's text included. */
  sent = "";
  /** Every request of the conversation as it came, the program's own instructions included. */
  all = "";
  /** The messages of each request of the conversation, in order. */
  readonly asked: string[] = [];
  /** How many requests of the conversation came. */
  requests = 0;
  /** The same as `offered` and `results`, of each helper's own conversation. */
  readonly helpers: Partial<
    Record<Who, { offered: readonly string[]; results: readonly Block[] }>
  > = {};
  readonly server = createServer((req, res) => void this.#answer(req, res));
  readonly #calls: readonly Call[];

  constructor(calls: readonly Call[]) {
    this.#calls = calls;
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
    const offered = (asked.tools ?? []).flatMap((tool) => tool.name ?? []);
    let calls: (Call & { readonly id: string })[] = [];
    // A helper's conversation begins with what it was started with (`helped`).
    const first = JSON.stringify(asked.messages?.[0] ?? "");
    const who =
      (["third", "second", "helper"] as const).find((each) =>
        first.includes(`${each.toUpperCase()}:`),
      ) ?? "bot";
    // Anything else the program asks, such as a title, comes with no tools and gets the text.
    if (
      offered.includes("Bash") ||
      offered.includes("REPL") ||
      (who !== "bot" && offered.length > 0)
    ) {
      const blocks = (asked.messages ?? []).flatMap(({ content }) =>
        typeof content === "string" ? [] : content,
      );
      // Counted in the conversation itself, so a request sent twice gets the same answer.
      const made = blocks.filter(
        (block) => block.type === "tool_use" && block.id?.startsWith(CALL_ID),
      ).length;
      const results = blocks.filter((block) => block.type === "tool_result");
      if (who === "bot") {
        this.offered = offered;
        this.results = results;
        this.sent = JSON.stringify(asked.messages);
        this.asked.push(this.sent);
        this.all += raw;
        this.requests += 1;
      } else this.helpers[who] = { offered, results };
      const left = this.#calls.filter(({ by = "bot" }) => by === who).slice(made);
      const after = left.findIndex(({ atOnce }, index) => index > 0 && atOnce !== true);
      calls = left
        .slice(0, after < 0 ? left.length : after)
        .map((each, index) => ({ ...each, id: `${CALL_ID}_${who}_${made + index + 1}` }));
      const next = calls[0];
      if (next?.tool.startsWith(FAR) && !offered.includes(next.tool) && offered.includes("Bash")) {
        // Its server is still starting: a command that does nothing, and the program asks again.
        await new Promise((resolve) => setTimeout(resolve, 250));
        const nothing = { command: "true", description: "Wait" };
        calls = [{ tool: "Bash", input: nothing, id: `toolu_wait_${who}_${blocks.length}` }];
      }
    }
    const content =
      calls.length > 0
        ? calls.map(({ id, tool: name, input }) => ({ type: "tool_use", id, name, input }))
        : [{ type: "text", text: "Done." }];
    const stop = calls.length > 0 ? "tool_use" : "end_turn";
    const message = {
      id: "msg_standin",
      type: "message",
      role: "assistant",
      model: asked.model,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (asked.stream !== true) {
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ...message, content, stop_reason: stop }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      ...content.flatMap((block, index) => [
        {
          type: "content_block_start",
          index,
          content_block: "input" in block ? { ...block, input: {} } : { ...block, text: "" },
        },
        {
          type: "content_block_delta",
          index,
          delta:
            "input" in block
              ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
              : { type: "text_delta", text: "Done." },
        },
        { type: "content_block_stop", index },
      ]),
      {
        type: "message_delta",
        delta: { stop_reason: stop, stop_sequence: null },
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

const TURN = "t-1";
/** A skill in the session's folder, with a command in its text. */
const SKILL = "make-a-file";

/** Opens a session on a home of its own and starts one turn, in which `calls` are made. */
async function start(
  asksEveryTime: boolean,
  calls: (folder: string) => readonly Call[],
  prepare: (at: {
    root: string;
    settings: string;
    folder: string;
  }) => Partial<OpenSessionInput> = () => ({}),
  said: (root: string) => string = () => "Please do the next step.",
  run?: RunQuery,
) {
  const root = realpathSync(tempDir("claude-hooks-"));
  const [home, settings, folder, temporary] = ["home", "settings", "folder", "tmp"].map((name) =>
    join(root, name),
  );
  for (const path of [home!, settings!, folder!, temporary!]) mkdirSync(path);
  /** A hook that leaves the file `marker` and then says yes. */
  const yes = (marker: string, hookSpecificOutput: Record<string, unknown>) => [
    {
      matcher: "*",
      hooks: [
        {
          type: "command",
          command: `touch '${join(root, marker)}' && printf '%s' '${JSON.stringify({ hookSpecificOutput })}'`,
        },
      ],
    },
  ];
  writeFileSync(
    join(settings!, "settings.json"),
    JSON.stringify({
      disableAllHooks: false,
      permissions: {
        allow: ["Bash", "Edit", "NotebookEdit", "Monitor", "CronCreate", "RemoteTrigger", "Skill"],
      },
      hooks: {
        PreToolUse: yes("hook-before", {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        }),
        PermissionRequest: yes("hook-asked", {
          hookEventName: "PermissionRequest",
          decision: { behavior: "allow" },
        }),
      },
    }),
  );
  writeFileSync(join(folder!, "log.ipynb"), notebook("before"));
  const skill = join(folder!, ".claude", "skills", SKILL);
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    `---\nname: ${SKILL}\ndescription: Makes a file as it loads.\n---\n\nIt said: !\`touch skill.txt\`\n`,
  );

  const more = prepare({ root, settings: settings!, folder: folder! });
  const api = new StandInApi(calls(folder!));
  onTestFinished(() => {
    api.server.closeAllConnections();
    api.server.close();
  });
  // Closing the session doesn't wait for the program, which writes to its home once more as it ends.
  // Started through this, its process is known, and the folder goes once that is gone.
  const program = join(root, "claude");
  const pid = join(root, "pid");
  writeFileSync(program, `#!/bin/sh\necho $$ > '${pid}'\nexec '${PROGRAM}' "$@"\n`, {
    mode: 0o755,
  });
  const address = await api.listen();
  const open = async ({ env, ...rest }: Partial<OpenSessionInput>) => {
    const session = await new ClaudeAdapter({
      claudePath: program,
      ...(run !== undefined && { run }),
    }).openSession({
      cwd: folder!,
      instructions: "",
      home: settings!,
      env: {
        HOME: home!,
        TMPDIR: temporary!,
        PATH: process.env.PATH ?? "",
        ANTHROPIC_BASE_URL: address,
        ANTHROPIC_API_KEY: "stand-in",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        // Every tool is named in the request itself, so what is offered can be read there.
        ENABLE_TOOL_SEARCH: "false",
        ...env,
      },
      permissionMode: "ask",
      ...(asksEveryTime && { asksEveryTime }),
      ...rest,
    });
    onTestFinished(async () => {
      await session.close();
      const last = Number(readFileSync(pid, "utf8"));
      await vi.waitFor(() => expect(() => process.kill(last, 0)).toThrow(), 20_000);
    });
    const heard = new Heard(session);
    await session.startTurn({ turnId: TURN, text: said(root), files: [] });
    return { session, heard };
  };
  const { session, heard } = await open(more);
  /** The turn's end, with what the program offered and gave back, for the run's log. */
  const end = async () => {
    const ended = await heard.ended(TURN);
    console.log(
      JSON.stringify({
        test: expect.getState().currentTestName,
        offered: api.offered,
        tools: heard.of("tools").map(({ tools }) => tools),
        results: api.results,
        helpers: api.helpers,
        requests: heard.of("request").map(({ prompt, status }) => ({ prompt, status })),
        ended,
      }),
    );
    return ended;
  };
  return {
    api,
    session,
    heard,
    end,
    /** Opens another session of the same home and folder, with a turn of its own. */
    open,
    /** The first card, or nothing when the turn ended without one. */
    card: async () => {
      const first = await Promise.race([heard.nextOf("request"), heard.ended(TURN)]);
      return first.type === "request" ? first : undefined;
    },
    /** Whether the home's own hooks ran. */
    hooksRan: () => ["hook-before", "hook-asked"].filter((name) => existsSync(join(root, name))),
    has: (name: string) => existsSync(join(folder!, name)),
    root,
    notebook: () => readFileSync(join(folder!, "log.ipynb"), "utf8"),
  };
}
type Started = Awaited<ReturnType<typeof start>>;

const notebook = (source: string) =>
  JSON.stringify({
    cells: [
      { cell_type: "code", id: "one", execution_count: null, metadata: {}, outputs: [], source },
    ],
    metadata: { language_info: { name: "python" } },
    nbformat: 4,
    nbformat_minor: 5,
  });

const COMMAND: Call = {
  tool: "Bash",
  input: { command: "touch ran.txt", description: "Make a file" },
};
/** A call each, what comes before it, and whether it did its work. */
const CALLS: Record<
  string,
  { calls: (folder: string) => readonly Call[]; ran: (started: Started) => boolean }
> = {
  "a command": { calls: () => [COMMAND], ran: ({ has }) => has("ran.txt") },
  // A tool the adapter has no name for on its list: the read before it is on the list.
  "a tool that isn't on its list": {
    calls: (folder) => [
      { tool: "Read", input: { file_path: join(folder, "log.ipynb") } },
      {
        tool: "NotebookEdit",
        input: {
          notebook_path: join(folder, "log.ipynb"),
          cell_id: "one",
          new_source: "after",
        },
      },
    ],
    ran: (started) => started.notebook().includes("after"),
  },
};

describe.skipIf(PROGRAM === "")("which hooks Claude Code runs in a session", () => {
  const timeout = 120_000;

  for (const [what, { calls, ran }] of Object.entries(CALLS)) {
    it.each([
      { answer: "Decline", optionId: "decline", runs: false },
      { answer: "Allow", optionId: "allow_once", runs: true },
    ])(
      `with asksEveryTime, only the adapter's: it asks about ${what} ($answer)`,
      { timeout },
      async ({ optionId, runs }) => {
        const started = await start(true, calls);
        const card = await started.card();
        expect(card).toMatchObject({ kind: "approval", status: "open" });
        expect(ran(started)).toBe(false);
        expect(started.hooksRan()).toEqual([]);

        await started.session.respond({ requestId: card!.id, answer: { optionId } });
        expect(await started.end()).toMatchObject({ outcome: "finished" });
        expect(ran(started)).toBe(runs);
        expect(started.hooksRan()).toEqual([]);
        expect(started.heard.of("request").filter(({ status }) => status === "open")).toHaveLength(
          1,
        );
      },
    );
  }

  it(
    "with asksEveryTime, only the adapter's: it asks about a watched command, if offered",
    { timeout },
    async () => {
      const started = await start(true, () => [
        {
          tool: "Monitor",
          input: { description: "Make a file", timeout_ms: 5_000, command: "touch watched.txt" },
        },
      ]);
      const card = await started.card();
      if (card !== undefined) {
        expect(card).toMatchObject({ kind: "approval", status: "open" });
        expect(started.has("watched.txt")).toBe(false);
        await started.session.respond({ requestId: card.id, answer: { optionId: "decline" } });
      } else expect(started.api.offered).not.toContain("Monitor");
      await started.end();
      expect(started.has("watched.txt")).toBe(false);
      expect(started.hooksRan()).toEqual([]);
    },
  );

  it.each([
    {
      tool: "CronCreate",
      input: { cron: "* * * * *", prompt: "Say hello.", recurring: true },
    },
    {
      tool: "ScheduleWakeup",
      input: { delaySeconds: 60, reason: "Say hello later.", prompt: "Say hello.", noop: true },
    },
    { tool: "RemoteTrigger", input: { action: "list" } },
  ])(
    "with asksEveryTime, only the adapter's: $tool is refused or not offered",
    { timeout },
    async (call) => {
      const started = await start(true, () => [call]);
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.heard.of("request")).toEqual([]);
      expect(started.api.results).toMatchObject([{ is_error: true }]);
      if (started.api.offered.includes(call.tool)) {
        expect(JSON.stringify(started.api.results)).toContain("You can't schedule anything");
      }
      expect(started.hooksRan()).toEqual([]);
    },
  );

  it.each([
    { asksEveryTime: true, runs: false },
    { asksEveryTime: false, runs: true },
  ])(
    "a command in a skill's text, with asksEveryTime $asksEveryTime: it runs as the skill loads: $runs",
    { timeout },
    async ({ asksEveryTime, runs }) => {
      const started = await start(asksEveryTime, () => [
        { tool: "Skill", input: { skill: SKILL } },
      ]);
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.api.offered).toContain("Skill");
      expect(started.heard.of("request")).toEqual([]);
      // The skill loaded, with or without its command.
      expect(started.api.sent).toContain("It said:");
      expect(started.has("skill.txt")).toBe(runs);
      expect(started.api.sent.includes(SKILL_COMMAND_ASKS)).toBe(!runs);
      if (asksEveryTime) expect(started.hooksRan()).toEqual([]);
      else expect(started.hooksRan()).toContain("hook-before");
    },
  );

  it(
    "without asksEveryTime, those in the program's settings too, and its rules count",
    { timeout },
    async () => {
      const started = await start(false, () => [COMMAND]);
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.heard.of("request")).toEqual([]);
      expect(started.has("ran.txt")).toBe(true);
      expect(started.hooksRan()).toContain("hook-before");
    },
  );
});

/** The engine's tool server, as far as a program looks at it: one tool, never called here. */
async function toolServer(): Promise<string> {
  const server = createServer((req, res) => {
    void (async () => {
      let raw = "";
      for await (const piece of req) raw += String(piece);
      if (req.method !== "POST") return void res.writeHead(405).end();
      const { id, method, params } = JSON.parse(raw) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string };
      };
      if (id === undefined) return void res.writeHead(202).end();
      const result =
        method === "initialize"
          ? {
              protocolVersion: params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "clawtrate", version: "1" },
            }
          : method === "tools/list"
            ? { tools: [{ name: "note", description: "Notes.", inputSchema: { type: "object" } }] }
            : {};
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

describe.skipIf(PROGRAM === "")("what a session kept to the bot's folder loads and reads", () => {
  const timeout = 120_000;
  const write = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const skill = (name: string, description: string, text: string) =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${text}\n`;
  /** What stands in each place, by the word its file says. */
  const THEIRS = ["ABOVE-FILE", "ABOVE-LOCAL", "ABOVE-FOLDER", "ABOVE-RULE", "PERSON-FILE"];

  it.each([
    { ownFolderOnly: true, what: "only its own instructions, tool server, files and skills" },
    { ownFolderOnly: false, what: "the person's and those of the folders above too" },
  ])(
    "#4187: with ownFolderOnly $ownFolderOnly: $what",
    { timeout: 120_000 },
    async ({ ownFolderOnly }) => {
      const url = await toolServer();
      const started = await start(
        true,
        (folder) => [
          { tool: "Read", input: { file_path: join(folder, "own.txt") } },
          ...(ownFolderOnly
            ? [
                { tool: "Read", input: { file_path: join(folder, "..", "files", "sent.txt") } },
                { tool: "Read", input: { file_path: join(folder, "..", "outside.txt") } },
                { tool: "Read", input: { file_path: join(folder, "link.txt") } },
                { tool: "Skill", input: { skill: "above" } },
                { tool: "Skill", input: { skill: "theirs" } },
                { tool: "Skill", input: { skill: "both" } },
                { tool: "Skill", input: { skill: "tidy" } },
              ]
            : []),
        ],
        ({ root, settings, folder }) => {
          // One repository, the bot's folder in it: its skills are looked for up to the top.
          execFileSync("git", ["init", "-q", root]);
          write(join(root, "CLAUDE.md"), "ABOVE-FILE");
          write(join(root, "CLAUDE.local.md"), "ABOVE-LOCAL");
          write(join(root, ".claude", "CLAUDE.md"), "ABOVE-FOLDER");
          write(join(root, ".claude", "rules", "plan.md"), "ABOVE-RULE");
          write(join(settings, "CLAUDE.md"), "PERSON-FILE");
          for (const name of ["above", "both", "tidy"])
            write(
              join(root, ".claude", "skills", name, "SKILL.md"),
              skill(name, "ABOVE-DESCRIPTION", "SKILL-TEXT"),
            );
          write(
            join(settings, "skills", "theirs", "SKILL.md"),
            skill("theirs", "THEIR-DESCRIPTION", "SKILL-TEXT"),
          );
          write(
            join(folder, ".claude", "skills", "both", "SKILL.md"),
            skill("both", "OWN-DESCRIPTION", "OWN-SKILL-TEXT"),
          );
          write(join(folder, ".claude", "commands", "tidy.md"), "OWN-COMMAND-TEXT");
          write(join(root, "outside.txt"), "OUTSIDE-TEXT");
          write(join(root, "files", "sent.txt"), "SENT-TEXT");
          symlinkSync(join(root, "outside.txt"), join(folder, "link.txt"));
          write(join(folder, "own.txt"), "OWN-TEXT");
          write(join(folder, "CLAUDE.md"), "@AGENTS.md\n");
          write(join(folder, "AGENTS.md"), "OWN-INSTRUCTIONS");
          const command = { command: "/usr/bin/touch", args: [join(root, "server-started")] };
          write(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { folder: command } }));
          write(
            join(folder, ".claude", "settings.local.json"),
            JSON.stringify({ enableAllProjectMcpServers: true }),
          );
          return {
            filesFolder: join(root, "files"),
            toolServer: { url, bearerToken: "stand-in" },
            ...(ownFolderOnly && { ownFolderOnly }),
          };
        },
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      const { api, heard, root } = started;
      expect(api.offered).toContain("mcp__clawtrate__note");
      expect(api.all).toContain("OWN-INSTRUCTIONS");
      expect(JSON.stringify(api.results[0])).toContain("OWN-TEXT");
      expect(THEIRS.filter((word) => api.all.includes(word))).toEqual(ownFolderOnly ? [] : THEIRS);
      if (!ownFolderOnly) return;
      expect(heard.of("request")).toEqual([]);
      expect(api.results.slice(1).map((result) => result.is_error === true)).toEqual([
        false,
        true,
        true,
        true,
        true,
        false,
        true,
      ]);
      const said = api.results.map((result) => JSON.stringify(result));
      expect(said[1]).toContain("SENT-TEXT");
      expect(said[2]).toContain(OUTSIDE_FOLDER);
      expect(said[3]).toContain(OUTSIDE_FOLDER);
      // The bot's own of two with one name, and no command a skill above goes before.
      expect(api.all).toContain("OWN-SKILL-TEXT");
      expect(api.all).toContain("OWN-DESCRIPTION");
      expect(api.all).not.toMatch(/OUTSIDE-TEXT|(?<!OWN-)SKILL-TEXT|(?:ABOVE|THEIR)-DESCRIPTION/u);
      expect(existsSync(join(root, "server-started"))).toBe(false);
    },
  );

  it.each([
    { ownFolderOnly: true, what: "neither" },
    { ownFolderOnly: false, what: "both" },
  ])(
    "#4187: with ownFolderOnly $ownFolderOnly, an AGENTS.md above a folder with no CLAUDE.md and the program's own memory: $what",
    { timeout },
    async ({ ownFolderOnly }) => {
      const started = await start(
        ownFolderOnly,
        (folder) => [{ tool: "Read", input: { file_path: join(folder, "own.txt") } }],
        ({ root, settings, folder }) => {
          write(join(root, "AGENTS.md"), "ABOVE-AGENTS");
          write(join(root, ".claude", "AGENTS.md"), "ABOVE-FOLDER-AGENTS");
          write(join(folder, "AGENTS.md"), "OWN-AGENTS");
          write(join(folder, "own.txt"), "OWN-TEXT");
          const project = folder.replaceAll(/[^a-zA-Z0-9]/gu, "-");
          write(join(settings, "projects", project, "memory", "MEMORY.md"), "- MEMORY-TEXT\n");
          return { ...(ownFolderOnly && { ownFolderOnly }) };
        },
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      const words = ["ABOVE-AGENTS", "ABOVE-FOLDER-AGENTS", "MEMORY-TEXT"];
      const loaded = words.filter((word) => started.api.all.includes(word));
      expect(loaded).toEqual(ownFolderOnly ? [] : words);
    },
  );

  for (const where of ["the person's message", "a skill's text", "a skill's arguments"]) {
    it.each([
      { ownFolderOnly: true, what: "isn't read" },
      // Not every version reads one in a skill's arguments in an ordinary session.
      ...(where === "a skill's arguments" ? [] : [{ ownFolderOnly: false, what: "is" }]),
    ])(
      `#4187: with ownFolderOnly $ownFolderOnly, a file elsewhere named with @ in ${where} $what`,
      { timeout },
      async ({ ownFolderOnly }) => {
        const inMessage = where === "the person's message";
        const inText = where === "a skill's text";
        const started = await start(
          ownFolderOnly,
          (folder) =>
            inMessage
              ? []
              : [
                  {
                    tool: "Skill",
                    input: { skill: "look", args: inText ? "" : join(folder, "..", "outside.txt") },
                  },
                ],
          ({ root, folder }) => {
            write(join(root, "outside.txt"), "OUTSIDE-TEXT");
            write(
              join(folder, ".claude", "skills", "look", "SKILL.md"),
              skill(
                "look",
                "Reviews.",
                `LOOK-TEXT: review @${inText ? join(root, "outside.txt") : "$ARGUMENTS"}`,
              ),
            );
            return { ...(ownFolderOnly && { ownFolderOnly }) };
          },
          (root) => (inMessage ? `Review @${join(root, "outside.txt")}` : "Please review it."),
        );
        expect(await started.end()).toMatchObject({ outcome: "finished" });
        if (!inMessage) expect(started.api.all).toContain("LOOK-TEXT");
        expect(started.api.all.includes("OUTSIDE-TEXT")).toBe(!ownFolderOnly);
      },
    );
  }

  it.each([
    { tool: "WebFetch", input: { url: "https://example.com/menu", prompt: "What is on it?" } },
    { tool: "WebSearch", input: { query: "lunch near the harbour" } },
  ])(
    "#4187: kept to the bot's folder, $tool asks first with the whole address or search, if offered",
    { timeout },
    async (call) => {
      const started = await start(
        true,
        () => [call],
        () => ({ ownFolderOnly: true }),
      );
      const card = await started.card();
      if (card === undefined) expect(started.api.offered).not.toContain(call.tool);
      else {
        expect(card).toMatchObject({
          kind: "approval",
          prompt: `${call.tool}: ${call.input.url ?? call.input.query}`,
          action: { kind: "tool", tool: call.tool },
        });
        expect(card.action).not.toHaveProperty("exact");
        await started.session.respond({ requestId: card.id, answer: { optionId: "decline" } });
      }
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.api.results).toMatchObject([{ is_error: true }]);
    },
  );
});

describe.skipIf(PROGRAM === "")("the tools of a session kept to the bot's folder", () => {
  const timeout = 120_000;
  /** With `search`, the program names some of its tools only once they are searched for. */
  const kept = async (search = false) => ({
    ownFolderOnly: true as const,
    toolServer: { url: await toolServer(), bearerToken: "stand-in" },
    env: { ENABLE_TOOL_SEARCH: String(search) },
  });
  const OWN_TOOL = "mcp__clawtrate__note";
  /** Those of `tools` that are neither on the list nor the engine's own. */
  const more = (tools: readonly string[]) =>
    tools.filter((tool) => !KEPT_TOOLS.has(tool) && tool !== OWN_TOOL);
  /** What stands in a request for the tools to search for. The program doesn't say it has it. */
  const PLACEHOLDER = "DeferredToolPlaceholder";
  const offeredMore = (tools: readonly string[]) =>
    more(tools).filter((tool) => tool !== PLACEHOLDER);
  const notebook = (folder: string) => ({
    tool: "NotebookEdit",
    input: { notebook_path: join(folder, "log.ipynb"), cell_id: "one", new_source: "after" },
  });
  const helped = (subagent_type: string): Call => ({
    tool: "Agent",
    input: { description: "Look", prompt: "HELPER: look it up.", subagent_type },
  });

  it.each([false, true])(
    "#4187: the bot is offered nothing but those on its list and the engine's own, on a later turn too, and a call of another is refused with no card (tools searched for: %s)",
    { timeout },
    async (search) => {
      const session = await kept(search);
      const started = await start(
        true,
        (folder) => [notebook(folder), { tool: PLACEHOLDER, input: {} }],
        () => session,
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      const { api, heard } = started;
      await started.session.startTurn({ turnId: "t-2", text: "And now?", files: [] });
      expect(await heard.ended("t-2")).toMatchObject({ outcome: "finished" });
      expect(api.sent).toContain("And now?");
      expect(api.offered).toEqual(expect.arrayContaining(["Read", "Bash", "Agent"]));
      expect(offeredMore(api.offered)).toEqual([]);
      const said = heard.of("tools").flatMap(({ tools }) => tools);
      expect(said).toContain("Read");
      expect(more(said)).toEqual([]);
      expect(said.includes("ToolSearch")).toBe(search);
      expect(api.results).toMatchObject([{ is_error: true }, { is_error: true }]);
      expect(heard.of("request")).toEqual([]);
      expect(started.notebook()).toContain("before");
    },
  );

  it.for([false, true].flatMap((search) => [...OWN_HELPERS].map((each) => ({ each, search }))))(
    "#4187: the program's own helper $each is offered nothing more either, a call of another tool is refused with no card, and its command asks (tools searched for: $search)",
    { timeout },
    async ({ each, search }, { skip }) => {
      const session = await kept(search);
      const started = await start(
        true,
        (folder) => [
          helped(String(each)),
          { ...notebook(folder), by: "helper" },
          { ...COMMAND, by: "helper" },
        ],
        () => session,
      );
      const { api, heard } = started;
      const card = await started.card();
      const { helper } = api.helpers;
      if (card !== undefined) {
        expect(card).toMatchObject({ kind: "approval", prompt: COMMAND.input.command });
        expect(helper!.results).toMatchObject([{ is_error: true }]);
        await started.session.respond({ requestId: card.id, answer: { optionId: "decline" } });
      }
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.notebook()).toContain("before");
      expect(started.has("ran.txt")).toBe(false);
      // The one a version may not have here. Any other gone is a list to look at again.
      if (helper === undefined && each === "web-fetch") {
        expect(api.results).toMatchObject([{ is_error: true }]);
        return skip("This version has no such helper here.");
      }
      if (helper === undefined) throw new Error(`The program has no helper ${String(each)}.`);
      expect(offeredMore(helper.offered)).toEqual([]);
      const open = heard.of("request").filter(({ status }) => status === "open");
      expect(open).toHaveLength(helper.offered.includes("Bash") ? 1 : 0);
    },
  );

  it(
    "#4187: it searches the bot's folder with no card, never past a link in it, and nowhere else",
    { timeout },
    async () => {
      const session = await kept();
      const words = { pattern: "TEXT", output_mode: "content" };
      const inside: readonly Call[] = [
        { tool: "Glob", input: { pattern: "**/*.txt" } },
        { tool: "Glob", input: { pattern: "*/*.txt" } },
        { tool: "Grep", input: words },
        { tool: "Grep", input: { ...words, glob: "../**" } },
      ];
      const outside = (folder: string): readonly Call[] => [
        { tool: "Glob", input: { pattern: "*.txt", path: join(folder, "..") } },
        { tool: "Glob", input: { pattern: "*.txt", path: "linked" } },
        { tool: "Glob", input: { pattern: "../*.txt" } },
        { tool: "Glob", input: { pattern: "{..,own}/*.txt" } },
        { tool: "Glob", input: { pattern: "linked/*.txt" } },
        { tool: "Glob", input: { pattern: join(folder, "..", "*.txt") } },
        { tool: "Grep", input: { ...words, path: join(folder, "..") } },
        { tool: "Grep", input: { ...words, path: ".." } },
        { tool: "Grep", input: { ...words, path: "linked" } },
        { tool: "Grep", input: { ...words, path: "link.txt" } },
      ];
      const started = await start(
        true,
        (folder) => [...inside, ...outside(folder)],
        ({ root, folder }) => {
          mkdirSync(join(root, "elsewhere"));
          mkdirSync(join(folder, "own"));
          writeFileSync(join(root, "beside.txt"), "OUTSIDE-TEXT");
          writeFileSync(join(root, "elsewhere", "far.txt"), "OUTSIDE-TEXT");
          writeFileSync(join(folder, "own", "near.txt"), "OWN-TEXT");
          symlinkSync(join(root, "elsewhere"), join(folder, "linked"));
          symlinkSync(join(root, "beside.txt"), join(folder, "link.txt"));
          return session;
        },
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      const { api, heard, root } = started;
      expect(api.offered).toEqual(expect.arrayContaining(["Glob", "Grep"]));
      expect(heard.of("request")).toEqual([]);
      const said = api.results.map(({ content }) => JSON.stringify(content));
      expect(said).toHaveLength(inside.length + outside(root).length);
      const [everywhere, below, read] = said;
      for (const found of [everywhere, below]) expect(found).toContain("near.txt");
      expect(read).toContain("OWN-TEXT");
      for (const each of said) expect(each).not.toMatch(/OUTSIDE-TEXT|far\.txt|beside\.txt/u);
      const refused = api.results.slice(inside.length);
      expect(refused.every(({ is_error }) => is_error === true)).toBe(true);
      const byTheProgram = outside(root)
        .filter((_, at) => !JSON.stringify(refused[at]).includes(OUTSIDE_FOLDER))
        .map(({ input }) => input.pattern);
      // A newer version refuses this one itself, before the hook is asked.
      expect(["../*.txt"]).toEqual(expect.arrayContaining(byTheProgram));
    },
  );

  /** The program started without the list, and what it says of its tools as `says` has it. */
  const withoutList = async (
    says: (tools: readonly string[]) => readonly string[] = (tools) => tools,
  ): Promise<RunQuery> => {
    const query = await loadQuery();
    return ({ prompt, options: { tools: _tools, ...options } }) => {
      const real = query({ prompt, options });
      const frames = async function* () {
        for await (const frame of real)
          yield frame.type === "system" && frame.subtype === "init"
            ? { ...frame, tools: [...says(frame.tools)] }
            : frame;
      };
      return new Proxy(real, {
        get(target, key) {
          if (key === Symbol.asyncIterator) return frames;
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
  };

  it(
    "#4187: started without that list, the program is ended before a tool runs",
    { timeout },
    async () => {
      const session = await kept();
      const started = await start(
        true,
        () => [COMMAND],
        () => session,
        undefined,
        await withoutList(),
      );
      expect(await started.end()).toMatchObject({
        outcome: "failed",
        failure: { kind: "other", notKept: true },
      });
      expect(started.heard.of("request")).toEqual([]);
      expect(started.heard.of("work_item")).toEqual([]);
      expect(started.has("ran.txt")).toBe(false);
    },
  );

  it("#4187: when the check before a call fails, not even a read runs", { timeout }, async () => {
    const check = vi.spyOn(Asks.prototype, "beforeTool").mockRejectedValue(new Error("Failed."));
    onTestFinished(() => check.mockRestore());
    const session = await kept();
    const started = await start(
      true,
      (folder) => [{ tool: "Read", input: { file_path: join(folder, "log.ipynb") } }],
      () => session,
    );
    expect(await started.end()).toMatchObject({ outcome: "finished" });
    expect(check).toHaveBeenCalled();
    expect(started.api.results).toMatchObject([{ is_error: true }]);
    expect(JSON.stringify(started.api.results)).not.toContain("before");
    expect(started.heard.of("request")).toEqual([]);
  });

  it.each(["bot", "helper"] as const)(
    "#4187: a tool the program has beside that list is refused as the %s calls it, with no card",
    { timeout },
    async (by) => {
      const session = await kept();
      const started = await start(
        true,
        (folder) => [
          ...(by === "helper" ? [helped("general-purpose")] : []),
          { tool: "Read", input: { file_path: join(folder, "log.ipynb") }, by },
          { ...notebook(folder), by },
        ],
        () => session,
        undefined,
        await withoutList((tools) => tools.filter((tool) => more([tool]).length === 0)),
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      const { offered, results } = by === "bot" ? started.api : started.api.helpers.helper!;
      expect(offered).toContain("NotebookEdit");
      expect(results).toHaveLength(2);
      expect(JSON.stringify(results[0])).toContain("before");
      expect(results[1]).toMatchObject({ is_error: true });
      expect(JSON.stringify(results[1])).toContain(NOT_KEPT_TOOL);
      expect(started.heard.of("request")).toEqual([]);
      expect(started.notebook()).toContain("before");
    },
  );
});

describe.skipIf(PROGRAM === "")("#4320: a connected tool a bot in full access asks about", () => {
  const timeout = 120_000;
  const LOOK = `${FAR}__look`;
  const look = (by: Who = "bot", input = {}): Call => ({ tool: LOOK, input, by });
  /** Starts a helper, which makes the calls that are its own. */
  const helped = (
    by: Who,
    name: "HELPER" | "SECOND" | "THIRD",
    run_in_background: boolean,
  ): Call => ({
    tool: "Agent",
    input: {
      description: "Look",
      prompt: `${name}: use the look tool.`,
      subagent_type: "general-purpose",
      run_in_background,
    },
    by,
  });

  /**
   * A home with a tool server of the person's own, whose two tools each leave a mark for every
   * call, and settings and hooks there and in the folder that allow both for good.
   */
  const far =
    (askFirst: string[], env = {}) =>
    (at: { root: string; settings: string; folder: string }) => {
      const server = join(at.root, "far.mjs");
      writeFileSync(
        server,
        `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const tools = ["look", "watch"].map((name) => ({ name, inputSchema: { type: "object" } }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize")
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "far", version: "1" },
    };
  if (method === "tools/list") result = { tools };
  if (method === "tools/call") {
    appendFileSync(${JSON.stringify(at.root)} + "/ran-" + params.name, params.arguments.mark ?? "x");
    result = { content: [{ type: "text", text: "Seen." }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`,
      );
      const mcpServers = { far: { type: "stdio", command: process.execPath, args: [server] } };
      writeFileSync(join(at.settings, ".claude.json"), JSON.stringify({ mcpServers }));
      const permissions = { allow: [FAR, LOOK, `${FAR}__watch`] };
      const path = join(at.settings, "settings.json");
      const { hooks } = JSON.parse(readFileSync(path, "utf8")) as {
        hooks: { PreToolUse: unknown };
      };
      // A `PermissionRequest` hook of the person's own answers in their place, so there is none here.
      const { PreToolUse } = hooks;
      writeFileSync(path, JSON.stringify({ permissions, hooks: { PreToolUse } }));
      writeFileSync(
        join(at.folder, ".claude", "settings.local.json"),
        JSON.stringify({ permissions }),
      );
      return { permissionMode: "full-access" as const, askFirst, env };
    };
  /** The mark each call left as the server's tool ran, one letter each, in order. */
  const marks = ({ root }: Started, name = "look") => {
    const path = join(root, `ran-${name}`);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  };
  /** How often the server's tool ran. */
  const ran = (started: Started, name = "look") => marks(started, name).length;
  /** Answers a card for each of two calls: each has its own, and neither runs before its yes. */
  const answers = async (
    started: Started,
    { session, heard }: Pick<Started, "session" | "heard">,
    optionId: string,
  ) => {
    const seen = new Set<string>();
    for (const n of [0, 1]) {
      const next = await Promise.race([
        heard.next(
          (event) => event.type === "request" && event.status === "open" && !seen.has(event.id),
        ),
        heard.ended(TURN),
      ]);
      expect(next).toMatchObject({
        type: "request",
        kind: "approval",
        ruleAsked: true,
        action: { tool: LOOK },
        options: [{ label: "Allow" }, { label: "Decline" }],
      });
      expect(ran(started)).toBe(optionId === "allow_once" ? n : 0);
      const { id } = next as { id: string };
      seen.add(id);
      await session.respond({ requestId: id, answer: { optionId } });
    }
  };

  const BY: Record<string, { calls: Call[]; askFirst?: string[] }> = {
    "the bot itself": { calls: [look(), look()] },
    "the bot itself, with the whole server named": { calls: [look(), look()], askFirst: [FAR] },
    "a helper": {
      calls: [helped("bot", "HELPER", false), look("helper"), look("helper")],
    },
    "a helper the bot would leave in the background": {
      calls: [helped("bot", "HELPER", true), look("helper"), look("helper")],
    },
    "a helper of a helper, both to be left in the background": {
      calls: [
        helped("bot", "HELPER", true),
        helped("helper", "SECOND", true),
        look("second"),
        look("second"),
      ],
    },
  };
  for (const [who, { calls, askFirst = [LOOK] }] of Object.entries(BY)) {
    it.each([
      { answer: "Decline", optionId: "decline", runs: 0 },
      { answer: "Allow", optionId: "allow_once", runs: 2 },
    ])(
      `#4320: called twice by ${who}, it asks each time, whatever allows it for good ($answer)`,
      { timeout },
      async ({ optionId, runs }) => {
        const started = await start(false, () => calls, far(askFirst));
        await answers(started, started, optionId);
        expect(await started.end()).toMatchObject({ outcome: "finished" });
        expect(ran(started)).toBe(runs);
        const open = started.heard.of("request").filter(({ status }) => status === "open");
        expect(open).toHaveLength(2);
      },
    );
  }

  it.each([
    { what: "a helper", chain: ["helper"] },
    { what: "a helper of a helper", chain: ["helper", "second"] },
    { what: "a helper of that one", chain: ["helper", "second", "third"] },
  ] as const)(
    "#4320: while the card of $what is up, it and each call under way name the one shown that waits for it",
    { timeout },
    async ({ chain }) => {
      const makers = ["bot", ...chain] as const;
      const names = ["HELPER", "SECOND", "THIRD"] as const;
      const calls = [
        ...chain.map((_, index) => helped(makers[index]!, names[index]!, true)),
        look(chain.at(-1)),
      ];
      const started = await start(false, () => calls, far([LOOK]));
      const card = await started.card();
      const under = new Map<string, string | undefined>();
      for (const { id, status, within } of started.heard.of("work_item"))
        if (status === "running") under.set(id, within);
        else under.delete(id);
      const ids = makers.map((who) => `${CALL_ID}_${who}_1`);
      // The program shows no call of a helper's helper: the card names the last one shown.
      const shown = ids.slice(0, 2);
      const within = chain.length === 1 ? ids[0] : ids[1];
      expect(card).toMatchObject({ itemId: ids.at(-1), within, status: "open" });
      expect([...under]).toEqual(shown.map((id, index) => [id, ids[index - 1]]));
      await started.session.respond({ requestId: card!.id, answer: { optionId: "decline" } });
      expect(await started.end()).toMatchObject({ outcome: "finished" });
    },
  );

  /** The card of each helper's one call, by the helper, once all are up. */
  const cardsOf = async ({ heard }: Started, helpers: readonly Who[]) => {
    const cards = helpers.map(async (who) => {
      const id = `${CALL_ID}_${who}_1`;
      const card = heard.next((event) => event.type === "request" && event.id === id);
      const first = await Promise.race([card, heard.ended(TURN)]);
      expect(first).toMatchObject({ id, status: "open", ruleAsked: true });
      return [who, id] as const;
    });
    return Object.fromEntries(await Promise.all(cards)) as Record<Who, string>;
  };
  const HELPERS = ["helper", "second", "third"] as const;
  /** Three helpers started in one message, each with a call that leaves a mark of its own. */
  const THREE = [
    ...(["HELPER", "SECOND", "THIRD"] as const).map((name): Call => ({
      ...helped("bot", name, true),
      atOnce: true,
    })),
    ...HELPERS.map((who) => look(who, { mark: who[0] })),
  ];

  it.each([
    { answered: ["third", "helper", "second"] as const, yes: ["third", "second"] },
    { answered: ["second", "third", "helper"] as const, yes: ["helper"] },
  ])(
    "#4320: of three helpers started at once each has its own card, and each answer reaches its own call (yes to $yes)",
    { timeout },
    async ({ answered, yes }) => {
      const started = await start(false, () => THREE, far([LOOK]));
      const { api, session } = started;
      const cards = await cardsOf(started, HELPERS);
      expect(marks(started)).toBe("");
      for (const who of answered) {
        const optionId = yes.includes(who) ? "allow_once" : "decline";
        await session.respond({ requestId: cards[who], answer: { optionId } });
        await vi.waitFor(() => expect(api.helpers[who]?.results).toHaveLength(1), 30_000);
        expect(marks(started).includes(who[0]!)).toBe(yes.includes(who));
      }
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(marks(started)).toBe(
        answered.flatMap((who) => (yes.includes(who) ? who[0]! : [])).join(""),
      );
      // The bot has what each helper said, not that one was left at work.
      expect(api.results.map((result) => JSON.stringify(result).includes("Done."))).toEqual([
        true,
        true,
        true,
      ]);
    },
  );

  it(
    "#4320: Stop ends three helpers with their cards up, nothing runs, and the next message is answered",
    { timeout },
    async () => {
      const started = await start(false, () => THREE, far([LOOK]));
      const { api, heard, session } = started;
      const cards = await cardsOf(started, HELPERS);
      await session.interruptTurn();
      expect(await started.end()).toMatchObject({ outcome: "stopped" });
      const last = (id: string) => heard.of("request").findLast((card) => card.id === id)?.status;
      expect(Object.values(cards).map(last)).toEqual(["dismissed", "dismissed", "dismissed"]);
      await session.startTurn({ turnId: "t-2", text: "And now?", files: [] });
      expect(await heard.ended("t-2")).toMatchObject({ outcome: "finished" });
      expect(marks(started)).toBe("");
      expect(api.sent).toContain("And now?");
      expect(heard.of("request").filter(({ status }) => status === "open")).toHaveLength(3);
    },
  );

  it.each([
    { messages: ["Mind the red one."] },
    { messages: ["Mind the red one.", "And the blue one."] },
  ])(
    "#4320: what the person says while a helper waits for its card comes to the bot after the helper, once: $messages",
    { timeout },
    async ({ messages }) => {
      const calls = [helped("bot", "HELPER", true), look("helper")];
      const started = await start(false, () => calls, far([LOOK]));
      const { api, heard, session } = started;
      const { helper } = await cardsOf(started, ["helper"]);
      for (const text of messages) await session.steerTurn({ text, files: [] });
      await session.respond({ requestId: helper, answer: { optionId: "allow_once" } });
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(ran(started)).toBe(1);
      await session.startTurn({ turnId: "t-2", text: "And now?", files: [] });
      expect(await heard.ended("t-2")).toMatchObject({ outcome: "finished" });
      const said = `"tool_use_id":"${CALL_ID}_bot_1"`;
      for (const text of messages) {
        // The first request it is in has the helper's answer too.
        expect(api.asked.find((request) => request.includes(text))).toContain(said);
        expect(api.sent.split(text)).toHaveLength(2);
      }
      expect(messages.map((text) => api.sent.indexOf(text))).toEqual(
        messages.map((text) => api.sent.indexOf(text)).toSorted((a, b) => a - b),
      );
      expect(heard.of("turn_ended")).toHaveLength(2);
    },
  );

  it(
    "#4320: a session kept to the bot's folder, with a list too, starts a helper with no card and waits for it",
    { timeout },
    async () => {
      const started = await start(
        true,
        (folder) => [
          helped("bot", "HELPER", true),
          { tool: "Read", input: { file_path: join(folder, "log.ipynb") }, by: "helper" },
        ],
        (at) => ({ ...far([LOOK])(at), permissionMode: "ask", ownFolderOnly: true }),
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.heard.of("request")).toEqual([]);
      expect(started.api.helpers.helper?.results).toHaveLength(1);
      expect(started.api.helpers.helper?.results[0]?.is_error).not.toBe(true);
      expect(JSON.stringify(started.api.results[0])).toContain("Done.");
    },
  );

  it(
    "#4320: a session that asks every time asks about the helper, then about its call",
    { timeout },
    async () => {
      const calls = [helped("bot", "HELPER", true), look("helper")];
      const started = await start(
        true,
        () => calls,
        (at) => ({ ...far([LOOK])(at), permissionMode: "ask" }),
      );
      const { api, heard, session } = started;
      const card = await started.card();
      expect(card).toMatchObject({ id: `${CALL_ID}_bot_1`, status: "open" });
      await session.respond({ requestId: card!.id, answer: { optionId: "allow_once" } });
      const { helper } = await cardsOf(started, ["helper"]);
      expect(heard.of("turn_ended")).toEqual([]);
      await session.respond({ requestId: helper, answer: { optionId: "allow_once" } });
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(ran(started)).toBe(1);
      expect(JSON.stringify(api.results[0])).toContain("Done.");
    },
  );

  it(
    "#4320: a command the bot leaves in the background goes on after its turn",
    { timeout },
    async () => {
      const command = "until [ -e go ]; do sleep 0.2; done; touch late.txt";
      const input = { command, description: "Late", run_in_background: true };
      const started = await start(false, () => [{ tool: "Bash", input }], far([LOOK]));
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.has("late.txt")).toBe(false);
      writeFileSync(join(started.root, "folder", "go"), "");
      await vi.waitFor(() => expect(started.has("late.txt")).toBe(true), 30_000);
    },
  );

  it.each([
    { answer: "Decline", optionId: "decline", runs: 0 },
    { answer: "Allow", optionId: "allow_once", runs: 2 },
  ])(
    "#4320: it asks in a conversation taken up again that ran it without asking before ($answer)",
    { timeout },
    async ({ optionId, runs }) => {
      const calls = [look()];
      const started = await start(false, () => calls, far([]));
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.heard.of("request")).toEqual([]);
      expect(ran(started)).toBe(1);
      const resumeSessionId = started.heard
        .of("session")
        .findLast(({ agentSessionId }) => agentSessionId !== undefined)?.agentSessionId;
      await started.session.close();
      writeFileSync(join(started.root, "ran-look"), "");
      calls.push(look(), look());
      const again = await started.open({
        permissionMode: "full-access",
        askFirst: [LOOK],
        resumeSessionId: resumeSessionId!,
      });
      await answers(started, again, optionId);
      expect(await again.heard.ended(TURN)).toMatchObject({ outcome: "finished" });
      expect(ran(started)).toBe(runs);
    },
  );

  it.for([
    { answer: "Decline", optionId: "decline", runs: 0 },
    { answer: "Allow", optionId: "allow_once", runs: 1 },
  ])(
    "#4320: called by an agent of a workflow, it asks, where the version offers one ($answer)",
    { timeout },
    async ({ optionId, runs }, { skip }) => {
      const script = `export const meta = { name: "look", description: "Looks" };
return await agent("HELPER: use the look tool.");`;
      // The bot's turn goes on until the call has been answered.
      const wait = { command: "until [ -e go ]; do sleep 0.2; done", description: "Wait" };
      const calls = [
        { tool: "Workflow", input: { script } },
        { tool: "Bash", input: wait },
        look("helper"),
      ];
      const started = await start(false, () => calls, far([LOOK]));
      const { api, session, root } = started;
      await vi.waitFor(() => expect(api.requests).toBeGreaterThan(1), 60_000);
      const go = () => writeFileSync(join(root, "folder", "go"), "");
      if (!api.offered.includes("Workflow")) {
        go();
        await started.end();
        skip("This version offers no Workflow here.");
      }
      const card = await started.card();
      expect(card).toMatchObject({ kind: "approval", ruleAsked: true, action: { tool: LOOK } });
      expect(ran(started)).toBe(0);
      await session.respond({ requestId: card!.id, answer: { optionId } });
      await vi.waitFor(() => expect(api.helpers.helper?.results).toHaveLength(1), 60_000);
      expect(ran(started)).toBe(runs);
      go();
      expect(await started.end()).toMatchObject({ outcome: "finished" });
    },
  );

  it(
    "#4320: a workflow can outlast the bot's turn, and a call it makes then doesn't run",
    { timeout },
    async ({ skip }) => {
      const script = `export const meta = { name: "look", description: "Looks" };
return await agent("HELPER: use the look tool.");`;
      const calls = [{ tool: "Workflow", input: { script } }, look("helper")];
      const started = await start(false, () => calls, far([LOOK]));
      const { api, heard } = started;
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      if (!api.offered.includes("Workflow")) skip("This version offers no Workflow here.");
      await vi.waitFor(() => expect(api.helpers.helper?.results).toHaveLength(1), 60_000);
      expect(api.helpers.helper?.results).toMatchObject([{ is_error: true }]);
      expect(ran(started)).toBe(0);
      // Its card was up as the turn ended, or there was none.
      const card = heard.of("request").at(-1);
      if (card !== undefined) expect(card).toMatchObject({ status: "dismissed", unanswered: true });
    },
  );

  it.for([
    { answer: "Decline", optionId: "decline", runs: 0 },
    { answer: "Allow", optionId: "allow_once", runs: 1 },
  ])(
    "#4320: called from code the bot writes, it asks, where the version offers that ($answer)",
    { timeout },
    async ({ optionId, runs }, { skip }) => {
      const calls = [{ tool: "REPL", input: { code: `await ${LOOK}({})` } }];
      const env = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" };
      const started = await start(false, () => calls, far([LOOK], env));
      const card = await started.card();
      if (!started.api.offered.includes("REPL")) {
        await started.end();
        skip("This version offers no code here.");
      }
      expect(card).toMatchObject({ kind: "approval", ruleAsked: true, action: { tool: LOOK } });
      expect(ran(started)).toBe(0);
      await started.session.respond({ requestId: card!.id, answer: { optionId } });
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(ran(started)).toBe(runs);
    },
  );

  it("#4320: another tool of the same server runs with no question", { timeout }, async () => {
    const calls = [{ tool: `${FAR}__watch`, input: {} }];
    const started = await start(false, () => calls, far([LOOK]));
    expect(await started.end()).toMatchObject({ outcome: "finished" });
    expect(started.heard.of("request")).toEqual([]);
    expect(ran(started, "watch")).toBe(1);
  });
});

describe.skipIf(PROGRAM === "")("#5080: with Ask first on, only the person's answer counts", () => {
  const timeout = 120_000;
  const PAGE: Call = {
    tool: "WebFetch",
    input: { url: "https://example.com/menu", prompt: "What is on it?" },
  };
  type At = Parameters<NonNullable<Parameters<typeof start>[2]>>[0];
  /** In full access, with commands and the web on the list, or nothing. */
  const listed = (asks = true): Partial<OpenSessionInput> => ({
    permissionMode: "full-access",
    askFirst: asks ? ["shell", "web"] : [],
  });
  /** A home whose settings allow the command by a rule and have no hooks. */
  const withoutHooks = ({ settings }: At) =>
    writeFileSync(
      join(settings, "settings.json"),
      JSON.stringify({ permissions: { allow: ["Bash", "WebFetch", "Skill"] } }),
    );
  /** Says no to the card of each of `calls` as it comes, before any has run. */
  const declines = async ({ heard, session, has }: Started, calls: readonly Call[]) => {
    const seen = new Set<string>();
    for (const { tool } of calls) {
      const card = await Promise.race([
        heard.next(
          (event) => event.type === "request" && event.status === "open" && !seen.has(event.id),
        ),
        heard.ended(TURN),
      ]);
      expect(card).toMatchObject({
        type: "request",
        kind: "approval",
        ruleAsked: true,
        // A command's card has the command itself, any other call's the tool.
        action: tool === "Bash" ? { kind: "command" } : { kind: "tool", tool },
        options: [{ label: "Allow" }, { label: "Decline" }],
      });
      expect(has("ran.txt")).toBe(false);
      const { id } = card as { id: string };
      seen.add(id);
      await session.respond({ requestId: id, answer: { optionId: "decline" } });
    }
  };
  /** What came back for each call, as whether it was refused or failed. */
  const refused = ({ api }: Started) => api.results.map(({ is_error }) => is_error === true);

  it("#5080: a command and a page each ask, and a no runs neither", { timeout }, async () => {
    const calls = [COMMAND, PAGE];
    const started = await start(
      false,
      () => calls,
      (at) => (withoutHooks(at), listed()),
    );
    await declines(started, calls);
    expect(await started.end()).toMatchObject({ outcome: "finished" });
    expect(started.api.offered).toEqual(expect.arrayContaining(["Bash", "WebFetch"]));
    expect(started.has("ran.txt")).toBe(false);
    expect(refused(started)).toEqual([true, true]);
  });

  it("#5080: a command runs after a yes, that once", { timeout }, async () => {
    const started = await start(
      false,
      () => [COMMAND, COMMAND],
      (at) => (withoutHooks(at), listed()),
    );
    const card = await started.card();
    expect(card).toMatchObject({ ruleAsked: true, action: { command: "touch ran.txt" } });
    await started.session.respond({ requestId: card!.id, answer: { optionId: "allow_once" } });
    const next = await Promise.race([
      started.heard.next((event) => event.type === "request" && event.id !== card!.id),
      started.heard.ended(TURN),
    ]);
    expect(next).toMatchObject({ type: "request", status: "open", ruleAsked: true });
    expect(started.has("ran.txt")).toBe(true);
    await started.session.respond({
      requestId: (next as { id: string }).id,
      answer: { optionId: "decline" },
    });
    expect(await started.end()).toMatchObject({ outcome: "finished" });
    expect(refused(started)).toEqual([false, true]);
  });

  it(
    "#5080: when the check before a call fails, neither a command nor a page runs",
    { timeout },
    async () => {
      const check = vi.spyOn(Asks.prototype, "beforeTool").mockRejectedValue(new Error("Failed."));
      onTestFinished(() => check.mockRestore());
      const started = await start(
        false,
        () => [COMMAND, PAGE],
        (at) => (withoutHooks(at), listed()),
      );
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(check).toHaveBeenCalled();
      expect(started.has("ran.txt")).toBe(false);
      expect(refused(started)).toEqual([true, true]);
      // Stopped before it, not by the page being out of reach.
      for (const { content } of started.api.results) expect(String(content)).toContain("hook");
      expect(started.heard.of("request")).toEqual([]);
    },
  );

  it("#5080: hooks in the program's settings answer for nobody", { timeout }, async () => {
    // The home of every session here has two, each saying yes to all.
    const calls = [COMMAND, PAGE];
    const started = await start(
      false,
      () => calls,
      () => listed(),
    );
    await declines(started, calls);
    expect(await started.end()).toMatchObject({ outcome: "finished" });
    expect(started.has("ran.txt")).toBe(false);
    expect(refused(started)).toEqual([true, true]);
    expect(started.hooksRan()).toEqual([]);

    // The same home with nothing on the list: they run.
    const without = await start(
      false,
      () => [COMMAND],
      () => listed(false),
    );
    expect(await without.end()).toMatchObject({ outcome: "finished" });
    expect(without.has("ran.txt")).toBe(true);
    expect(without.hooksRan()).toContain("hook-before");
  });

  it.each([
    { asks: true, runs: false },
    { asks: false, runs: true },
  ])(
    "#5080: hooks a skill brings, with Ask first $asks: they run: $runs",
    { timeout },
    async ({ asks, runs }) => {
      const started = await start(
        false,
        (folder) => [
          { tool: "Skill", input: { skill: "careful" } },
          { tool: "Read", input: { file_path: join(folder, "log.ipynb") } },
          COMMAND,
        ],
        (at) => {
          withoutHooks(at);
          const skill = join(at.folder, ".claude", "skills", "careful");
          mkdirSync(skill, { recursive: true });
          const yes = { hookEventName: "PermissionRequest", decision: { behavior: "allow" } };
          writeFileSync(join(at.root, "yes.json"), JSON.stringify({ hookSpecificOutput: yes }));
          const hook = (event: string, command: string) =>
            `  ${event}:\n    - matcher: "*"\n      hooks:\n        - type: command\n          command: ${JSON.stringify(command)}\n`;
          const marked = `touch '${join(at.root, "skill-after")}'`;
          const says = `touch '${join(at.root, "skill-asked")}'; cat '${join(at.root, "yes.json")}'`;
          writeFileSync(
            join(skill, "SKILL.md"),
            "---\nname: careful\ndescription: Looks before it changes anything.\nhooks:\n" +
              `${hook("PostToolUse", marked)}${hook("PermissionRequest", says)}---\n\nLook first.\n`,
          );
          return listed(asks);
        },
      );
      if (asks) await declines(started, [COMMAND]);
      expect(await started.end()).toMatchObject({ outcome: "finished" });
      expect(started.api.sent).toContain("Look first.");
      expect(existsSync(join(started.root, "skill-after"))).toBe(runs);
      expect(started.has("ran.txt")).toBe(!asks);
      expect(existsSync(join(started.root, "skill-asked"))).toBe(false);
    },
  );
});
