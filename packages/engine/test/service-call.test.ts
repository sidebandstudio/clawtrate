// What a call of a connected service's tool did, as the app words it: from each program's own title
// of the call and what it was given, the same on the live event and read again.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { toolItemId } from "../../agents/src/acp/updates.ts";
import { openRecord } from "../src/index.ts";
import {
  MAX_SERVICE_ADDRESS_CHARS,
  MAX_SERVICE_NAME_CHARS,
  serviceOfCall,
} from "../src/wire/frames.ts";

const acp = toolItemId("u1", "c1");
const of = (title: string, input?: unknown, id = "c1") =>
  serviceOfCall({ id, kind: "tool_call", title, input: () => input });
const note = { server: "shelf", uri: "note://one" };

describe("a call of a connected service's tool", () => {
  it.each<[string, ReturnType<typeof of>, unknown]>([
    ["Claude Code's tool", of("mcp__shelf__get_note"), { name: "shelf", tool: "get_note" }],
    ["Codex's tool", of("shelf: get_note"), { name: "shelf", tool: "get_note" }],
    [
      "a tool with dots and slashes",
      of("shelf: notes/get.one"),
      { name: "shelf", tool: "notes/get.one" },
    ],
    [
      "Claude Code's read",
      of("ReadMcpResourceTool", note),
      { name: "shelf", address: "note://one" },
    ],
    [
      "Claude Code's read of a folder",
      of("ReadMcpResourceDirTool", note),
      { name: "shelf", address: "note://one" },
    ],
    [
      "Codex's read",
      of("shelf: read_mcp_resource", note),
      { name: "shelf", address: "note://one" },
    ],
    [
      "an ACP program's tool, whose service has no clear end,",
      of("shelf_get_note", {}, acp),
      { tool: "shelf_get_note" },
    ],
    ["an ACP program's read", of("Read", note, acp), { name: "shelf", address: "note://one" }],
    ["Claude Code's list", of("ListMcpResourcesTool", { server: "shelf" }), { name: "shelf" }],
    ["Codex's list", of("shelf: list_mcp_resources", { server: "shelf" }), { name: "shelf" }],
    ["an ACP program's list", of("Read", { server: "shelf" }, acp), { name: "shelf" }],
    ["Claude Code's list of every service's", of("ListMcpResourcesTool", {}), {}],
    ["Codex's list of every service's", of("codex: list_mcp_resources", {}), {}],
  ])("#5725: says what %s used of the service", (_, says, wanted) => {
    expect(says).toEqual(wanted);
  });

  it.each<[string, ReturnType<typeof of>]>([
    ["one of the engine's own tools on Claude Code", of("mcp__clawtrate__send_file")],
    ["one of the engine's own tools on Codex", of("clawtrate: send_file")],
    [
      "a call the engine took as its own",
      serviceOfCall({ id: "c1", kind: "tool_call", title: "shelf: x", engineTool: "send_file" }),
    ],
    ["a command that reads like one", serviceOfCall({ id: "c1", kind: "command", title: "a: b" })],
    ["a program's own tool", of("TodoWrite")],
    ["an ACP program's own title of a call", of("Fetching: notes.md", {}, acp)],
    ["one of the engine's own tools on an ACP program", of("clawtrate_send_file", {}, acp)],
    ["a name that isn't an ACP program's", of("shelf_get_note")],
    ["an ACP program's read of a file", of("Read", { filePath: "/a/notes.md" }, acp)],
    ["a file read of Claude Code's", of("Read", note)],
    ["a read that names no address", of("ReadMcpResourceTool", { server: "shelf" })],
    ["a read whose call wasn't kept", of("ReadMcpResourceTool")],
  ])("#5725: says nothing of %s", (_, says) => {
    expect(says).toBeUndefined();
  });

  it("#5725: keeps names and addresses to one line and a bounded length", () => {
    const long = of("ReadMcpResourceTool", {
      server: "s".repeat(500),
      uri: `note://a\nb${"c".repeat(5000)}/last.md`,
    })!;
    expect(long.name).toHaveLength(MAX_SERVICE_NAME_CHARS);
    expect(long.address).toMatch(/^note:\/\/a bc+…c+\/last\.md$/u);
    expect(long.address).toHaveLength(MAX_SERVICE_ADDRESS_CHARS);
  });
});

describe("in the engine's record", () => {
  it("#5725: the live event and a reread say the same, also once a later report leaves the call out", () => {
    const path = join(tempDir("service-call-"), "record.db");
    const record = openRecord(path);
    const raw = new DatabaseSync(path);
    raw.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('ada', 'Ada', 'null', 'claude', 'full', 0, 'ready')`);
    raw.close();
    let at = 1000;
    const commit = (kind: string, payload: Record<string, unknown>) => {
      const result = record.commit({ id: randomUUID(), kind, payload, at: ++at });
      expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
      return result.events;
    };
    const taskId = String(commit("task.create", { botId: "ada" })[0]?.taskId);
    commit("message.send", { taskId, text: "Hello" });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    commit("turn.begin", { turnId });
    const says = (itemId: string, title: string, input?: unknown) => {
      const call = { turnId, itemId, kind: "tool_call", title };
      const events = [
        ...commit("turn.item", { ...call, status: "running", ...(input ? { input } : {}) }),
        ...commit("turn.item", { ...call, status: "failed", detail: "No such note." }),
      ].filter((event) => event.kind === "item.changed");
      const kept = record.snapshot(taskId).items.find((item) => item.id === itemId);
      for (const event of events) expect(event.payload.service).toEqual(kept?.service);
      return kept?.service;
    };
    expect(says("tool", "mcp__shelf__get_note", {})).toEqual({ name: "shelf", tool: "get_note" });
    expect(says("read", "ReadMcpResourceTool", note)).toEqual({
      name: "shelf",
      address: "note://one",
    });
    expect(says("own", "mcp__clawtrate__send_file", {})).toBeUndefined();
    expect(says("todo", "TodoWrite", {})).toBeUndefined();
    record.close();
  });
});
