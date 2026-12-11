// The Simulator checks each of CI's iOS jobs runs (#415): the checks its list below names, and
// for the last job also every check no list names, so a new check runs before anyone places it.
// The engine's checks have jobs of their own (ENGINE_JOBS), whose last job takes the engine checks
// no list names in the same way.
// An entry is the start of a check's title, its parity ids where it has them. Each job builds,
// boots and seeds on its own, then runs its checks in the file's order. The lists balance the
// checks by how long each took on GitHub's runner. Checks registered only on one device form
// stay out of those lists. The Duo job selects its own checks.
// VERSION_SENSITIVE marks the checks whose behaviour depends on the OpenClaw version. PR_CHECKS
// is the short set a pull request runs in one job instead.
//
//   node apps/mobile/simulator/jobs.ts <job>            prints that job's Vitest --testNamePattern
//   node apps/mobile/simulator/jobs.ts engine-<job>     prints that engine job's pattern
//   node apps/mobile/simulator/jobs.ts pr               prints the pull-request set's pattern
//   node apps/mobile/simulator/jobs.ts check <start>    prints the pattern for the one check whose
//                                                       title starts with <start>, or fails

import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** The describe block the checks are in: Vitest matches a pattern against "<block> > <title>". */
export const SUITE = "the iOS app";

/**
 * Each job's checks, in job order. Minutes are each check's median, then its fastest and slowest,
 * over eleven passing runs on GitHub's runner in November 2026. A runner's pace moves all of a
 * job's checks together, from about a third faster to half again as slow, and any job can get a
 * slow one, so the lists even out the medians rather than one run's times.
 */
export const JOBS: readonly (readonly string[])[] = [
  [
    "F-001 F-009 F-263:", // 18 (10 to 23)
    "F-002 F-003 F-009:", // 17 (12 to 22), waits for a pairing request to expire
    "on iPhone, a dropped connection", // 6 (3 to 14)
    "F-068 F-073 F-097 F-106:", // 16, on one run
    "F-647:", // pairs with write and resends after a pre-run failure
    "F-675:", // launches fresh and stays offline
  ],
  [
    "F-562:", // 2, on one run
    "on iPhone, Search opens", // new, not timed yet, in the job's pairing after F-562
    "F-243:", // the long-message case split from F-063 F-065
    "F-020 F-323:", // 16 (9 to 20)
    "F-002:", // new, not timed yet
    "F-044 F-045:", // pairs with write and runs one turn
    "F-045:", // pairs with write to change a task's fast mode
    "F-058:", // two tasks running on one bot
    "F-059:", // reads the task back after two turns
  ],
  [
    "F-507: on iPhone, a device without a camera", // no-camera and paste field
    "F-507: setup sends no credential", // exercises the Simulator TLS and redirect policy
    "F-507 F-509:", // pastes a code and waits for approval
    "F-519:", // 13 (8 to 21)
    "F-014 F-027 F-244 F-399:", // new, not timed yet
    "F-230 F-507:",
    "F-230 F-389 F-390:",
    "F-526:",
    "on iPhone, Use another gateway lets go", // new, not timed yet, before Settings forgets it
    "F-131 F-232 F-233 F-235 F-237:", // new, with the job's read-only pairing
    "F-664:",
    "on iPhone, Settings shows", // 17 (9 to 25)
    "on iPhone, a bot whose tasks the gateway failed", // 6 (5 to 10)
  ],
  [
    "on iPhone, a paired gateway that repeats", // 12 (8 to 16)
    "on iPhone, long names:", // 16 (11 to 24)
    "F-535:",
    "F-043: on iPhone, only an admin changes a bot's effort",
    "F-043: on iPhone, a bot's fast mode",
    "F-040 F-042 F-242:", // with the job's read pairing
    "F-252: on iPhone, a bot's routines", // with the job's read pairing
    "F-252: on iPhone, Next run",
    "F-034 F-035 F-472 F-520 F-627:",
    "F-660 F-661:",
  ],
  [
    "F-520:", // pairs with write and checks both first runs
    "F-035:", // pairs with write to open New bot
    "F-022 F-056 F-277 F-278:", // new, not timed yet
    "F-648:",
    "F-067 F-243 F-260 F-283:", // 25, on one slow run
    "F-119 F-121 F-122 F-123 F-124 F-125 F-440:", // new, not timed yet, pairs read-only first, after Pip's and Marlow's first runs
  ],
  [
    "F-423 F-090 F-429:",
    "F-070 F-071:", // new, not timed yet
    "F-071:",
    "F-061 F-096 F-281 F-282:", // new, not timed yet
    "F-081 F-084 F-089:", // new, not timed yet
    "F-674:",
    "F-235:", // new, not timed yet, pairs through a relay that answers usage.status
  ],
];

