// What people changed of a bot, as the owner reads it (#3617): the chat's line and where a press on
// it goes, the grey lines in the bot's Settings, and who else can change it, above App access's
// switches.
import type { BotChange, DeletedBot, EngineLine } from "@clawtrate/core";
import { expect, it } from "vitest";
import {
  botChangedWords,
  changedByWords,
  changersLine,
  removedByWords,
} from "../src/bots/changed-words.ts";
import { skillLineWords } from "../src/engine-lines.ts";
import { deletedLine, deletedNotice, deletedPlace } from "../src/bots/deleted-words.ts";
import { type BotSettingsPart, settlement } from "../src/bots/settings-request.ts";

/** A Wednesday, at noon. */
const NOW = new Date(2026, 11, 16, 12).getTime();
const TODAY = NOW - 3_600_000;
const YESTERDAY = new Date(2026, 11, 15, 23).getTime();
const MONDAY = new Date(2026, 11, 14, 9).getTime();
const LONG_AGO = new Date(2026, 11, 8, 9).getTime();

type Line = Extract<EngineLine, { kind: "bot-changed" }>;
const words = (changes: Line["changes"], rest: Partial<Line> = {}) =>
  botChangedWords(
    {
      kind: "bot-changed",
      botId: "otto",
      people: ["Kit"],
      others: 0,
      unknown: false,
      changes,
      more: 0,
      since: rest.at ?? MONDAY,
      at: MONDAY,
      ...rest,
    },
    "Otto",
    NOW,
  );

it("#3617: the chat's line says who changed what of the bot, and on which day", () => {
  expect(words([{ what: "instructions" }])).toBe("Kit changed Otto's instructions on Monday.");
  expect(words([{ what: "job" }], { at: TODAY })).toBe("Kit changed Otto's job today.");
  expect(words([{ what: "memory" }], { at: YESTERDAY })).toBe(
    "Kit changed Otto's memory yesterday.",
  );
  expect(words([{ what: "memory" }], { at: TODAY, since: MONDAY })).toBe(
    "Kit has changed Otto's memory since Monday.",
  );
  expect(words([{ what: "rules" }], { at: LONG_AGO })).toBe("Kit changed Otto's rules on Dec 8.");
  expect(words([{ what: "skill", name: "Invoices" }])).toBe(
    "Kit changed Otto's skill Invoices on Monday.",
  );
  expect(words([{ what: "file", name: "prices.pdf", removed: true }])).toBe(
    "Kit removed Otto's file prices.pdf on Monday.",
  );
  expect(words([{ what: "allowed" }])).toBe(
    "Kit changed what Otto may do without asking on Monday.",
  );
  expect(words([{ what: "asking" }])).toBe("Kit turned off Ask before changes for Otto on Monday.");
});

it("#3617: where nobody is known the chat's line names the device, or nothing, and never someone", () => {
  const nobody = (changes: Line["changes"], rest: Partial<Line> = {}) =>
    words(changes, { people: [], unknown: true, ...rest });
  const phone = { device: "Ana's iPhone" };
  const instructions = [{ what: "instructions" }] as Line["changes"];
  expect(nobody(instructions)).toBe("Otto's instructions were changed on Monday.");
  expect(nobody(instructions, phone)).toBe(
    "Otto's instructions were changed from Ana's iPhone on Monday.",
  );
  const skills = [{ what: "skill", count: 2 }] as Line["changes"];
  const several = [...instructions, ...skills];
  expect(nobody(several, { at: TODAY, since: MONDAY })).toBe(
    "Otto's instructions and 2 skills were changed since Monday.",
  );
  expect(nobody(several, { at: TODAY })).toBe(
    "Otto's instructions and 2 skills were changed today.",
  );
  expect(nobody(several, phone)).toBe(
    "Otto's instructions and 2 skills were changed from Ana's iPhone since Monday.",
  );
  expect(nobody([{ what: "asking" }])).toBe(
    "Ask before changes was turned off for Otto on Monday.",
  );
  expect(nobody([{ what: "asking" }], phone)).toBe(
    "Ask before changes was turned off for Otto from Ana's iPhone on Monday.",
  );
  expect(nobody([...instructions, { what: "asking" }])).toBe(
    "Otto's instructions were changed on Monday. Ask before changes was turned off too.",
  );
  expect(nobody([{ what: "allowed" }])).toBe(
    "What Otto may do without asking was changed on Monday.",
  );
  // "Removed from Ana's iPhone" would say it had been on the iPhone.
  const gone = [{ what: "skill", name: "Invoices", removed: true }] as Line["changes"];
  for (const from of [{}, phone])
    expect(nobody(gone, from)).toBe("Otto's skill Invoices was removed on Monday.");
  // One thing is "was" or "were" as it asks for.
  for (const [what, said] of [
    ["job", "job was"],
    ["memory", "memory was"],
    ["rules", "rules were"],
  ] as const)
    expect(nobody([{ what }])).toBe(`Otto's ${said} changed on Monday.`);
  expect(nobody(skills)).toBe("Otto's 2 skills were changed since Monday.");
  expect(nobody([{ what: "allowed" }, { what: "job" }])).toBe(
    "Otto's job and what it may do without asking were changed since Monday.",
  );
  expect(nobody([], { more: 2 })).toBe("Otto was changed since Monday.");
  // Somebody known, and somebody not.
  const some = (people: string[], rest: Partial<Line> = {}) =>
    words(instructions, { people, unknown: true, ...rest });
  expect(some(["Kit"])).toBe(
    "Otto's instructions were changed since Monday, at least once by Kit.",
  );
  expect(some(["Kit"], { at: TODAY })).toBe(
    "Otto's instructions were changed today, at least once by Kit.",
  );
  expect(some(["Kit", "Theo"])).toBe(
    "Otto's instructions were changed since Monday, at least once by Kit and Theo.",
  );
  expect(some(["Kit", "Theo"], { others: 1 })).toBe(
    "Otto's instructions were changed since Monday, at least once by 3 people.",
  );
});

