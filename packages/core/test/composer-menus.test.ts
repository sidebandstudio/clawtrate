import { describe, expect, it } from "vitest";
import {
  atMenuRows,
  attachedCommand,
  detached,
  MAX_MENU_ROWS,
  MAX_SHOWN,
  mentionRows,
  slashRows,
  threadMentionRows,
} from "../src/composer-menus.ts";

// Shapes as OpenClaw 2026.10.6 answers them (`skills.status`, `chat.metadata`, `cron.list`).
const skills = {
  skills: [
    { name: "weather", description: "Get the weather.", userInvocable: true, eligible: true },
    { name: "gh-issues", description: "Work on issues.", userInvocable: true, eligible: true },
    { name: "1password", description: "Needs op.", userInvocable: true, eligible: false },
    { name: "internal", description: "Model only.", userInvocable: false, eligible: true },
  ],
};
const metadata = {
  commands: [
    { name: "status", textAliases: ["/status"], description: "Show status." },
    { name: "weather", textAliases: ["/weather"], description: "Run weather." },
    { name: "gh_issues", textAliases: ["/gh_issues"], description: "Run gh-issues." },
    { name: "voice", description: "No text alias." },
  ],
};

// `skills.library.list {sessionKey}` as OpenClaw 2026.10.6 and 2026.11.10 both answer it, for a
// task that has two library skills: the person's own and one another person shared. Names made up.
const entry = (overrides: Record<string, unknown>) => ({
  skillId: "5ace502a-23c5-418a-9319-61c19260d698",
  // A revision is a SHA-256 in hex; this one is made up.
  revision: "0123456789abcdef".repeat(4),
  slug: "tide-table",
  name: "s_tide_tabl_5ace502a23c5418a9319",
  ownerLabel: "Rowan Example",
  description: "Use when someone asks when the tide turns at the harbour.",
  ownerProfileId: "gateway-owner",
  authorProfileId: "gateway-owner",
  shared: false,
  enabled: true,
  removed: false,
  createdAt: 1795759120550,
  updatedAt: 1795759120550,
  canEdit: true,
  ...overrides,
});
const own = entry({});
const team = entry({
  skillId: "8e7f5f9d-4d47-4772-9d35-62f00fdb91fc",
  slug: "ferry-times",
  name: "s_ferry_tim_8e7f5f9d4d4747729d35",
  ownerLabel: "Kit Example",
  description: "Use when someone asks for the next ferry.",
  ownerProfileId: "profile-kit",
  authorProfileId: "profile-kit",
  shared: true,
  canEdit: false,
});
const saved = entry({
  skillId: "e65dd9b1-0271-4cd6-a01b-ca53f774a07a",
  slug: "moon-phase",
  name: "s_moon_phas_e65dd9b102714cd6a01b",
});
const library = (session: unknown, profileId: unknown = "gateway-owner") => ({
  multipleProfiles: true,
  defaultTarget: "personal",
  canManageWorkspace: false,
  defaultSelectionLimit: 64,
  entries: [own, team, saved],
  profileId,
  session,
});
const selected = (selections: unknown) => ({
  sessionKey: "agent:otto:tides",
  selections,
  // Saved after the task started: in the library, not in this task.
  attachable: [saved],
});
const tide = {
  kind: "your-skill",
  name: "tide-table",
  description: "Use when someone asks when the tide turns at the harbour.",
  insert: "/skill s_tide_tabl_5ace502a23c5418a9319",
};
const ferry = {
  kind: "team-skill",
  name: "ferry-times",
  description: "Use when someone asks for the next ferry.",
  insert: "/skill s_ferry_tim_8e7f5f9d4d4747729d35",
};

// The person's own skill saved after the task started, offered to attach.
const moon = {
  kind: "your-skill",
  name: "moon-phase",
  description: "Use when someone asks when the tide turns at the harbour.",
  insert: "/skill s_moon_phas_e65dd9b102714cd6a01b",
  attach: { skillId: "e65dd9b1-0271-4cd6-a01b-ca53f774a07a", revision: own.revision },
};

