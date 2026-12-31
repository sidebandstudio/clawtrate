// Each entry is a title prefix. The last engine job takes every phone check
// that no earlier job names. The Duo and pull request jobs have explicit lists.
//
//   node apps/mobile/simulator/jobs.ts engine-<job>     one nightly job
//   node apps/mobile/simulator/jobs.ts duo-<job>        one job of the Duo checks
//   node apps/mobile/simulator/jobs.ts duo              all of them, for a run here
//   node apps/mobile/simulator/jobs.ts pr               the pull request checks
//   node apps/mobile/simulator/jobs.ts check <start>    one or more title prefixes joined with ' + '

import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** The describe block the checks are in: Vitest matches a pattern against "<block> > <title>". */
export const SUITE = "the iOS app";

// The numbers are approximate minutes on hosted runners. Allow for building
// the app, booting the device and a slower runner within the three-hour limit.
export const ENGINE_JOBS: readonly (readonly string[])[] = [
  [
    "on the engine: F-002:", // 38, joins by a setup code
    "on the engine: skill lines and marks:", // 17
    "on the engine: F-091 F-093 F-293 F-429 F-430 F-431:", // 15
    "on the engine: F-668:", // 13
    "on the engine: F-015 F-017 F-019:", // 5
    "on the engine: #3222:", // 32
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
    "on the engine: F-704 F-705 F-073 F-112 F-113 F-292 F-302 F-303 F-663:", // 24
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
    "#3824: on the engine:", // 34
    "#1755: on the engine:", // 13
    "on the engine: #5616:", // 4
  ],
  [
    "on the engine: F-003 F-009:", // 21, connecting, can't reach and Machines
    "on the engine: on iPhone, long names:", // 23
    "on the engine: F-043: on iPhone", // 15
    "on the engine: sends a file:", // 14
    "on the engine: F-064:", // 12
    "on the engine: F-427:", // 3
  ],
  [
    "on the engine: #4771:", // 29, F-003 F-009's check at the largest text size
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
    "on the engine: F-235:", // 4
  ],
  [
    "on the engine: F-732:", // 3
    "on the engine: F-119 F-121 F-122 F-124 F-440:", // 26
    "on the engine: F-017 jobs:", // not timed
    "on the engine: F-067:", // not timed
    "on the engine: F-022 F-056 F-277 F-278:", // not timed
    "on the engine: F-040 F-043 #2433:", // not timed
    "on the engine: F-020 F-323:", // not timed
    "on the engine: F-095 F-433:", // not timed
    "#5625: on the engine:", // 8
    "on the engine: #5845:", // 7
  ],
  [
    "on the engine: a routine's message:", // 9
    "on the engine: F-678:", // 21
    "on the engine: F-011:", // not timed
    "on the engine: F-717:", // not timed
    "on the engine: F-050 F-276 F-464:", // not timed
    "on the engine: F-045:", // not timed
    "on the engine: F-694: on iPhone", // not timed
    "on the engine: F-674:", // not timed
    "#1753: on the engine:", // 5
    "on the engine: #5848:", // 4
  ],
  [
    "on the engine: F-005 F-714:", // 9
    "on the engine: F-189 F-195 F-352:", // 19
    "on the engine: F-686:", // 3
    "on the engine: F-017 plain:", // not timed
    "on the engine: F-243 F-260 F-283:", // not timed
    "on the engine: F-648:", // not timed
    "on the engine: F-694: a task past its first page", // not timed
    "on the engine: F-081 F-084 F-089:", // not timed
    "on the engine: F-715:", // not timed
    "#1985: on the engine:", // 16
    "on the engine: #5615:", // 3
  ],
  [
    "on the engine: F-001 F-263:", // 14
    "on the engine: on iPhone, Search opens", // 7
    "on the engine: F-351:", // 9
    "on the engine: F-206:", // not timed
    "on the engine: F-696:", // not timed
    "on the engine: F-035:", // not timed
    "on the engine: F-070 F-071:", // not timed
    "on the engine: F-707 F-708 F-706 F-238 F-622 F-721:", // not timed
    "on the engine: #3783:", // not timed
    "on the engine: F-058:", // not timed
  ],
  [
    "on the engine: F-115: on iPhone, a reply's link", // 7
    "on the engine: F-125 F-440:", // 11
    "on the engine: F-675:", // 13
    "on the engine: F-789:", // not timed
    "on the engine: F-695 F-696:", // not timed
    "on the engine: F-476 F-477:", // not timed
    "on the engine: F-649:", // not timed
    "on the engine: F-720:", // not timed
    "on the engine: F-061 F-096 F-281 F-282:", // not timed
    "#5258 #5645: on the engine:", // 13
    "on the engine: #5572:", // 4
  ],
  [
    "on the engine: on iPhone, a dropped connection", // 6
    "on the engine: the live row with its turn:", // 11
    "on the engine: F-081:", // 13
    "on the engine: F-795:", // not timed
    "on the engine: F-016 F-027 F-266 F-417 F-624:", // not timed
    "on the engine: F-034 F-035 F-472 F-520 F-627:", // not timed
    "on the engine: F-038:", // not timed
    "on the engine: F-726:", // not timed
    "on the engine: F-647:", // not timed
    "on the engine: #5574:", // 6
    "#1680: on the engine:", // 5
    "on the engine: #5923:", // 4
  ],
  [
    "on the engine: F-252:", // 3
    "on the engine: F-684:", // 14
    "on the engine: F-685:", // 13
    "on the engine: F-791:", // 3
    "on the engine: F-048 F-049 F-265:", // 7
    "on the engine: F-043: fast mode", // 6
    "on the engine: F-423 F-090 F-429:", // 6
    "on the engine: F-068 F-073 F-097 F-106:", // 9
    "on the engine: #3736:", // 6
    "on the engine: #4531:", // not timed
    "on the engine: #4647:", // 7
    "#4280: on the engine:", // not timed
    "#6407: on the engine:", // not timed
    "on the engine: #5740:", // 7
    "#5516 #5645: on the engine:", // 6
  ],
  [
    "on the engine: memory on iPhone:", // 31
    "#3742: on the engine:", // 12
    "on the engine: F-670 F-671:", // 12
    "on the engine: #3599:", // 10
    "#1649: on the engine: on iPhone, a joined phone's", // 6
    "on the engine: #3563:", // 5
    "on the engine: #3705:", // 4
    "#1649: on the engine: on iPhone, a failed run's", // 3
    "#4632: on the engine:", // open on iPhone Duo: not timed
    "#5767: on the engine:", // open on iPhone Duo: not timed
    "#5813: on the engine:", // open on iPhone Duo: not timed
  ],
  [
    "#3369: on the engine: Home", // 11
    "#3369: on the engine: open Duo", // open on iPhone Duo: not timed
    "#6634:", // only unfolded
    "on the engine: F-046:", // 10
    "on the engine: issue 3216:", // 9
    "on the engine: #3602:", // 7
    "#3823: on the engine:", // 6
    "#3550: on the engine:", // 5
    "on the engine: #3227:", // 5
    "#3748: on the engine:", // 4
    "#3548: on the engine: a bot's rules:", // 4
    "on the engine: #3224:", // 4
    "on the engine: #4142:", // 4
    "on the engine: learned skill row:", // 3
    "on the engine: #4125:", // 3
    "on the engine: #4277:", // 3
    "#3548: on the engine: a blocked call:", // 3
    "on the engine: #1837:", // not timed
    "#5796: on the engine:", // not timed
  ],
];

