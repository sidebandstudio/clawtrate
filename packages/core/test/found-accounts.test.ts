import { describe, expect, it } from "vitest";
import { foundOn, type FoundAccount } from "../src/found-accounts.ts";

const ROW: FoundAccount = {
  kind: "provider-auto:ollama",
  provider: "ollama",
  where: "local",
  model: "ollama/example",
  label: "Ollama",
};

describe("what the finder found", () => {
  it("shows rows only on the connection they were found on", () => {
    const on = { gatewayId: "gateway-a", target: 7, connectedAt: 100 };
    const found = { on, rows: [ROW], claudeCode: null };
    expect(foundOn(found, on)).toEqual([ROW]);
    expect(foundOn(found, { ...on, connectedAt: 200 })).toEqual([]);
    expect(foundOn(found, { ...on, gatewayId: "gateway-b" })).toEqual([]);
    expect(foundOn(found, { ...on, gatewayId: null })).toEqual([]);
    expect(foundOn(null, on)).toEqual([]);
  });
});
