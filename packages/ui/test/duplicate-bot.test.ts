// The words of Duplicate <Bot> (copy-words.ts, F-048): who may duplicate, the copy's name, each
// row's word of a copy's result from its read-back, and the endings. Bots are made up.
import { initialState, type CopyPlan, type CopyRow } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  copyEnding,
  copyOffer,
  copyUnavailable,
  defaultCopyName,
  duplicateReason,
  refusedLine,
  reviewLines,
  rowLabel,
  rowWord,
  unconfirmedLine,
} from "../src/bots/copy-words.ts";

const row = (over: Partial<CopyRow> & Pick<CopyRow, "key">): CopyRow => ({
  status: "written",
  requested: "x",
  start: null,
  observed: null,
  want: "w",
  from: "f",
  ...over,
});
const plan = (rows: CopyRow[]): CopyPlan => ({
  stamp: { gatewayId: "gateway-a", target: 1, connectedAt: 5 },
  sourceId: "pip",
  botId: "pip-copy",
  name: "Pip copy",
  rows,
});

describe("F-048 who may duplicate", () => {
  it("F-048 a connection without admin or no connection is shown the reason, never offered", () => {
    const connected = { status: "connected" as const, canManage: true };
    expect(copyOffer(connected)).toBe("ready");
    expect(copyUnavailable("Pip", copyOffer(connected))).toBeNull();
    expect(copyOffer({ ...connected, canManage: false })).toBe("needs-admin");
    expect(copyUnavailable("Pip", "needs-admin")).toBe("Duplicating Pip needs admin access.");
    expect(copyOffer({ status: "disconnected", canManage: true })).toBe("offline");
    expect(copyUnavailable("Pip", "offline")).toBe(
      "Not connected to the gateway. Duplicating Pip needs the connection.",
    );
  });
});

describe("who can be duplicated", () => {
  const connection = {
    ...initialState.connection,
    ...{ status: "connected" as const, canManage: true, engine: true as const },
    computer: "this Mac",
  };
  const away = { name: "Ben", worksOn: "machine-1", createdAt: 0, botSequence: 1 };

  it("#6247: on an older engine only a local bot can be duplicated", () => {
    expect(duplicateReason(away, connection)).toBe(
      "Ben works on another computer, so Clawtrate can't duplicate it yet.",
    );
    expect(duplicateReason({ name: "Ben" }, connection)).toBeNull();
  });

  it("#6247: only offers a copy on the source computer when that computer can run it", () => {
    const machine = {
      id: "machine-1",
      name: "Air",
      connected: true,
      lastSeenAt: 0,
      canDuplicate: true as const,
    };
    expect(duplicateReason(away, connection, [machine])).toBeNull();
    expect(duplicateReason({ name: "Ben", worksOn: machine.id }, connection, [machine])).toBe(
      "Clawtrate can't verify when Ben was created. Reconnect and try again.",
    );
    expect(duplicateReason(away, { ...connection, cantRunComputer: true }, [machine])).toContain(
      "owner",
    );
    expect(duplicateReason(away, connection, [{ ...machine, id: "elsewhere" }])).toContain(
      "can't duplicate",
    );
    expect(duplicateReason(away, connection, [{ ...machine, connected: false }])).toContain("Air");
    expect(duplicateReason(away, connection, [{ ...machine, twoConnected: true }])).toBeTruthy();
    expect(duplicateReason(away, { ...connection, canManage: false }, [machine])).toContain(
      "admin",
    );
  });

  it("the connection's own reason comes before the bot's", () => {
    expect(duplicateReason(away, { ...connection, canManage: false })).toBe(
      "Duplicating Ben needs admin access.",
    );
    expect(duplicateReason(away, { ...connection, status: "disconnected" })).toBe(
      "Not connected to this Mac. Duplicating Ben needs the connection.",
    );
  });
});

describe("F-048 the copy's name", () => {
  it("F-048 the copy is called “<Bot> copy”", () => {
    expect(defaultCopyName("Pip", [{ id: "pip", name: "Pip" }])).toBe("Pip copy");
  });

  it("#9464: a second copy is offered a name no bot has yet", () => {
    const bots = ["Pip", "Pip copy", "pip  Copy 2"].map((name, at) => ({ id: `b${at}`, name }));
    expect(defaultCopyName("Pip", bots.slice(0, 2))).toBe("Pip copy 2");
    expect(defaultCopyName("Pip", bots)).toBe("Pip copy 3");
  });
});

