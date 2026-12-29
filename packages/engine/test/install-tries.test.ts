import { describe, expect, it } from "vitest";
import {
  FURTHER_TRIES,
  installTries,
  timeline,
  tryAgain,
  TRIES,
  type Asked,
  type Hop,
} from "../proofs/install-tries.ts";

// `clean-runner.ts` installs real programs and runs only on GitHub's own runner. These are made-up
// answers to the one question it asks elsewhere: whether an install is asked for again.

const redirect: Hop = { status: 301, says: "gh.io 301 → raw.githubusercontent.com" };
const site = (status: number): Hop => ({ status, says: `raw.githubusercontent.com ${status}` });
const failed = (...hops: Hop[]): Asked => ({ answer: "download-failed", hops });
const down = failed(redirect, site(503));
const installed: Asked = { answer: "installed", hops: [redirect, site(200)] };
const busy: Asked = { answer: "busy", hops: [] };

/** One install whose tries end as `tries`, in order: what came of it, what was said and waited. */
async function run(tries: readonly (readonly Asked[])[]) {
  const lines: string[] = [];
  const waits: number[] = [];
  const trying = installTries(
    (line) => lines.push(line),
    async (ms) => waits.push(ms),
  );
  const came = await trying("the install", async (attempt) => tries[attempt - 1]!);
  return { ...came, lines, waits };
}

describe("whether the install proof asks for an install again", () => {
  it.each([500, 502, 503, 504, 599, 429])(
    "#5769: a download the maker's site refused with %i is tried again",
    (status) => {
      expect(tryAgain([failed(redirect, site(status))])).toBe(true);
    },
  );

  it.each<[string, Asked]>([
    ["a 404", failed(redirect, site(404))],
    ["a 403", failed(site(403))],
    ["a status past the 5xx ones", failed(site(600))],
    ["a redirect to a wrong place", failed({ status: 302, says: "gh.io 302 → example.com" })],
    ["a file that is too large", failed(redirect, site(200))],
    ["a 503 before the answer the download ended on", failed(site(503), site(404))],
    ["a site that gave no answer", failed({ says: "gh.io ENOTFOUND" })],
    ["no fetch at all", failed()],
    ["an installer that failed", { answer: "installer-failed", hops: [site(200)] }],
    ["an installer that failed beside a 503", { answer: "installer-failed", hops: [site(503)] }],
    ["a program that isn't found", { answer: "still-not-found", hops: [site(503)] }],
    ["an install that can't start", { answer: "cannot-start", hops: [site(503)] }],
    ["an install that took too long", { answer: "timed-out", hops: [site(503)] }],
    ["a busy engine", { answer: "busy", hops: [site(503)] }],
    ["an install that worked", installed],
  ])("#5769: %s is not tried again", (_, asked) => {
    expect(tryAgain([asked])).toBe(false);
  });

  it("#5769: two engines are asked again only when the site explains every wrong answer", () => {
    expect(tryAgain([down, down])).toBe(true);
    expect(tryAgain([installed, down])).toBe(true);
    expect(tryAgain([down, busy])).toBe(true);

    expect(tryAgain([installed, busy])).toBe(false);
    expect(tryAgain([installed, installed])).toBe(false);
    expect(tryAgain([busy, busy])).toBe(false);
    expect(tryAgain([down, { answer: "installer-failed", hops: [site(200)] }])).toBe(false);
    expect(tryAgain([down, failed(site(404))])).toBe(false);
  });
});

describe("what the install proof says of an install that went wrong", () => {
  it("#5785: names each look and start with its times after the press, one begun before it too", () => {
    const steps = [
      { what: "a look at codex", began: 100, ended: 900, says: "found" },
      { what: "a look at opencode", began: 960, ended: 1_040, says: "not found" },
      { what: "a look at opencode", began: 1_500 },
      { what: "an installer or a sign-in", began: 1_010, ended: 1_490, says: "ended with 0" },
    ];
    expect(timeline(steps, 1_000)).toBe(
      "a look at opencode, from -40 ms to 40 ms: not found; " +
        "an installer or a sign-in, from 10 ms to 490 ms: ended with 0; " +
        "a look at opencode, from 500 ms: still runs",
    );
    expect(timeline(steps.slice(0, 1), 1_000)).toBe("nothing");
  });
});

describe("the tries of the install proof", () => {
  it("#5769: a site that comes back gives the last try's answers alone, each try said", async () => {
    const { asked, lines, waits } = await run([
      [installed, down],
      [busy, installed],
    ]);
    expect(asked).toEqual([busy, installed]);
    expect(waits).toHaveLength(1);
    expect(lines[0]).toBe(
      "the install, try 1: installed; its fetches got gh.io 301 → raw.githubusercontent.com, raw.githubusercontent.com 200 and download-failed; its fetches got gh.io 301 → raw.githubusercontent.com, raw.githubusercontent.com 503",
    );
    expect(lines.at(-1)).toContain("the install, try 2: busy; its fetches got no answer");
  });

  it("#5769: a site that stays down ends as not installed, and says so", async () => {
    const { asked, why, lines, waits } = await run(Array.from({ length: TRIES }, () => [down]));
    expect(asked).toEqual([down]);
    expect(why).toContain("raw.githubusercontent.com 503");
    expect(why).toContain(`the maker's site was down on every try (${TRIES})`);
    expect(waits).toHaveLength(TRIES - 1);
    expect(lines.filter((line) => line.includes(", try "))).toHaveLength(TRIES);
  });

  it("#5769: a broken install after a refused download ends the tries", async () => {
    const broken: Asked = { answer: "installer-failed", hops: [site(200)] };
    const { asked, why, waits } = await run([[down], [broken], [installed]]);
    expect(asked).toEqual([broken]);
    expect(why).toBe("installer-failed; its fetches got raw.githubusercontent.com 200");
    expect(waits).toHaveLength(1);
  });

  it("#5769: a whole run has only so many further tries", async () => {
    let waited = 0;
    const trying = installTries(
      () => {},
      async () => (waited += 1),
    );
    for (let install = 0; install < FURTHER_TRIES + 2; install += 1) {
      const { asked } = await trying("the install", async () => [down]);
      expect(asked).toEqual([down]);
    }
    expect(waited).toBe(FURTHER_TRIES);
  });
});