/**
 * The engine checks' jobs, apart from the gateway's: they start no development gateway, and a
 * gateway check's failure, which ends its job (--bail=1), can't keep them from running. Minutes
 * are each check's median over its runs on GitHub's runner, December 8 to 11, 2026, most of them
 * started by hand for that check alone. A job holds about 95, which leaves the set-up and a slow
 * runner inside 180 minutes; the last holds less, as it also runs every engine check no list names.
 */
export const ENGINE_JOBS: readonly (readonly string[])[] = [
  [
    "on the engine: joins by a setup code:", // 38
    "on the engine: skill lines and marks:", // 17
    "on the engine: F-091 F-093 F-293 F-429 F-430 F-431:", // 15
    "on the engine: F-668:", // 13
    "on the engine: F-015 F-017 F-019:", // 5
    "on the engine: F-663:", // 5
  ],
  [
    "on the engine: the bot profile:", // 36
    "on the engine: F-646 MENU:", // 18
    "on the engine: F-115: on iPhone, a file a bot attaches", // 15
    "on the engine: a bot's file and picture:", // 13
    "on the engine: hidden controls:", // 11
  ],
  [
    "on the engine: F-063 F-065:", // 27
    "on the engine: F-112 F-113 F-292 F-302 F-303:", // 19
    "on the engine: F-662:", // 17
    "on the engine: F-115: on iPhone, tapping a PDF", // 14
    "on the engine: made and rename lines:", // 11
    "on the engine: F-322 F-450:", // 3
  ],
  [
    "on the engine: not available yet:", // 26
    "on the engine: a bot's picture:", // 21
    "on the engine: F-017:", // 16
    "on the engine: F-665:", // 13
    "on the engine: F-557:", // 12
    "on the engine: F-618:", // 3
  ],
  [
    "on the engine: connecting, can't reach and Machines:", // 24
    "on the engine: on iPhone, long names:", // 23
    "on the engine: F-043:", // 15
    "on the engine: sends a file:", // 14
    "on the engine: F-064:", // 12
    "on the engine: F-427:", // 3
  ],
  [
    "on the engine: F-673:", // 10
    "on the engine: on iPhone at the largest text size", // 9
    "on the engine: New bot's set-up ask:", // 8
    "on the engine: on iPhone, a bot's Tasks list", // 7
    "on the engine: on iPhone, Home lists", // 7
    "on the engine: F-646:", // 6
    "on the engine: on iPhone, the app switcher shows Home", // 6
    "on the engine: F-090 F-102:", // 6
    "on the engine: F-687:", // not timed on iPhone
    "on the engine: F-666:", // open on iPhone: not timed
    "on the engine: F-667:", // open on iPhone: not timed
  ],
];

export const DUO_CHECKS = [
  "on the engine: F-622:",
  "on the engine: F-622 F-665:",
  "on the engine: F-622 F-668:",
  "F-622 F-693:",
  "on the engine: F-666:",
  "on the engine: F-667:",
  "F-675:",
  "F-678:",
  "F-684:",
  "F-685:",
  "F-686:",
  "on the engine: F-687:",
] as const;