// The Duo's checks by job. The numbers are the most minutes of three hosted runs. A check that only
// unfolds is skipped there, and takes no time.
export const DUO_JOBS: readonly (readonly string[])[] = [
  [
    "on the engine: F-678:", // 30
    "on the engine: F-675:", // 12
    "on the engine: F-622 F-665:", // 11
    "on the engine: F-685:", // 11
    "on the engine: F-684:", // 10
    "on the engine: F-622 F-693:", // 9
    "on the engine: F-622:", // 8
    "on the engine: #3602:", // 5
    "#3369: on the engine: open Duo", // only unfolded
    "#6634:", // only unfolded
    "on the engine: F-666:", // only unfolded
    "#3383:", // only unfolded
    "on the engine: F-667:", // only unfolded
    "on the engine: F-695 F-696:", // only unfolded
    "#4632:", // only unfolded
    "#5767:", // only unfolded
    "#5813:", // only unfolded
  ],
  [
    "#3824: on the engine:", // more than 71, its own limit is 90
    "#3823:", // 4
    "on the engine: F-686:", // 3
    "on the engine: F-622 F-668:", // 2
    "on the engine: F-687:", // 2
  ],
];

export const DUO_CHECKS: readonly string[] = DUO_JOBS.flat();

/** The checks of the Duo job `job`, or all the Duo's. */
export function duoPattern(job?: number, jobs = DUO_JOBS): string {
  if (job !== undefined && jobs[job - 1] === undefined)
    throw new Error("Invalid Duo job " + job + " of " + jobs.length);
  return `^${escape(SUITE)} > ${any(job === undefined ? jobs.flat() : jobs[job - 1]!)}`;
}

