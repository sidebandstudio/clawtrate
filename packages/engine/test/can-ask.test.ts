// What a bot is offered to ask about before each use (#4320), against what `bot.update` takes, on
// every agent program and wherever it works: a call here, no turn and no program.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentAdapter,
  type AgentCapabilities,
  ASK_FIRST_TOOLS,
  type BotRules,
  RULES_ENFORCED,
  ruleStatuses,
  ScriptedAgent,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askStatus, canAsk } from "../src/bots/can-ask.ts";
import { botUpdate } from "../src/bots/record.ts";
import { notGivenTo } from "../src/tools/server.ts";
import type * as Frames from "../src/wire/frames.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

// Copilot is not offered in a build yet; its bots are asked about here all the same.
vi.mock("../src/wire/frames.ts", async (actual) => ({
  ...(await actual<typeof Frames>()),
  isOffered: () => true,
}));

type Says = Partial<AgentCapabilities>;
const own = (tool: string) => `mcp__clawtrate__${tool}`;
const CONNECTED = ["mcp__mail", "mcp__mail__send"];
const SHELL_WEB = ["shell", "web"];
/** What each program's adapter says of itself, as far as the offer goes by it. */
const SAYS: Record<string, Says> = {
  claude: { askFirst: true, asksShellAndWeb: true, engineTickets: true },
  codex: { engineReceipts: true },
};
const T3 = ["send_to_t3_thread", "start_t3_thread"];

/** Pip on `agent`, working on `worksOn`, whose adapter there says `there` (nothing: not connected). */
function pip(agent: string, worksOn: string | null, says: Says, there?: Says, t3Code = false) {
  const path = recordPath();
  const canAskOf = canAsk({
    here: () => says,
    there: () => there,
    notGiven: (bot, here) => notGivenTo(here, t3Code)(bot.agent, bot.rules, bot.worksOn != null),
  });
  const update = botUpdate(canAskOf);
  const record = testRecord(path, { deciders: { "bot.update": update } });
  const db = new DatabaseSync(path);
  db.prepare("UPDATE bots SET name = 'Pip', agent = ?, subscription = ?, works_on = ?").run(
    agent,
    agent,
    worksOn,
  );
  db.close();
  /** Why `bot.update` doesn't take `payload`; undefined when it does. */
  const refused = (payload: Frame): string | undefined =>
    record.view((state) => {
      const command = {
        id: "c",
        kind: "bot.update",
        payload: { botId: "bot-1", ...payload },
        at: 1,
      };
      const made = update(state, command, () => "new");
      return "refused" in made ? made.refused : undefined;
    });
  return { record, offered: canAskOf(), refused };
}