export function duoPattern(): string {
  return `^${escape(SUITE)} > (?:${DUO_CHECKS.map(escape).join("|")})`;
}

/**
 * The checks a pull request's run has, in one Simulator job: engine checks alone, so the job
 * starts no development gateway. Together they join by a setup code, hide the controls the engine
 * lacks, and send a chat message that gets its reply. Build and checks must stay under the job's
 * 120 minutes on GitHub's runner, so a check is swapped in for another, never added on. Every check
 * runs nightly in the numbered jobs.
 */
export const PR_CHECKS: readonly string[] = [
  "on the engine: joins by a setup code:",
  "on the engine: hidden controls:",
  "on the engine: on iPhone, Home lists", // the engine's bots, a chat's reply, and Stop
];

/** The title every check on the engine starts with. */
const ON_THE_ENGINE = "on the engine:";

/** Vitest's --testNamePattern for the pull-request set. */
export function prPattern(pr = PR_CHECKS): string {
  if (pr.length === 0) throw new Error("PR_CHECKS names no checks");
  return `^${escape(SUITE)} > (?:${pr.map(escape).join("|")})`;
}

/** The pairing check: it sets the app up itself and ends in the paired session. */
export const PAIRING = "F-002 F-003 F-009:";

/**
 * The checks that set the app up themselves. Every other check starts where the pairing check
 * leaves the app: paired read-only through the check's proxy, on Home. A job without the
 * pairing check pairs that way first (ios.test.ts).
 */
