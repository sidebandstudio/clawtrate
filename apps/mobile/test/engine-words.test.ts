// The phone's own lines on the engine say its machine where they said the gateway, in the desk's
// words; on a gateway they stay as they were.

import {
  initialState,
  type BotCreationState,
  type ClawtrateState,
  type GatewayAccount,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botFileView } from "../src/presentation/bot-files.ts";
import { waitWords } from "../src/presentation/composer.ts";
import {
  connectingMachine,
  notConnected,
  phoneMachine,
} from "../src/presentation/gateway-state.ts";
import { ENGINE_CONNECT_WORDS } from "../src/presentation/connect-words.ts";
import { BOT_ACTION_WORDS } from "../src/presentation/bot-actions.ts";
import { sentPictureLine } from "../src/presentation/sent-files.ts";
import { newBotFoot, noAccountsOn } from "../src/presentation/new-bot.ts";
import { outboxWords } from "../src/presentation/outbox.ts";
import { stripFor } from "../src/presentation/strip.ts";
import { listNote } from "../src/presentation/summary.ts";
import { safeUsageError } from "../src/usage-read.ts";
import { machineOf } from "../src/engine-link.ts";

const on = "Garden Mac";
/** A Tailscale name, from its parts: no tracked file carries one. */
const tailnet = ["garden", "example", "ts", "net"].join(".");
const engine = { engine: true as const, computer: on };
const uncertain = { status: "failed", uncertain: true } as BotCreationState;
const unreadable = { artifactId: null, sizeBytes: null } as Parameters<typeof botFileView>[0];
const error = (connection: object, machine?: string) =>
  stripFor(
    {
      ...initialState,
      connection: { ...initialState.connection, status: "error", ...connection },
    } as ClawtrateState,
    "idle" as never,
    null,
    machine,
  );

describe("the phone's lines on the engine", () => {
  it("#3775: New bot says to sign in to the plans of the agents its machine has, by their services", () => {
    const plan = (provider: string, status: GatewayAccount["status"]): GatewayAccount => ({
      id: `${provider}:default`,
      provider,
      label: null,
      kind: "subscription",
      made: null,
      type: null,
      status,
      expiresAt: null,
      keptBy: null,
      logoutSupported: false,
    });
    const on = (...accounts: GatewayAccount[]) =>
      noAccountsOn("Garden Mac", { ...initialState.accounts, accounts });
    expect([
      on(plan("claude", "missing"), plan("codex", "missing")),
      on(plan("claude", "missing"), plan("codex", "not-found")),
      on(plan("codex", "missing"), plan("kiro", "unchecked"), plan("claude", "missing")),
      on(plan("claude", "not-found"), plan("codex", "not-found")),
    ]).toEqual([
      "Sign in to Claude or ChatGPT on Garden Mac first, in Clawtrate on your computer.",
      "Sign in to Claude on Garden Mac first, in Clawtrate on your computer.",
      "Sign in to ChatGPT, Kiro or Claude on Garden Mac first, in Clawtrate on your computer.",
      "Set up an agent on Garden Mac first, in Clawtrate on your computer.",
    ]);
  });

  it("name its machine where they named the gateway", () => {
    expect([
      waitWords("waiting", engine),
      waitWords("naming", engine),
      waitWords("elsewhere", engine),
      notConnected(on),
      outboxWords(on).checking,
      outboxWords(on).unknown,
      outboxWords("your computer").unconfirmed,
      outboxWords(on).checkingTask,
      listNote(0, { status: "loading", error: null }, on)?.body,
      listNote(0, { status: "ready", error: null }, on)?.body,
      listNote(0, { status: "error", error: null }, on)?.body,
      error(engine, on)?.text,
      error(engine, on)?.short,
      safeUsageError(new Error(`wss://${tailnet}/ws refused`), null, (t) => t, on),
      botFileView(unreadable, { status: "idle" } as never, true, true).note,
      newBotFoot(uncertain, false, null, true, on).note,
      noAccountsOn(on, initialState.accounts),
    ]).toEqual([
      "Waiting for Garden Mac. Your words stay here.",
      "Waiting for Garden Mac. Your words stay here.",
      "This chat is from another computer. Go back and open the task again to send there.",
      "Not connected to Garden Mac.",
      "No answer from Garden Mac yet. Checking whether it was sent…",
      "Not known whether Garden Mac received it",
      "Your computer took it, but the chat doesn't show it",
      "No answer from Garden Mac yet. Checking whether the task was made…",
      "Loading the bots on Garden Mac.",
      "No bots on Garden Mac yet.",
      "Couldn't load the bots and tasks on Garden Mac.",
      "Can't reach Garden Mac",
      undefined,
      "Garden Mac refused",
      "This file didn't come through, so it can't be saved.",
      "Garden Mac didn't confirm whether it made your bot. Clawtrate checks before trying again.",
      "Set up an agent on Garden Mac first, in Clawtrate on your computer.",
    ]);
  });

  it("#9018: before the bots were ever read, Home doesn't say there are none", () => {
    const idle = { status: "idle", error: null };
    expect([listNote(0, idle, on), listNote(0, idle)]).toEqual([
      {
        title: "Bots not loaded yet",
        body: "The bots on Garden Mac show here once it connects.",
        state: "loading",
      },
      {
        title: "Bots not loaded yet",
        body: "Your bots show here once this iPhone connects.",
        state: "loading",
      },
    ]);
  });

  it("keep a gateway's words", () => {
    expect([
      waitWords("waiting", {}),
      waitWords("elsewhere", {}),
      notConnected(),
      outboxWords().checking,
      listNote(0, { status: "ready", error: null })?.body,
      error({})?.short,
      safeUsageError(new Error("wss://gateway.example refused"), null, (t) => t),
      botFileView(unreadable, { status: "idle" } as never, true).note,
      newBotFoot(uncertain, false, null, true).note,
    ]).toEqual([
      "Waiting for the gateway. Your words stay here.",
      "This chat is from another gateway. Go back and open the task again to send there.",
      "Not connected to the gateway.",
      "No answer from the gateway yet. Checking whether it was sent…",
      "Bots appear here once the gateway has one.",
      "Can't reach the gateway",
      "the gateway refused",
      "The gateway didn't hand this file over, so it can't be saved.",
      "The gateway didn't confirm whether it made your bot. Create and set up checks before trying again.",
    ]);
  });
});