describe("F-048 each row's word is its read-back", () => {
  it("F-048 written, still the starting value, changed, couldn't check, no source file", () => {
    expect(rowWord(row({ key: "model" }))).toBe("Written");
    expect(
      rowWord(row({ key: "effort", status: "starting", start: "the gateway's default, low" })),
    ).toBe("Still has the gateway's default, low");
    expect(rowWord(row({ key: "SOUL.md", status: "changed" }))).toBe("Changed on the gateway");
    expect(rowWord(row({ key: "tools", status: "unchecked" }))).toBe("Couldn't check");
    expect(rowWord(row({ key: "SOUL.md", status: "no-source" }))).toBe(
      "No source file. Left the new bot's starting file",
    );
    expect(rowWord(row({ key: "made" }))).toBe("Listed");
    expect(rowLabel({ key: "made" }, "Pip copy")).toBe("Made Pip copy");
    expect(rowLabel({ key: "fallbacks" }, "Pip copy")).toBe("Fallback list: none");
    expect(
      reviewLines(
        row({ key: "effort", status: "changed", observed: "minimal", requested: "high" }),
      ),
    ).toEqual(["On the gateway: minimal", "Chosen: high"]);
  });
});

describe("F-048 how it ends", () => {
  it("F-048 every row written or without a source: the new bot, with Open", () => {
    const ending = copyEnding(
      plan([
        row({ key: "made" }),
        row({ key: "model" }),
        row({ key: "SOUL.md", status: "no-source" }),
      ]),
      "Pip",
    );
    expect(ending).toMatchObject({
      title: "New bot with the selected settings",
      line: "Pip copy is listed. The settings you selected were written and read back.",
      after:
        "What its tools, skills and models do can still differ from Pip: the gateway decides, with its own defaults.",
      open: true,
      check: false,
      retry: false,
      announce: "Pip copy is ready",
    });
  });

  it("F-048 any other row: some settings still need attention, with Check again and Try again only where they apply", () => {
    const left = plan([
      row({ key: "made" }),
      row({ key: "effort", status: "starting", start: "low" }),
      row({ key: "tools", status: "unchecked" }),
    ]);
    expect(copyEnding(left, "Pip")).toMatchObject({
      title: "Some settings still need attention",
      line: "Pip copy is listed. 2 settings don't read back as chosen.",
      check: true,
      retry: true,
    });
    // A row changed by another writer is never written again.
    const changed = plan([row({ key: "made" }), row({ key: "SOUL.md", status: "changed" })]);
    expect(copyEnding(changed, "Pip")).toMatchObject({
      line: "Pip copy is listed. 1 setting doesn't read back as chosen.",
      check: false,
      retry: false,
    });
  });

  it("F-048 the bot not made: the gateway's words, and nothing made", () => {
    expect(refusedLine('agent "pip-copy" already exists')).toEqual({
      lead: "The gateway didn't make the copy:",
      rest: '“agent "pip-copy" already exists”. Nothing was made.',
    });
  });

  it("F-048 a create whose answer didn't come says what the bot list read after it shows", () => {
    expect(unconfirmedLine("Pip copy", true)).toBe(
      "Couldn't confirm creation. The gateway lists a bot called Pip copy. Open it to review it.",
    );
    expect(unconfirmedLine("Pip copy", null)).toBe("Couldn't check whether Pip copy was created.");
    expect(unconfirmedLine("Pip copy", false)).toBe(
      "Couldn't confirm creation. The gateway doesn't list a bot called Pip copy.",
    );
  });
});

describe("F-048 what the copy may do, said plainly", () => {
  it("F-048 limits not written are said first, with Open still offered", () => {
    const ending = copyEnding(
      plan([
        row({ key: "made" }),
        row({ key: "tools", status: "unchecked" }),
        row({ key: "model" }),
      ]),
      "Pip",
    );
    expect(ending.warning).toBe(
      "Pip copy has the gateway's default permissions, not Pip's, until that row is written.",
    );
    expect(ending.open).toBe(true);
    expect(
      copyEnding(plan([row({ key: "made" }), row({ key: "tools" })]), "Pip").warning,
    ).toBeNull();
  });
});

describe("F-048 skills and sizes, said plainly", () => {
  it("F-048 a skills row not written is said first, as permissions are", () => {
    const ending = copyEnding(
      plan([row({ key: "made" }), row({ key: "skills", status: "unchecked" })]),
      "Pip",
    );
    expect(ending.warning).toBe("Pip copy may use more skills than Pip until that row is written.");
  });

  it("F-048 a row past the size limit says so", () => {
    expect(rowWord(row({ key: "tools", status: "too-large" }))).toBe("Too large to copy");
  });
});

describe("F-627 F-048 the copy's job", () => {
  it("F-627 its row reads as a person says it", () => {
    expect(rowLabel({ key: "job" }, "Pip copy")).toBe("What it's for");
  });
});