it("#3617: several changes, or several people, make one sentence from the first day on", () => {
  const skills = [{ what: "skill", count: 2 }] as const;
  expect(words([{ what: "instructions" }, ...skills], { at: TODAY, since: MONDAY })).toBe(
    "Kit has changed Otto's instructions and 2 skills since Monday.",
  );
  expect(words([...skills], { at: TODAY })).toBe("Kit changed Otto's 2 skills today.");
  expect(words([...skills, { what: "allowed" }, { what: "job" }], { more: 3 })).toBe(
    "Kit has changed Otto's job, 2 skills, 3 more things and what it may do without asking since Monday.",
  );
  expect(words([{ what: "instructions" }, { what: "asking" }])).toBe(
    "Kit changed Otto's instructions on Monday. Ask before changes was turned off too.",
  );
  const one = [{ what: "instructions" }] as const;
  expect(words([...one], { people: ["Kit", "Theo"] })).toBe(
    "Kit and Theo have changed Otto's instructions since Monday.",
  );
  expect(words([...one], { people: ["Kit", "Theo"], others: 1 })).toBe(
    "3 people have changed Otto's instructions since Monday.",
  );
  expect(words([{ what: "job" }], { more: 1 })).toBe(
    "Kit has changed Otto's job and 1 more thing since Monday.",
  );
  // Only parts a newer engine keeps: the bot alone is named.
  expect(words([], { more: 2 })).toBe("Kit has changed Otto since Monday.");
});

it("#3617: what changed during a run says who started the run, and never who changed it", () => {
  const during = (
    changes: Line["changes"],
    rest: Partial<NonNullable<Line["runs"]>> = {},
    made: Line["changes"] = [],
  ) => {
    const at = { since: MONDAY, at: MONDAY };
    const runs = { people: ["Ana"], others: 0, unknown: false, changes, more: 0, ...at, ...rest };
    return words(made, { runs, ...(made.length === 0 && { people: [] }) });
  };
  expect(during([{ what: "instructions" }])).toBe(
    "Otto's instructions changed during a run that Ana started.",
  );
  expect(during([{ what: "memory" }, { what: "rules" }])).toBe(
    "Otto's memory and rules changed during a run that Ana started.",
  );
  expect(during([{ what: "file", name: "prices.pdf" }])).toBe(
    "Otto's file prices.pdf changed during a run that Ana started.",
  );
  expect(during([{ what: "skill", name: "Invoices", removed: true }])).toBe(
    "Otto's skill Invoices was removed during a run that Ana started.",
  );
  expect(during([{ what: "allowed" }])).toBe(
    "What Otto may do without asking changed during a run that Ana started.",
  );
  const one = [{ what: "instructions" }] as const;
  expect(during([...one], { people: [], unknown: true })).toBe(
    "Otto's instructions changed during a run.",
  );
  const both = { unknown: true };
  expect(during([...one], { ...both, people: ["Kit"] })).toBe(
    "Otto's instructions changed during runs, at least one of them started by Kit.",
  );
  expect(during([...one], { ...both, people: ["Kit", "Theo"] })).toBe(
    "Otto's instructions changed during runs, at least 2 of them started by Kit and Theo.",
  );
  expect(during([...one], { ...both, people: ["Kit", "Theo"], others: 1 })).toBe(
    "Otto's instructions changed during runs, at least 3 of them started by 3 people.",
  );
  expect(during([...one], { at: TODAY })).toBe(
    "Otto's instructions changed during runs that Ana started.",
  );
  expect(during([...one], { people: ["Ana", "Kit"] })).toBe(
    "Otto's instructions changed during runs that Ana and Kit started.",
  );
  expect(during([...one], {}, [{ what: "job" }])).toBe(
    "Kit changed Otto's job on Monday. Otto's instructions changed during a run that Ana started.",
  );
});

