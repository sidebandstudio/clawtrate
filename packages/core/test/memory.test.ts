// A memory write holds the gateway that supplied its draft: the identity is
// asked again at the write, so a held identity read across a reconnect cannot
// send a draft to a different gateway at the same address.

import { expect, it } from "vitest";
import { readMemory } from "../src/memory.ts";
const hex = (n: number) => String(n).padStart(4, "0").repeat(16);

it("F-211: an answer for another bot or another file is not a memory read's answer", async () => {
  const file = (name: string) => ({ name, content: "Notes", hash: hex(1) });
  const answer = (value: unknown) => readMemory(async () => value, "otto", "MEMORY.md");
  await expect(answer({ agentId: "otto", file: file("MEMORY.md") })).resolves.toMatchObject({
    path: "MEMORY.md",
    content: "Notes",
  });
  await expect(answer({ agentId: "pip", file: file("MEMORY.md") })).rejects.toThrow(/another file/);
  await expect(answer({ agentId: "otto", file: file("USER.md") })).rejects.toThrow(/another file/);
  const note = (value: unknown) => readMemory(async () => value, "otto", "memory/a.md");
  await expect(note({ path: "memory/b.md", content: "B", hash: hex(2) })).rejects.toThrow(
    /another file/,
  );
});