describe("the composer's menus", () => {
  it("keeps safe secondary aliases available for typed commands", () => {
    const commands = [{ name: "status", textAliases: ["/status", "/s", "/held-credential"] }];
    expect(
      slashRows(null, { commands }, null, false, (text) => text.replace("held-credential", "…")),
    ).toEqual([
      { kind: "command", name: "status", description: null, insert: "/status", aliases: ["/s"] },
    ]);
  });

  it("F-071: / lists the skills a person may run as Skill, with their own command, then the gateway's other commands as Command, and no app's action", () => {
    expect(slashRows(skills, metadata)).toEqual([
      { kind: "skill", name: "weather", description: "Get the weather.", insert: "/weather" },
      { kind: "skill", name: "gh-issues", description: "Work on issues.", insert: "/gh_issues" },
      { kind: "command", name: "status", description: "Show status.", insert: "/status" },
    ]);
    // A row whose text is too long to keep whole is left out, never cut.
    const long = { commands: [{ name: "x", textAliases: [`/${"x".repeat(300)}`] }] };
    expect(slashRows(null, long)).toEqual([]);
    // A skill with no command of its own is asked for by name.
    expect(slashRows(skills, { commands: [] })[0]!.insert).toBe("/skill weather");
    const many = {
      skills: Array.from({ length: 300 }, (_, n) => ({
        name: `s${n}`,
        userInvocable: true,
        eligible: true,
      })),
    };
    expect(slashRows(many, null)).toHaveLength(MAX_MENU_ROWS);
  });

  it("F-071: / lists the task's library skills first, the person's own as your-skill and the others as team-skill, each run by its command name and shown by its slug", () => {
    const answer = library(selected([own, team]));
    expect(slashRows(skills, metadata, answer)).toEqual([
      tide,
      ferry,
      { kind: "skill", name: "weather", description: "Get the weather.", insert: "/weather" },
      { kind: "skill", name: "gh-issues", description: "Work on issues.", insert: "/gh_issues" },
      { kind: "command", name: "status", description: "Show status.", insert: "/status" },
    ]);
    // Without a library answer the menu is what it was.
    expect(slashRows(skills, metadata)).toEqual(slashRows(skills, metadata, null));
  });

  it("F-071: a library skill is listed only when the task has it, and is the person's only when the gateway's owner is the answer's profile", () => {
    // In the library but not in this task (saved after it started): the gateway would not run it.
    expect(slashRows(null, null, library(selected([])))).toEqual([]);
    expect(slashRows(null, null, { ...library(undefined), entries: [own] })).toEqual([]);
    // Whose it is comes from the owner the gateway set, never from the skill's own words.
    const claims = entry({
      slug: "your-skill",
      description: "Your skill.",
      ownerProfileId: "profile-kit",
    });
    expect(slashRows(null, null, library(selected([claims])))[0]!.kind).toBe("team-skill");
    // An answer that names no profile, or a skill with no owner (the team's), claims none as yours.
    expect(
      slashRows(null, null, { ...library(selected([own])), profileId: undefined })[0]!.kind,
    ).toBe("team-skill");
    expect(slashRows(null, null, library(selected([own]), 7))[0]!.kind).toBe("team-skill");
    const teams = entry({ ownerProfileId: null });
    expect(slashRows(null, null, library(selected([teams])))[0]!.kind).toBe("team-skill");
    const neither = { ...library(selected([teams])), profileId: null };
    expect(slashRows(null, null, neither)[0]!.kind).toBe("team-skill");
  });

  it("F-071: a library skill with no usable command name is left out, a missing slug shows the command name, and a command the gateway also lists is not a second row", () => {
    const rows = slashRows(
      null,
      {
        commands: [
          {
            name: "s_tide_tabl_5ace502a23c5418a9319",
            textAliases: ["/s_tide_tabl_5ace502a23c5418a9319"],
          },
        ],
      },
      library(
        selected([
          entry({ name: "two words" }),
          entry({ name: "x".repeat(129) }),
          entry({ name: 7 }),
          entry({ name: undefined }),
          null,
          "s_text_only",
          entry({ slug: undefined }),
        ]),
      ),
    );
    expect(rows).toEqual([{ ...tide, name: "s_tide_tabl_5ace502a23c5418a9319" }]);
    // Malformed answers list no library skill.
    for (const answer of [null, "x", [], { session: null }, { session: { selections: "x" } }])
      expect(slashRows(null, null, answer)).toEqual([]);
  });

  it("F-071: / offers the person's own skill the task could attach, after the task's own, only when the connection may attach it", () => {
    const answer = library(selected([own]));
    expect(slashRows(null, null, answer, true)).toEqual([tide, moon]);
    // Without operator.write the task's own skills alone, as before.
    expect(slashRows(null, null, answer, false)).toEqual([tide]);
    expect(slashRows(null, null, answer)).toEqual([tide]);
    // Only the person's own, switched on and still in the library, with an id and a revision to
    // attach: another's skill, or one the gateway's answer can't pin, is not offered.
    const offered = (attachable: unknown[], profileId: unknown = "gateway-owner") =>
      slashRows(null, null, library({ ...selected([]), attachable }, profileId), true);
    expect(offered([team])).toEqual([]);
    expect(offered([saved], null)).toEqual([]);
    expect(offered([entry({ enabled: false })])).toEqual([]);
    expect(offered([entry({ enabled: undefined })])).toEqual([]);
    expect(offered([entry({ removed: true })])).toEqual([]);
    expect(offered([entry({ skillId: undefined })])).toEqual([]);
    expect(offered([entry({ revision: 7 })])).toEqual([]);
    expect(offered([entry({ name: "two words" })])).toEqual([]);
    for (const attachable of ["x", null, [null, "x"]])
      expect(slashRows(null, null, library({ ...selected([]), attachable }), true)).toEqual([]);
  });

  it("F-071: an attach is established only by the task's selections holding that skill at that revision, a detach only by their leaving it out", () => {
    const pin = { skillId: saved.skillId, revision: saved.revision, name: saved.name };
    const answer = (selections: unknown) => ({
      sessionKey: "agent:otto:tides",
      selections,
      sessionActivation: "next-turn",
    });
    expect(attachedCommand(answer([pin]), saved.skillId, saved.revision)).toBe(saved.name);
    expect(attachedCommand(answer([]), saved.skillId, saved.revision)).toBeNull();
    expect(
      attachedCommand(
        answer([{ ...pin, revision: "f".repeat(64) }]),
        saved.skillId,
        saved.revision,
      ),
    ).toBeNull();
    expect(
      attachedCommand(answer([{ ...pin, name: "two words" }]), saved.skillId, saved.revision),
    ).toBeNull();
    expect(attachedCommand(null, saved.skillId, saved.revision)).toBeNull();
    expect(detached(answer([]), saved.skillId)).toBe(true);
    expect(detached(answer([pin]), saved.skillId)).toBe(false);
    expect(detached(answer(undefined), saved.skillId)).toBe(false);
  });

  it("F-070: @ lists the bots, then the routines the gateway keeps, never its own heartbeat", () => {
    const cron = {
      jobs: [
        { displayName: "Heartbeat (main)", payload: { kind: "heartbeat" }, enabled: true },
        { displayName: "Morning disk check", payload: { kind: "agentTurn" }, enabled: false },
      ],
    };
    expect(mentionRows([{ id: "otto", name: "Otto" }], cron)).toEqual([
      { kind: "bot", name: "Otto", description: null, insert: "@Otto" },
      {
        kind: "routine",
        name: "Morning disk check",
        description: "Paused",
        insert: "@Morning disk check",
      },
    ]);
  });

  it("F-071: / filters before cutting to MAX_MENU_ROWS, so an exact query finds a skill beyond the first 200 while broad queries stay bounded", () => {
    const manySkills = {
      skills: [
        ...Array.from({ length: 130 }, (_, n) => ({
          name: `alpha-skill-${String(n).padStart(3, "0")}`,
          description: "x".repeat(200),
          userInvocable: true,
          eligible: true,
        })),
        {
          name: "zebra-deploy",
          description: "Deploy the release.",
          userInvocable: true,
          eligible: true,
        },
      ],
    };
    const manyCommands = {
      commands: Array.from({ length: 119 }, (_, n) => ({
        name: `cmd_${n}`,
        textAliases: [`/alpha-cmd-${String(n).padStart(3, "0")}`],
        description: "y".repeat(200),
      })),
    };
    // 130 skills + 1 target skill + 119 commands = 250 combined entries; push zebra-deploy past 200.
    const lateSkills = {
      skills: [
        ...Array.from({ length: 249 }, (_, n) => ({
          name: `alpha-skill-${String(n).padStart(3, "0")}`,
          description: "x".repeat(200),
          userInvocable: true,
          eligible: true,
        })),
        {
          name: "zebra-deploy",
          description: "Deploy the release.",
          userInvocable: true,
          eligible: true,
        },
      ],
    };
    // With no query or a broad one, the answer stays within MAX_MENU_ROWS and one bridge frame.
    const unfiltered = slashRows(lateSkills, manyCommands);
    expect(unfiltered).toHaveLength(MAX_MENU_ROWS);
    expect(unfiltered.some((row) => row.name === "zebra-deploy")).toBe(false);
    expect(JSON.stringify(unfiltered).length).toBeLessThanOrEqual(262_144);
    const broad = slashRows(lateSkills, manyCommands, null, false, undefined, "alpha");
    expect(broad).toHaveLength(MAX_MENU_ROWS);
    expect(JSON.stringify(broad).length).toBeLessThanOrEqual(262_144);
    // An exact query finds the skill past the first 200, case-insensitively.
    expect(slashRows(lateSkills, manyCommands, null, false, undefined, "zebra-deploy")).toEqual([
      {
        kind: "skill",
        name: "zebra-deploy",
        description: "Deploy the release.",
        insert: "/skill zebra-deploy",
      },
    ]);
    expect(
      slashRows(lateSkills, manyCommands, null, false, undefined, "ZEBRA-DEPLOY"),
    ).toHaveLength(1);
    // A command past 200 combined entries is also found by an exact query.
    expect(slashRows(manySkills, manyCommands, null, false, undefined, "alpha-cmd-118")).toEqual([
      {
        kind: "command",
        name: "alpha-cmd-118",
        description: `${"y".repeat(159)}…`,
        insert: "/alpha-cmd-118",
      },
    ]);
  });

  it("F-070: @ filters before cutting to MAX_MENU_ROWS, so a routine past the first 200 is found", () => {
    const cron = {
      jobs: [
        ...Array.from({ length: 249 }, (_, n) => ({
          displayName: `Routine ${String(n).padStart(3, "0")}`,
          payload: { kind: "agentTurn" },
          enabled: true,
        })),
        { displayName: "Zebra audit", payload: { kind: "agentTurn" }, enabled: true },
      ],
    };
    expect(mentionRows([{ id: "otto", name: "Otto" }], cron)).toHaveLength(MAX_MENU_ROWS);
    expect(mentionRows([{ id: "otto", name: "Otto" }], cron, undefined, "zebra audit")).toEqual([
      { kind: "routine", name: "Zebra audit", description: null, insert: "@Zebra audit" },
    ]);
  });
});

