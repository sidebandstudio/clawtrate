// A page or code under a message is only ever read from the gateway its row was drawn from
// (#1370): the row's stamp is taken once, when it is first drawn, and a different gateway
// confirmed later, even at the same address with a file of the same id, is never asked.

import type { ChatFileRead, ClawtrateBridge } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { previewFrom, readHanded, rowStamp } from "../src/HandedPreview.tsx";

const KEY = "agent:pip:trails";
const ID = "artifact_managed_media_html";

/** Two gateways at the same address, each holding a file of the same id. */
const HELD: Record<string, string> = {
  "gateway-a": "<h1>Ridge loop</h1>",
  "gateway-b": "<h1>Someone else's page</h1>",
};

/** A host connected as `live`: it answers a read with the file of the gateway it has. */
function host(live: { gatewayId: string | null; target: number; connectedAt: number | null }) {
  const asked: Array<{ artifactId: string; stamp: { gatewayId: string | null } }> = [];
  const bridge = {
    getState: () => ({ connection: live }),
    subscribe: () => () => {},
    invoke: async (command: {
      type: string;
      artifactId: string;
      stamp: { gatewayId: string | null };
    }): Promise<ChatFileRead> => {
      asked.push(command);
      const bytes = new TextEncoder().encode(HELD[live.gatewayId!]!);
      return {
        status: "content",
        mimeType: "text/html",
        bytes: bytes.length,
        transfer: { id: null, chunks: 1, data: Buffer.from(bytes).toString("base64") },
      };
    },
    send: async () => {},
  } as unknown as ClawtrateBridge;
  return { bridge, asked };
}

const DRAWN = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };

describe("a handed-over preview is read only from its row's gateway", () => {
  it("a second gateway confirmed at the same address is never asked, and nothing is shown", async () => {
    const { bridge, asked } = host({ gatewayId: "gateway-b", target: 1, connectedAt: 2 });
    const read = await readHanded(bridge, KEY, ID, DRAWN);
    expect(read).toEqual({ status: "unreadable" });
    expect(asked).toEqual([]);
    expect(JSON.stringify(read)).not.toContain("Someone else");
  });

  it("the row's own gateway on a new connection is read again, with the row's stamp", async () => {
    const { bridge, asked } = host({ gatewayId: "gateway-a", target: 1, connectedAt: 2 });
    const read = await readHanded(bridge, KEY, ID, DRAWN);
    expect(read).toEqual({ status: "shown", text: HELD["gateway-a"] });
    expect(asked.map((command) => command.stamp.gatewayId)).toEqual(["gateway-a"]);
  });

  it("a gateway with no name yet is waited for, and nothing is read", async () => {
    const { bridge, asked } = host({ gatewayId: null, target: 1, connectedAt: 2 });
    expect(await readHanded(bridge, KEY, ID, DRAWN)).toEqual({ status: "waiting" });
    expect(asked).toEqual([]);
  });

  it("another target, even with the same name, is not the row's gateway", () => {
    expect(previewFrom(DRAWN, { gatewayId: "gateway-a", target: 2, connectedAt: 2 })).toEqual({
      status: "elsewhere",
    });
  });

  it("a row drawn before its gateway named itself takes the name given on that connection only", () => {
    const early = { gatewayId: null, target: 1, connectedAt: 1 };
    expect(previewFrom(early, { gatewayId: null, target: 1, connectedAt: 1 })).toEqual({
      status: "wait",
    });
    const named = rowStamp(early, { gatewayId: "gateway-a", target: 1, connectedAt: 1 });
    expect(named).toEqual(DRAWN);
    // Once kept, the name holds on later connections: the same gateway reads, another doesn't.
    expect(previewFrom(named, { gatewayId: "gateway-a", target: 1, connectedAt: 2 })).toEqual({
      status: "read",
      stamp: DRAWN,
    });
    expect(previewFrom(named, { gatewayId: "gateway-b", target: 1, connectedAt: 2 }).status).toBe(
      "elsewhere",
    );
    // Never named on its own connection: no later gateway is taken for its own.
    expect(rowStamp(early, { gatewayId: "gateway-b", target: 1, connectedAt: 2 })).toBe(early);
    expect(previewFrom(early, { gatewayId: "gateway-b", target: 1, connectedAt: 2 }).status).toBe(
      "elsewhere",
    );
  });
});
