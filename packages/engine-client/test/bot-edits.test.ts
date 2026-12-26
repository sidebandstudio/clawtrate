// A change to one of a bot's lists sends only what the person added or removed, so what another
// device changed in between stays: against a real engine in this process, two devices on it.
import type { BridgeCommand, ConnectionState } from "@clawtrate/core";
import {
  CHANGED_WHILE_CHOOSING,
  EFFORT_CHANGED_ELSEWHERE,
  initialState,
  parseBridgeCommand,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { OutcomeUnknownError } from "../src/errors.ts";
import { welcomed } from "../src/fold/connection.ts";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** What `me` sent of `bot.update`, in order. */
const updates = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "bot.update")
    .map((frame) => frame.payload as Record<string, unknown>);

const denied = (me: Peer, botId: string) => me.client.bot(botId)?.rules?.deny ?? [];

/**
 * Two devices that both show a bot denied `mail`, with Otto left out. While `is.lost` is set,
 * the phone's change never arrives; with `is.older`, the engine's welcome doesn't say it takes an
 * edit.
 */
async function twoDevices(older = false) {
  const { address } = await engine([]);
  const is = { lost: false, older };
  const phone = await peer(address, {
    withhold: (frame) => is.lost && frame.kind === "bot.update",
    reshape(frame) {
      if (is.older && frame.t === "welcome") {
        delete frame.botEdits;
        delete frame.programChanges;
      }
    },
  });
  const mac = await peer(address);
  const [ada, otto, pip] = [await bot(mac), await bot(mac, "Otto"), await bot(mac, "Pip")];
  const send = (me: Peer, command: Record<string, unknown>) =>
    me.apply({ ...command, botId: ada, stamp: stamp(me.client) } as unknown as BridgeCommand);
  await send(mac, { type: "setBotRules", rules: { deny: ["mcp__mail"] } });
  await send(mac, { type: "setBotClosedTo", closedTo: [otto] });
  for (const me of [mac, phone])
    await until(me.client, () => me.client.bot(ada)?.closedTo && denied(me, ada).length === 1);
  const before = updates(phone).length;
  return { phone, mac, is, ada, otto, pip, send, sent: () => updates(phone).slice(before) };
}

/** The phone's connection drops with its change on the way, and comes back after `meanwhile`. */
async function dropsWhile(
  { phone, is, sent }: Awaited<ReturnType<typeof twoDevices>>,
  press: () => Promise<unknown>,
  meanwhile: () => Promise<unknown>,
) {
  is.lost = true;
  const pressed = press().then(
    () => "saved",
    (error: unknown) => error,
  );
  await expect.poll(() => sent().length).toBe(1);
  phone.sockets.at(-1)!.socket.terminate();
  await until(phone.client, (state) => state.connection.status === "reconnecting");
  await meanwhile();
  is.lost = false;
  phone.clock.advance(RETRY_FIRST_MS);
  return pressed;
}

describe("a choice made on another subscription", () => {
  const runsOnWas = { provider: "codex", account: "codex:codex" };
  const press = { type: "setBotModel", model: "small", effort: null, runsOnWas };

  it("#5918: an older engine gets the usual change, and a guarded write stays guarded on reconnect", async () => {
    const old = await twoDevices(true);
    await old.send(old.phone, press);
    expect(old.sent()).toEqual([{ botId: old.ada, model: "small" }]);
    const two = await twoDevices();
    const outcome = await dropsWhile(
      two,
      () => two.send(two.phone, press),
      async () => {
        two.is.older = true;
      },
    );
    expect(outcome).toBeInstanceOf(OutcomeUnknownError);
    expect(two.sent()).toHaveLength(1);
    expect(two.mac.client.bot(two.ada)?.model).toBeNull();
  });

  it("#5918: a same-program press that would switch programs after reconnect is refused", async () => {
    const two = await twoDevices();
    const { phone, mac, send, ada } = two;
    const outcome = await dropsWhile(
      two,
      () =>
        send(phone, {
          ...press,
          type: "changeBotAccount",
          provider: "codex",
          account: "codex:codex",
        }),
      () => mac.client.command("bot.update", { botId: ada, agent: "claude" }),
    );
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain(CHANGED_WHILE_CHOOSING);
    expect(two.sent()).toHaveLength(2);
    expect(two.sent()[1]).toEqual(two.sent()[0]);
    expect(mac.client.bot(ada)?.agent).toBe("claude");
  });
});

