// Connect a phone (F-506, docs/design/setup.md §12): the host's own dialog comes first, names the
// gateway and what holding the code means, and the gateway is asked for a code only on its yes.

import type { ClawtrateClient, GatewayStamp, PhoneCodeAnswer } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { SetupController, type Confirmation } from "../src/setup/controller.ts";

const STAMP: GatewayStamp = { gatewayId: "gateway-test", target: 1 };

function controller(answer: boolean | null) {
  const timeline: string[] = [];
  const asked: Confirmation[] = [];
  const client = {
    state: { connection: { gatewayUrl: "wss://gateway.example:443" } },
    setSetup: () => {},
    store: { subscribe: () => () => {} },
    makePhoneCode: async (stamp: GatewayStamp): Promise<PhoneCodeAnswer> => {
      timeline.push(`code for ${stamp.gatewayId}`);
      return { kind: "loopback" };
    },
  } as unknown as ClawtrateClient;
  const setup = new SetupController({
    client,
    open: () => Promise.reject(new Error("no look here")),
    stopPrograms: () => {},
    confirm:
      answer === null
        ? null
        : async (confirmation) => {
            timeline.push("dialog");
            asked.push(confirmation);
            return answer;
          },
  });
  return { setup, timeline, asked };
}

describe("F-506: the host's dialog before a code is made", () => {
  it("asks first, naming the gateway and what holding the code means, then asks the gateway", async () => {
    const { setup, timeline, asked } = controller(true);
    expect(await setup.phoneCode(STAMP)).toEqual({ kind: "loopback" });
    expect(timeline).toEqual(["dialog", "code for gateway-test"]);
    expect(asked).toEqual([
      {
        message: "Make a code to connect a phone to gateway.example?",
        detail:
          "Anyone who has this code in the next 10 minutes can connect without your approval, send to your bots and approve their commands. Show it only to your own phone.",
        confirm: "Make Code",
      },
    ]);
  });

  it("No asks nothing of the gateway", async () => {
    const { setup, timeline } = controller(false);
    expect(await setup.phoneCode(STAMP)).toEqual({ kind: "cancelled" });
    expect(timeline).toEqual(["dialog"]);
  });

  it("a host without a dialog of its own makes no code", async () => {
    const { setup, timeline } = controller(null);
    await expect(setup.phoneCode(STAMP)).rejects.toThrow("no dialog");
    expect(timeline).toEqual([]);
  });
});
