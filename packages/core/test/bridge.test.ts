import { describe, expect, it } from "vitest";
import { MAX_OPAQUE_ID_CHARS, parseBridgeCommand } from "../src/bridge.ts";
import { MAX_MESSAGE_LINE_CHARS } from "../src/state-bounds.ts";
import { WEEK_TOKENS_MAX, WEEK_TOKENS_MIN } from "../src/types.ts";

describe("parseBridgeCommand", () => {
  it("#6499: a team review accepts only an exact chat and a plain message with a schedule it can repeat", () => {
    const where = {
      taskId: "invoices",
      teamId: "team-a",
      teamRevision: 1,
      stamp: { gatewayId: "e", target: 1 },
    };
    const read = { type: "readTeamRoutine", ...where, botId: "juniper" };
    const schedule = {
      kind: "cron",
      expr: "0 8 * * 1",
      tz: "America/New_York",
      at: null,
      everyMs: null,
      name: null,
    };
    const input = {
      botId: "juniper",
      name: "Invoices",
      text: "  Check it.\nSend nothing outside the team.\n",
      target: "other",
      delivery: "none",
      schedule,
    };
    const create = {
      type: "createTeamRoutine",
      ...where,
      commandId: "first",
      guard: "b".repeat(64),
      input,
    };
    const every = { ...schedule, kind: "every", expr: null, tz: null, everyMs: 3_600_000 };
    const once = { ...every, kind: "at", everyMs: null, at: "2026-12-29T13:00:00.000Z" };
    for (const good of [
      read,
      create,
      { ...create, again: true },
      ...[{ ...every, anchorMs: 1 }, once].map((each) => ({
        ...create,
        input: { ...input, schedule: each },
      })),
    ])
      expect(parseBridgeCommand(good)).toEqual(good);
    for (const bad of [
      { ...read, teamRevision: 0 },
      { ...read, stamp: { gatewayId: null, target: 1 } },
      { ...read, attachments: [] },
      { ...create, commandId: "a".repeat(257) },
      { ...create, guard: "b" },
      { ...create, again: false },
      { ...create, files: ["invoice.pdf"] },
      ...[
        { attachments: ["invoice.pdf"] },
        { target: "main" },
        { delivery: "announce" },
        { text: "  " },
        { text: "\0x" },
        { text: "\ud800" },
        { text: "é".repeat(32769) },
        { schedule: { ...schedule, tz: null } },
        { schedule: { ...schedule, staggerMs: 1 } },
        { schedule: { ...schedule, kind: "other" } },
        // With no first time of its own, a second try would be another routine.
        { schedule: every },
      ].map((patch) => ({ ...create, input: { ...input, ...patch } })),
    ])
      expect(() => parseBridgeCommand(bad)).toThrow();
  });

  it("#4223: asks for the files of one name sent before a message, both named or neither", () => {
    const stamp = { gatewayId: "engine-a", target: 1 };
    const command = { type: "listHandedFiles", key: "agent:pip:main", stamp };
    expect(parseBridgeCommand(command)).toEqual(command);
    const named = { title: "report.csv", before: "m1" };
    expect(parseBridgeCommand({ ...command, named: { ...named, more: 1 } })).toEqual({
      ...command,
      named,
    });
    const until = { ...command, named: { ...named, until: "m2" } };
    expect(parseBridgeCommand(until)).toEqual(until);
    expect(() => parseBridgeCommand({ ...command, named: { title: "report.csv" } })).toThrow(
      "invalid message id",
    );
    expect(() => parseBridgeCommand({ ...command, named: { before: "m1" } })).toThrow(
      "invalid file name",
    );
  });

  it("#5364: asks for the settled tasks after one, by when it was settled and its key", () => {
    const command = { type: "listArchived", botId: "ada" };
    expect(parseBridgeCommand(command)).toEqual(command);
    const after = { archivedAt: 5, key: "task-1" };
    const next = { ...command, after };
    expect(parseBridgeCommand({ ...next, after: { ...after, title: "Notes" } })).toEqual(next);
    expect(() => parseBridgeCommand({ ...command, after: "task-1" })).toThrow("invalid place");
    expect(() => parseBridgeCommand({ ...command, after: { key: "task-1" } })).toThrow(
      "invalid place",
    );
    expect(() => parseBridgeCommand({ ...command, after: { archivedAt: 5 } })).toThrow(
      "invalid task",
    );
  });

  it("#3873: takes a yes or a no to the question a bot elsewhere brought up, for one question", () => {
    const command = { type: "answerComputerAsk", askId: "ask-1", yes: true };
    expect(parseBridgeCommand({ ...command, name: "pi" })).toEqual(command);
    expect(() => parseBridgeCommand({ ...command, yes: "yes" })).toThrow("invalid answer");
    expect(() => parseBridgeCommand({ ...command, askId: "" })).toThrow("invalid question id");
  });

  it("#4124: a press on this Mac's bots carries every state and offer their card can draw", () => {
    const drawn = [
      ...["open", "starting", "held", "stopped", "gone", "too-old", "too-new", "no-answer"].map(
        (state) => ({ state, offer: "let-in" }),
      ),
      ...[
        "device-removed",
        "computer-removed",
        "session-unreadable",
        "no-secure-storage",
        "unfinished",
        "sharing-off",
        "opened-without",
        "let-in",
      ].map((offer) => ({ state: "open", offer })),
    ];
    for (const each of drawn)
      for (const app of ["on", "beside"]) {
        const command = { type: "backgroundEngineConnect", drawn: { ...each, app }, sharing: true };
        expect(parseBridgeCommand(command)).toEqual(command);
      }
    // Each of these carries only what was drawn: no version, path or port gets past here.
    for (const type of [
      "backgroundEngineStart",
      "backgroundEngineUpdate",
      "backgroundEngineNewKey",
      "backgroundEngineSharingOff",
    ]) {
      const command = { type, drawn: { state: "stopped", app: "on" } };
      const more = { version: "9.9.9", path: "/tmp/x", args: ["--home", "/tmp/x"], port: 1 };
      expect(
        parseBridgeCommand({ ...command, ...more, drawn: { ...command.drawn, ...more } }),
      ).toEqual(command);
    }
    // Let devices in names one of two ways, and nothing of either.
    const letIn = { type: "backgroundEngineLetIn", drawn: { state: "open", app: "on" } };
    for (const way of ["tailscale", "wifi"])
      expect(parseBridgeCommand({ ...letIn, way, port: 1, host: "other.example" })).toEqual({
        ...letIn,
        way,
      });
    for (const way of [undefined, "tunnel-on", "", ["wifi"], { port: 1 }])
      expect(() => parseBridgeCommand({ ...letIn, way })).toThrow("invalid way");
    // Go back names the version on its button, or none.
    const back = { type: "backgroundEngineBack", drawn: { state: "held", app: "on" } };
    for (const to of ["1.9.0", null])
      expect(parseBridgeCommand({ ...back, to, path: "/tmp/x" })).toEqual({ ...back, to });
    for (const to of [undefined, 1, ["1.9.0"]])
      expect(() => parseBridgeCommand({ ...back, to })).toThrow("invalid version");
    const press = { type: "backgroundEngineRemove", drawn: { state: "open", app: "on" } };
    expect(parseBridgeCommand(press)).toEqual(press);
    for (const offer of ["toString", "", 1])
      expect(() => parseBridgeCommand({ ...press, drawn: { ...press.drawn, offer } })).toThrow(
        "invalid offer",
      );
  });

  it("#3889: the bridge rejects retired gateway setup commands", () => {
    for (const command of [
      { type: "connectDevGateway" },
      { type: "setupLook" },
      { type: "setupCancel" },
      { type: "setupConnect" },
      { type: "setupStart" },
      { type: "setupReset" },
      { type: "setupInstall", action: "continue" },
      { type: "setupInstalled" },
      { type: "setupRemove", keepData: true },
      { type: "setupCloseRemoval" },
    ])
      expect(() => parseBridgeCommand(command), command.type).toThrow("unknown command");
  });

  it("#2990: the yes to an agent that decides when it asks goes with the change it was given for", () => {
    const stamp = { gatewayId: "engine", target: 1 };
    for (const command of [
      {
        ...{ type: "changeBotAccount", botId: "otto", account: "kiro:kiro", provider: "kiro" },
        ...{ model: "default", effort: null, stamp },
      },
      { type: "moveBot", botId: "otto", worksOn: "mini", account: "kiro:kiro", stamp },
      { type: "undoRunsOn", botId: "otto", changeId: "c1", stamp },
    ]) {
      expect(parseBridgeCommand(command)).toEqual(command);
      const yes = { ...command, withoutAsking: "kiro" };
      expect(parseBridgeCommand(yes)).toEqual(yes);
      for (const withoutAsking of [true, "", null, { agent: "kiro" }])
        expect(() => parseBridgeCommand({ ...command, withoutAsking })).toThrow();
    }
  });

  it("#3348: only an explicit Allow can carry the Mac installation choice", () => {
    const command = {
      type: "resolveApproval",
      key: "agent:otto:notes",
      approvalId: "turn:access",
      decision: "allow-once",
      expiresInDays: null,
      shownDigest: null,
    };
    expect(parseBridgeCommand(command)).toEqual(command);
    for (const decision of ["allow-once", "allow-always"]) {
      const given = { ...command, decision, installClawtrate: true };
      expect(parseBridgeCommand(given)).toEqual(given);
    }
    for (const installClawtrate of [false, 1, "true", null])
      expect(() => parseBridgeCommand({ ...command, installClawtrate })).toThrow(
        "invalid installation decision",
      );
    expect(() =>
      parseBridgeCommand({ ...command, decision: "deny", installClawtrate: true }),
    ).toThrow("invalid installation decision");
  });

  it("#4244: a send setting names one bot and one account, Off or Ask, and nothing else gets through", () => {
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const at = { connectionId: "desk", botId: "otto", reviewed: 7, stamp };
    for (const mode of ["off", "ask"]) {
      const command = { type: "setGoogleSend", ...at, mode };
      expect(parseBridgeCommand(command)).toEqual(command);
    }
    const ask = { type: "setGoogleSend", ...at, mode: "ask" };
    for (const mode of ["allow", "ASK", "", null, true, undefined, ["ask"]])
      expect(() => parseBridgeCommand({ ...ask, mode }), String(mode)).toThrow("invalid access");
    for (const extra of [
      { abilities: ["send"] },
      { abilities: ["read", "send"] },
      { capability: "read" },
      { botIds: ["otto", "pip"] },
    ])
      expect(() => parseBridgeCommand({ ...ask, ...extra })).toThrow("invalid access");
    expect(() => parseBridgeCommand({ ...ask, botId: ["otto", "pip"] })).toThrow();
    // Nor does the other abilities' command name sending, or Ask, alone or mixed with others.
    const access = { type: "setGoogleAccess", ...at };
    for (const mode of ["allow", "ask", "off"])
      for (const abilities of [["send"], ["read", "send"]])
        expect(() => parseBridgeCommand({ ...access, abilities, mode })).toThrow("invalid access");
    expect(() => parseBridgeCommand({ ...access, abilities: ["draft"], mode: "ask" })).toThrow(
      "invalid access",
    );
    expect(parseBridgeCommand({ ...access, abilities: ["draft"], mode: "allow" })).toMatchObject({
      abilities: ["draft"],
      mode: "allow",
    });
    // The emails a bot asked to send are read apart from its other attempts.
    const read = { type: "readGoogleSendActivity", connectionId: "desk", since: 5, stamp };
    expect(parseBridgeCommand(read)).toEqual(read);
  });

  it("#4249: a Google sign-in names a new account, one to sign in again or one group to add, and nothing else", () => {
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const asks = [
      { kind: "connect", groups: ["mail"] },
      { kind: "connect", groups: ["calendar", "mail"] },
      { kind: "reconnect", connectionId: "desk", groups: ["calendar"] },
      { kind: "add", connectionId: "desk", group: "mail" },
    ];
    for (const ask of asks) {
      const command = { type: "googleSignIn", stamp, ask };
      expect(parseBridgeCommand(command)).toEqual(command);
    }
    for (const ask of [
      { kind: "connect", groups: [] },
      { kind: "connect", groups: ["mail", "mail"] },
      { kind: "connect", groups: ["drive"] },
      { kind: "connect", groups: "mail" },
      { kind: "reconnect", groups: ["mail"] },
      { kind: "add", connectionId: "desk", group: "drive" },
      { kind: "add", connectionId: "desk", groups: ["mail"] },
      { kind: "connect", groups: ["mail"], connectionId: "desk" },
      // The window never names where the browser goes.
      { kind: "connect", groups: ["mail"], url: "http://127.0.0.1:1/" },
      { kind: "remove", connectionId: "desk", group: "mail" },
      null,
    ])
      expect(
        () => parseBridgeCommand({ type: "googleSignIn", stamp, ask }),
        JSON.stringify(ask),
      ).toThrow();
    const ask = asks[0];
    expect(() => parseBridgeCommand({ type: "googleSignIn", ask })).toThrow();
    expect(() => parseBridgeCommand({ type: "googleSignIn", stamp, ask, url: "x" })).toThrow();
    const cancel = { type: "googleSignInCancel", stamp };
    expect(parseBridgeCommand(cancel)).toEqual(cancel);
    expect(() => parseBridgeCommand({ ...cancel, connectionId: "desk" })).toThrow();
  });

  it("#4018: a removal's question names one account, one action and the look reviewed; its answer one question", () => {
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    for (const action of ["disconnect", "forget"]) {
      const command = {
        type: "googleRemovalAsk",
        stamp,
        connectionId: "desk",
        action,
        reviewed: 7,
      };
      expect(parseBridgeCommand(command)).toEqual(command);
    }
    const asked = {
      type: "googleRemovalAsk",
      stamp,
      connectionId: "desk",
      action: "forget",
      reviewed: 7,
    };
    for (const wrong of [
      { action: "revoke" },
      { action: undefined },
      { reviewed: -1 },
      { reviewed: "7" },
      { connectionId: ["desk", "club"] },
      { stamp: undefined },
      { confirmation: "c-1" },
    ])
      expect(() => parseBridgeCommand({ ...asked, ...wrong }), JSON.stringify(wrong)).toThrow();
    const answer = { type: "googleRemovalAnswer", id: "q-1", yes: true };
    expect(parseBridgeCommand(answer)).toEqual(answer);
    for (const wrong of [
      { yes: "yes" },
      { yes: undefined },
      { id: "" },
      { action: "disconnect" },
      { connectionId: "desk" },
    ])
      expect(() => parseBridgeCommand({ ...answer, ...wrong }), JSON.stringify(wrong)).toThrow();
  });

  it("#4187: a link command names one service, place, bot or link, and nothing else gets through", () => {
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const commands = [
      { type: "startServiceLink", service: "slack", stamp },
      { type: "startServiceLink", service: "discord", stamp },
      { type: "linkServiceChannel", linkId: "link-1", stamp },
      { type: "cancelServiceLink", linkingId: "linking-1", stamp },
      {
        type: "confirmServiceLink",
        request: "request-1",
        placeId: "D01",
        botId: "otto",
        replaces: null,
        reviewed: 7,
        stamp,
      },
      {
        type: "confirmServiceLink",
        request: "request-1",
        placeId: "D01",
        botId: "pip",
        replaces: "link-1",
        reviewed: 7,
        stamp,
      },
      {
        type: "confirmServiceLink",
        request: "request-1",
        placeId: "D01",
        botId: "pip",
        replaces: null,
        instead: true,
        reviewed: 7,
        stamp,
      },
      { type: "changeServiceLinkBot", linkId: "link-1", botId: "pip", reviewed: 7, stamp },
      { type: "setServiceLinkUse", linkId: "link-1", on: true, reviewed: 1, stamp },
      { type: "setServiceLinkRead", linkId: "link-1", on: true, reviewed: 1, stamp },
      { type: "readServiceChannels", linkId: "link-1", stamp },
      {
        type: "changeServiceLinkPlace",
        linkId: "link-1",
        placeId: "C01",
        reviewed: 1,
        stamp,
      },
      { type: "retryServiceLinks", stamp },
      { type: "unlinkService", linkId: "link-1", reviewed: 7, stamp },
    ];
    for (const command of commands) {
      expect(parseBridgeCommand(command)).toEqual(command);
      // A field it doesn't take makes it another command: refused, never dropped.
      for (const extra of [{ token: "x" }, { channel: "C1" }, { history: true }, { all: true }])
        expect(() => parseBridgeCommand({ ...command, ...extra }), command.type).toThrow(
          `invalid ${command.type}`,
        );
    }
    for (const service of ["telegram", "Slack", "", null, ["slack"]])
      expect(() => parseBridgeCommand({ type: "startServiceLink", service, stamp })).toThrow();
    const [, , , confirm] = commands;
    for (const wrong of [
      { botId: ["otto", "pip"] },
      { botId: undefined },
      { placeId: undefined },
      { request: undefined },
      { replaces: undefined },
      { replaces: ["link-1", "link-2"] },
      { reviewed: -1 },
      { stamp: undefined },
    ])
      expect(() => parseBridgeCommand({ ...confirm, ...wrong }), JSON.stringify(wrong)).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "unlinkService", linkId: ["a", "b"], reviewed: 7, stamp }),
    ).toThrow();
    for (const on of [undefined, null, "on", 1])
      expect(() =>
        parseBridgeCommand({ type: "setServiceLinkUse", linkId: "link-1", on, reviewed: 7, stamp }),
      ).toThrow("invalid link");
  });

  it("#4026: Remove names one bot and one account, and nothing that would narrow or widen it", () => {
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const at = { connectionId: "desk", botId: "otto", reviewed: 7, stamp };
    const remove = { type: "removeGoogleAccess", ...at };
    expect(parseBridgeCommand(remove)).toEqual(remove);
    for (const extra of [
      { mode: "off" },
      { mode: "allow" },
      { abilities: ["read"] },
      { abilities: [] },
      { capability: "send" },
      { botIds: ["otto", "pip"] },
      { all: true },
    ])
      expect(() => parseBridgeCommand({ ...remove, ...extra }), JSON.stringify(extra)).toThrow(
        "invalid access",
      );
    for (const wrong of [
      { botId: ["otto", "pip"] },
      { botId: undefined },
      { connectionId: ["desk", "club"] },
      { connectionId: undefined },
      { reviewed: undefined },
      { reviewed: -1 },
      { stamp: undefined },
      { stamp: { gatewayId: "engine", target: 1 } },
    ])
      expect(() => parseBridgeCommand({ ...remove, ...wrong }), JSON.stringify(wrong)).toThrow();
  });

  it("#3348: Mac input carries only a bounded gesture with a task, a view and a frame", () => {
    const key = "agent:otto:disk-space";
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const remote = { key, view: "desk" };
    const command = { type: "inputMac", stamp, remote, frameId: "picture" };
    const click = { action: "click", x: 0.25, y: 0.75 };
    const inputs = [
      click,
      { ...click, action: "drag", to_x: 0, to_y: 0.2 },
      { ...click, action: "scroll", direction: "down", amount: 3 },
      { action: "type", text: "A" },
      { action: "key", keys: "cmd+s" },
    ];
    for (const input of inputs) {
      expect(parseBridgeCommand({ ...command, input: { ...input, unrelated: "value" } })).toEqual({
        ...command,
        input,
      });
    }
    for (const input of [
      { action: "settings" },
      { action: "screenshot" },
      { ...click, x: Infinity },
      { ...click, x: -0.02 },
      { ...click, y: 1 },
      { ...click, action: "drag" },
      { ...click, action: "scroll", amount: -1 },
      { action: "key", keys: "a".repeat(81) },
      { action: "type", text: "a".repeat(33) },
    ]) {
      expect(() => parseBridgeCommand({ ...command, input })).toThrow();
    }
    for (const missing of ["frameId", "remote", "stamp"]) {
      expect(() =>
        parseBridgeCommand({ ...command, input: click, [missing]: undefined }),
      ).toThrow();
    }
    for (const value of [
      { type: "viewMac", stamp, ...remote, full: true },
      { type: "controlMac", stamp, remote, take: true },
      { type: "controlMac", stamp, chat: { key: remote.key, runId: "run-1" }, take: true },
      // Opened from the chat: it ends with that run.
      { ...command, input: click, remote: { ...remote, runId: "run-1" } },
      { type: "viewMac", stamp, ...remote, full: true, runId: "run-1" },
      { type: "controlMac", stamp, remote: { ...remote, runId: "run-1" }, take: true },
    ])
      expect(parseBridgeCommand(value)).toEqual(value);
  });
  it("#9021: names a file given to a bot in any language, and never by a path or a hidden name", () => {
    const stamp = { gatewayId: "engine", target: 1 };
    const files = (name: string) => [
      { type: "readBotReference", botId: "otto", name },
      { type: "removeBotReference", botId: "otto", name, stamp },
      { type: "addBotReference", botId: "otto", name, text: "Words.", stamp },
      { type: "checkBotReferences", botId: "otto", names: [name] },
    ];
    for (const name of ["trip.txt", "履歴書.txt", "Отчёт за май.csv"])
      for (const command of files(name)) expect(parseBridgeCommand(command)).toEqual(command);
    for (const name of [
      "",
      "..",
      ".env",
      "a/b",
      "a\\b",
      "a\nb",
      "a\u202eb",
      "a\u200bb",
      "履".repeat(67),
    ])
      for (const command of files(name))
        expect(() => parseBridgeCommand(command)).toThrow("invalid file name");
  });
  it("accepts the known commands", () => {
    expect(parseBridgeCommand({ type: "connect", url: "ws://127.0.0.1:19001" })).toEqual({
      type: "connect",
      url: "ws://127.0.0.1:19001",
      token: null,
    });
    expect(parseBridgeCommand({ type: "openSession", key: "agent:otto:disk-space" })).toEqual({
      type: "openSession",
      key: "agent:otto:disk-space",
    });
    expect(parseBridgeCommand({ type: "reloadSession", key: "agent:otto:disk-space" })).toEqual({
      type: "reloadSession",
      key: "agent:otto:disk-space",
    });
    expect(
      parseBridgeCommand({
        type: "reloadSession",
        key: "agent:otto:disk-space",
        failed: "history unavailable",
      }),
    ).toEqual({
      type: "reloadSession",
      key: "agent:otto:disk-space",
      failed: "history unavailable",
    });
    expect(parseBridgeCommand({ type: "retry", extra: 1 })).toEqual({ type: "retry" });
  });

  it("rejects malformed input from a renderer", () => {
    expect(() => parseBridgeCommand(null)).toThrow();
    expect(() => parseBridgeCommand({ type: "eval", code: "1" })).toThrow("unknown command");
    expect(() => parseBridgeCommand({ type: "connect", url: 4 })).toThrow("invalid url");
    expect(() => parseBridgeCommand({ type: "openSession", key: "../../etc" })).toThrow();
    expect(() => parseBridgeCommand({ type: "connect", url: "ws://x", token: {} })).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "reloadSession", key: "agent:otto:disk-space", failed: 4 }),
    ).toThrow("invalid error");
    expect(() =>
      parseBridgeCommand({
        type: "reloadSession",
        key: "agent:otto:disk-space",
        failed: "x".repeat(MAX_MESSAGE_LINE_CHARS + 1),
      }),
    ).toThrow("invalid error");
  });
});