it("#3617: what changed outside a bot's runs is said with nobody's name", () => {
  const outside = (...changes: Line["changes"]) =>
    words(changes, { people: [], unknown: true, outside: true });
  expect(outside({ what: "instructions" })).toBe("Otto's instructions changed outside its runs.");
  expect(outside({ what: "instructions" }, { what: "job" })).toBe(
    "Otto's instructions and job changed outside its runs.",
  );
  expect(outside({ what: "allowed" })).toBe(
    "What Otto may do without asking changed outside its runs.",
  );
  const change: BotChange = { what: "instructions", at: MONDAY, outside: true };
  expect(changedByWords(change, NOW)).toBe("Changed outside its runs, Monday");
});

it("#3617: a bot's Settings say who last changed a thing, and who removed one", () => {
  const change = (rest: Partial<BotChange>): BotChange => ({ what: "skill", at: MONDAY, ...rest });
  expect(changedByWords(change({ by: { name: "Kit" } }), NOW)).toBe("Changed by Kit, Monday");
  expect(changedByWords(change({ by: { owner: true, you: true }, at: TODAY }), NOW)).toBe(
    "Changed by you, today",
  );
  expect(changedByWords(change({}), NOW)).toBe("Changed on Monday");
  expect(changedByWords(change({ at: TODAY }), NOW)).toBe("Changed today");
  const device = "Ana's iPhone";
  expect(changedByWords(change({ device }), NOW)).toBe("Changed from Ana's iPhone, Monday");
  const run = { by: { name: "Ana" } };
  expect(changedByWords(change({ run }), NOW)).toBe(
    "Changed during a run that Ana started, Monday",
  );
  expect(changedByWords(change({ run: { by: { owner: true, you: true } } }), NOW)).toBe(
    "Changed during a run that you started, Monday",
  );
  expect(changedByWords(change({ run: {} }), NOW)).toBe("Changed during a run, Monday");
  const gone = { name: "Invoices", removed: true };
  expect(removedByWords(change({ ...gone, run }), NOW)).toBe(
    "Invoices was removed during a run that Ana started, Monday",
  );
  expect(removedByWords(change({ ...gone, by: { name: "Kit" } }), NOW)).toBe(
    "Kit removed Invoices, Monday",
  );
  expect(removedByWords(change({ ...gone, by: { you: true } }), NOW)).toBe(
    "You removed Invoices, Monday",
  );
  for (const from of [{}, { device }])
    expect(removedByWords(change({ ...gone, ...from }), NOW)).toBe(
      "Invoices was removed on Monday",
    );
  expect(removedByWords(change({ ...gone, at: TODAY }), NOW)).toBe("Invoices was removed today");
});

it("#3617: App access says who else can change the bot, and nothing while nobody can", () => {
  const manager = (name: string) => ({ name, role: "manager" as const });
  const kit = manager("Kit");
  expect(changersLine([], "Otto")).toBeNull();
  expect(changersLine([kit], "Otto")).toBe("Kit is a Manager and can change Otto.");
  expect(changersLine([kit, manager("Theo")], "Otto")).toBe(
    "Kit and Theo are Managers and can change Otto.",
  );
  expect(changersLine([kit, manager("Theo"), manager("Sam")], "Otto")).toBe(
    "3 Managers can change Otto.",
  );
  expect(changersLine([kit, { name: "Noor", role: "owner" }], "Otto")).toBe(
    "Noor is an Owner and can change Otto. Kit is a Manager and can change Otto.",
  );
});

it("#3617: a press on the line lands on what was changed, or on the first page for several", () => {
  const land = (part: BotSettingsPart, drawn: string[]) =>
    settlement({ botId: "otto", part, seq: 1 }, "otto", (selector) =>
      drawn.includes(selector) ? "usable" : null,
    );
  const FIRST = "[data-bs='instructions']";
  const ASKS = '[data-testid="bot-ask-first-switch"]';
  for (const part of ["instructions", "skill", "rules"] as const) {
    expect(land(part, []), part).toBeNull();
    expect(land(part, ["[data-bs-focus]"]), part).toEqual({
      focus: "[data-bs-focus]",
      press: false,
    });
  }
  // The Memory page takes focus itself, once it is drawn.
  expect(land("memory", [])).toBeNull();
  expect(land("memory", ['[data-testid="memory-page"]'])).toEqual({ focus: null, press: false });
  // Ask before changes is shown and never pressed: that would turn it on.
  expect(land("ask-first", [])).toBeNull();
  expect(land("ask-first", [FIRST, ASKS])).toEqual({ focus: ASKS, press: false });
  expect(land("settings", [FIRST, ASKS])).toEqual({ focus: FIRST, press: false });
});