export const OWN_START: readonly string[] = [
  "F-685:", // pairs with write for New bot and a waiting task
  "F-686:", // pairs with write to show both bot actions
  "F-235:", // pairs read-only through a relay that answers usage.status
  "F-678:", // opens setup before pairing with its own gateway
  "F-684:", // visits sample bots before pairing with its own gateway
  "F-675:", // launches fresh and stays offline
  "F-001 F-009 F-263:", // launches the app fresh
  "F-423 F-090 F-429:", // pairs with write to send the scripted turn
  "F-674:", // pairs with write to send a late answer
  PAIRING, // starts on the address screen the welcome check leaves
  "on iPhone, a paired gateway that repeats",
  "on iPhone, a bot whose tasks the gateway failed",
  "on iPhone, long names:",
  "F-507: on iPhone, a device without a camera", // launches fresh to check camera fallback
  "F-507: setup sends no credential", // launches fresh to check TLS and redirects
  "F-507 F-509:", // pairs from a code at a protected address
  "F-535:", // pairs at a protected address of its own
  "F-683:", // pairs at a protected address of its own
  "F-002:", // pairs with write at a protected address of its own
  "F-027:", // pairs with write to hide and restore bots
  "F-014:", // pairs with write to pin and unpin
  "F-016:", // pairs with write to change sections
  "F-417:", // pairs with write to drag a bot by its handle
  "F-266 F-624:", // pairs with write and checks the shared and device-only arrangements
  "F-044 F-045:", // pairs with write at a protected address of its own
  "F-045:", // pairs with write to change a task's fast mode
  "F-043: on iPhone, only an admin changes a bot's effort",
  "F-043: on iPhone, a bot's fast mode",
  "F-660 F-661:", // pairs, requests admin and changes the scripted computer's sign-in
  "F-037 F-038:", // pairs and requests admin from the profile
  "F-095 F-433:", // pairs read-only through a relay that holds the first reply in place
  "F-351:", // pairs and requests admin before running a routine
  "F-035:", // pairs with write to open New bot
  "F-520:", // pairs with write and requests admin
  "F-058:", // pairs with write to send in both tasks
  "F-059:", // pairs with write at a protected address of its own
  "F-034 F-035 F-472 F-520 F-627:", // pairs with write and requests admin
  "F-068 F-073 F-097 F-106:", // pairs with write at a protected address of its own
  "F-647:", // pairs with write at a protected address of its own
  "F-670 F-671:", // pairs with write to paste and send a task's link
  "F-649: task picker:", // pairs with write to choose and send a task
  "F-022 F-056 F-277 F-278:", // pairs with write at a protected address of its own
  "F-648:", // pairs with write at a protected address of its own
  "F-067 F-243 F-260 F-283:", // pairs with write at a protected address of its own
  "F-070 F-071:", // pairs with write at a protected address of its own
  "F-071:", // pairs with write to attach a library skill
  "F-061 F-096 F-281 F-282:", // pairs with write at a protected address of its own
  "on the engine: on iPhone, Home lists", // runs on an engine, with no gateway
  "on the engine: hidden controls:", // runs on an engine, with no gateway
  "on the engine: joins by a setup code:", // runs on an engine, with no gateway
  "on the engine: connecting, can't reach and Machines:", // runs on an engine, with no gateway
  "on the engine: not available yet:", // runs on an engine, with no gateway
  "on the engine: sends a file:", // runs on an engine, with no gateway
  "on the engine: a bot's file and picture:", // runs on an engine, with no gateway
  "on the engine: a bot's picture:", // runs on an engine, with no gateway
  "on the engine: New bot's set-up ask:", // runs on an engine, with no gateway
  "on the engine: the bot profile:", // runs on an engine, with no gateway
  "on the engine: skill lines and marks:", // runs on an engine, with no gateway
  "on the engine: made and rename lines:", // runs on an engine, with no gateway
  "on the engine: F-666:", // runs on an engine, with no gateway
  "on the engine: F-667:", // runs on an engine, with no gateway
  "on the engine: F-064:", // runs on an engine, with no gateway
  "on the engine: F-017:", // runs on an engine, with no gateway
  "on the engine: on iPhone, the app switcher shows Home", // runs on an engine, with no gateway
  "on the engine: F-427:", // runs on an engine, with no gateway
  "on the engine: on iPhone, a bot's Tasks list", // runs on an engine, with no gateway
  "on the engine: F-618:", // runs on an engine, with no gateway
  "on the engine: F-646:", // runs on an engine, with no gateway
  "on the engine: F-646 MENU:", // runs on an engine, with no gateway
  "on the engine: on iPhone at the largest text size", // runs on an engine, with no gateway
  "on the engine: F-665:", // runs on an engine, with no gateway
  "on the engine: F-015 F-017 F-019:", // runs on an engine, with no gateway
  "on the engine: F-673:", // runs on an engine, with no gateway
  "on the engine: F-063 F-065:", // runs on an engine, with no gateway
  "on the engine: on iPhone, long names:", // runs on an engine, with no gateway
  "on the engine: F-557:", // runs on an engine, with no gateway
  "on the engine: F-687:", // runs on an engine, with no gateway
  "on the engine: F-322 F-450:", // runs on an engine, with no gateway
  "on the engine: F-090 F-102:", // runs on an engine, with no gateway
  "on the engine: F-115: on iPhone, a file a bot attaches", // runs on an engine, with no gateway
  "on the engine: F-115: on iPhone, tapping a PDF", // runs on an engine, with no gateway
  "on the engine: F-112 F-113 F-292 F-302 F-303:", // runs on an engine, with no gateway
  "on the engine: F-668:", // runs on an engine, with no gateway
  "on the engine: F-662:", // runs on an engine, with no gateway
  "on the engine: F-663:", // runs on an engine, with no gateway
  "on the engine: F-091 F-093 F-293 F-429 F-430 F-431:", // runs on an engine, with no gateway
];

/** A check that starts where another leaves the app, so both run in one job, in this order. */
export const FOLLOWS: Readonly<Record<string, string>> = {
  [PAIRING]: "F-001 F-009 F-263:",
};

/**
 * A check whose behaviour depends on the OpenClaw version it runs on: its title's start as JOBS
 * names it, or, for a parity row with no Simulator check yet, `check: null` and the row.
 */