describe("parseBridgeCommand for a bot's lists", () => {
  const stamp = { gatewayId: "gw", target: 1 };
  const rules = { deny: ["web"], writeOnly: ["habits.md"] };
  it("#4608: keeps the list the person saw, leaves it out for a caller that doesn't say, and refuses a wrong one", () => {
    const changes = [
      { type: "setBotRules", botId: "otto", rules, stamp },
      { type: "setBotClosedTo", botId: "otto", closedTo: ["pip"], stamp },
    ];
    for (const change of changes) {
      expect(parseBridgeCommand(change)).toStrictEqual(change);
      const shown = change.type === "setBotRules" ? [rules, null] : [["pip"], "all", null];
      for (const seen of shown)
        expect(parseBridgeCommand({ ...change, seen })).toStrictEqual({ ...change, seen });
      for (const seen of [1, "web", { deny: "web" }, [1]])
        expect(() => parseBridgeCommand({ ...change, seen })).toThrow("invalid");
    }
  });

  it("#5718: only a standing answer can name a read scope and only a read scope can be echoed", () => {
    const answer = {
      type: "resolveApproval",
      key: "agent:otto:notes",
      approvalId: "run:read",
      decision: "allow-always",
      expiresInDays: null,
      shownDigest: null,
    };
    for (const kind of ["read_file", "read_folder"]) {
      const readScope = { kind, path: "/work/May" };
      expect(parseBridgeCommand({ ...answer, readScope })).toEqual({ ...answer, readScope });
      const remove = {
        type: "removeAllowedAction",
        botId: "otto",
        action: { ...readScope, on: "studio" },
        stamp,
      };
      expect(parseBridgeCommand(remove)).toEqual(remove);
      expect(() => parseBridgeCommand({ ...answer, readScope, decision: "allow-once" })).toThrow();
    }
    for (const readScope of [
      { kind: "tool", tool: "Read" },
      { kind: "read_folder", path: "/work", on: "other" },
    ])
      expect(() => parseBridgeCommand({ ...answer, readScope })).toThrow();
  });

  it("#2531: takes an allowed action off by itself, with the computer it was allowed on when it names one", () => {
    const action = { kind: "command", command: "git status" };
    const remove = { type: "removeAllowedAction", botId: "otto", action, stamp };
    const there = { ...remove, action: { ...action, on: "studio" } };
    expect(parseBridgeCommand(remove)).toStrictEqual(remove);
    expect(parseBridgeCommand(there)).toStrictEqual(there);
    for (const wrong of [{ on: 1 }, { on: null }, { path: "/notes.md" }])
      expect(() => parseBridgeCommand({ ...remove, action: { ...action, ...wrong } })).toThrow(
        "invalid",
      );
  });

  it("#4320: takes what goes on and off a bot's Ask first list, alone or with its rules, and refuses a wrong one", () => {
    const list = { type: "setBotAskFirst", botId: "otto", add: ["mcp__mail"], remove: [], stamp };
    expect(parseBridgeCommand({ ...list, more: 1 })).toStrictEqual(list);
    const both = { type: "setBotRules", botId: "otto", rules, unask: ["mcp__mail"], stamp };
    expect(parseBridgeCommand(both)).toStrictEqual(both);
    for (const wrong of ["mcp__mail", [1], Array(65).fill("mcp__mail"), null]) {
      expect(() => parseBridgeCommand({ ...list, remove: wrong })).toThrow("invalid");
      expect(() => parseBridgeCommand({ ...both, unask: wrong })).toThrow("invalid");
    }
  });
});

