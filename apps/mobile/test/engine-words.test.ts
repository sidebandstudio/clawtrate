// The phone's own lines on the engine say its machine where they said the gateway, in the desk's
// words; on a gateway they stay as they were.

import { initialState, type BotCreationState, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botFileView } from "../src/presentation/bot-files.ts";
import { waitWords } from "../src/presentation/composer.ts";
import { notConnected } from "../src/presentation/gateway-state.ts";
import { newBotFoot, noAccountsOn } from "../src/presentation/new-bot.ts";
import { outboxWords } from "../src/presentation/outbox.ts";
import { detailLabel, stripFor } from "../src/presentation/strip.ts";
import { listNote } from "../src/presentation/summary.ts";
import { safeUsageError } from "../src/usage-read.ts";

const on = "Garden Mac";
/** A Tailscale name, from its parts: no tracked file carries one. */
const tailnet = ["garden", "example", "ts", "net"].join(".");
const engine = { engine: true as const, computer: on };
const uncertain = { status: "failed", uncertain: true } as BotCreationState;
const unreadable = { artifactId: null, sizeBytes: null } as Parameters<typeof botFileView>[0];
const error = (connection: object) =>
  stripFor(
    {
      ...initialState,
      connection: { ...initialState.connection, status: "error", ...connection },
    } as ClawtrateState,
    "idle" as never,
    null,
  );

describe("the phone's lines on the engine", () => {
  it("name its machine where they named the gateway", () => {
    expect([
      waitWords("waiting", engine),
      waitWords("naming", engine),
      waitWords("elsewhere", engine),
      notConnected(on),
      outboxWords(on).checking,
      outboxWords(on).unknown,
      outboxWords("your machine").unconfirmed,
      outboxWords(on).checkingTask,
      listNote(0, { status: "loading", error: null }, on)?.body,
      listNote(0, { status: "ready", error: null }, on)?.body,
      listNote(0, { status: "error", error: null }, on)?.body,
      error(engine)?.text,
      error(engine)?.short,
      detailLabel(on),
      safeUsageError(new Error(`wss://${tailnet}/ws refused`), null, (t) => t, on),
      botFileView(unreadable, { status: "idle" } as never, true, true).note,
      newBotFoot(uncertain, false, false, true, on).note,
      noAccountsOn(on),
    ]).toEqual([
      "Waiting for Garden Mac. Your words stay here.",
      "Waiting for Garden Mac. Your words stay here.",
      "This chat is from another machine. Go back and open the task again to send there.",
      "Not connected to Garden Mac.",
      "No answer from Garden Mac yet. Checking whether it was sent…",
      "Not known whether Garden Mac received it",
      "Your machine took it, but the chat doesn't show it",
      "No answer from Garden Mac yet. Checking whether the task was made…",
      "Loading the bots on Garden Mac.",
      "No bots on Garden Mac yet.",
      "Couldn't load the bots and tasks on Garden Mac.",
      "Can't reach Garden Mac",
      undefined,
      "Message from Garden Mac",
      "Garden Mac refused",
      "This file didn't come through, so it can't be saved.",
      "Garden Mac didn't confirm whether it made your bot. Clawtrate checks before trying again.",
      "Set up Claude Code or Codex on Garden Mac from Clawtrate on your computer.",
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
      detailLabel(),
      safeUsageError(new Error("wss://gateway.example refused"), null, (t) => t),
      botFileView(unreadable, { status: "idle" } as never, true).note,
      newBotFoot(uncertain, false, false, true).note,
    ]).toEqual([
      "Waiting for the gateway. Your words stay here.",
      "This chat is from another gateway. Go back and open the task again to send there.",
      "Not connected to the gateway.",
      "No answer from the gateway yet. Checking whether it was sent…",
      "Bots appear here once the gateway has one.",
      "Can't reach the gateway",
      "Gateway's message",
      "the gateway refused",
      "The gateway didn't hand this file over, so it can't be saved.",
      "The gateway didn't confirm whether it made your bot. Create and set up checks before trying again.",
    ]);
  });
});