export type VersionSensitive = {
  /** The versions it behaves differently on, from the pinned 2026.10.6. */
  versions: string;
  /** Why, from the code or the docs it names. */
  why: string;
} & ({ check: string } | { check: null; row: string });

/**
 * The checks whose behaviour depends on the OpenClaw version (#1115), so a run on another version
 * (docs/development/ios.md) is read by what each should have done there. A check not listed
 * should do the same on every version the development gateway runs.
 */
export const VERSION_SENSITIVE: readonly VersionSensitive[] = [
  {
    check: "F-535:",
    versions: "2026.11.10 and later",
    why: "the gateway delivers a generated picture without a caption and the message tool can end its own turn",
  },
  {
    check: null,
    row: "F-568",
    versions: "2026.11.10 and later",
    why: "no Simulator check yet: only a gateway that reports 2026.11.10 or later sends an event's text (writesEvents in packages/core/src/client.ts), so on 2026.10.6 Chat shows the system line alone; apps/mobile/test/gateway-event.test.ts covers it",
  },
];

const names = (entry: string, title: string) => title.startsWith(entry);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a check sets the app up itself, rather than starting from a paired session. */
export function startsOnItsOwn(title: string, ownStart = OWN_START): boolean {
  return ownStart.some((entry) => names(entry, title));
}

/** What is wrong with the lists, given the titles of the checks: an empty list, an entry that
 * names no check, or more than one, a check in two lists, or a pair FOLLOWS keeps together that is
 * apart. */
export function jobProblems(
  titles: readonly string[],
  jobs = JOBS,
  ownStart = OWN_START,
  follows = FOLLOWS,
): string[] {
  const problems: string[] = [];
  const named = (entry: string, where: string) => {
    const found = titles.filter((title) => names(entry, title));
    if (found.length === 0) problems.push(`${where} names "${entry}", which starts no check`);
    if (found.length > 1)
      problems.push(`${where} names "${entry}", which starts ${found.length} checks`);
    return found;
  };
  const jobOf = new Map<string, number>();
  jobs.forEach((entries, i) => {
    if (entries.length === 0) problems.push(`job ${i + 1} names no checks`);
    for (const entry of entries)
      for (const title of named(entry, `job ${i + 1}`)) {
        const first = jobOf.get(title);
        if (first !== undefined)
          problems.push(`"${title.slice(0, 60)}…" is in both job ${first} and job ${i + 1}`);
        else jobOf.set(title, i + 1);
      }
  });
  for (const entry of ownStart) named(entry, "OWN_START");
  for (const [later, earlier] of Object.entries(follows)) {
    const [a] = named(earlier, "FOLLOWS");
    const [b] = named(later, "FOLLOWS");
    if (!a || !b) continue;
    const job = (title: string) => jobOf.get(title) ?? jobs.length;
    if (job(a) !== job(b) || titles.indexOf(a) > titles.indexOf(b))
      problems.push(`"${later}" starts where "${earlier}" leaves the app: keep them in one job`);
  }
  return problems;
}

/**
 * What is wrong with PR_CHECKS, given the titles of the checks on an iPhone: an entry that starts
 * no check or several, one that isn't an engine check (an "on the engine:" title that sets the
 * app up itself), or one for the Duo alone.
 */
export function prProblems(
  titles: readonly string[],
  pr = PR_CHECKS,
  ownStart = OWN_START,
  duo: readonly string[] = DUO_CHECKS,
): string[] {
  const problems: string[] = [];
  if (pr.length === 0) problems.push("PR_CHECKS names no checks");
  for (const entry of pr) {
    if (duo.some((check) => entry.startsWith(check) || check.startsWith(entry)))
      problems.push(`PR_CHECKS names "${entry}", which runs on the Duo alone`);
    const found = titles.filter((title) => names(entry, title));
    if (found.length === 0) problems.push(`PR_CHECKS names "${entry}", which starts no check`);
    if (found.length > 1)
      problems.push(`PR_CHECKS names "${entry}", which starts ${found.length} checks`);
    const [title] = found;
    if (found.length !== 1 || !title) continue;
    if (!title.startsWith(ON_THE_ENGINE) || !startsOnItsOwn(title, ownStart))
      problems.push(`PR_CHECKS names "${entry}", which is not a check on the engine`);
  }
  return problems;
}