describe("parseBridgeCommand for a bot's daily run limit", () => {
  const stamp = { gatewayId: "gw", target: 1 };
  it("#4319: takes a whole number from 1 to 1,000 or none, and nothing else with it", () => {
    for (const runsADay of [1, 20, 1000, null]) {
      const command = { type: "setBotRunLimit", botId: "otto", runsADay, stamp };
      expect(parseBridgeCommand({ ...command, more: 1 })).toEqual(command);
    }
    for (const runsADay of [0, 1001, 2.5, "20", undefined, NaN])
      expect(() =>
        parseBridgeCommand({ type: "setBotRunLimit", botId: "otto", runsADay, stamp }),
      ).toThrow("invalid runs a day");
    const read = { type: "readBotRuns", botId: "otto", stamp };
    expect(parseBridgeCommand(read)).toEqual(read);
  });
});

describe("parseBridgeCommand for a bot's weekly limit", () => {
  const stamp = { gatewayId: "gw", target: 1 };
  const ask = (limit: unknown) => ({ type: "setBotWeekLimit", botId: "otto", limit, stamp });
  it("#8203: weekly limit writes keep the bot's creation time and refuse a malformed one", () => {
    const remove = { ...ask(null), createdAt: 12 };
    expect(parseBridgeCommand(remove)).toEqual(remove);
    for (const createdAt of ["12", null, NaN])
      expect(() => parseBridgeCommand({ ...remove, createdAt })).toThrow("invalid creation time");
  });
  it("#4659: takes whole tokens within the engine's bounds, or none, and nothing else with it", () => {
    for (const tokens of [WEEK_TOKENS_MIN, 2_000_000, WEEK_TOKENS_MAX]) {
      const limit = { tokens, pause: true, once: false };
      expect(parseBridgeCommand(ask({ ...limit, more: 1 }))).toEqual(ask(limit));
    }
    expect(parseBridgeCommand(ask(null))).toEqual(ask(null));
    for (const tokens of [WEEK_TOKENS_MIN - 1, WEEK_TOKENS_MAX + 1, 2000.5, "2000", undefined, NaN])
      expect(() => parseBridgeCommand(ask({ tokens, pause: true, once: false }))).toThrow(
        "invalid weekly limit",
      );
    for (const limit of [undefined, 5, { tokens: 2000, pause: 1, once: false }, { tokens: 2000 }])
      expect(() => parseBridgeCommand(ask(limit))).toThrow("invalid weekly limit");
    const back = { ...ask({ tokens: 2000, pause: true, once: true }), until: 1_798_000_000_000 };
    expect(parseBridgeCommand(back)).toEqual(back);
    for (const until of [1.5, "soon", null])
      expect(() => parseBridgeCommand({ ...back, until })).toThrow("invalid weekly limit");
    const read = { type: "readBotWeek", botId: "otto", stamp };
    expect(parseBridgeCommand(read)).toEqual(read);
  });
});

