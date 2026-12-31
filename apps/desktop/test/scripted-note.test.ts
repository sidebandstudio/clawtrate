import type { AgentEvent } from "@clawtrate/agents";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { scriptedAgents } from "../src/engine/scripted-agents.ts";

const note = "Clawtrate check 1234567890abcdef12345678\r\nCafé\r\n";

async function ask(contents = note) {
  const cwd = tempDir("scripted-note-");
  const path = join(cwd, "Caf notes.txt");
  writeFileSync(path, contents);
  const agent = scriptedAgents().get("claude")!;
  const session = await agent.openSession({ cwd, env: {}, instructions: "" });
  const events: AgentEvent[] = [];
  const ended = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      events.push(event);
      if (event.type === "turn_ended") resolve();
    });
  });
  await session.startTurn({
    turnId: "first",
    text: "Mark the test note as read.",
    files: [{ path, name: "Café notes.txt" }],
  });
  expect(events.at(-1)).toMatchObject({ type: "request", status: "open", id: "note" });
  expect(readFileSync(path, "utf8")).toBe(contents);
  return { session, events, path, ended };
}

it("#311: the scripted bot reports the note it read and edits only the approved copy", async () => {
  const hash = createHash("sha256").update(note).digest("hex");
  for (const optionId of ["accept", "decline"]) {
    const { session, events, path, ended } = await ask();
    await session.respond({ requestId: "note", answer: { optionId } });
    await ended;
    const allowed = optionId === "accept";
    expect(events.at(-2)).toMatchObject({
      type: "message",
      text: allowed ? `I marked the note as read. ${hash}` : `You declined the change. ${hash}`,
    });
    expect(events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "finished" });
    expect(readFileSync(path, "utf8")).toBe(allowed ? note + "Read.\r\n" : note);
    await session.close();
  }
});

it("#311: stopping at the approval leaves the test note alone and sends no reply", async () => {
  const { session, events, path } = await ask();
  await session.interruptTurn();
  await session.close();
  expect(events.some((event) => event.type === "message")).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(note);
});

it("#311: even with approval the scripted bot refuses to edit other file contents", async () => {
  const { session, events, path, ended } = await ask("Another note.");
  await session.respond({ requestId: "note", answer: { optionId: "accept" } });
  await ended;
  expect(events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "failed" });
  expect(readFileSync(path, "utf8")).toBe("Another note.");
  await session.close();
});