/**
 * What is wrong with ENGINE_JOBS, given the titles of the checks: an empty list, an entry that
 * starts no check or several, or one that isn't on the engine, a check in two engine jobs, or a
 * gateway job's entry that names a check on the engine, which would then run twice.
 */
export function engineProblems(
  titles: readonly string[],
  engineJobs = ENGINE_JOBS,
  jobs = JOBS,
): string[] {
  const problems: string[] = [];
  const jobOf = new Map<string, number>();
  engineJobs.forEach((entries, i) => {
    const where = `engine job ${i + 1}`;
    if (entries.length === 0) problems.push(`${where} names no checks`);
    for (const entry of entries) {
      const found = titles.filter((title) => names(entry, title));
      if (found.length === 0) problems.push(`${where} names "${entry}", which starts no check`);
      if (found.length > 1)
        problems.push(`${where} names "${entry}", which starts ${found.length} checks`);
      for (const title of found) {
        if (!title.startsWith(ON_THE_ENGINE))
          problems.push(`${where} names "${entry}", which is not a check on the engine`);
        const first = jobOf.get(title);
        if (first !== undefined)
          problems.push(`"${title.slice(0, 60)}…" is in both engine job ${first} and ${where}`);
        else jobOf.set(title, i + 1);
      }
    }
  });
  jobs.forEach((entries, i) => {
    for (const entry of entries)
      if (titles.some((title) => names(entry, title) && title.startsWith(ON_THE_ENGINE)))
        problems.push(
          `job ${i + 1} names "${entry}", a check on the engine: list it in ENGINE_JOBS`,
        );
  });
  return problems;
}

/** The checks no list names: each runs with the last job of its kind, the gateway's or the engine's. */
export function unlisted(
  titles: readonly string[],
  jobs = JOBS,
  engineJobs = ENGINE_JOBS,
): string[] {
  const entries = [...jobs.flat(), ...engineJobs.flat()];
  return titles.filter((title) => !entries.some((entry) => names(entry, title)));
}

/** The parity ids a check's title starts with: `F-015 F-017:` gives F-015 and F-017. */
const rowsOf = (title: string) => /^((?:F-\d+ )*F-\d+):/.exec(title)?.[1]?.split(" ") ?? [];

/**
 * What is wrong with VERSION_SENSITIVE, given the titles of the checks: an entry that names no
 * check, or more than one, or a check no job's list names, a check or a row named twice, or a row
 * said to have no check that has one.
 */
export function versionProblems(
  titles: readonly string[],
  list = VERSION_SENSITIVE,
  jobs = JOBS,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (entry.check === null) {
      const found = titles.find((title) => rowsOf(title).includes(entry.row));
      if (found)
        problems.push(
          `VERSION_SENSITIVE says ${entry.row} has no check, but "${found.slice(0, 60)}…" is one: name it`,
        );
      if (seen.has(entry.row)) problems.push(`VERSION_SENSITIVE names ${entry.row} twice`);
      seen.add(entry.row);
      continue;
    }
    const found = titles.filter((title) => names(entry.check, title));
    if (found.length === 0)
      problems.push(`VERSION_SENSITIVE names "${entry.check}", which starts no check`);
    if (found.length > 1)
      problems.push(
        `VERSION_SENSITIVE names "${entry.check}", which starts ${found.length} checks`,
      );
    const [title] = found;
    if (found.length !== 1 || !title) continue;
    if (seen.has(title)) problems.push(`VERSION_SENSITIVE names "${entry.check}" twice`);
    seen.add(title);
    if (!jobs.flat().some((job) => names(job, title)))
      problems.push(`VERSION_SENSITIVE names "${entry.check}", which no job's list names`);
  }
  return problems;
}