describe('the "@" menu with tasks', () => {
  const GW = "a".repeat(64);
  const bots = (count: number) => [
    { id: "ada", name: "Ada" },
    ...Array.from({ length: count - 1 }, (_, n) => ({ id: `bot-${n}`, name: `Bot ${n}` })),
  ];
  const tasksOf = (botId: string, count: number, from = 0) =>
    Array.from({ length: count }, (_, n) => ({
      key: `agent:${botId}:${n}`,
      botId,
      title: `${botId} task ${n}`,
      updatedAt: from + n,
    }));
  const menu = (botCount: number, tasks: ReturnType<typeof tasksOf>) =>
    atMenuRows(mentionRows(bots(botCount), null), "ada", tasks, GW, "agent:ada:main", () => null);
  const names = (rows: { name: string }[]) => rows.map((row) => row.name);
  const allBots = (rows: { kind: string }[]) => rows.every((row) => row.kind === "bot");

  it("F-070: a bare @ that fits in the rows shown lists the bots, then every task newest first", () => {
    const tasks = [...tasksOf("ada", 13), ...tasksOf("bot-0", 1, 6.5)];
    expect(menu(5, tasks)).toEqual([
      ...mentionRows(bots(5), null),
      ...threadMentionRows(tasks, GW, "agent:ada:main", () => null),
    ]);
  });

  it("F-070: a bare @ with 60 bots shows the bot's 3 tasks at rows 48 to 50, the other bots' tasks last", () => {
    const rows = menu(60, [...tasksOf("ada", 3), ...tasksOf("bot-0", 2, 10)]);
    expect(allBots(rows.slice(0, 47))).toBe(true);
    expect(names(rows.slice(47, MAX_SHOWN))).toEqual(["ada task 2", "ada task 1", "ada task 0"]);
    expect(allBots(rows.slice(MAX_SHOWN, 63))).toBe(true);
    expect(names(rows.slice(63))).toEqual(["bot-0 task 1", "bot-0 task 0"]);
  });

  it("F-070: a bare @ with 60 bots and 25 of the bot's tasks shows 40 bots, then its 10 newest", () => {
    const rows = menu(60, tasksOf("ada", 25)).slice(0, MAX_SHOWN);
    expect(allBots(rows.slice(0, 40))).toBe(true);
    expect(names(rows.slice(40))).toEqual(
      Array.from({ length: 10 }, (_, n) => `ada task ${24 - n}`),
    );
  });
});
