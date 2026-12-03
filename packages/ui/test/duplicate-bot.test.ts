// The words of Duplicate <Bot> (copy-words.ts, F-048): who may duplicate, the checklist and the
// account choice for an account the bot keeps alone, what is never copied, each row's word from
// its read-back, and the endings. Bots, accounts and models are made up.
import type { BotCopySource, CopyPlan, CopyRow, GatewayAccount } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  limitsLeftOutLines,
  reviewable,
  checklist,
  copyEnding,
  copyOffer,
  copyUnavailable,
  defaultCopyName,
  keptAlone,
  notCopied,
  refusedLine,
  reviewLines,
  rowLabel,
  rowWord,
  sharedAccounts,
  sourceAfterAccountChange,
  unconfirmedLine,
} from "../src/bots/copy-words.ts";

const source = (over: Partial<BotCopySource> = {}): BotCopySource => ({
  stamp: { gatewayId: "gateway-a", target: 1, connectedAt: 5 },
  botId: "pip",
  name: "Pip",
  listed: true,
  picture: true,
  label: "Garden",
  model: "acme/dev-1@acme:work",
  effort: "high",
  defaultModel: "scripted/dev-1",
  defaultEffort: "low",
  tools: true,
  skills: true,
  toolsTooLarge: false,
  limitsLeftOut: [],
  files: { "AGENTS.md": { state: "present", lines: 2 }, "SOUL.md": { state: "present", lines: 1 } },
  job: "Plans the garden.",
  routines: ["Weekly plan", "Sunday reminder"],
  routinesOmitted: 0,
  route: false,
  ...over,
});

const account = (
  id: string,
  label: string | null,
  keptBy: string | null = null,
): GatewayAccount => ({
  id,
  provider: id.slice(0, id.indexOf(":")),
  label,
  type: "api_key",
  status: "static",
  expiresAt: null,
  kind: "key",
  made: null,
  keptBy,
  logoutSupported: false,
});
const ACCOUNTS = [
  account("acme:work", "Work"),
  account("acme:home", "Home"),
  account("acme:studio", "Studio", "pip"),
];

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
const ALL = new Set(["picture", "model", "instructions", "tools"] as const);

describe("F-048 who may duplicate", () => {
  it("F-048 a connection without admin, a read-only host or no connection is shown the reason, never offered", () => {
    const connected = { status: "connected" as const, canAdmin: true };
    expect(copyOffer(connected, {})).toBe("ready");
    expect(copyUnavailable("Pip", copyOffer(connected, {}))).toBeNull();
    expect(copyOffer({ ...connected, canAdmin: false }, {})).toBe("needs-admin");
    expect(copyOffer(connected, { readOnly: true })).toBe("needs-admin");
    expect(copyUnavailable("Pip", "needs-admin")).toBe("Duplicating Pip needs admin access.");
    expect(copyOffer({ status: "disconnected", canAdmin: true }, {})).toBe("offline");
    expect(copyUnavailable("Pip", "offline")).toBe(
      "Not connected to the gateway. Duplicating Pip needs the connection.",
    );
  });
});

describe("F-048 the checklist", () => {
  it("F-048 every item is ticked, the copy is called “<Bot> copy”, and each says what it copies", () => {
    expect(defaultCopyName("Pip")).toBe("Pip copy");
    expect(checklist(source(), ACCOUNTS, ALL).map(({ label, line }) => [label, line])).toEqual([
      ["Picture and label", "The picture the gateway has for it, and its label."],
      ["Model, account and effort", "Work, acme/dev-1, effort high."],
      [
        "Instructions and personality",
        "AGENTS.md and SOUL.md, as they are now. A file the source doesn't have leaves the copy's starting file.",
      ],
      ["Tool permissions and skills", "What it may do with its tools, and which skills it has."],
    ]);
    // The longer explanation sits behind the model's "i".
    expect(checklist(source(), ACCOUNTS, ALL)[1]!.more).toBe(
      "Written as New bot writes it: the model with its account, then an empty fallback list.",
    );
  });

  it("F-048 unticked, the model item says what the copy gets instead", () => {
    const items = checklist(source(), ACCOUNTS, new Set(["picture"]));
    expect(items.find((each) => each.item === "model")!.line).toBe(
      "Without it the copy uses the gateway's default model, scripted/dev-1, and its default effort.",
    );
  });

  it("F-048 an account the bot keeps alone can't be the copy's: the item asks for another", () => {
    const kept = source({ model: "acme/dev-1@acme:studio" });
    expect(keptAlone(kept, ACCOUNTS)?.id).toBe("acme:studio");
    expect(keptAlone(source(), ACCOUNTS)).toBeNull();
    const item = checklist(kept, ACCOUNTS, ALL).find((each) => each.item === "model")!;
    expect(item.label).toBe("Model and effort, on an account you choose");
    expect(item.line).toBe("Studio is kept by Pip alone, so the copy can't use it.");
    // Only the provider's shared accounts are offered.
    expect(sharedAccounts(kept, ACCOUNTS).map((each) => each.id)).toEqual([
      "acme:work",
      "acme:home",
    ]);
  });

  it("F-048 an item the bot has nothing for isn't listed", () => {
    const bare = source({
      picture: false,
      label: null,
      model: null,
      effort: null,
      tools: false,
      skills: false,
    });
    expect(checklist(bare, ACCOUNTS, ALL).map((each) => each.item)).toEqual(["instructions"]);
  });
});