// Each pull request exercises setup, available controls, a reply and Stop.
export const PR_CHECKS: readonly string[] = [
  "on the engine: F-002:",
  "on the engine: hidden controls:",
  "on the engine: on iPhone, Home lists", // the engine's bots, a chat's reply, and Stop
];

/** Vitest's --testNamePattern for the pull-request set. */
export function prPattern(pr = PR_CHECKS): string {
  if (pr.length === 0) throw new Error("PR_CHECKS names no checks");
  return `^${escape(SUITE)} > (?:${pr.map(escape).join("|")})`;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern group for a list's entries. An empty list selects nothing: an empty group would
 * select every check. */
const any = (entries: readonly string[]) =>
  entries.length === 0 ? "(?!)" : `(?:${entries.map(escape).join("|")})`;

/** The last runner also covers checks added since the lists were balanced. */
export function enginePattern(job: number, jobs = ENGINE_JOBS): string {
  if (!Number.isInteger(job) || job < 1 || job > jobs.length)
    throw new Error("Invalid engine job " + job + " of " + jobs.length);
  const start = "^" + escape(SUITE) + " > ";
  if (job < jobs.length) return start + any(jobs[job - 1]!);
  return start + "(?!" + any(jobs.slice(0, -1).flat()) + ")";
}

/** Select distinct checks from the titles registered on this device. */
export function checkPattern(input: string, titles: readonly string[]): string {
  const starts = input.split(" + ");
  const chosen = new Set<string>();
  for (const start of starts) {
    const found = titles.filter((title) => title.startsWith(start));
    if (found.length === 0) throw new Error(`"${start}" starts no iOS check's title`);
    if (found.length > 1)
      throw new Error(
        `"${start}" starts ${found.length} iOS checks' titles: ${found.map((title) => `"${title.slice(0, 60)}…"`).join(", ")}`,
      );
    const title = found[0]!;
    if (chosen.has(title)) throw new Error(`"${start}" selects the same iOS check twice`);
    if (starts.length > 1 && title.includes("F-724"))
      throw new Error("Run F-724 alone. It needs the build with notification briefs.");
    chosen.add(title);
  }
  return "^" + escape(SUITE) + " > " + any(starts);
}

/** The checks' titles as Vitest collects them here for this device form, running none of them. */
function selectedTitles(): string[] {
  const listing = execFileSync(
    join(import.meta.dirname, "../../../node_modules/.bin/vitest"),
    ["list", "--root", import.meta.dirname, "--json", "--staticParse=false"],
    {
      cwd: join(import.meta.dirname, "../../.."),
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
  else if (first?.startsWith("duo-")) console.log(duoPattern(Number(first.slice(4))));
  else if (first === "pr") console.log(prPattern());
  else if (first?.startsWith("engine-")) console.log(enginePattern(Number(first.slice(7))));
  else if (first !== "check") throw new Error("Expected pr, duo, duo-<job>, check or engine-<job>");
  else
    try {
      console.log(checkPattern(start ?? "", selectedTitles()));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
}