describe("parseBridgeCommand for routines", () => {
  it("takes a run by its start when it has no run id, and the calendar's dates", () => {
    const session = "agent:marlow:cron:job-1:run:abc";
    expect(
      parseBridgeCommand({
        type: "readRunConversation",
        id: "job-1",
        runId: null,
        runAt: 1_795_045_912_353,
        sessionKey: session,
      }),
    ).toEqual({
      type: "readRunConversation",
      id: "job-1",
      runId: null,
      runAt: 1_795_045_912_353,
      sessionKey: session,
    });
    expect(() =>
      parseBridgeCommand({ type: "readRunConversation", id: "job-1", runId: "", runAt: 1 }),
    ).toThrow("invalid run id");
    expect(parseBridgeCommand({ type: "readCalendarRuns", from: 1, to: 2, extra: 3 })).toEqual({
      type: "readCalendarRuns",
      from: 1,
      to: 2,
    });
    expect(() => parseBridgeCommand({ type: "readCalendarRuns", from: -1, to: 2 })).toThrow();
    // #6385: one bot's, by an id checked as History's is.
    const calendar = { type: "readCalendarRuns", from: 1, to: 2 };
    expect(parseBridgeCommand({ ...calendar, botId: "pip" })).toEqual({
      ...calendar,
      botId: "pip",
    });
    for (const botId of [null, "", 7])
      expect(() => parseBridgeCommand({ ...calendar, botId })).toThrow();
    expect(parseBridgeCommand({ type: "readRoutineHistory", botId: null, offset: 0 })).toEqual({
      type: "readRoutineHistory",
      botId: null,
      offset: 0,
    });
    expect(
      parseBridgeCommand({ type: "readRoutineHistory", botId: "otto", offset: 20, extra: 1 }),
    ).toEqual({ type: "readRoutineHistory", botId: "otto", offset: 20 });
    expect(() =>
      parseBridgeCommand({ type: "readRoutineHistory", botId: null, offset: -1 }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "readRoutineHistory", botId: "", offset: 0 }),
    ).toThrow();
  });

  it("#5365: a routine's old runs are read by its id, and settled and reopened by a list no longer than an engine takes", () => {
    const read = { type: "readOldRuns", id: "daily" };
    expect(parseBridgeCommand({ ...read, extra: 1 })).toEqual(read);
    expect(() => parseBridgeCommand({ ...read, id: "" })).toThrow();
    const stamp = { gatewayId: "gw-1", target: 1 };
    const settle = { type: "archiveTasks", keys: ["one", "two"], stamp };
    const undo = { type: "restoreTasks", archived: [{ keys: ["one"], at: 5 }], stamp };
    for (const command of [settle, undo])
      expect(parseBridgeCommand({ ...command, stop: true })).toEqual(command);
    for (const keys of [undefined, "one", ["one", 2], Array(5001).fill("one")]) {
      expect(() => parseBridgeCommand({ ...settle, keys })).toThrow();
      expect(() => parseBridgeCommand({ ...undo, archived: [{ keys, at: 5 }] })).toThrow();
    }
    for (const archived of [undefined, "one", [null], [{ keys: ["one"] }]])
      expect(() => parseBridgeCommand({ ...undo, archived })).toThrow();
    for (const command of [settle, undo])
      expect(() => parseBridgeCommand({ ...command, stamp: undefined })).toThrow();
  });

  it("#6496: a held team routine is checked by its id alone", () => {
    const read = { type: "readRoutineTeam", id: "daily" };
    expect(parseBridgeCommand({ ...read, sharedSessionKey: "garden", name: "Daily" })).toEqual(
      read,
    );
    for (const id of ["", undefined, 4])
      expect(() => parseBridgeCommand({ ...read, id })).toThrow();
  });

  it("#6762: the check of a routine's next run says so, and nothing else does", () => {
    const read = { type: "readRoutineTeam", id: "daily" };
    expect(parseBridgeCommand({ ...read, next: true })).toEqual({ ...read, next: true });
    for (const next of [false, "yes", 1])
      expect(parseBridgeCommand({ ...read, next })).toEqual(read);
  });

  it("#6496: a team confirmation needs the reviewed proof and cannot name a replacement", () => {
    const stamp = { gatewayId: "gw-1", target: 1 };
    const confirmation = {
      type: "confirmRoutineTeam",
      id: "daily",
      proof: "review",
      listedOn: 2,
      stamp,
    };
    expect(parseBridgeCommand({ ...confirmation, teamId: "replacement" })).toEqual(confirmation);
    expect(() => parseBridgeCommand({ ...confirmation, proof: null })).toThrow();
  });

  it("#5463: the routines nobody opens are read together, and one is kept on by its id, on the list it was shown from", () => {
    expect(parseBridgeCommand({ type: "readUnreadRoutines", id: "daily" })).toEqual({
      type: "readUnreadRoutines",
    });
    const stamp = { gatewayId: "gw-1", target: 1 };
    const keep = { type: "keepRoutine", id: "daily", listedOn: 2, stamp };
    expect(parseBridgeCommand({ ...keep, enabled: false })).toEqual(keep);
    for (const wrong of [{ id: "" }, { listedOn: undefined }, { stamp: undefined }])
      expect(() => parseBridgeCommand({ ...keep, ...wrong })).toThrow();
  });

  it("#6427: an edit keeps the version it is held to, and never makes one up", () => {
    const fields = {
      name: "Morning check",
      text: "Look at the garden beds.",
      schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
      target: "isolated",
      delivery: "none",
    };
    const stamp = { gatewayId: "gw-1", target: 1 };
    const update = { type: "updateRoutine", id: "daily", original: fields, edit: fields, stamp };
    const held = { ...fields, updatedAt: null, change: "change-1" };
    expect(parseBridgeCommand({ ...update, expected: held })).toMatchObject({ expected: held });
    const before = parseBridgeCommand({ ...update, expected: { ...fields, updatedAt: null } });
    expect(before).toMatchObject({ expected: { updatedAt: null } });
    expect((before as { expected: object }).expected).not.toHaveProperty("change");
    expect(() => parseBridgeCommand({ ...update, expected: { ...held, change: "" } })).toThrow(
      "invalid routine change",
    );
  });
});

