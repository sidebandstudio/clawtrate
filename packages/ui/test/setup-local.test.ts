// "This computer" with local connect (docs/design/setup-effortless.md §3): what the look couldn't
// prove is said plainly, and a reconnect refused after setup says why in Settings, with its way on.
import { initialState, PROOF_REFUSAL_LINES, type HostInfo } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { gatewayProblem, thisComputerWayOn } from "../src/Settings.tsx";

const PORT = 19940;
const local = (): HostInfo => ({
  kind: "desktop",
  version: "test",
  devGateway: null,
  fullControl: true,
  setup: { look: true, pair: true, platform: "darwin", local: true },
});

describe("the words of a refusal", () => {
  it("say which check failed, and never what program holds the port", () => {
    expect(PROOF_REFUSAL_LINES.holder(PORT)).toBe(
      `Clawtrate couldn't confirm who holds the connection at port ${PORT}.`,
    );
    expect(PROOF_REFUSAL_LINES["not-gateway"](PORT)).toBe(
      `Clawtrate couldn't match what is listening at port ${PORT} to this account's OpenClaw profile.`,
    );
    expect(PROOF_REFUSAL_LINES["not-published"](PORT)).toBe(
      `Clawtrate couldn't check this version's module for what is listening at port ${PORT}.`,
    );
    expect(PROOF_REFUSAL_LINES["other-settings"](PORT)).toBe(
      `What is listening at port ${PORT} was started with another OpenClaw settings file than the one Clawtrate read, so Clawtrate can't tell how to connect to it.`,
    );
    for (const line of Object.values(PROOF_REFUSAL_LINES).map((words) => words(PORT)))
      expect(line).not.toMatch(/isn't the OpenClaw|isn't the copy|is OpenClaw|another gateway/);
  });
});

describe("a reconnect refused after setup finished", () => {
  const refusal = PROOF_REFUSAL_LINES["not-gateway"](PORT);
  const connection = {
    ...initialState.connection,
    status: "error" as const,
    gatewayUrl: `ws://127.0.0.1:${PORT}`,
    error: {
      code: "LOCAL_UNVERIFIED",
      message: refusal,
      hint: "Choose This computer to connect to it again, or use Advanced.",
    },
  };

  it("F-602: with bots kept, Settings says the same, and offers This computer", () => {
    expect(gatewayProblem(connection)).toEqual({
      title: "Not connected",
      message: `${refusal} Choose This computer to connect to it again, or use Advanced.`,
    });
    expect(thisComputerWayOn(connection, local())).toBe(true);
    expect(
      thisComputerWayOn(connection, {
        ...local(),
        setup: { look: true, pair: true, platform: "darwin" },
      }),
    ).toBe(false);
  });
});
