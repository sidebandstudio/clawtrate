import { describe, expect, it } from "vitest";
import { readCommandPlace, type NodeFacts } from "../src/machines.ts";

const NODE = "node-0001";
const node: NodeFacts = {
  id: NODE,
  name: "media-box",
  connected: true,
  lastSeenAt: null,
  lastSeenReason: null,
  approved: true,
  approvalsCommands: true,
  listsRun: true,
  paired: true,
};

describe("where a bot runs: the engine", () => {
  it("F-046: a bot's command machine is the stored host and node, read as the gateway reads them", () => {
    const config = {
      tools: { exec: { host: "node", node: NODE } },
      agents: { entries: { otto: { tools: { exec: { host: "gateway" } } }, pip: {} } },
    };
    expect(readCommandPlace(config, "otto", [node])).toMatchObject({
      host: "gateway",
      inherited: false,
      hostSupported: true,
    });
    const pip = readCommandPlace(config, "pip", [node]);
    expect(pip).toMatchObject({ host: "node", inherited: true, nodeSelector: NODE });
    expect(pip.node?.id).toBe(NODE);
    expect(readCommandPlace({}, "pip", [node])).toMatchObject({
      host: null,
      hostSupported: null,
      inherited: false,
    });
  });

  it("F-046: a host the app doesn't know is kept as stored and marked unsupported, never read as another", () => {
    const place = readCommandPlace(
      { agents: { entries: { otto: { tools: { exec: { host: "cluster" } } } } } },
      "otto",
      [],
    );
    expect(place).toMatchObject({ host: "cluster", ownHost: "cluster", hostSupported: false });
  });

  it("F-046: a node inherited from every bot's setting counts when the bot sets only its host, and only an exact id names a listed machine", () => {
    const inherited = readCommandPlace(
      {
        tools: { exec: { node: NODE } },
        agents: { entries: { otto: { tools: { exec: { host: "node" } } } } },
      },
      "otto",
      [node],
    );
    expect(inherited).toMatchObject({ nodeSelector: NODE, nodeInherited: true, inherited: false });
    expect(inherited.node?.id).toBe(NODE);
    // The gateway also matches names, addresses and id prefixes in its own way: the app doesn't.
    const byName = readCommandPlace(
      { agents: { entries: { otto: { tools: { exec: { host: "node", node: "Media Box" } } } } } },
      "otto",
      [node],
    );
    expect(byName).toMatchObject({ nodeSelector: "Media Box", node: null });
  });
});