describe("the machine's name on the engine", () => {
  /** A documentation address, from its parts. */
  const address = [198, 51, 100, 7].join(".");
  const before = (host: string) => phoneMachine({}, { computer: machineOf(host) });

  it("before its hello, is its code's host: a Tailscale name's first part, else as written, with no port", () => {
    expect([
      before(`${tailnet}:443`),
      before(tailnet.toUpperCase()),
      before("garden.example.com:8443"),
      before(address),
      before(`${address}:4410`),
      phoneMachine({}),
    ]).toEqual(["garden", "GARDEN", "garden.example.com", address, address, "your computer"]);
  });

  it("after a hello, is the hello's; an engine that names nothing leaves the session's", () => {
    expect(phoneMachine({ computer: on }, { computer: "garden" })).toBe(on);
    expect(phoneMachine({ computer: "this computer" }, { computer: "garden" })).toBe("garden");
  });

  it("#3748: the connection screens say your computer, not the address, until a name is kept", () => {
    const joined = (host: string) => ({ host, computer: machineOf(host) });
    const name = connectingMachine({}, joined(`${address}:4410`));
    expect([
      name,
      connectingMachine({}, joined("garden.example.com:8443")),
      connectingMachine({}, joined(`${tailnet}:443`)),
      connectingMachine({}, { host: `${address}:4410`, computer: on }),
      connectingMachine({ computer: on }, joined(address)),
    ]).toEqual(["your computer", "your computer", "garden", on, on]);
    expect([
      ENGINE_CONNECT_WORDS.cantReach(name),
      ENGINE_CONNECT_WORDS.cantReachLine,
      ENGINE_CONNECT_WORDS.check(name, false),
    ]).toEqual([
      "Can't reach your computer",
      "Clawtrate keeps trying.",
      "Check that your phone is on the same Wi-Fi as your computer.",
    ]);
  });

  it("says Can't reach it in the strip before any welcome, from the runtime's engine", () => {
    const refused = {
      error: { code: "PROTOCOL_MISMATCH", message: "Another protocol.", hint: null },
    };
    expect(error(refused, before(tailnet))).toMatchObject({ text: "Can't reach garden" });
    expect(error(refused, before(tailnet))?.short).toBeUndefined();
    expect(error(refused)).toMatchObject({ short: "Can't reach the gateway" });
  });

  it("names it in a lost bot change and a picture gone, and a gateway keeps its words", () => {
    expect([
      BOT_ACTION_WORDS.unconfirmed("Ada", on),
      sentPictureLine("gone", on),
      BOT_ACTION_WORDS.unconfirmed("Ada"),
      sentPictureLine("gone"),
      sentPictureLine("failed", on),
    ]).toEqual([
      "Couldn't confirm the change to Ada. Home shows what Garden Mac kept once it reconnects.",
      "This picture is no longer on Garden Mac.",
      "Couldn't confirm the change to Ada. Home shows what the gateway kept once it reconnects.",
      "The gateway no longer keeps this picture.",
      "The picture didn't load.",
    ]);
  });
});
