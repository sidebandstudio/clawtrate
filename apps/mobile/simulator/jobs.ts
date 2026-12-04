// The Simulator checks each of CI's iOS jobs runs (#415): the checks its list below names, and
// for the last job also every check no list names, so a new check runs before anyone places it.
// An entry is the start of a check's title, its parity ids where it has them. Each job builds,
// boots and seeds on its own, then runs its checks in the file's order. The lists balance the
// checks by how long each took on GitHub's runner. Checks registered only on one device form
// stay out of those lists. The Duo job selects its own checks.
// VERSION_SENSITIVE marks the checks whose behaviour depends on the OpenClaw version.
//
//   node apps/mobile/simulator/jobs.ts <job>            prints that job's Vitest --testNamePattern
//   node apps/mobile/simulator/jobs.ts check <start>    prints the pattern for the one check whose
//                                                       title starts with <start>, or fails

import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** The describe block the checks are in: Vitest matches a pattern against "<block> > <title>". */
export const SUITE = "the iOS app";

/**
 * Checks in each job, in the order Vitest runs them. Minutes are medians of passing checks
 * on GitHub's xcode-27 runner on December 3 and 4, 2026. Checks without a passing time use
 * the median across measured checks. Build, Simulator boot and gateway setup are separate.
 */
export const JOBS: readonly (readonly string[])[] = [
  [
    // 101.4 minutes
    "F-001 F-009 F-263:", // 20.7
    "F-002 F-003 F-009:", // 20.6, starts on the address screen left by the welcome check
    "on iPhone, the app switcher shows the privacy cover", // 2.8
    "on iPhone, the app switcher covers Settings", // 6.8
    "F-427:", // 2.2
    "F-063 F-065:", // 32.4
    "F-020 F-323:", // 15.9
  ],
  [
    // 101.0 minutes
    "F-015 F-017 F-019 F-562:", // 8.3
    "F-562:", // 4.2
    "on iPhone, Search opens", // 5.0, uses the read-only pairing after F-562
    "F-002:", // 8.5
    "F-068 F-073 F-097 F-106:", // 16.5
    "F-067 F-243 F-260 F-283:", // 33.3
    "F-058:", // 12.6, suite median
    "F-091 F-093 F-293 F-429 F-430 F-431:", // 12.6, suite median
  ],
  [
    // 100.2 minutes
    "F-507: on iPhone, a device without a camera", // 1.7
    "F-507: setup sends no credential", // 3.4
    "F-507 F-509:", // 6.0
    "F-230 F-507:", // 2.0
    "F-230 F-389 F-390:", // 5.7
    "F-526:", // 12.7
    "on iPhone, Use another gateway lets go", // 5.3, before Settings forgets the gateway
    "F-131 F-232 F-233 F-235 F-237:", // 4.7
    "on iPhone, Settings shows", // 19.8
    // Starts with its own pairing after Settings forgets the gateway.
    "on iPhone, a bot whose tasks the gateway failed", // 32.9
    "F-040 F-042 F-242:", // 6.0
  ],
  [
    // 100.3 minutes
    "F-535:", // 12.6, suite median
    "F-557:", // 14.7
    "F-115: on iPhone, a file a bot attaches", // 17.6
    "F-115: on iPhone, tapping a PDF", // 11.9
    "F-071:", // 15.8
    "F-044 F-045:", // 12.6, suite median
    "F-662:", // 10.0
    "F-647:", // 5.1
  ],
  [
    // 100.3 minutes
    "F-064:", // 26.1
    "on iPhone, a dropped connection", // 7.4
    "on iPhone at the largest text size", // 8.2
    "F-519:", // 20.2
    "F-417:", // 16.1
    "on iPhone, a paired gateway that repeats", // 15.0
    "F-043:", // 7.4
  ],
  [
    // 101.0 minutes
    "on iPhone, a bot's Tasks list", // 4.9
    "F-017:", // 19.5
    "F-070 F-071:", // 11.8
    "F-660 F-661:", // 12.9
    "F-423 F-090 F-429:", // 26.6
    "F-081 F-084 F-089:", // 12.6, suite median
    "F-090 F-102:", // 12.6, suite median
  ],
  [
    // 100.3 minutes
    "F-014 F-027 F-244 F-399:", // 10.1
    "F-014:", // 12.5
    "on iPhone, long names:", // 19.9
    "F-252: on iPhone, a bot's routines", // 4.5
    "F-351:", // 15.3
    "F-252: on iPhone, Next run", // 3.0
    "F-112 F-113 F-114 F-292 F-302 F-303:", // 35.0
  ],
  [
    // 100.3 minutes
    "F-646:", // 4.1
    "F-027:", // 20.1
    "F-037 F-038:", // 13.8
    "F-035:", // 16.9
    "F-520:", // 20.2
    "F-059:", // 12.6, suite median
    "F-663:", // 12.6, suite median
  ],
  [
    // 100.2 minutes
    "F-618:", // 7.3
    "F-016:", // 19.1
    "F-266 F-624:", // 31.2
    "F-655 F-656 F-657 F-659:", // 12.6, suite median
    "F-658:", // 9.5
    "F-648:", // 13.2
    "F-322 F-450:", // 7.3
  ],
  [
    // 101.0 minutes
    "F-243:", // 4.3
    "F-034 F-035 F-472 F-520 F-627:", // 12.6, suite median
    "F-061 F-096 F-281 F-282:", // 14.9
    "F-022 F-056 F-277 F-278:", // 35.9
    "F-095 F-433:", // 12.6, suite median
    "F-119 F-121 F-122 F-123 F-124 F-125 F-440:", // 20.7
  ],
];

