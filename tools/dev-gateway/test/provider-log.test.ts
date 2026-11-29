import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeProvider } from "../src/fake-provider.ts";
import { EARLIER_UNANSWERED_LINE } from "../src/scripts.ts";
import { SEED_BOTS } from "../src/seed-data.ts";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** The scripted model's log lines for one non-streamed completion of `prompt`. */
async function logged(prompt: string): Promise<string[]> {
  const lines: string[] = [];
  const server = startFakeProvider({ port: 0, chunkDelayMs: 0, log: (line) => lines.push(line) });
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    // The key the development gateway gives the scripted provider.
    headers: { authorization: "Bearer scripted-dev-provider" },
    body: JSON.stringify({
      model: "dev-1",
      stream: false,
      messages: [
        { role: "system", content: "Runtime: agent=otto | session=agent:otto:log-check" },
        { role: "user", content: prompt },
      ],
    }),
  });
  expect(response.status).toBe(200);
  await response.text();
  return lines;
}

describe("the scripted model's log of a prompt it has no reply for (#1082)", () => {
  const scripted = SEED_BOTS.find((bot) => bot.id === "otto")!.tasks[0]!.turns[0]!.prompt;

  it("holds the whole prompt on one line, up to 2,000 characters", async () => {
    const prompt = `[Sat 2026-11-28 14:00 UTC] ${EARLIER_UNANSWERED_LINE}\n${"An earlier question. ".repeat(20)}\n\n${"x".repeat(3000)}`;
    const lines = (await logged(prompt)).filter((line) => line.startsWith("no reply written for "));
    expect(lines).toEqual([`no reply written for user:${JSON.stringify(prompt.slice(0, 2000))}`]);
    expect(lines[0]).not.toContain("\n");
  });

  it("is not written for a prompt with a script, whose completion line stays short", async () => {
    const lines = await logged(scripted);
    expect(lines.some((line) => line.startsWith("no reply written for "))).toBe(false);
    const completion = lines.find((line) => line.startsWith("completion "))!;
    expect(completion).toContain(`last=user:${JSON.stringify(scripted)}`);
  });
});
