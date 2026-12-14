import { describe, expect, it } from "vitest";
import {
  groupTasks,
  interSessionStart,
  isSessionRemoval,
  mapAgents,
  mapHistory,
  mapSessionRow,
  mergeSessionRow,
  safeAvatarUrl,
  sessionChangeRow,
  sessionRowsFromList,
} from "../src/mapping.ts";
import { plainPreview } from "../src/plain-preview.ts";
import { agentsList, chatHistory, sessionsList } from "./fixtures.ts";

describe("mapAgents", () => {
  it("maps identities, puts the default bot first and hides system agents", () => {
    const bots = mapAgents(agentsList);
    expect(bots.map((bot) => bot.id)).toEqual(["main", "otto", "bare"]);
    expect(bots[0]).toMatchObject({ id: "main", name: "Juniper", emoji: "🌿", isDefault: true });
    expect(bots[1]).toEqual({
      id: "otto",
      name: "Otto",
      emoji: "⚙️",
      avatarUrl: "data:image/png;base64,iVBORw0KGgo=",
      theme: "operations",
      model: "scripted/dev-1",
      isDefault: false,
    });
  });

  it("falls back to the agent id and drops avatar URLs it cannot safely render", () => {
    const bare = mapAgents(agentsList).find((bot) => bot.id === "bare");
    expect(bare).toMatchObject({ name: "bare", avatarUrl: null, emoji: null, model: null });
  });

  it("F-627: keeps the gateway's creation record of a bot, where it gives a whole one (#1750)", () => {
    const made = (createdAt: unknown) =>
      mapAgents({ defaultId: "pip", agents: [{ id: "pip", createdAt }] })[0]?.createdAt;
    expect(made(1_700_000_000_000)).toBe(1_700_000_000_000);
    for (const bad of [undefined, -1, 1.5, "1700000000000", Number.MAX_SAFE_INTEGER + 2])
      expect(made(bad)).toBeUndefined();
  });

  it("tolerates malformed input", () => {
    expect(mapAgents(null)).toEqual([]);
    expect(mapAgents({ agents: [null, 4, { id: "" }, { name: "no id" }] })).toEqual([]);
  });
});

describe("safeAvatarUrl", () => {
  it("allows image data URIs and https only", () => {
    expect(safeAvatarUrl("data:image/png;base64,AAAA")).not.toBeNull();
    expect(safeAvatarUrl("https://example.com/a.png")).not.toBeNull();
    expect(safeAvatarUrl("http://example.com/a.png")).toBeNull();
    expect(safeAvatarUrl("data:text/html;base64,AAAA")).toBeNull();
    expect(safeAvatarUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("sessions to tasks", () => {
  const rows = sessionRowsFromList(sessionsList);

  it("prefers label, then derived title, then display name", () => {
    const titles = rows.map((row) => mapSessionRow(row)?.title);
    expect(titles).toEqual(["Disk almost full", "Weekly backup check", "heat-pump", undefined]);
  });

  it("derives status from active runs, errors and the stored status", () => {
    const statuses = rows.map((row) => mapSessionRow(row)?.status);
    expect(statuses.slice(0, 3)).toEqual(["done", "running", "failed"]);
  });

  it("takes the bot from the session key when the row has no agentId", () => {
    expect(mapSessionRow(rows[2]!)?.botId).toBe("main");
  });

  it("strips markdown from previews", () => {
    expect(mapSessionRow(rows[0]!)?.preview).toBe("Done. The disk is now at 61%.");
  });

  it("groups by bot, newest first, and skips archived rows", () => {
    const grouped = groupTasks(rows);
    expect(Object.keys(grouped).sort()).toEqual(["main", "otto"]);
    expect(grouped.otto!.map((task) => task.key)).toEqual([
      "agent:otto:backup-check",
      "agent:otto:disk-space",
    ]);
    expect(grouped.main).toHaveLength(1);
  });
});

describe("sessions.changed deltas", () => {
  it("reads the nested row and keeps the event's key and agent", () => {
    const row = sessionChangeRow({
      sessionKey: "agent:otto:disk-space",
      agentId: "otto",
      reason: "send",
      session: { label: "Renamed", hasActiveRun: true },
    });
    expect(row).toEqual({
      label: "Renamed",
      hasActiveRun: true,
      key: "agent:otto:disk-space",
      agentId: "otto",
    });
    expect(mapSessionRow(row!)?.title).toBe("Renamed");
  });

  it("falls back to the flat payload on older gateways", () => {
    const row = sessionChangeRow({ sessionKey: "agent:otto:x", status: "done" });
    expect(row).toMatchObject({ key: "agent:otto:x", status: "done" });
  });

  it("merges present fields, clears on null and keeps omitted fields", () => {
    const base = { key: "k", label: "Old", lastMessagePreview: "hi", activeRunIds: ["r1"] };
    const merged = mergeSessionRow(base, { label: null, activeRunIds: [] });
    expect(merged).toEqual({ key: "k", label: null, lastMessagePreview: "hi", activeRunIds: [] });
  });

  it("recognizes removals", () => {
    expect(isSessionRemoval({ sessionKey: "k", reason: "delete" })).toBe(true);
    expect(isSessionRemoval({ sessionKey: "k", reason: "send" })).toBe(false);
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