describe("F-048 what is never copied", () => {
  it("F-048 memory, tasks, routines by name, other files and approvals always; a route and own sign-ins when it has them", () => {
    expect(notCopied(source({ route: true }), ACCOUNTS)).toEqual([
      "Its memory: MEMORY.md, its notes, and About you (USER.md)",
      "Its tasks and their history",
      "Its routines: Weekly plan, Sunday reminder. A copy would run them twice.",
      "The other files in its workspace folder",
      "Its channel route: messages keep going to Pip",
      "Its own sign-ins (Studio), which only Pip can use",
      "Approvals saved for its commands, and rules kept by Clawtrate's rules plugin",
    ]);
    const plain = notCopied(source({ routines: [] }), []);
    expect(plain).not.toContain("Its channel route: messages keep going to Pip");
    expect(plain.some((line) => line.startsWith("Its routines"))).toBe(false);
    expect(notCopied(source({ routines: null }), [])).toContain(
      "Its routines. A copy would run them twice.",
    );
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
  it("F-048 unticked, the box says the copy gets the gateway's defaults, which may allow more", () => {
    const items = checklist(source(), ACCOUNTS, new Set(["picture"]));
    expect(items.find((each) => each.item === "tools")!.line).toBe(
      "Without it the copy gets the gateway's defaults for a new bot, which may allow more than Pip is allowed.",
    );
  });

  it("F-048 limits that are the source's own are named as not copied", () => {
    expect(
      limitsLeftOutLines(source({ limitsLeftOut: ["github", "sandbox-setup", "own-setup"] })),
    ).toEqual([
      "Not copied: its GitHub sign-in, which is Pip's own. The copy uses the gateway's defaults for it.",
      "Not copied: its sandbox's own set-up (image, environment, folders, remote host). The copy uses the gateway's defaults for those.",
      "Not copied: its own paths, machines and senders for commands and messages. The copy uses the gateway's defaults for those.",
    ]);
    // Named whenever the source has them, a skill list or not.
    expect(
      checklist(
        source({ tools: false, skills: false, limitsLeftOut: ["github"] }),
        ACCOUNTS,
        ALL,
      ).map((each) => each.item),
    ).toContain("tools");
    // Too large to carry is still offered: the result says when it wasn't written.
    expect(
      checklist(source({ toolsTooLarge: true }), ACCOUNTS, ALL).map((each) => each.item),
    ).toContain("tools");
  });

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

  it("F-048 a row past the size limit says so, and never shows a value of the limits or skills", () => {
    expect(rowWord(row({ key: "tools", status: "too-large" }))).toBe("Too large to copy");
    expect(reviewable(row({ key: "tools", status: "changed" }))).toBe(false);
    expect(reviewable(row({ key: "skills", status: "changed" }))).toBe(false);
    expect(reviewable(row({ key: "effort", status: "changed" }))).toBe(true);
  });
});

describe("F-048 the dialog never stays at Duplicating… after the accounts changed", () => {
  it("F-048 the form comes back with the fresh read, or the dialog's own when the fresh one is from elsewhere or failed", () => {
    const own = source();
    const fresh = source({ stamp: { gatewayId: "gateway-a", target: 1, connectedAt: 6 } });
    expect(sourceAfterAccountChange(own, fresh, false)).toBe(fresh);
    expect(sourceAfterAccountChange(own, fresh, true)).toBe(own);
    expect(sourceAfterAccountChange(own, null, false)).toBe(own);
  });
});

describe("F-627 F-048 the copy's job", () => {
  it("F-627 its row reads as a person says it", () => {
    expect(rowLabel({ key: "job" }, "Pip copy")).toBe("What it's for");
  });
});
