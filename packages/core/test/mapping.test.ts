import { describe, expect, it } from "vitest";
import { interSessionStart, mapHistory, mapSessionRow, safeAvatarUrl } from "../src/mapping.ts";
import { plainPreview } from "../src/plain-preview.ts";
import { chatHistory } from "./fixtures.ts";

describe("safeAvatarUrl", () => {
  it("allows image data URIs and https only", () => {
    expect(safeAvatarUrl("data:image/png;base64,AAAA")).not.toBeNull();
    expect(safeAvatarUrl("https://example.com/a.png")).not.toBeNull();
    expect(safeAvatarUrl("http://example.com/a.png")).toBeNull();
    expect(safeAvatarUrl("data:text/html;base64,AAAA")).toBeNull();
    expect(safeAvatarUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("a message from another session that started a run (F-120)", () => {
  /** The recipient's task as `chat.history` shows it; `named` puts the run on the message's row. */
  const rows = (named: boolean) => [
    {
      role: "assistant",
      content: "Could you look over the plan?",
      provenance: { kind: "inter_session", sourceSessionKey: "agent:atlas:main" },
      timestamp: 1,
      __openclaw: {
        id: "m1",
        seq: 1,
        idempotencyKey: "run-2:user",
        ...(named ? { runId: "run-2" } : {}),
      },
    },
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "plan.md" } }],
      timestamp: 2,
      __openclaw: { id: "a1", seq: 2, runId: "run-2" },
    },
    {
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "read",
      content: [{ type: "text", text: "The plan." }],
      timestamp: 3,
      __openclaw: { id: "t1", seq: 3, runId: "run-2" },
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Happy to help." }],
      timestamp: 4,
      __openclaw: { id: "a2", seq: 4, runId: "run-2" },
    },
  ];

  it("keeps its own item, and the run's reply is shown in the run's own, when its row names the run", () => {
    // OpenClaw 2026.11.10 on a bot whose runtime mirrors its rows names the run on the message's
    // row. Joined to that run, the reply would sit in the item the "Message from" card replaces.
    const items = mapHistory(rows(true));
    expect(items.map((item) => item.id)).toEqual(["m1:0", "a1:1"]);
    expect(items[0]!.blocks).toMatchObject([
      { kind: "text", text: "Could you look over the plan?" },
    ]);
    expect(items[1]!.blocks.map((block) => block.kind)).toEqual(["tool-call", "text"]);
    expect(items[1]!.blocks.at(-1)).toMatchObject({ kind: "text", text: "Happy to help." });
  });

  it("maps the same whether or not the gateway names the run on its row", () => {
    expect(mapHistory(rows(true))).toEqual(mapHistory(rows(false)));
  });

  it("is told by its key: another run's key, a user row or no provenance is not one", () => {
    const [message] = rows(true);
    expect(interSessionStart(message!)).toBe("run-2");
    expect(interSessionStart(rows(false)[0]!)).toBe("run-2");
    expect(
      interSessionStart({
        ...message,
        __openclaw: { id: "m1", runId: "run-3", idempotencyKey: "run-2:user" },
      }),
    ).toBeNull();
    expect(interSessionStart({ ...message, role: "user" })).toBeNull();
    expect(interSessionStart({ ...message, provenance: { kind: "external_user" } })).toBeNull();
    expect(interSessionStart({ ...message, __openclaw: { id: "m1", runId: "run-2" } })).toBeNull();
  });
});

describe("mapHistory", () => {
  const items = mapHistory(chatHistory.messages);

  it("merges one run's assistant rounds into a single turn", () => {
    expect(items.map((item) => item.role)).toEqual([
      "user",
      "assistant",
      "system",
      "user",
      "assistant",
    ]);
    expect(items[1]!.blocks.map((block) => block.kind)).toEqual(["reasoning", "tool-call", "text"]);
  });

  it("attaches each tool result to its call and pretty-prints arguments", () => {
    const call = items[1]!.blocks[1]!;
    expect(call).toEqual({
      kind: "tool-call",
      callId: "call_1",
      name: "ls",
      argumentsText: '{\n  "path": "."\n}',
      result: { isError: false, text: '"AGENTS.md"\n"notes/"' },
    });
    const failed = items[4]!.blocks[0]!;
    expect(failed).toMatchObject({
      name: "write",
      argumentsText: '{\n  "path": "log.md"\n}',
      result: { isError: true, text: "permission denied" },
    });
  });

  it("renders compaction boundaries as system rows", () => {
    expect(items[2]!.blocks).toEqual([{ kind: "text", text: "Earlier messages were compacted" }]);
  });

  it("reads string and block content for user messages", () => {
    expect(items[0]!.blocks).toEqual([{ kind: "text", text: "The disk is 94% full." }]);
    expect(items[3]!.blocks).toEqual([{ kind: "text", text: "Clear it." }]);
  });

  it("produces unique display keys even when entry ids repeat", () => {
    const repeated = mapHistory([
      { role: "user", content: "a", __openclaw: { id: "same" } },
      { role: "user", content: "b", __openclaw: { id: "same" } },
    ]);
    expect(new Set(repeated.map((item) => item.id)).size).toBe(2);
  });

  it("truncates very long tool output", () => {
    const [item] = mapHistory([
      { role: "assistant", content: [{ type: "toolCall", id: "c", name: "read", arguments: {} }] },
      { role: "toolResult", toolCallId: "c", content: "x".repeat(9000) },
    ]);
    const call = item!.blocks[0]!;
    expect(call.kind === "tool-call" && call.result!.text.length).toBeLessThan(8100);
  });
});

describe("plainPreview", () => {
  it("turns tables, lists and emphasis into one readable line", () => {
    expect(plainPreview("Done **now**.\n\n| Set | Size |\n| --- | ---: |\n| Photos | 1 GB |")).toBe(
      "Done now. · Set · Size · Photos · 1 GB",
    );
    expect(plainPreview("## Saturday\n\n- **8:30** Leave")).toBe("Saturday 8:30 Leave");
    expect(plainPreview("")).toBeNull();
  });

  it("keeps the words after a rule an engine preview already flattened onto its line", () => {
    expect(plainPreview("--- The deployment is complete.")).toBe("The deployment is complete.");
  });

  it("#9463: keeps the numbers, dashes and underscores a message is written with", () => {
    for (const said of [
      "The house was built in 1990. Then it was sold twice.",
      "I booked the table for 7. See you there!",
      "10 - 3 is 7, 2 + 2 is 4, 3 * 4 is 12 and 5 > 3.",
      "Saved it as garden_plan_2027.pdf in about ~20 minutes.",
      "width * height, 5 * x and 2*3",
      "मेरी_फ़ाइल.pdf and cafe\u0301_plan.pdf",
    ])
      expect(plainPreview(said)).toBe(said);
    expect(plainPreview("_Nice_ **and** __easy__, *5* ~~old~~ `new`")).toBe(
      "Nice and easy, 5 old new",
    );
    expect(plainPreview("It was ~old~ new")).toBe("It was old new");
    expect(plainPreview("> - Milk\n- Eggs\n* Tea")).toBe("Milk Eggs Tea");
    const rows = ["| Item | Cost |", "| - | :-: |", "| Milk | 3 |"];
    for (const end of ["\n", " "])
      expect(plainPreview(rows.join(end))).toBe("Item · Cost · Milk · 3");
  });

  it("#9015: a break is a space, and a tag the chat draws is its words", () => {
    expect(plainPreview("Hours:<br>9 to 5<br/>Press <kbd>K</kbd> for H<sub>2</sub>O")).toBe(
      "Hours: 9 to 5 Press K for H2O",
    );
    expect(plainPreview("10<sup>3</sup> files in <Folder>")).toBe(
      "10<sup>3</sup> files in <Folder>",
    );
  });

  it("#8431: a link the engine cut in the middle is its words, with none of its code", () => {
    expect(plainPreview("What day is it? [Garden plot](clawtrate://thread/0f2a/8cc5…")).toBe(
      "What day is it? Garden plot…",
    );
    expect(plainPreview("Read [the first](https://example.invalid/a) and [the sec…")).toBe(
      "Read the first and the sec…",
    );
    expect(plainPreview("Use list[0] and then…")).toBe("Use list[0] and then…");
  });
});

describe("a task's requested effort", () => {
  it("is the session row's thinkingLevel, as the gateway names it, and absent without one", () => {
    const row = { key: "agent:otto:disk-space", agentId: "otto", label: "Disk" };
    expect(mapSessionRow({ ...row, thinkingLevel: "high" })?.effort).toBe("high");
    expect(mapSessionRow(row)).not.toHaveProperty("effort");
  });
});

describe("F-096: a steer history places inside a run", () => {
  const row = (role: string, text: string, info: Record<string, unknown>) => ({
    role,
    content: [{ type: "text", text }],
    __openclaw: info,
  });

  it("F-096: each user row taken into the same run is captioned as a steer; a turn of its own is not", () => {
    const items = mapHistory([
      row("user", "Back up the photos.", { id: "u1", idempotencyKey: "run-1:user" }),
      row("assistant", "Working on it.", { id: "a1", runId: "run-1" }),
      row("user", "Only this year's.", { id: "u2", idempotencyKey: "steer-1:user" }),
      row("user", "Skip duplicates.", { id: "u3", idempotencyKey: "steer-2:user" }),
      row("user", "Include videos.", { id: "u4", idempotencyKey: "steer-3:user" }),
      row("assistant", "Only this year's, then.", { id: "a2", runId: "run-1" }),
      row("user", "Then list the notes.", { id: "u5", idempotencyKey: "run-2:user" }),
      row("assistant", "Here are the notes.", { id: "a3", runId: "run-2" }),
    ]);
    const users = items.filter((item) => item.role === "user");
    expect(users.map((item) => item.steered === true)).toEqual([false, true, true, true, false]);
  });
});
