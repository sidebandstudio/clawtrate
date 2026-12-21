import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_SEARCH_QUERY_CHARS } from "../src/search.ts";

describe("parseBridgeCommand for search", () => {
  it("takes a trimmed query within the gateway's limit, and never puts it in an error", () => {
    expect(parseBridgeCommand({ type: "searchMessages", query: "disk", botId: null })).toEqual({
      type: "searchMessages",
      query: "disk",
      botId: null,
    });
    expect(parseBridgeCommand({ type: "searchFiles", query: "md", botId: "otto" })).toEqual({
      type: "searchFiles",
      query: "md",
      botId: "otto",
    });
    expect(parseBridgeCommand({ type: "searchRoutines", query: "e", offset: 50 })).toEqual({
      type: "searchRoutines",
      query: "e",
      offset: 50,
    });
    const refused = (command: unknown) => {
      try {
        parseBridgeCommand(command);
      } catch (error) {
        return (error as Error).message;
      }
      return null;
    };
    expect(refused({ type: "searchMessages", query: " secret ", botId: null })).toBe(
      "invalid search",
    );
    expect(refused({ type: "searchMessages", query: "", botId: null })).toBe("invalid search");
    expect(
      refused({
        type: "searchMessages",
        query: "x".repeat(MAX_SEARCH_QUERY_CHARS + 1),
        botId: null,
      }),
    ).toBe("invalid search");
    expect(refused({ type: "searchFiles", query: "md", botId: "../x" })).toBe("invalid bot id");
    expect(refused({ type: "searchRoutines", query: "e", offset: -1 })).toBe("invalid offset");
  });
});