describe("#4320: what a bot can be asked about first", () => {
  const places = [
    ["here", null, undefined],
    ["on another computer", "far", "same"],
    ["on one whose engine is older", "far", {}],
    ["on one from before commands and the web", "far", { askFirst: true }],
    ["on one that isn't connected", "far", undefined],
  ] as const;
  const versions = [true, "needs-update", "unknown", false] as const;
  const t3 = [
    ["with T3 Code", true, []],
    ["without T3 Code", false, []],
    ["with T3 Code and no shell", true, ["shell"]],
  ] as const;

  it.each(KNOWN_AGENTS)(
    "#4320: a bot on %s is offered what the engine takes, and no more, wherever it works",
    (agent) => {
      for (const [place, worksOn, there] of places)
        for (const asksEveryTime of versions)
          for (const [reach, t3Code, deny] of t3) {
            const says = { ...SAYS[agent], asksEveryTime };
            const { offered, refused } = pip(
              agent,
              worksOn,
              says,
              there === "same" ? says : there,
              t3Code,
            );
            const rules = deny.length === 0 ? null : { deny: [...deny] };
            const can = offered({ id: "bot-1", agent, worksOn, rules });
            const offer = [
              ...ASK_FIRST_TOOLS.filter((tool) => !can.without?.includes(tool)).map(own),
              ...(can.connected === true ? CONNECTED : []),
              ...(can.connected === true && can.shellAndWeb === undefined ? SHELL_WEB : []),
            ].sort();
            const taken = [...ASK_FIRST_TOOLS.map(own), ...CONNECTED, ...SHELL_WEB].filter(
              (each) => refused({ askFirst: [each], rules }) === undefined,
            );
            expect(taken.sort(), `${place}, ${String(asksEveryTime)}, ${reach}`).toEqual(offer);
          }
    },
  );

  it("#4320: the offer goes by the bot's program, the computer it works on and T3 Code", () => {
    const offer = (agent: string, ...[worksOn, says, there, t3Code]: Partial<Args>) =>
      pip(agent, worksOn ?? null, says ?? SAYS[agent] ?? {}, there, t3Code).offered({
        id: "bot-1",
        agent,
        worksOn: worksOn ?? null,
      });
    type Args = [string | null, Says, Says, boolean];
    const claude = SAYS.claude!;
    const elsewhere = ASK_FIRST_TOOLS.filter((tool) =>
      ["make_bot", "send_file", ...T3].includes(tool),
    );
    expect(offer("claude", null, claude, undefined, true)).toEqual({ connected: true });
    const old = { ...claude, asksEveryTime: "needs-update" } as const;
    expect(offer("claude", null, old)).toEqual({ without: T3, connected: "needs-update" });
    expect(offer("claude", "far", claude, claude)).toEqual({ without: elsewhere, connected: true });
    expect(offer("claude", "far", claude, old)).toMatchObject({ connected: "needs-update" });
    // Its own tools the engine here asks about itself.
    expect(offer("claude", "far", claude, {})).toEqual({
      without: elsewhere,
      connected: "needs-update-there",
    });
    expect(offer("codex", null, SAYS.codex!, undefined, true)).toEqual({ connected: false });
    expect(offer("claude", "far", claude, { askFirst: true })).toEqual({
      without: elsewhere,
      connected: true,
      shellAndWeb: "needs-update-there",
    });
    expect(offer("opencode", null, {}, undefined, true)).toEqual({ without: T3, connected: false });
    for (const agent of ["kiro", "copilot", "pi", "antigravity"])
      expect(offer(agent)).toEqual({ without: ASK_FIRST_TOOLS, connected: false });
  });

  it("#4320: a tool the bot isn't offered is refused with why, and one already on its list stays", () => {
    const claude = SAYS.claude!;
    const there = pip("claude", "far", claude, {});
    expect(there.refused({ askFirst: [own("make_bot")] })).toBe("Pip isn't given make_bot.");
    expect(there.refused({ askFirst: ["mcp__mail__send"] })).toBe(
      "Pip can't be held to asking before using mail's send until Clawtrate is updated on the computer it works on.",
    );
    const old = pip("claude", null, { ...claude, asksEveryTime: "needs-update" });
    expect(old.refused({ askFirst: ["mcp__mail__send"] })).toBe(
      "Pip can't be held to asking before using mail's send until Claude Code is updated.",
    );
    const { record, refused } = pip("claude", "far", claude, claude);
    const kept = [own("message_bot"), "mcp__mail__send"];
    record.commit({
      id: "kept",
      kind: "bot.update",
      payload: { botId: "bot-1", askFirst: kept },
      at: 1,
    });
    expect(refused({ edit: { askFirst: { remove: ["mcp__mail__send"] } } })).toBeUndefined();
    expect(refused({ edit: { askFirst: { add: [own("send_file")] } } })).toContain("send_file");
  });

  it("#5080: a bot on a computer whose engine is from before commands and the web could be asked about is offered its connected tools, and told to update Clawtrate there for the rest", () => {
    const { offered, refused } = pip("claude", "far", SAYS.claude!, { askFirst: true });
    expect(offered({ id: "bot-1", agent: "claude", worksOn: "far" })).toMatchObject({
      connected: true,
      shellAndWeb: "needs-update-there",
    });
    expect(refused({ askFirst: ["mcp__mail__send"] })).toBeUndefined();
    expect(refused({ askFirst: ["mcp__mail__send", "shell", "web"] })).toBe(
      "Pip can't be held to asking before running commands, asking before using the web until Clawtrate is updated on the computer it works on.",
    );
  });

  it("#4320: a program here is asked once for every bot of a shell, and again for the next", () => {
    const asked: string[] = [];
    const canAskOf = canAsk({
      here: (agent) => (asked.push(agent), SAYS[agent]),
      there: () => undefined,
      notGiven: (bot, here) => notGivenTo(here, true)(bot.agent, bot.rules, false),
    });
    const shell = () =>
      ["claude", "claude", "codex", "claude"].map((agent) => ({ id: "b", agent }));
    shell().map(canAskOf());
    expect(asked).toEqual(["claude", "codex"]);
    shell().map(canAskOf());
    expect(asked).toEqual(["claude", "codex", "claude", "codex"]);
  });

  /** The first bot's row in the next shell `peer` is sent. */
  const rowOf = async (peer: Peer): Promise<Frame> => {
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "shell") return (frame.bots as Frame[])[0]!;
    }
  };

  it("#4320: an app that manages bots is told in each bot's row, and again when it changes", async () => {
    let says: Says = { ...SAYS.claude, asksEveryTime: "needs-update" };
    const { record } = pip("claude", null, says);
    let asked = 0;
    const { port } = await serve(record, {
      canAsk: canAsk({ here: () => says, there: () => undefined, notGiven: () => T3.map(own) }),
      canAskEveryTime: () => says.asksEveryTime as boolean | "needs-update",
      // Updated with nobody looking: the shell has it asked again.
      async canAskEveryTimeNow() {
        asked += 1;
        await Promise.resolve();
        says = { ...says, asksEveryTime: true };
        return true;
      },
    });
    const me = await owner(port);
    me.send({ t: "follow", stream: "shell" });
    expect((await rowOf(me)).canAsk).toEqual({ without: T3, connected: "needs-update" });
    expect((await rowOf(me)).canAsk).toEqual({ without: T3, connected: true });
    expect(asked).toBe(1);
  });

  it.each([
    ["a connection that doesn't manage bots", null, ["read", "operate"]],
    ["a Member", "sam", ["read", "operate", "manage"]],
  ] as const)("#4320: %s isn't told, and the owner is", async (_who, person, scopes) => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    if (person !== null) addPerson(db, person);
    const device = addDevice(record, db, person, [...scopes]);
    const { port } = await serve(record, { canAsk: () => () => ({ connected: true }) });
    const rowTo = async (credential: string) => {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      peer.send({ t: "follow", stream: "shell" });
      return rowOf(peer);
    };
    expect(await rowTo(SECRET)).toHaveProperty("canAsk");
    expect(await rowTo(device)).not.toHaveProperty("canAsk");
  });

  describe("how well what is on the list holds", () => {
    const MAIL = "mcp__mail__send";
    const OWN = own("message_bot");
    const ALL = [OWN, MAIL, "web", "shell"];
    const ONLY_NOTES = { deny: [], writeOnly: ["notes.md"] };
    const claude: Says = { ...SAYS.claude, asksEveryTime: true };
    /** Each status of a bot with `askFirst`, whose program here says `says`. */
    const held = (askFirst: string[], rules: BotRules | null, says?: Says, agent = "claude") =>
      askStatus({ here: () => says, there: () => undefined })()({
        id: "bot-1",
        agent,
        rules,
        askFirst,
      });
    const each = (list: string[], status: string) =>
      Object.fromEntries(list.map((one) => [one, status]));

    it("#4320: is enforced once the bot's files are limited and programs are off or asked about too, for Clawtrate's own tools as for the rest", () => {
      expect(held(ALL, ONLY_NOTES, claude)).toEqual(each(ALL, "enforced"));
      const off = { deny: ["shell"], writeOnly: [] };
      expect(held([OWN, MAIL, "web"], off, claude)).toEqual(each([OWN, MAIL, "web"], "enforced"));
      expect(held(["shell"], ONLY_NOTES, claude)).toEqual({ shell: "enforced" });
    });

    it("#4320: is bypassable while the bot may change any file or run programs unasked, and always on Codex and OpenCode", () => {
      expect(held(ALL, null, claude)).toEqual(each(ALL, "bypassable"));
      expect(held([OWN, MAIL], { deny: ["shell"] }, claude)).toEqual(
        each([OWN, MAIL], "bypassable"),
      );
      expect(held([OWN, MAIL, "web"], ONLY_NOTES, claude)).toEqual(
        each([OWN, MAIL, "web"], "bypassable"),
      );
      const strict = { deny: ["shell"], writeOnly: [] };
      for (const agent of ["codex", "opencode"])
        expect(held([OWN], strict, SAYS[agent] ?? {}, agent)).toEqual({ [OWN]: "bypassable" });
    });

    it("#4320: is what a rule turning the same tool off would be, with programs off", () => {
      for (const agent of ["claude", "codex"])
        for (const more of [{}, { writeOnly: ["notes.md"] }]) {
          const denied = { deny: ["shell", OWN], ...more };
          const asked = held([OWN], { deny: ["shell"], ...more }, SAYS[agent], agent);
          expect(asked).toEqual({
            [OWN]: ruleStatuses(denied, RULES_ENFORCED[agent]!).deny[OWN],
          });
        }
    });

    it("#4320: isn't enforced on a program that can't ask, or one too old to", () => {
      expect(held([MAIL, "web", "shell"], ONLY_NOTES, SAYS.codex, "codex")).toEqual(
        each([MAIL, "web", "shell"], "not-enforced"),
      );
      const old = { ...claude, asksEveryTime: "needs-update" } as const;
      // With programs not asked about, what the engine itself asks about can be got around.
      expect(held(ALL, ONLY_NOTES, old)).toEqual({
        ...each(ALL, "not-enforced"),
        [OWN]: "bypassable",
      });
      expect(held([OWN], null, {}, "kiro")).toEqual({ [OWN]: "not-enforced" });
    });

    it("#4320: isn't known while the program hasn't been looked at, and Clawtrate's own tools are then only where it hangs on that", () => {
      for (const says of [
        undefined,
        SAYS.claude,
        { ...claude, asksEveryTime: "unknown" },
      ] as const) {
        expect(held(ALL, ONLY_NOTES, says)).toEqual(each(ALL, "unknown"));
        expect(held(ALL, null, says)).toEqual({ ...each(ALL, "unknown"), [OWN]: "bypassable" });
        expect(held([OWN], { deny: ["shell"], writeOnly: [] }, says)).toEqual({
          [OWN]: "enforced",
        });
      }
    });

    it("#4320: goes by the computer the bot works on, and isn't known while that isn't connected", () => {
      const there = (says: Says | undefined) =>
        askStatus({ here: () => claude, there: () => says })()({
          id: "bot-1",
          agent: "claude",
          worksOn: "far",
          rules: ONLY_NOTES,
          askFirst: [MAIL, "shell"],
        });
      expect(there(claude)).toEqual({ [MAIL]: "enforced", shell: "enforced" });
      expect(there(undefined)).toEqual({ [MAIL]: "unknown", shell: "unknown" });
      // An engine there from before a bot could ask, and one from before programs and the web.
      expect(there({})).toEqual({ [MAIL]: "not-enforced", shell: "not-enforced" });
      expect(there({ askFirst: true, asksEveryTime: true })).toEqual({
        [MAIL]: "bypassable",
        shell: "not-enforced",
      });
    });

    it("#4320: leaves out what the rules turn off, and says nothing for a bot with none on its list", () => {
      expect(held([MAIL, "web"], { deny: ["mcp__mail"] }, claude)).toEqual({ web: "bypassable" });
      expect(held([], null, claude)).toBeUndefined();
    });

    it("#4320: is in each row of the shell, a Member's too, and is sent again once the program is looked at", async () => {
      let says: Says = { ...claude, asksEveryTime: "needs-update" };
      const path = recordPath();
      const record = testRecord(path);
      const db = new DatabaseSync(path);
      onTestFinished(() => db.close());
      db.prepare("UPDATE bots SET agent = 'claude', ask_first_json = ?").run(
        JSON.stringify([MAIL]),
      );
      addPerson(db, "sam");
      const device = addDevice(record, db, "sam", ["read", "operate"]);
      const { port } = await serve(record, {
        askStatus: askStatus({ here: () => says, there: () => undefined }),
        canAskEveryTime: () => says.asksEveryTime as boolean | "needs-update",
        async canAskEveryTimeNow() {
          await Promise.resolve();
          says = claude;
          return true;
        },
      });
      const me = await owner(port);
      me.send({ t: "follow", stream: "shell" });
      expect((await rowOf(me)).askStatus).toEqual({ [MAIL]: "not-enforced" });
      expect((await rowOf(me)).askStatus).toEqual({ [MAIL]: "bypassable" });
      const sam = await connect(port);
      sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: device });
      expect(await sam.next()).toMatchObject({ t: "welcome" });
      sam.send({ t: "follow", stream: "shell" });
      expect((await rowOf(sam)).askStatus).toEqual({ [MAIL]: "bypassable" });
    });
  });

  it("#4320: an engine whose Claude Code is too old to ask before a connected tool says so of its bot", async () => {
    const agent = new ScriptedAgent({ turns: [] });
    const capabilities = (): AgentCapabilities => ({
      ...agent.capabilities(),
      ...SAYS.claude,
      asksEveryTime: "needs-update",
    });
    const adapter: AgentAdapter = {
      kind: agent.kind,
      capabilities,
      openSession: (input) => agent.openSession(input),
    };
    const { port, close } = await startEngine({
      home: join(tempDir("engine-can-ask-"), "home"),
      ownerSecret: SECRET,
      agents: new Map([["claude", adapter]]),
      env: {},
    });
    onTestFinished(close);
    const me = await owner(port);
    me.send({
      t: "command",
      id: "make",
      kind: "bot.create",
      payload: { name: "Pip", job: "Helps.", agent: "claude" },
    });
    while ((await me.next()).id !== "make");
    me.send({ t: "follow", stream: "shell" });
    expect((await rowOf(me)).canAsk).toEqual({ without: T3, connected: "needs-update" });
  });
});
