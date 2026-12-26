// The chat's row for a call of a connected service's tool: what the bot used, in plain words, the
// same live and opened anew, whichever program it runs on.
import { callFromStep, foldLineOf, lineOf, readableOf, type Step } from "@clawtrate/core";
import type { ServiceCall, WorkItem } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { shownItem } from "../src/fold/record.ts";
import { stepOf } from "../src/fold/runs.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const item = (service: ServiceCall | undefined, status: string, detail: string | null = null) =>
  ({
    ...{ id: "c1", turnId: "u1", taskId: "t1", ordinal: 1, kind: "tool_call" },
    ...{ title: "mcp__shelf__get_note", status, detail },
    ...(service === undefined ? {} : { service }),
  }) as WorkItem;
const run = (state: "running" | "completed" | "stopped") =>
  ({ state, error: null, ending: null, origin: "gateway" }) as const;
const call = (service: ServiceCall, status: string, detail?: string) =>
  callFromStep(
    stepOf(item(service, status, detail)),
    run(status === "running" ? "running" : status === "interrupted" ? "stopped" : "completed"),
  );
const says = (service: ServiceCall, status: string, detail?: string) => {
  const { verb, object } = lineOf(call(service, status, detail));
  return `${verb} ${object}`;
};

describe("a connected service's row", () => {
  it.each<[ServiceCall, string, string, string]>([
    [
      { name: "shelf", tool: "get_note" },
      "Using shelf: get note",
      "Used shelf: get note",
      "Couldn't use shelf: get note",
    ],
    [
      { name: "shelf", address: "note://one" },
      "Reading from shelf: note://one",
      "Read from shelf: note://one",
      "Couldn't read from shelf: note://one",
    ],
    [
      { name: "shelf" },
      "Listing what shelf offers",
      "Listed what shelf offers",
      "Couldn't list what shelf offers",
    ],
    [
      {},
      "Listing what every connected service offers",
      "Listed what every connected service offers",
      "Couldn't list what every connected service offers",
    ],
    [
      { tool: "shelf_get_note" },
      "Using shelf get note",
      "Used shelf get note",
      "Couldn't use shelf get note",
    ],
  ])("#5725: %j says what the bot is doing, did, or couldn't do", (service, now, did, not) => {
    expect(says(service, "running")).toBe(now);
    expect(says(service, "completed")).toBe(did);
    expect(says(service, "failed", "No such note.")).toBe(not);
    expect(lineOf(call(service, "failed", "No such note.")).detail).toBe("No such note.");
    expect(says(service, "interrupted")).toBe(`Stopped ${now[0]!.toLowerCase()}${now.slice(1)}`);
    expect(lineOf(call(service, "interrupted")).outcome).toBe("stopped");
  });

  it("#5725: a tool's name is shown as it is, only its underscores and hyphens are spaces", () => {
    expect(says({ name: "My-Shelf", tool: "getNote_by-ID.v2" }, "completed")).toBe(
      "Used My-Shelf: getNote by ID.v2",
    );
  });

  it("#1903: a failed service call uses the tool's display name only at the start of its summary", () => {
    const service = { name: "shelf", tool: "get_note" };
    const error = "get_note: run get_note again.";
    const failed = call(service, "failed", error);
    const line = lineOf(failed);
    expect(line.detail).toBe("get note: run get_note again.");
    expect(line.title).toContain(line.detail);
    expect(line.spoken).toContain(line.detail);
    expect(readableOf(failed).block?.text).toBe(error);
    expect(failed.text).toBe(error);
    for (const other of [
      "get_notes failed.",
      "get_note_by_id failed.",
      "get_note-v2 failed.",
      "get_note.v2 failed.",
      "get_note/path failed.",
      "Get_note failed.",
      "Couldn't run get_note.",
    ]) {
      expect(lineOf(call(service, "failed", other)).detail).toBe(other);
    }
  });

  it("#5725: a long address keeps its end on the line, and is longer once opened", () => {
    const address = `note://${"long/".repeat(30)}last.md`;
    const read = call({ name: "shelf", address }, "completed");
    const { object } = lineOf(read);
    expect(object).toMatch(/^shelf: note:\/\/long.*….*last\.md$/u);
    expect(object.length).toBeLessThan(70);
    expect(readableOf(read).rows).toContainEqual({ label: "Address", value: address });
  });

  it("#5725: a secret in an address is hidden there too", () => {
    const read = item({ name: "shelf", address: "note://one?key=hush" }, "completed");
    const shown = shownItem(read, (text) => text.replace("hush", "•••"));
    expect(shown.service).toEqual({ name: "shelf", address: "note://one?key=•••" });
  });

  it("#5725: the same tool used again is one row with a count, another tool a row of its own", () => {
    const used = call({ name: "shelf", tool: "get_note" }, "completed");
    const fold = foldLineOf([used, { ...used, id: "c2" }]);
    expect(`${fold.verb} ${fold.object}`).toBe("Used shelf: get note 2 times");
  });
});

describe("on a real engine", () => {
  const stepsOf = (me: Peer, key: string): Step[] =>
    me.client.state.transcripts[key]?.runs.flatMap((each) => each.steps) ?? [];

  it("#5725: the row says the same live and opened anew, and the raw call keeps the tool's own name", async () => {
    const note = { server: "shelf", uri: "note://one" };
    const server = await engine([
      [
        { type: "use", id: "tool", tool: "mcp__shelf__get_note", input: { id: 1 } },
        { type: "use", id: "read", tool: "ReadMcpResourceTool", input: note },
        { type: "use", id: "list", tool: "ListMcpResourcesTool", input: { server: "shelf" } },
        { type: "use", id: "own", tool: "TodoWrite", input: {} },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const me = await peer(server.address);
    const ada = await bot(me, "Ada", undefined, "full");
    const { key } = await me.apply({ type: "createTask", botId: ada, text: "Look", label: null });
    const rows = async (by: Peer) => {
      await by.apply({ type: "openSession", key });
      await until(by.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      return stepsOf(by, key).map((step) => {
        const { verb, object } = lineOf(callFromStep(step, run("completed")));
        return [step.title, `${verb} ${object}`];
      });
    };
    const live = await rows(me);
    expect(live).toEqual([
      ["mcp__shelf__get_note", "Used shelf: get note"],
      ["ReadMcpResourceTool", "Read from shelf: note://one"],
      ["ListMcpResourcesTool", "Listed what shelf offers"],
      ["TodoWrite", "Call to todo write"],
    ]);
    expect(await rows(await peer(server.address))).toEqual(live);
  });
});