describe("parseBridgeCommand for a reaction", () => {
  it("F-283: a reaction's direction is a boolean or absent; any other value is refused, never taken as add", () => {
    const base = {
      type: "setReaction",
      key: "agent:otto:disk-space",
      messageId: "m1",
      emoji: "👍",
    };
    expect(parseBridgeCommand(base)).toMatchObject({ remove: false });
    expect(parseBridgeCommand({ ...base, remove: true })).toMatchObject({ remove: true });
    expect(parseBridgeCommand({ ...base, remove: false })).toMatchObject({ remove: false });
    expect(() => parseBridgeCommand({ ...base, remove: "true" })).toThrow("invalid flag");
    expect(() => parseBridgeCommand({ ...base, remove: 1 })).toThrow("invalid flag");
  });
});

describe("parseBridgeCommand for the live conversation", () => {
  const key = "agent:otto:disk-space";

  it("accepts the conversation commands and normalizes their fields", () => {
    expect(parseBridgeCommand({ type: "sendMessage", key, text: "hi", mode: "steer" })).toEqual({
      type: "sendMessage",
      key,
      text: "hi",
      mode: "auto",
      attachmentIds: [],
    });
    expect(
      parseBridgeCommand({
        type: "sendMessage",
        key,
        text: "",
        mode: "auto",
        attachmentIds: ["a-1"],
      }),
    ).toMatchObject({ attachmentIds: ["a-1"] });
    expect(
      parseBridgeCommand({ type: "sendMessage", key, text: "hi", mode: "queue" }),
    ).toMatchObject({
      mode: "queue",
    });
    expect(parseBridgeCommand({ type: "retryMessage", key, messageId: "m-1" })).toEqual({
      type: "retryMessage",
      key,
      messageId: "m-1",
    });
    expect(parseBridgeCommand({ type: "createTask", botId: "otto", text: "go" })).toEqual({
      type: "createTask",
      botId: "otto",
      text: "go",
      label: null,
    });
    expect(parseBridgeCommand({ type: "stopRun", key, runId: "run-1" })).toEqual({
      type: "stopRun",
      key,
      runId: "run-1",
    });
    expect(
      parseBridgeCommand({
        type: "answerQuestion",
        key,
        questionId: "ask_1",
        answers: { color: ["Blue"] },
      }),
    ).toEqual({ type: "answerQuestion", key, questionId: "ask_1", answers: { color: ["Blue"] } });
    // #6447: for the run that waits alone, or not said at all.
    for (const [liveOnly, kept] of [
      [true, { liveOnly: true }],
      ["yes", {}],
    ] as const) {
      const answers = { color: ["Blue"] };
      const given = { type: "answerQuestion", key, questionId: "ask_1", answers };
      expect(parseBridgeCommand({ ...given, liveOnly })).toEqual({ ...given, ...kept });
    }
    expect(parseBridgeCommand({ type: "dismissQuestion", key, questionId: "ask_1" })).toEqual({
      type: "dismissQuestion",
      key,
      questionId: "ask_1",
    });
    expect(parseBridgeCommand({ type: "readStepRaw", key, stepId: "tool:call_1" })).toEqual({
      type: "readStepRaw",
      key,
      stepId: "tool:call_1",
    });
  });

  it("#5760: a step's whole read may name its run, checked as an id", () => {
    const read = { type: "readStepRaw", key, stepId: "tool:call_1", runId: "run-2" };
    expect(parseBridgeCommand(read)).toEqual(read);
    expect(() => parseBridgeCommand({ ...read, runId: 2 })).toThrow("invalid run id");
    expect(() => parseBridgeCommand({ ...read, runId: "a\u0000b" })).toThrow("invalid run id");
  });

  it("#8937: a message or an answer over its limit is refused with the limit and what to do, for the box to show", () => {
    const send = (text: string) => parseBridgeCommand({ type: "sendMessage", key, text });
    const say = (text: string) =>
      parseBridgeCommand({
        type: "answerQuestion",
        key,
        questionId: "ask_1",
        answers: { color: [text] },
      });
    expect(send("x".repeat(32_000))).toMatchObject({ type: "sendMessage" });
    expect(() => send("x".repeat(32_001))).toThrow(
      "A message can have up to 32,000 characters. Shorten it, or add the text as a file.",
    );
    expect(say("x".repeat(4_000))).toMatchObject({ type: "answerQuestion" });
    expect(() => say("x".repeat(4_001))).toThrow(
      "An answer can have up to 4,000 characters. Shorten it.",
    );
  });

  it("rejects malformed conversation commands", () => {
    expect(() => parseBridgeCommand({ type: "sendMessage", key, text: 5 })).toThrow("invalid text");
    expect(() => parseBridgeCommand({ type: "sendMessage", key: "../x", text: "hi" })).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "retryMessage", key, messageId: "a\u0000b" }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({
        type: "retryMessage",
        key,
        messageId: "x".repeat(MAX_OPAQUE_ID_CHARS + 1),
      }),
    ).toThrow();
    expect(
      parseBridgeCommand({ type: "retryMessage", key, messageId: "x".repeat(MAX_OPAQUE_ID_CHARS) }),
    ).toMatchObject({ messageId: "x".repeat(MAX_OPAQUE_ID_CHARS) });
    // Gateway ids are opaque: the Responses adapter pairs them with a vertical bar.
    expect(
      parseBridgeCommand({ type: "readStepRaw", key, stepId: "tool:call_123|fc_456" }),
    ).toMatchObject({ stepId: "tool:call_123|fc_456" });
    expect(() =>
      parseBridgeCommand({ type: "sendMessage", key, text: "hi", attachmentIds: ["a\nb"] }),
    ).toThrow("invalid attachments");
    expect(() =>
      parseBridgeCommand({
        type: "sendMessage",
        key,
        text: "hi",
        attachmentIds: Array.from({ length: 21 }, (_, i) => `a-${i}`),
      }),
    ).toThrow("invalid attachments");
    // All the files a host holds at once can be named, and no more.
    for (const type of ["keepAttachments", "releaseAttachments", "storeAttachments"] as const) {
      const attachmentIds = Array.from({ length: 64 }, (_, i) => `a-${i}`);
      expect(parseBridgeCommand({ type, attachmentIds })).toEqual({ type, attachmentIds });
      expect(() => parseBridgeCommand({ type, attachmentIds: [...attachmentIds, "a-64"] })).toThrow(
        "invalid attachments",
      );
    }
    // As a page starts, it names those of all its drafts, and it may have none.
    for (const count of [0, 1_024]) {
      const attachmentIds = Array.from({ length: count }, (_, i) => `a-${i}`);
      const command = { type: "sweepAttachments", attachmentIds };
      expect(parseBridgeCommand(command)).toEqual(command);
    }
    const many = Array.from({ length: 1_025 }, (_, i) => `a-${i}`);
    expect(() => parseBridgeCommand({ type: "sweepAttachments", attachmentIds: many })).toThrow(
      "invalid attachments",
    );
    expect(() =>
      parseBridgeCommand({ type: "resolveApproval", key, approvalId: "ap-1", decision: "allow" }),
    ).toThrow("invalid decision");
    expect(() =>
      parseBridgeCommand({
        type: "resolveApproval",
        key,
        approvalId: "ap-1",
        decision: "allow-always",
        expiresInDays: 0,
      }),
    ).toThrow("invalid duration");
    expect(() => parseBridgeCommand({ type: "createTask", botId: "a/b", text: "go" })).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "createTask", botId: "otto", text: "go", label: "x".repeat(513) }),
    ).toThrow("invalid label");
    for (const answers of [
      {},
      [],
      { Color: ["Blue"] },
      { color: [] },
      { color: [1] },
      { a: ["1"], b: ["1"], c: ["1"], d: ["1"] },
    ]) {
      expect(() =>
        parseBridgeCommand({ type: "answerQuestion", key, questionId: "ask_1", answers }),
      ).toThrow("invalid answers");
    }
  });
});

it("#8156: the bridge takes just the task and reply ids to start a task from here", () => {
  const command = { type: "branchTask", key: "task-1", messageId: "reply-2" };
  expect(parseBridgeCommand({ ...command, text: "other words", botId: "other" })).toEqual(command);
  expect(() => parseBridgeCommand({ ...command, messageId: "" })).toThrow();
});
