// A bot makes a bot with the person (#1444, F-628): the request is a write of its own among
// the run's steps, read strictly, judged by the test a rename is held to, and made at most once a
// run; Undo removes only the bot it made, and only while nobody has written to it.

import { describe, expect, it } from "vitest";
import { newBotLineWords, undoOffered, writtenTo, type NewBotLine } from "../src/bot-requests.ts";

const JOB = "Keeps my reading list and tells me what to read next.";

const line = (over: Partial<NewBotLine> = {}): NewBotLine => ({
  botId: "clawtrate-main-bot",
  run: "run-1",
  stamp: { gatewayId: "gateway-a", target: 1 },
  status: "made",
  name: "Wren",
  job: JOB,
  made: "wren",
  createdAt: 1_700,
  reason: null,
  error: null,
  stays: false,
  filesKept: false,
  ...over,
});

describe("F-628: Made, with Open and Undo", () => {
  it("F-628: the line says Made and what became of it", () => {
    expect(newBotLineWords(line())).toBe("Made Wren");
    expect(newBotLineWords(line({ status: "undone" }))).toBe("Wren was removed.");
    expect(newBotLineWords(line({ status: "refused", reason: "not-asked" }))).toBe(
      "No bot was made: only a message you send here can ask for one.",
    );
  });
});

describe("F-628: Undo never loses what was there before, or written since", () => {
  it("F-628: a send of this device still on its way to the bot, in any of its conversations, counts as written to", () => {
    const sending = {
      tasksByBot: {},
      transcripts: { "agent:wren:reading": { items: [], outbox: [{}] } },
    } as never;
    expect(writtenTo(sending, "wren")).toBe(true);
    expect(undoOffered(line(), sending)).toBe(false);
  });
});