describe("#4486: a change to a bot's list sends what the person changed", () => {
  it("#4486: a rule sent again after a dropped connection keeps the rule another device added in between", async () => {
    const two = await twoDevices();
    const { phone, mac, ada, send, sent } = two;
    const outcome = await dropsWhile(
      two,
      () => send(phone, { type: "setBotRules", rules: { deny: ["mcp__mail", "web"] } }),
      () => send(mac, { type: "setBotRules", rules: { deny: ["mcp__mail", "shell"] } }),
    );
    expect(outcome).toBe("saved");
    const edit = { rules: { add: ["web"], remove: [] } };
    expect(sent()).toEqual([
      { botId: ada, edit },
      { botId: ada, edit },
    ]);
    await until(mac.client, () => denied(mac, ada).includes("web"));
    expect(denied(mac, ada)).toEqual(["mcp__mail", "shell", "web"]);
  });

  it("#4486: a bot left out, sent again after a dropped connection, keeps what another device changed in between", async () => {
    const two = await twoDevices();
    const { phone, mac, ada, otto, pip, send } = two;
    const outcome = await dropsWhile(
      two,
      () => send(phone, { type: "setBotClosedTo", closedTo: [otto, pip] }),
      () => send(mac, { type: "setBotClosedTo", closedTo: [] }),
    );
    expect(outcome).toBe("saved");
    await until(mac.client, () => mac.client.bot(ada)?.closedTo?.includes(pip));
    expect(mac.client.bot(ada)?.closedTo).toEqual([pip]);
  });

  it("#4486: a change to a list is never sent again to an engine put back to one that would ignore it", async () => {
    const two = await twoDevices();
    const { phone, mac, is, ada, send, sent } = two;
    const outcome = await dropsWhile(
      two,
      () => send(phone, { type: "setBotRules", rules: { deny: ["mcp__mail", "web"] } }),
      async () => void (is.older = true),
    );
    expect(outcome).toBeInstanceOf(OutcomeUnknownError);
    expect(sent()).toHaveLength(1);
    expect(denied(mac, ada)).toEqual(["mcp__mail"]);
  });

  it("#4486: an engine from before gets the whole list, and gets it again once it is updated", async () => {
    const two = await twoDevices(true);
    const { phone, mac, is, ada, otto, pip, send, sent } = two;
    expect(phone.client.state.connection.botEdits).toBe(false);
    const rules = { deny: ["mcp__mail", "web"] };
    const outcome = await dropsWhile(
      two,
      () => send(phone, { type: "setBotRules", rules }),
      async () => void (is.older = false),
    );
    expect(outcome).toBe("saved");
    expect(sent()).toEqual([
      { botId: ada, rules },
      { botId: ada, rules },
    ]);
    await until(mac.client, () => denied(mac, ada).includes("web"));
    // Updated now: the next change goes alone.
    await send(phone, { type: "setBotClosedTo", closedTo: [otto, pip] });
    expect(sent()[2]).toEqual({ botId: ada, edit: { closedTo: { add: [pip], remove: [] } } });
  });

  it("#4486: the files a bot may change go only when they change, and null takes them away", async () => {
    const { phone, ada, send, sent } = await twoDevices();
    const files = { deny: ["mcp__mail"], writeOnly: ["habits.md"] };
    await send(phone, { type: "setBotRules", rules: files });
    await until(phone.client, () => phone.client.bot(ada)?.rules?.writeOnly);
    await send(phone, { type: "setBotRules", rules: { deny: [], writeOnly: ["habits.md"] } });
    await until(phone.client, () => denied(phone, ada).length === 0);
    await send(phone, { type: "setBotRules", rules: null });
    expect(sent().map(({ edit }) => (edit as { rules: unknown }).rules)).toEqual([
      { add: [], remove: [], writeOnly: ["habits.md"] },
      { add: [], remove: ["mcp__mail"] },
      { add: [], remove: [], writeOnly: null },
    ]);
    await until(phone.client, () => phone.client.bot(ada)?.rules === undefined);
  });

  it("#4486: Every bot, No bot and a list made from No bot go as the whole choice, and a bot switched off alone", async () => {
    const { phone, ada, otto, pip, send, sent } = await twoDevices();
    await send(phone, { type: "setBotClosedTo", closedTo: [otto, pip] });
    await send(phone, { type: "setBotClosedTo", closedTo: "all" });
    await until(phone.client, () => phone.client.bot(ada)?.closedTo === "all");
    await send(phone, { type: "setBotClosedTo", closedTo: [otto] });
    await send(phone, { type: "setBotClosedTo", closedTo: null });
    expect(sent()).toEqual([
      { botId: ada, edit: { closedTo: { add: [pip], remove: [] } } },
      { botId: ada, closedTo: "all" },
      { botId: ada, closedTo: [otto] },
      { botId: ada, closedTo: null },
    ]);
  });

  it("#4486: Remove on an allowed action names that one, and an engine from before gets the list left", async () => {
    const { phone, is, ada, send, sent } = await twoDevices();
    const action = { kind: "command", command: "git status" };
    await send(phone, { type: "removeAllowedAction", action });
    is.older = true;
    phone.sockets.at(-1)!.socket.terminate();
    await until(phone.client, (state) => state.connection.status === "reconnecting");
    phone.clock.advance(RETRY_FIRST_MS);
    await until(phone.client, (state) => state.connection.status === "connected");
    await until(phone.client, () => phone.client.bot(ada));
    await send(phone, { type: "removeAllowedAction", action });
    expect(sent()).toEqual([
      { botId: ada, edit: { allowed: { remove: [{ ...action, on: null }] } } },
      { botId: ada, allowed: [] },
    ]);
  });

  it("#4443: a file that changed since its entries were listed is told in words, and none listed is null", async () => {
    const { phone, ada } = await twoDevices();
    const apply = (command: Record<string, unknown>) => phone.apply(parseBridgeCommand(command));
    expect(await apply({ type: "listKeptRules", botId: ada })).toBeNull();
    const removal = { type: "removeKeptRule", botId: ada, stamp: stamp(phone.client) };
    const hash = "a".repeat(64);
    await expect(apply({ ...removal, index: 0, hash })).rejects.toThrow(
      "That file has just changed. This is what's in it now.",
    );
    for (const wrong of [{ hash }, { index: -1, hash }, { index: 0 }, { index: 0, hash: "a" }]) {
      expect(() => parseBridgeCommand({ ...removal, ...wrong })).toThrow("invalid");
    }
  });

  it.each([null, "low"])(
    "#4609: a Mac model menu showing %s keeps the effort received before the press",
    async (shown) => {
      const { phone, mac, ada, send } = await twoDevices();
      await send(mac, { type: "setBotModel", model: "gpt-a", effort: shown });
      const choose = (model: string, effort: string | null) =>
        mac.apply(
          parseBridgeCommand({
            type: "setBotModel",
            botId: ada,
            model,
            effort,
            shownEffort: shown,
            stamp: stamp(mac.client),
          }),
        );
      await send(phone, { type: "setBotEffort", effort: "high" });
      await until(mac.client, () => mac.client.bot(ada)?.effort === "high");
      await choose("gpt-b", shown);
      await until(phone.client, () => phone.client.bot(ada)?.model === "gpt-b");
      expect(phone.client.bot(ada)?.effort).toBe("high");
      await choose("gpt-c", "medium");
      await until(phone.client, () => phone.client.bot(ada)?.model === "gpt-c");
      expect(phone.client.bot(ada)?.effort).toBe("medium");
    },
  );

  it("#4486: choosing a model keeps the effort another device just set, and sends one that changes", async () => {
    const two = await twoDevices();
    const { phone, mac, ada, send, sent } = two;
    await send(mac, { type: "setBotModel", model: "gpt-a", effort: "low" });
    await until(phone.client, () => phone.client.bot(ada)?.effort === "low");
    const outcome = await dropsWhile(
      two,
      () => send(phone, { type: "setBotModel", model: "gpt-b", effort: "low" }),
      () => send(mac, { type: "setBotModel", model: "gpt-a", effort: "high" }),
    );
    expect(outcome).toBe("saved");
    await until(mac.client, () => mac.client.bot(ada)?.model === "gpt-b");
    expect(mac.client.bot(ada)?.effort).toBe("high");
    await until(phone.client, () => phone.client.bot(ada)?.effort === "high");
    await send(phone, { type: "setBotModel", model: "gpt-a", effort: "low" });
    expect(sent().at(-1)).toEqual({ botId: ada, model: "gpt-a", effort: "low" });
  });

  it("#4486: whether an engine takes them is its welcome's `botEdits`, and false for one from before", () => {
    const said = (more: object, from: ConnectionState = initialState.connection) =>
      welcomed(
        from,
        {
          t: "welcome",
          protocol: 1,
          engineId: "e",
          startId: "s",
          version: "1",
          scopes: [],
          ...more,
        },
        0,
      );
    expect(said({ botEdits: true }).botEdits).toBe(true);
    for (const odd of ["true", 1, {}, null]) expect(said({ botEdits: odd }).botEdits).toBe(false);
    expect(said({}, said({ botEdits: true })).botEdits).toBe(false);
  });
});