it("#3617: a deleted bot's line names who deleted it, else the device it came from, and never someone", () => {
  const line = (rest: Partial<DeletedBot>, at = MONDAY) =>
    deletedLine({ id: 1, name: "Otto", at, ...rest }, NOW).replaceAll("\u202f", " ");
  expect(line({ by: "Kit", forGood: true })).toBe(
    "Kit deleted Otto for good on Monday at 9:00 AM.",
  );
  expect(line({ by: "Kit" })).toBe("Kit deleted Otto on Monday at 9:00 AM.");
  expect(line({ device: "Ana's iPhone", forGood: true })).toBe(
    "Otto was deleted for good from Ana's iPhone on Monday at 9:00 AM.",
  );
  expect(line({ forGood: true })).toBe("Otto was deleted for good on Monday at 9:00 AM.");
  expect(line({ by: "Kit" }, TODAY)).toBe("Kit deleted Otto today at 11:00 AM.");
  expect(line({ by: "Kit" }, YESTERDAY)).toBe("Kit deleted Otto yesterday at 11:00 PM.");
  expect(line({ by: "Kit" }, LONG_AGO)).toBe("Kit deleted Otto on Dec 8 at 9:00 AM.");
  const lastYear = new Date(2025, 11, 8, 9).getTime();
  expect(line({ by: "Kit" }, lastYear)).toBe("Kit deleted Otto on Dec 8, 2025 at 9:00 AM.");
});

it("#3617: the notice of deleted bots says one whole, and of several how many, by whom and where to read them", () => {
  const notice = (...bots: Partial<DeletedBot>[]) =>
    deletedNotice(
      bots.map((bot, id) => ({ id, name: "Otto", at: MONDAY, ...bot })),
      NOW,
      deletedPlace(false),
    ).replaceAll("\u202f", " ");
  const kit = { by: "Kit" };
  const phone = { device: "Ana's iPhone" };
  expect(notice({ ...kit, forGood: true })).toBe("Kit deleted Otto for good on Monday at 9:00 AM.");
  expect(notice({ ...kit, folderKept: true })).toBe(
    "Kit deleted Otto on Monday at 9:00 AM. Its folder was kept.",
  );
  // It had no folder any more.
  expect(notice(kit)).toBe("Kit deleted Otto on Monday at 9:00 AM.");
  const see = "See Settings › Connections.";
  expect(notice({ ...kit, at: TODAY }, kit, kit)).toBe(`Kit deleted 3 bots since Monday. ${see}`);
  expect(notice({ ...kit, at: TODAY }, { ...kit, at: TODAY })).toBe(
    `Kit deleted 2 bots today. ${see}`,
  );
  expect(notice(phone, phone)).toBe(`2 bots were deleted from Ana's iPhone since Monday. ${see}`);
  // They stand on Settings › People where that is listed.
  expect(deletedPlace(true)).toBe("Settings › People");
  for (const mixed of [{ by: "Theo" }, phone, {}])
    expect(notice(kit, mixed)).toBe(`2 bots were deleted since Monday. ${see}`);
  expect(notice({}, {})).toBe(`2 bots were deleted since Monday. ${see}`);
});

it("#5249: a line that names a skill shows what its name hides, and quotes one with a space at an end", () => {
  for (const [name, shown] of [
    ["Caf\u00e9 & \u65c5\u884c", "Caf\u00e9 & \u65c5\u884c"],
    ["tide\u202eelbat", "tide[U+202E]elbat"],
    ["ti\u200bde", "ti[U+200B]de"],
    ["tide ", "\u201ctide \u201d"],
  ] as const) {
    expect(words([{ what: "skill", name }])).toContain(` skill ${shown} `);
    expect(removedByWords({ what: "skill", name, removed: true, at: TODAY }, NOW)).toBe(
      `${shown} was removed today`,
    );
    const line = { kind: "skill-learned", botId: "otto", changeId: "c", name } as const;
    const made = { ...line, change: "made", undone: false } as Parameters<typeof skillLineWords>[0];
    expect(skillLineWords(made)).toBe(`Learned a skill: ${shown}`);
    expect(skillLineWords({ ...made, change: "changed" })).toBe(`Updated the skill ${shown}`);
    expect(skillLineWords(made, true)).toBe(`Undoing the skill ${shown}\u2026`);
    expect(skillLineWords({ ...made, undone: true })).toBe(`Archived the skill ${shown}`);
  }
});