export const DUO_CHECKS = ["F-622:"] as const;

export function duoPattern(): string {
  return `^${escape(SUITE)} > (?:${DUO_CHECKS.map(escape).join("|")})`;
}

/** The pairing check: it sets the app up itself and ends in the paired session. */
export const PAIRING = "F-002 F-003 F-009:";

/**
 * The checks that set the app up themselves. Every other check starts where the pairing check
 * leaves the app: paired read-only through the check's proxy, on Home. A job without the
 * pairing check pairs that way first (ios.test.ts).
 */
export const OWN_START: readonly string[] = [
  "F-001 F-009 F-263:", // launches the app fresh
  "F-662:", // pairs with write to check activity and a pending question
  "F-663:", // pairs with write to start a run that waits for approval
  "F-423 F-090 F-429:", // pairs with write to send the scripted turn
  PAIRING, // starts on the address screen the welcome check leaves
  "on iPhone, a paired gateway that repeats",
  "on iPhone, a bot whose tasks the gateway failed",
  "on iPhone, long names:",
  "F-017:",
  "F-557:", // pairs at a loopback address and at a protected one of its own
  "F-507: on iPhone, a device without a camera", // launches fresh to check camera fallback
  "F-507: setup sends no credential", // launches fresh to check TLS and redirects
  "F-507 F-509:", // pairs from a code at a protected address
  "F-535:", // pairs at a protected address of its own
  "F-115: on iPhone, a file a bot attaches", // pairs at a protected address of its own
  "F-115: on iPhone, tapping a PDF", // pairs at a protected address of its own
  "F-002:", // pairs with write at a protected address of its own
  "F-027:", // pairs with write to hide and restore bots
  "F-014:", // pairs with write to pin and unpin
  "F-016:", // pairs with write to change sections
  "F-417:", // pairs with write to drag a bot by its handle
  "F-266 F-624:", // pairs with write and checks the shared and device-only arrangements
  "F-044 F-045:", // pairs with write at a protected address of its own
  "F-043:", // pairs and requests admin from the profile
  "F-660 F-661:", // pairs, requests admin and changes the scripted computer's sign-in
  "F-655 F-656 F-657 F-659:", // pairs with write at a protected address of its own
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
  "F-022 F-056 F-277 F-278:", // pairs with write at a protected address of its own
  "F-648:", // pairs with write at a protected address of its own
  "F-112 F-113 F-114 F-292 F-302 F-303:", // pairs with write at a protected address of its own
  "F-067 F-243 F-260 F-283:", // pairs with write at a protected address of its own
  "F-070 F-071:", // pairs with write at a protected address of its own
  "F-071:", // pairs with write to attach a library skill
  "F-061 F-096 F-281 F-282:", // pairs with write at a protected address of its own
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
    check: "F-655 F-656 F-657 F-659:",
    versions: "2026.12.1 and later",
    why: "mcp.authLogin starts and completes sign-in by link on these gateways",
  },
  {
    check: "F-658:",
    versions: "before 2026.12.1",
    why: "the gateway lacks mcp.authLogin by link, so Settings shows the update state",
  },
  {
    check: "F-015 F-017 F-019 F-562:",
    versions: "2026.11.10 and later",
    why: "Home leaves out agents.list's defaultId, which 2026.11.10 answers from other code (main-bot-onboarding.md §14); #960 asks for this check on each version",
  },
  {
    check: "F-017:",
    versions: "2026.11.10 and later",
    why: "its F-562 steps show agents.list's defaultId alone, then leave it out, as the check above does",
  },
  {
    check: "F-115: on iPhone, a file a bot attaches",
    versions: "2026.11.10 and later",
    why: "Save reads the file through artifacts.download, whose ticket is signed (v1.) on 2026.10.6 and a grant naming the connection on 2026.11.10 (packages/core/src/pictures.ts)",
  },
  {
    check: "F-115: on iPhone, tapping a PDF",
    versions: "2026.11.10 and later",
    why: "Preview reads through the same ticketed download as Save",
  },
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

/** The checks no list names: they run with the last job. */
export function unlisted(titles: readonly string[], jobs = JOBS): string[] {
  return titles.filter((title) => !jobs.flat().some((entry) => names(entry, title)));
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

/** Vitest's --testNamePattern for job `job` (from 1): its own checks, or for the last job every
 * check no other job names, which takes in the checks no list names. */
export function jobPattern(job: number, jobs = JOBS): string {
  if (!Number.isInteger(job) || job < 1 || job > jobs.length)
    throw new Error(`there are ${jobs.length} iOS jobs; ${job} is not one of them`);
  // An empty list selects nothing: an empty group would select every check.
  const any = (entries: readonly string[]) =>
    entries.length === 0 ? "(?!)" : `(?:${entries.map(escape).join("|")})`;
  const start = `^${escape(SUITE)} > `;
  if (job < jobs.length) return `${start}${any(jobs[job - 1]!)}`;
  const others = jobs.slice(0, -1).flat();
  return others.length === 0 ? start : `${start}(?!${any(others)})`;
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
  else if (first !== "check") console.log(jobPattern(Number(first)));
  else
    try {
      console.log(checkPattern(start ?? "", selectedTitles()));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
}