describe("#4320: what a bot asks about first", () => {
  it("#4320: a tool put on the list or taken off keeps what another device did, and one turned off leaves the list with it", async () => {
    const { phone, mac, ada, send, sent } = await twoDevices();
    const own = (tool: string) => `mcp__clawtrate__${tool}`;
    const list = (me: Peer) => me.client.bot(ada)?.askFirst ?? [];
    // T3 Code isn't here.
    const missing = ["send_to_t3_thread", "start_t3_thread"];
    expect(phone.client.bot(ada)?.canAsk).toEqual({ without: missing, connected: false });
    expect(phone.client.state.connection.askFirst?.tools).toContain("message_bot");
    expect(phone.client.state.connection.askFirst?.on.codex).toEqual(["own"]);
    const change = (add: string[], remove: string[]) => ({ type: "setBotAskFirst", add, remove });
    await send(mac, change([own("start_task")], []));
    await until(phone.client, () => list(phone).length === 1);
    await send(phone, change([own("message_bot"), own("send_file")], []));
    await until(mac.client, () => list(mac).length === 3);
    await send(mac, change([], [own("start_task")]));
    await until(phone.client, () => list(phone).length === 2);
    const seen = { deny: ["mcp__mail"] };
    const rules = { deny: ["mcp__mail", own("send_file")] };
    await send(phone, { type: "setBotRules", rules, seen, unask: [own("send_file")] });
    expect(sent().at(-1)).toEqual({
      botId: ada,
      edit: {
        rules: { add: [own("send_file")], remove: [] },
        askFirst: { remove: [own("send_file")] },
      },
    });
    await until(mac.client, () => denied(mac, ada).length === 2);
    expect(list(mac)).toEqual([own("message_bot")]);
  });

  it("#4320: a tool the engine won't put on the list says the change wasn't saved, and not the tool's own name", async () => {
    const { phone, ada, send } = await twoDevices();
    const add = ["mcp__clawtrate__start_t3_thread"];
    await expect(send(phone, { type: "setBotAskFirst", add, remove: [] })).rejects.toThrow(
      /^That change wasn't saved\.$/,
    );
    expect(phone.client.bot(ada)?.askFirst).toBeUndefined();
    // Another refusal is said as the engine gives it.
    const many = Array.from({ length: 65 }, (_, n) => `mcp__server-${n}`);
    await expect(send(phone, { type: "setBotAskFirst", add: many, remove: [] })).rejects.toThrow(
      "The tools a bot asks about are a list of at most 64 names.",
    );
  });

  it("#4320: what a program can be asked about is its engine's word, and gone with one that says nothing", () => {
    const welcome = {
      t: "welcome" as const,
      protocol: 1,
      engineId: "e",
      startId: "s",
      version: "1",
      scopes: [],
    };
    const on = { codex: ["own" as const] };
    const askFirst = { tools: ["message_bot"], on };
    const said = welcomed(initialState.connection, { ...welcome, askFirst }, 0);
    expect(said.askFirst).toEqual(askFirst);
    expect(welcomed(said, welcome, 0)).not.toHaveProperty("askFirst");
  });
});

