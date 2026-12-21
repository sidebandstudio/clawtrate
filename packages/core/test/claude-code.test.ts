// A bot on the person's Claude plan through Claude Code on the gateway's Mac (#1657): what is read
// of the program's answers and nothing more, the model chosen, the one write and its read-back, Undo
// that puts back only what is still as it was written. The engine runs against a small gateway of
// the test's own: `config.get` with its revision and applied hashes, `config.patch` as a merge
// patch held to its base hash, and `models.list`.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
describe("a bot made on the plan", () => {
  it("F-644: is asked for with its name, picture and job only, and nowhere but the desktop host", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    const shown = { mode: "local", hello: 1 } as const;
    const parsed = parseBridgeCommand({
      type: "createClaudeCodeBot",
      name: "Juniper",
      avatar: null,
      job: "Plans trips",
      stamp,
      shown,
      // An account, a provider or a model sent along is dropped: the host chooses the model.
      account: "anthropic:work",
      provider: "openai",
      model: "gpt-5.5",
    });
    expect(parsed).toEqual({
      type: "createClaudeCodeBot",
      name: "Juniper",
      avatar: null,
      job: "Plans trips",
      stamp,
      shown,
    });
  });
});
