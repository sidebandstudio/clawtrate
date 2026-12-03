// T3 Code in Settings › Gateway: the words an address is refused with, the gateway's own sign-in
// page, and what Clawtrate observed of T3 Code calls (docs/design/bots.md section 16).
import { initialState, type ClawtrateState, type Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { gatewaySignInPage, observedT3Call, T3_ADDRESS_WORDS } from "../src/bots/T3CodeConnect.tsx";

describe("T3 Code in Settings", () => {
  it("F-482: an address is refused in a person's words", () => {
    expect(T3_ADDRESS_WORDS).toEqual({
      empty: "Enter T3 Code's MCP URL.",
      "too-long": "That address is too long.",
      "not-an-address": "That isn't an address the gateway can use.",
      "not-secure": "Use an https address, or http on the gateway's own machine.",
    });
  });

  it("F-482: the sign-in is the gateway's own page, at the address Clawtrate reaches the gateway", () => {
    expect(gatewaySignInPage("ws://127.0.0.1:18790", "/settings/mcp")).toBe(
      "http://127.0.0.1:18790/settings/mcp",
    );
    expect(gatewaySignInPage("wss://gateway.example.ts.net", "/openclaw/settings/mcp")).toBe(
      "https://gateway.example.ts.net/openclaw/settings/mcp",
    );
    // Never T3 Code's address, and none when the gateway serves no page.
    expect(gatewaySignInPage("wss://gateway.example.ts.net/?token=x#y", "/settings/mcp")).toBe(
      "https://gateway.example.ts.net/settings/mcp",
    );
    expect(gatewaySignInPage("wss://gateway.example.ts.net", null)).toBeNull();
    expect(gatewaySignInPage(null, "/settings/mcp")).toBeNull();
    expect(gatewaySignInPage("https://gateway.example.net", "/settings/mcp")).toBeNull();
  });

  const call = (status: "completed" | "failed", server: string, endedAt: number) =>
    ({
      runs: [
        {
          id: `run-${endedAt}`,
          state: "completed",
          steps: [
            {
              id: `step-${endedAt}`,
              kind: "tool",
              toolName: `${server}__t3_thread_send`,
              toolCallId: `call-${endedAt}`,
              status,
              startedAt: endedAt - 1000,
              endedAt,
              error: status === "failed" ? "invalid_mcp_credential" : null,
              result: { text: "{}", isError: status === "failed" },
              raw: {
                result: {
                  result: { details: { mcpServer: server, mcpTool: "t3_thread_send" } },
                },
              },
              correction: 0,
            },
          ],
        },
      ],
      approvals: [],
    }) as unknown as Transcript;
  const state = (transcripts: Record<string, Transcript>) =>
    ({
      ...initialState,
      transcripts,
      bots: [{ id: "otto", name: "Otto" }],
    }) as unknown as ClawtrateState;

  it("F-482: a sign-in is observed only from T3 Code calls through the gateway's T3 Code server, the latest first", () => {
    expect(observedT3Call(state({}))).toBeNull();
    // Another server's call with T3 Code's tool name says nothing of this gateway's sign-in.
    expect(observedT3Call(state({ "agent:otto:a": call("completed", "other", 5) }))).toBeNull();
    expect(
      observedT3Call(
        state({
          "agent:otto:a": call("completed", "t3code", 5_000),
          "agent:otto:b": call("failed", "t3code", 9_000),
        }),
      ),
    ).toEqual({ worked: false, at: 9_000, bot: "Otto", error: "invalid_mcp_credential" });
    expect(observedT3Call(state({ "agent:otto:a": call("completed", "t3code", 5_000) }))).toEqual({
      worked: true,
      at: 5_000,
      bot: "Otto",
      error: null,
    });
  });
});