describe("#4608: a change is worked out from the list the person saw", () => {
  it("#4608: a rule added on a screen drawn before another device's change keeps that rule and its files", async () => {
    const { phone, mac, ada, send, sent } = await twoDevices();
    const seen = { deny: ["mcp__mail"] };
    const theirs = { deny: ["shell"], writeOnly: ["habits.md"] };
    await send(mac, { type: "setBotRules", rules: theirs });
    await until(phone.client, () => denied(phone, ada).includes("shell"));
    await send(phone, { type: "setBotRules", rules: { deny: ["mcp__mail", "web"] }, seen });
    expect(sent()).toEqual([{ botId: ada, edit: { rules: { add: ["web"], remove: [] } } }]);
    await until(mac.client, () => denied(mac, ada).includes("web"));
    expect(mac.client.bot(ada)?.rules).toMatchObject({
      deny: ["shell", "web"],
      writeOnly: ["habits.md"],
    });
  });

  it("#4608: the files chosen on a screen drawn before another device's change keep its rule", async () => {
    const { phone, mac, ada, send, sent } = await twoDevices();
    const seen = { deny: ["mcp__mail"] };
    await send(mac, { type: "setBotRules", rules: { deny: ["mcp__mail", "shell"] } });
    await until(phone.client, () => denied(phone, ada).includes("shell"));
    const rules = { deny: ["mcp__mail"], writeOnly: ["habits.md"] };
    await send(phone, { type: "setBotRules", rules, seen });
    const edit = { rules: { add: [], remove: [], writeOnly: ["habits.md"] } };
    expect(sent()).toEqual([{ botId: ada, edit }]);
    await until(mac.client, () => mac.client.bot(ada)?.rules?.writeOnly);
    expect(denied(mac, ada)).toEqual(["mcp__mail", "shell"]);
  });

  it("#4608: a bot left out on a screen drawn before another device's change keeps the one it left out", async () => {
    const { phone, mac, ada, otto, pip, send, sent } = await twoDevices();
    await send(mac, { type: "setBotClosedTo", closedTo: null });
    await until(phone.client, () => phone.client.bot(ada)?.closedTo === undefined);
    await send(mac, { type: "setBotClosedTo", closedTo: [otto] });
    await until(phone.client, () => phone.client.bot(ada)?.closedTo?.includes(otto));
    await send(phone, { type: "setBotClosedTo", closedTo: [pip], seen: null });
    expect(sent()).toEqual([{ botId: ada, edit: { closedTo: { add: [pip], remove: [] } } }]);
    await until(mac.client, () => mac.client.bot(ada)?.closedTo?.includes(pip));
    expect(mac.client.bot(ada)?.closedTo).toEqual([otto, pip]);
  });

  it("#4608: a caller that doesn't say what it saw is compared with the newest list, as before", async () => {
    const { phone, mac, ada, otto, pip, send, sent } = await twoDevices();
    await send(mac, { type: "setBotRules", rules: { deny: ["mcp__mail", "shell"] } });
    await send(mac, { type: "setBotClosedTo", closedTo: [otto, pip] });
    await until(phone.client, () => phone.client.bot(ada)?.closedTo?.includes(pip));
    await send(phone, { type: "setBotRules", rules: { deny: ["mcp__mail", "web"] } });
    await send(phone, { type: "setBotClosedTo", closedTo: [otto] });
    expect(sent()).toEqual([
      { botId: ada, edit: { rules: { add: ["web"], remove: ["shell"] } } },
      { botId: ada, edit: { closedTo: { add: [], remove: [pip] } } },
    ]);
  });

  it.each([false, true])(
    "#4608: a list the person didn't change sends nothing, to an engine from before too (%s)",
    async (older) => {
      const { phone, mac, ada, otto, send, sent } = await twoDevices(older);
      const seen = { deny: ["mcp__mail"], writeOnly: ["habits.md"] };
      await send(mac, { type: "setBotRules", rules: { deny: ["shell"] } });
      await until(phone.client, () => denied(phone, ada).includes("shell"));
      await send(phone, { type: "setBotRules", rules: seen, seen });
      await send(phone, { type: "setBotRules", rules: null, seen: null });
      await send(phone, { type: "setBotClosedTo", closedTo: [otto], seen: [otto] });
      expect(sent()).toEqual([]);
      expect(denied(mac, ada)).toEqual(["shell"]);
    },
  );
});

