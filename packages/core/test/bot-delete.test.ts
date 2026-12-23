import { describe, expect, it } from "vitest";
import { endsWithBot, partialCleanup, type BotDeleteOutcome } from "../src/bot-delete.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import type { ConnectionsState, ServiceLink, ServiceLinksState } from "../src/types.ts";

const ANSWERED: BotDeleteOutcome = {
  kind: "answered",
  deleteFiles: true,
  removedBindings: 1,
  removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
  removedOmitted: 0,
  missingOmitted: 0,
  failed: [],
  failedOmitted: 0,
  purgeFailed: false,
  listed: false,
};

describe("deleting a bot: the delete", () => {
  it("F-050: an ok answer with paths not moved, or task records not cleared, is partial and keeps every path", () => {
    expect(partialCleanup(ANSWERED)).toBe(false);
    expect(
      partialCleanup({
        ...ANSWERED,
        failed: [{ path: "/srv/claw/agents/pip", reason: "permission denied" }],
      }),
    ).toBe(true);
    expect(partialCleanup({ ...ANSWERED, failedOmitted: 1 })).toBe(true);
    expect(partialCleanup({ ...ANSWERED, purgeFailed: true })).toBe(true);
    expect(partialCleanup({ kind: "finished", nothingLeft: true })).toBe(false);
  });

  it("F-050: the bridge checks the delete's fields", () => {
    const review = {
      nameDigest: "a".repeat(64),
      createdAt: 2,
      workspace: "/w/pip",
      folder: "own",
      sharedWith: [],
      sharedOmitted: 0,
    };
    const command = {
      type: "deleteBot",
      botId: "pip",
      stamp: { gatewayId: "gateway-a", target: 1 },
      deleteFiles: true,
      reviewed: review,
      typed: "Pip",
    };
    expect(parseBridgeCommand(command)).toEqual(command);
    expect(() => parseBridgeCommand({ ...command, deleteFiles: "yes" })).toThrow("invalid flag");
    expect(() => parseBridgeCommand({ ...command, botId: "../x" })).toThrow("invalid bot id");
    expect(() => parseBridgeCommand({ ...command, stamp: undefined })).toThrow(
      "invalid gateway stamp",
    );
    // There is no delete without what the person typed to confirm it.
    expect(() => parseBridgeCommand({ ...command, typed: undefined })).toThrow(
      "invalid typed text",
    );
    expect(() =>
      parseBridgeCommand({ ...command, reviewed: { ...review, nameDigest: "Pip" } }),
    ).toThrow("invalid name");
    // There is no delete without what the dialog showed: nothing is ever sent again by itself.
    expect(() => parseBridgeCommand({ ...command, reviewed: null })).toThrow("invalid review");
    expect(() =>
      parseBridgeCommand({ ...command, reviewed: { ...review, folder: "mine" } }),
    ).toThrow("invalid folder");
  });
});

describe("#4726: what a delete ends that Undo doesn't bring back", () => {
  /** An account Pip holds something on, or nothing that counts, and Otto does. */
  const accounts = (stored: boolean) =>
    ({
      reviewed: 1,
      accounts: [
        {
          bots: [
            { botId: "otto", allowed: ["read"], renew: [], stored: true },
            { botId: "pip", allowed: [], renew: [], stored },
          ],
        },
      ],
    }) as unknown as ConnectionsState;
  const linked = (botId: string, trouble: ServiceLink["trouble"] = null) =>
    ({ reviewed: 1, links: [{ botId, trouble }] }) as unknown as ServiceLinksState;

  it("#4726: names access and a link only for the bot that has them", () => {
    const both = { connections: accounts(true), serviceLinks: linked("pip") };
    expect(endsWithBot(both, "pip")).toEqual({ accounts: true, links: true });
    const neither = { connections: accounts(false), serviceLinks: linked("otto") };
    expect(endsWithBot(neither, "pip")).toEqual({ accounts: false, links: false });
  });

  it("#4726: a link that is over already isn't one, and one that only waits for a permission is", () => {
    const link = (trouble: ServiceLink["trouble"]) =>
      endsWithBot({ connections: accounts(false), serviceLinks: linked("pip", trouble) }, "pip")
        .links;
    expect(link("permission-missing")).toBe(true);
    for (const over of ["app-removed", "moved", "ended", "cleanup", "unrevoked"] as const)
      expect(link(over), over).toBe(false);
  });

  it("#4726: says what this device isn't told, and no link on an engine that offers none", () => {
    expect(endsWithBot({}, "pip")).toEqual({ accounts: null, links: null });
    expect(endsWithBot({ serviceLinks: linked("otto") }, "pip")).toEqual({
      accounts: null,
      links: false,
    });
    expect(endsWithBot({ connections: accounts(false) }, "pip")).toEqual({
      accounts: false,
      links: false,
    });
  });
});
