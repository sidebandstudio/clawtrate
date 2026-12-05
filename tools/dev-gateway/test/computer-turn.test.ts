// What the scripted model keeps of the latest `#computer` turn (fake-provider.ts,
// COMPUTER_TURN_PATH), for the packaged walk to say why a bot's use of this Mac didn't end: in
// fixed terms only, never a message's or a result's own words.

import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { COMPUTER_TURN_PATH, resultCode, startFakeProvider } from "../src/fake-provider.ts";
import { latestShot } from "../src/scenarios.ts";

const SESSION = "agent:otto:computer-turn";
const PROMPT = "#computer 700 400 860 480";
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function provider(): Promise<string> {
  const server = startFakeProvider({ port: 0, chunkDelayMs: 0 });
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

/** One model request of the turn, as the gateway sends it: the tools it offers, the turn so far. */
async function request(url: string, offered: string[], after: unknown[] = []) {
  const response = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer scripted-dev-provider" },
    body: JSON.stringify({
      model: "dev-1",
      stream: false,
      tools: offered.map((name) => ({ type: "function", function: { name, parameters: {} } })),
      messages: [
        { role: "system", content: `Runtime: agent=otto | session=${SESSION}` },
        { role: "user", content: PROMPT },
        ...after,
      ],
    }),
  });
  expect(response.status).toBe(200);
  return (await (await fetch(`${url}${COMPUTER_TURN_PATH}`)).json()) as { turn: unknown };
}

const call = (id: string) => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id, type: "function", function: { name: "computer", arguments: "{}" } }],
});

describe("the scripted model's account of a #computer turn", () => {
  it("says whether computer was offered, each result's code, and how the model answered", async () => {
    const url = await provider();
    expect((await (await fetch(`${url}${COMPUTER_TURN_PATH}`)).json()) as unknown).toEqual({
      turn: null,
    });
    expect(await request(url, ["computer", "read"])).toEqual({
      turn: { requests: 1, computerOffered: true, results: [], lastAnswer: "a tool call" },
    });
    // The screenshot refused: no picture to act on, so the run ends with its own words.
    const refused = [
      call("c1"),
      { role: "tool", tool_call_id: "c1", content: "COMPUTER_REFUSED: that point is on it" },
    ];
    expect(await request(url, ["computer"], refused)).toEqual({
      turn: {
        requests: 2,
        computerOffered: true,
        results: ["COMPUTER_REFUSED"],
        lastAnswer: "no screenshot size",
      },
    });
    // A gateway that offers no computer tool: said as such.
    const { turn } = await request(url, ["read"]);
    expect(turn).toMatchObject({ requests: 3, computerOffered: false });
    expect(JSON.stringify(turn)).not.toContain("that point");
  });

  it("keeps a result's code, never its words", () => {
    expect(resultCode('{"status":"error","error":"NODE_REQUIRED: pair a node"}')).toBe(
      "NODE_REQUIRED",
    );
    expect(resultCode("a picture of the screen")).toBe("answered");
  });
});

// The words are OpenClaw 2026.10.6's own (computer-tool's screenshot result, and its answer for a
// screen unchanged since the frame it last delivered in the session).
describe("the scripted bot's screenshot", () => {
  const FRAME = "11111111-1111-4111-8111-111111111111";
  const shot = { name: "computer", text: `screenshot 1024x768 (screen 0, frameId ${FRAME})` };
  const unchanged = {
    name: "computer",
    text: `screen unchanged since previous frame (frameId ${FRAME}); screenshot omitted — keep using this frameId for coordinates`,
  };
  const ctx = (results: { name: string; text: string }[], history = results) => ({
    agentId: "otto",
    sessionKey: SESSION,
    results,
    history,
  });

  it("is this turn's screenshot, its size and frame", () => {
    expect(latestShot(ctx([shot]))).toEqual({ width: 1024, height: 768, frameId: FRAME });
  });

  it("is the frame an unchanged screen names, at its size earlier in the conversation", () => {
    expect(latestShot(ctx([unchanged], [shot, unchanged]))).toEqual({
      width: 1024,
      height: 768,
      frameId: FRAME,
    });
    // No earlier screenshot of that frame: no size to use.
    expect(latestShot(ctx([unchanged]))).toBeUndefined();
  });
});