describe("#1707: the effort menu's choice", () => {
  const choose = (
    me: Peer,
    botId: string,
    effort: string,
    shownEffort: string | null,
    at = stamp(me.client),
  ) =>
    me.apply(
      parseBridgeCommand({
        type: "setBotEffort",
        botId,
        provider: "codex",
        model: "gpt-a",
        effort,
        shownEffort,
        stamp: at,
      }),
    );

  it("#1707: an effort chosen from a menu drawn before another device's choice is refused, and that choice stays", async () => {
    const { phone, mac, ada } = await twoDevices();
    await choose(mac, ada, "low", null);
    await until(phone.client, () => phone.client.bot(ada)?.effort === "low");
    // Sent at once, as when the phone hasn't yet heard of the other device's choice.
    await choose(mac, ada, "medium", "low");
    await expect(choose(phone, ada, "high", "low")).rejects.toThrow(EFFORT_CHANGED_ELSEWHERE);
    await until(phone.client, () => phone.client.bot(ada)?.effort === "medium");
    expect(mac.client.bot(ada)?.effort).toBe("medium");
    // Held to the effort it shows now, it is taken.
    await choose(phone, ada, "high", "medium");
    await until(mac.client, () => mac.client.bot(ada)?.effort === "high");
  });

  it("#1707: an effort chosen again after its reply was lost is taken, though the menu still shows the old one", async () => {
    const { phone, mac, ada } = await twoDevices();
    await choose(mac, ada, "low", null);
    await until(phone.client, () => phone.client.bot(ada)?.effort === "low");
    await choose(phone, ada, "high", "low");
    // The reply never reached the menu, so the second tap sends the effort it still shows.
    await choose(phone, ada, "high", "low");
    await until(mac.client, () => mac.client.bot(ada)?.effort === "high");
  });

  it("#1707: an effort chosen on a screen drawn on another engine sends nothing", async () => {
    const { phone, ada, sent } = await twoDevices();
    const elsewhere = { ...stamp(phone.client), gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100" };
    await expect(choose(phone, ada, "high", null, elsewhere)).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    expect(sent()).toEqual([]);
  });
});
