// The two programs that say their tool servers' state tell the engine when the server they have
// under the engine's tool server's name is up (`engine_tools_ready`), once an agent session, and
// only for a session the engine gave its tool server. Whether that server is the engine's own is
// the engine's to know.
import { afterAll, describe, expect, it } from "vitest";
import { notificationEffect } from "../src/codex/notifications.ts";
import type { AgentEvent, Recording } from "../src/index.ts";
import { claude, open, play, prompts } from "./claude/harness.ts";
import { loadRecording } from "./recordings.ts";

afterAll(() => claude.remove());

const TOOL_SERVER = { url: "http://127.0.0.1:43111/mcp", bearerToken: "tool-server-token-3c7e21" };

const notices = (events: AgentEvent[]) =>
  events.flatMap((event) => (event.type === "notice" ? [event.notice] : []));

/** The tool-server recording with each first frame naming these servers, as Claude Code gives them. */
function withServers(servers: { name: string; status: string }[], tools: string[] = []): Recording {
  const recording = loadRecording("tool_server/claude_transcript.ndjson");
  const entries = recording.entries.map((entry) => {
    const frame = entry.type === "emit_inbound" ? (entry.frame as Record<string, unknown>) : null;
    if (frame?.subtype !== "init") return entry;
    return { ...entry, frame: { ...frame, mcp_servers: servers, tools } };
  });
  return { ...recording, entries } as Recording;
}

async function claudeSays(servers: { name: string; status: string }[]) {
  const played = play(withServers(servers));
  const watched = await open(played, { toolServer: TOOL_SERVER });
  await watched.session.startTurn({
    turnId: "t1",
    text: prompts(played.recording)[0]!,
    files: [],
  });
  await watched.ended("t1");
  played.player.finish();
  return notices(watched.events);
}

describe("Claude Code's word that the server under the engine's name is up", () => {
  it("#3190: is said once a session when its first frame gives that server connected", async () => {
    expect(await claudeSays([{ name: "clawtrate", status: "connected" }])).toEqual([
      { kind: "engine_tools_ready" },
    ]);
  });

  it("#3190: is not said for another server or for that one when it is not connected", async () => {
    expect(
      await claudeSays([
        { name: "files", status: "connected" },
        { name: "clawtrate", status: "pending" },
      ]),
    ).toEqual([]);
    expect(await claudeSays([{ name: "clawtrate", status: "failed" }])).toEqual([
      { kind: "tool_server_failed", name: "clawtrate" },
    ]);
  });
});

describe("Claude Code's tools, as its first frame lists them", () => {
  it("#3548: are reported once, with each tool server and without the engine's own", async () => {
    const tools = ["Bash", "Write", "mcp__clawtrate__send_file", "mcp__mail__send"];
    const servers = [
      { name: "clawtrate", status: "connected" },
      { name: "mail", status: "connected" },
      { name: "course", status: "failed" },
    ];
    const played = play(withServers(servers, tools));
    const watched = await open(played, { toolServer: TOOL_SERVER });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.ended("t1");
    played.player.finish();
    expect(watched.events.filter((event) => event.type === "tools")).toEqual([
      { type: "tools", tools: ["Bash", "Write", "mcp__mail__send", "mcp__mail", "mcp__course"] },
    ]);
  });

  it("#4320: leave out a server whose name reads as another one's tool, and keep the tools of one", async () => {
    const tools = ["Bash", "mcp__clawtrate__send_file", "mcp__my__notes__read"];
    const servers = [
      { name: "clawtrate", status: "connected" },
      // It waits for a sign-in and has no tools yet.
      { name: "my__docs", status: "needs-auth" },
      { name: "my__notes", status: "connected" },
      { name: "my--files", status: "needs-auth" },
    ];
    const played = play(withServers(servers, tools));
    const watched = await open(played, { toolServer: TOOL_SERVER });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.ended("t1");
    played.player.finish();
    expect(watched.events.filter((event) => event.type === "tools")).toEqual([
      { type: "tools", tools: ["Bash", "mcp__my__notes__read", "mcp__my--files"] },
    ]);
  });
});

describe("Codex's word that the server under the engine's name is ready", () => {
  const status = (name: string, state: string, engineServer?: string, threadId = "thread-1") =>
    notificationEffect(
      "mcpServer/startupStatus/updated",
      { threadId, name, status: state, error: null },
      {
        threadId: "thread-1",
        turn: null,
        endedTurns: new Set(),
        hide: (text) => text,
        engineServer,
      },
    );

  it("#3190: is said when that server is ready in this conversation", () => {
    expect(status("clawtrate", "ready", "clawtrate")).toEqual({
      notices: [{ type: "notice", notice: { kind: "engine_tools_ready" } }],
    });
  });

  it("#3190: is not said while it starts, for another server or conversation, or without the engine's tools", () => {
    expect(status("clawtrate", "starting", "clawtrate")).toBeNull();
    expect(status("docs", "ready", "clawtrate")).toBeNull();
    expect(status("clawtrate", "ready", "clawtrate", "thread-2")).toBeNull();
    expect(status("clawtrate", "ready")).toBeNull();
  });
});