/** A pattern group for a list's entries. An empty list selects nothing: an empty group would
 * select every check. */
const any = (entries: readonly string[]) =>
  entries.length === 0 ? "(?!)" : `(?:${entries.map(escape).join("|")})`;

/** Vitest's --testNamePattern for job `job` (from 1): its own checks, or for the last job every
 * check no other job names and not on the engine, which takes in the checks no list names. */
export function jobPattern(job: number, jobs = JOBS): string {
  if (!Number.isInteger(job) || job < 1 || job > jobs.length)
    throw new Error(`there are ${jobs.length} iOS jobs; ${job} is not one of them`);
  const start = `^${escape(SUITE)} > `;
  if (job < jobs.length) return `${start}${any(jobs[job - 1]!)}`;
  return `${start}(?!${any([...jobs.slice(0, -1).flat(), ON_THE_ENGINE])})`;
}

/** Vitest's --testNamePattern for engine job `job` (from 1): its own checks, or for the last every
 * check on the engine no other engine job names. */
export function enginePattern(job: number, engineJobs = ENGINE_JOBS): string {
  if (!Number.isInteger(job) || job < 1 || job > engineJobs.length)
    throw new Error(`there are ${engineJobs.length} engine jobs; ${job} is not one of them`);
  const start = `^${escape(SUITE)} > `;
  if (job < engineJobs.length) return `${start}${any(engineJobs[job - 1]!)}`;
  const others = engineJobs.slice(0, -1).flat();
  return `${start}(?=${escape(ON_THE_ENGINE)})${others.length === 0 ? "" : `(?!${any(others)})`}`;
}

/**
 * Vitest's --testNamePattern for the one check whose title starts with `start`, for a run started
 * by hand (#1198). As in jobPattern, `start` matches only itself, right after the suite. A check
 * that starts where another leaves the app (FOLLOWS) runs after that one, as in its job. It throws
 * unless `start` starts exactly one of `titles`.
 */
export function checkPattern(start: string, titles: readonly string[], follows = FOLLOWS): string {
  const found = titles.filter((title) => names(start, title));
  if (found.length === 0) throw new Error(`"${start}" starts no iOS check's title`);
  if (found.length > 1)
    throw new Error(
      `"${start}" starts ${found.length} iOS checks' titles: ${found.map((title) => `"${title.slice(0, 60)}…"`).join(", ")}`,
    );
  const after = Object.entries(follows).find(([later]) => names(later, found[0]!))?.[1];
  const entries = after === undefined ? [start] : [after, start];
  return `^${escape(SUITE)} > (?:${entries.map(escape).join("|")})`;
}

/** The checks' titles as Vitest collects them here for this device form, running none of them. */
export function selectedTitles(args: readonly string[] = [], env = process.env): string[] {
  const listing = execFileSync(
    join(import.meta.dirname, "../../../node_modules/.bin/vitest"),
    ["list", "--root", import.meta.dirname, ...args, "--json", "--staticParse=false"],
    {
      cwd: join(import.meta.dirname, "../../.."),
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const block = `${SUITE} > `;
  return (JSON.parse(listing) as { name: string }[])
    .filter((test) => test.name.startsWith(block))
    .map((test) => test.name.slice(block.length));
}

if (import.meta.main) {
  const [first, start] = process.argv.slice(2);
  if (first === "duo") console.log(duoPattern());
  else if (first === "pr") console.log(prPattern());
  else if (first?.startsWith("engine-")) console.log(enginePattern(Number(first.slice(7))));
  else if (first !== "check") console.log(jobPattern(Number(first)));
  else
    try {
      console.log(checkPattern(start ?? "", selectedTitles()));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
}
