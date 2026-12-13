// What F-063 does when Safari's GET for a tapped link doesn't come (#1195). On #1185's run the plain
// link's tap passed in Maestro, no GET came in 90 s, and nothing said whether the tap had opened
// anything. The Simulator meets this only by chance, so each case is proven here, with stand-ins
// for Maestro's tap, the listener, the device's reads and the clock.

import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LINK_BOUNDS,
  linkOnScreen,
  nextMove,
  openingLines,
  opensInSafari,
  type Front,
  type LinkDevice,
  type Read,
  type ReadLimit,
  type Seen,
} from "../simulator/link-tap.ts";

const REPO = join(import.meta.dirname, "../../..");
/** The failed iOS job's artifact keeps these (.github/workflows/ios.yml). */
const ARTIFACT = /^apps\/mobile\/build\/maestro\/(?:[^/]+\/)*screenshots\/[^/]+\.png$/;
/** The listener's address, built from its parts (test/addresses.test.ts). */
const LISTENER = `http://${[127, 0, 0, 1].join(".")}:52144`;
const TOKEN = "setup-token-4f1c";

/**
 * One answer of a stand-in read: a value; a throw; no answer until its signal is aborted, when it
 * fails as a killed read does, `STOPPING_MS` later (`hangs`); or, as a synchronous read stopped by
 * its own limit, a throw once its deadline has passed (`outlasts`).
 */
type Answer<T> = T | { throws: true } | { hangs: true } | { outlasts: true };

/** How long a read that hung takes to end once it is stopped: longer than its 20 ms bound. */
const STOPPING_MS = 60;

/** The app's log around a tap that opened Safari, in `log show --style compact`'s form. */
const OPENED_LOG = [
  `2026-11-28 10:15:02.101 Df Clawtrate[4242:9f1c] [com.apple.FrontBoard:Common] [FBSSystemService][0x5e4b] Sending request to open "com.apple.mobilesafari"`,
  `2026-11-28 10:15:02.180 Df Clawtrate[4242:9f1c] [com.apple.FrontBoard:Common] [FBSSystemService][0x5e4b] Request successful: <BSProcessHandle: 0x600002c0c000; mobilesafari:4250; valid: YES>`,
  `2026-11-28 10:15:02.230 Df Clawtrate[4242:9f1c] [com.apple.UIKit:Application] Deactivation reason added: 12; deactivation reasons: 0 -> 4096; animating application lifecycle event: 1`,
].join("\n");

/**
 * A stand-in for the device. The GET comes `get.after` ms after tap `get.tap` (never when that tap
 * isn't made), or, with `whileAsked`, during the first read of the log. Each read gives its answers
 * in turn, the last one again, and takes `readMs` of the clock. `calls` lists each tap and read in
 * order, with the bound it was given in whole seconds, and when a read that hung was stopped.
 */
function standIn({
  get,
  whileAsked = false,
  safari = [true],
  front = ["link"],
  log = [OPENED_LOG],
  shot = [null],
  tapFails = [],
  readMs = 1_000,
}: {
  get?: { tap: number; after: number };
  whileAsked?: boolean;
  safari?: Answer<boolean>[];
  front?: Answer<Front>[];
  log?: Answer<string>[];
  shot?: Answer<null>[];
  tapFails?: number[];
  readMs?: number;
} = {}) {
  let clock = 0;
  let gotAt = Infinity;
  const calls: string[] = [];
  const notices: string[] = [];
  const shots: string[] = [];
  const taps: number[] = [];
  const asked = { safari: 0, front: 0, log: 0, shot: 0 };
  const answer = async <T>(
    name: string,
    answers: Answer<T>[],
    at: number,
    { signal, deadline }: ReadLimit,
  ): Promise<T> => {
    const given = answers[Math.min(at, answers.length - 1)]!;
    const is = (kind: string) => given !== null && typeof given === "object" && kind in given;
    if (is("hangs"))
      return new Promise<T>((_resolve, reject) =>
        signal.addEventListener("abort", () =>
          setTimeout(() => {
            calls.push(`${name} stopped`);
            reject(new Error(`Command failed: maestro hierarchy at ${LISTENER}`));
          }, STOPPING_MS),
        ),
      );
    if (is("outlasts")) {
      while (performance.now() < deadline);
      throw new Error(`simctl: stopped after its limit at ${LISTENER}/notes`);
    }
    clock += readMs;
    if (is("throws")) throw new Error(`simctl spawn: read failed at ${LISTENER}/notes`);
    return given as T;
  };
  /** The bound a read was given, in whole seconds. */
  const bound = ({ deadline }: ReadLimit) => Math.round((deadline - performance.now()) / 1000);
  const device: LinkDevice = {
    tap: async (name) => {
      calls.push(`tap ${name}`);
      taps.push(clock);
      const fails = tapFails.includes(taps.length);
      if (!fails && get?.tap === taps.length) gotAt = clock + get.after;
      clock += 2_000;
      if (fails) throw new Error(`Steps "${name}" failed:\nTap on point... FAILED`);
    },
    got: () => clock >= gotAt,
    safari: (limit) => {
      calls.push(`safari ${bound(limit)} s`);
      return answer("safari", safari, asked.safari++, limit);
    },
    front: (limit) => {
      calls.push(`front ${bound(limit)} s`);
      return answer("front", front, asked.front++, limit);
    },
    log: (sinceSeconds, limit) => {
      calls.push(`log since ${sinceSeconds} s, ${bound(limit)} s`);
      if (whileAsked && asked.log === 0) gotAt = clock;
      return answer("log", log, asked.log++, limit);
    },
    screenshot: (file, limit) => {
      calls.push(`screenshot ${bound(limit)} s`);
      shots.push(file);
      return answer("screenshot", shot, asked.shot++, limit);
    },
    annotate: async (message, type) => {
      expect(type).toBe("notice");
      notices.push(message);
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return { device, calls, notices, shots, taps, now: () => clock };
}

const FAILED_AGAIN = `Steps "open-link-again" failed:\nTap on point... FAILED`;
const LINK = { steps: "open-link", what: "the link written as its address" };
const ok = <T>(value: T): Read<T> => ({ ok: true, value });
const unread: Read<never> = { ok: false, why: "threw" };
/** The reads after the first bound, in order. */
const ASKED = [
  "front 60 s",
  "safari 30 s",
  expect.stringMatching(/^log since \d+ s, 60 s$/),
  "screenshot 30 s",
];

describe("nextMove", () => {
  const notYet = (safari: Read<boolean>, front: Read<Front>): Seen => ({
    get: "not yet",
    safari,
    front,
  });

  it("needs nothing more for a GET in the first bound, or one that came while the device was asked", () => {
    expect(nextMove({ get: "in time" })).toBe("tapped once");
    for (const safari of [ok(true), ok(false), unread])
      for (const front of [ok<Front>("link"), ok<Front>("elsewhere"), unread])
        expect(nextMove({ get: "while asked", safari, front })).toBe("came late");
  });

  it("taps once more while the app shows the link, whatever Safari's state", () => {
    for (const safari of [ok(true), ok(false), unread])
      expect(nextMove(notYet(safari, ok("link")))).toBe("still in front");
  });

  it("waits with no tap when the chat isn't on screen and Safari runs, or its state is unknown", () => {
    expect(nextMove(notYet(ok(true), ok("elsewhere")))).toBe("Safari in front");
    expect(nextMove(notYet(unread, ok("elsewhere")))).toBe("Safari in front");
    expect(nextMove(notYet(ok(true), unread))).toBe("Safari in front");
  });

  it("stops when no GET is coming: the chat without the link, or no Safari and no link", () => {
    for (const safari of [ok(true), ok(false), unread])
      expect(nextMove(notYet(safari, ok("chat")))).toBe("nothing to wait for");
    expect(nextMove(notYet(ok(false), ok("elsewhere")))).toBe("nothing to wait for");
    expect(nextMove(notYet(ok(false), unread))).toBe("nothing to wait for");
  });

  it("stops when neither Safari's state nor the screen could be read", () => {
    expect(nextMove(notYet(unread, unread))).toBe("neither readable");
  });
});

describe("linkOnScreen", () => {
  const LINK_TEXT = `${LISTENER}/clawtrate-link-check`;
  const pattern = new RegExp(`^${LINK_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  /** Maestro's `hierarchy` output: a line before the JSON, then the tree. */
  const hierarchy = (children: object[]) =>
    `Running on device\n${JSON.stringify({ attributes: { bounds: "[0,0][390,844]" }, children })}`;
  const transcript = (...children: object[]) => ({
    attributes: { "resource-id": "transcript", bounds: "[0,120][390,700]" },
    children,
  });
  const link = (bounds: string) => ({ attributes: { accessibilityText: LINK_TEXT, bounds } });

  it("finds the link wholly in the transcript's view", () => {
    expect(linkOnScreen(hierarchy([transcript(link("[16,600][300,640]"))]), pattern)).toBe("link");
  });

  it("finds the chat without the link when it is partly out of view or not there", () => {
    expect(linkOnScreen(hierarchy([transcript(link("[16,680][300,720]"))]), pattern)).toBe("chat");
    expect(linkOnScreen(hierarchy([transcript()]), pattern)).toBe("chat");
  });

  it("finds no chat on another app's screen, even with the link's address in it", () => {
    const safari = {
      attributes: { "resource-id": "URL", text: LINK_TEXT, bounds: "[0,0][390,60]" },
    };
    expect(linkOnScreen(hierarchy([safari]), pattern)).toBe("elsewhere");
  });

  it("throws on output that holds no view", () => {
    expect(() => linkOnScreen("Maestro: no device", pattern)).toThrow();
  });
});

describe("openingLines", () => {
  it("keeps iOS's records of opening an app and of the app leaving the front, in fixed words", () => {
    expect(openingLines(OPENED_LOG)).toEqual([
      `[FBSSystemService] Sending request to open "com.apple.mobilesafari"`,
      "[FBSSystemService] Request successful",
      "Deactivation reason added: 12; deactivation reasons: 0 -> 4096; animating application lifecycle event: 1",
    ]);
  });

  it("prints no address, path, token or handle from a record, and drops every other line", () => {
    const log = [
      `2026-11-28 10:15:02.101 E Clawtrate[4242:9f1c] [com.apple.FrontBoard:Common] [FBSSystemService][0x77aa] Error handling open request for com.apple.mobilesafari: <NSError: 0x600001; domain: FBSOpenApplicationServiceErrorDomain; code: 1 (RequestDenied); reason: "Request is not trusted."> { NSLocalizedFailureReason = Unable to open ${LISTENER}/notes?token=${TOKEN} }`,
      `2026-11-28 10:15:02.110 Df Clawtrate[4242:9f1c] [FBSSystemService][0x77ab] Sending request to open "com.example.other"`,
      `2026-11-28 10:15:02.120 Df Clawtrate[4242:9f1c] [FBSSystemService][0x77ac] Sending request to open "${LISTENER}/notes"`,
      `2026-11-28 10:15:02.130 Df Clawtrate[4242:9f1c] [ReactNativeJS] Opening ${LISTENER}/notes with ${TOKEN}`,
      `2026-11-28 10:15:02.140 Df Clawtrate[4242:9f1c] Deactivation reason added: 12 at /private/var/mobile/Containers; deactivation reasons: 0 -> 4096`,
    ].join("\n");
    const kept = openingLines(log);
    expect(kept).toEqual([
      `[FBSSystemService] Error handling open request for "com.apple.mobilesafari": code 1 (RequestDenied)`,
      "[FBSSystemService] Sending request to open (another app)",
    ]);
    expect(kept.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${[127, 0, 0, 1].join("\\.")}|/|0x`));
  });

  it("says nothing of a log that holds none of them", () => {
    expect(openingLines("")).toEqual([]);
  });
});

describe("opensInSafari", () => {
  it("taps once and says how long the GET took when it comes in the first bound, asking the device nothing", async () => {
    const run = standIn({ get: { tap: 1, after: 3_500 } });
    await expect(opensInSafari(LINK, run.device)).resolves.toBe(1);
    expect(run.calls).toEqual(["tap open-link"]);
    expect(run.notices).toEqual([
      "The link written as its address: Safari's GET was seen 1.5 s after the tap's steps ended, which took 2.0 s.",
    ]);
  });

  it("asks the screen, Safari and the log in that order, and taps once more, saying so, while the app shows the link", async () => {
    const run = standIn({ get: { tap: 2, after: 3_000 }, safari: [true], front: ["link"] });
    await expect(opensInSafari(LINK, run.device)).resolves.toBe(2);
    expect(run.calls).toEqual(["tap open-link", ...ASKED, "tap open-link-again"]);
    expect(run.notices).toHaveLength(2);
    expect(run.notices[0]).toMatch(
      /^The link written as its address: No GET in 60 s after the tap\. /,
    );
    expect(run.notices[0]).toContain("Safari runs; the app is in front with the link in view; ");
    expect(run.notices[0]).toContain("So it is tapped once more, up to 120 s more.");
    expect(run.notices[1]).toBe(
      "The link written as its address: Safari's GET was seen 1.0 s after the second tap's steps ended, which took 2.0 s.",
    );
  });

  it("waits up to the second bound with no tap while Safari is in front", async () => {
    const run = standIn({
      get: { tap: 1, after: LINK_BOUNDS.firstMs + 100_000 },
      front: ["elsewhere"],
    });
    await expect(opensInSafari(LINK, run.device)).resolves.toBe(1);
    expect(run.calls).toEqual(["tap open-link", ...ASKED]);
    expect(run.notices[0]).toContain("Safari runs; the app's chat isn't on screen; ");
    expect(run.notices[0]).toContain(
      "So with Safari in front, it waits with no tap, up to 120 s more.",
    );
    expect(run.notices[1]).toMatch(
      /Safari's GET was seen 1\d\d\.\d s after the tap's steps ended, which took 2\.0 s, with Safari in front\.$/,
    );
  });

  it("fails on a second miss after one more tap, with what the device said both times and both screens", async () => {
    const run = standIn({ front: ["link", "elsewhere"] });
    const failure = opensInSafari(LINK, run.device);
    await expect(failure).rejects.toThrow(
      /^Timed out waiting for Safari's loopback GET for the link written as its address\n/,
    );
    const message = ((await failure.catch((error: unknown) => error)) as Error).message;
    expect(run.calls).toEqual(["tap open-link", ...ASKED, "tap open-link-again", ...ASKED]);
    expect(message).toContain(
      "No GET in 60 s after the tap. Then Safari runs; the app is in front with the link in view;",
    );
    expect(message).toContain("the screen is saved as open-link/screenshots/first-miss.png.");
    expect(message).toContain(
      "No GET in 120 s after tapping once more. Then Safari runs; the app's chat isn't on screen;",
    );
    expect(message).toContain("the screen is saved as open-link/screenshots/second-miss.png.");
    expect(run.shots.map((file) => relative(REPO, file))).toEqual([
      "apps/mobile/build/maestro/open-link/screenshots/first-miss.png",
      "apps/mobile/build/maestro/open-link/screenshots/second-miss.png",
    ]);
    for (const file of run.shots) expect(relative(REPO, file)).toMatch(ARTIFACT);
    // The second wait had its whole bound from when the second tap's steps ended.
    const secondTap = run.taps[1]! + 2_000;
    expect(run.now() - secondTap).toBeGreaterThanOrEqual(LINK_BOUNDS.secondMs);
  });

  it("fails on a second miss with Safari in front, never tapping again", async () => {
    const run = standIn({ front: ["elsewhere"] });
    await expect(opensInSafari(LINK, run.device)).rejects.toThrow(
      "No GET in 120 s more with Safari in front. Then Safari runs; the app's chat isn't on screen;",
    );
    expect(run.taps).toHaveLength(1);
  });

  it("fails at once, with no tap and no wait, when neither Safari's state nor the screen can be read", async () => {
    const run = standIn({ safari: [{ throws: true }], front: [{ throws: true }] });
    const failure = opensInSafari(LINK, run.device);
    await expect(failure).rejects.toThrow(
      "Then whether Safari runs couldn't be read: it threw; the screen couldn't be read: it threw;",
    );
    await expect(failure).rejects.toThrow(
      "Neither Safari's state nor the screen could be read, so nothing says whether to tap again or wait",
    );
    expect(run.calls).toEqual(["tap open-link", ...ASKED]);
    expect(run.notices).toEqual([]);
    expect(run.now()).toBeLessThan(LINK_BOUNDS.firstMs + 10_000);
  });

  it("fails at once when the app shows the chat without the link, or Safari isn't running and the chat isn't on screen", async () => {
    for (const [safari, front] of [
      [true, "chat"],
      [false, "elsewhere"],
    ] as const) {
      const run = standIn({ safari: [safari], front: [front] });
      await expect(opensInSafari(LINK, run.device)).rejects.toThrow(
        "no GET is coming and the tap can't be repeated where it was, so the check stops here.",
      );
      expect(run.taps).toHaveLength(1);
    }
  });

  it("passes with no other tap when the GET came while the device was asked, and says so", async () => {
    const run = standIn({ whileAsked: true, front: ["link"] });
    await expect(opensInSafari(LINK, run.device)).resolves.toBe(1);
    expect(run.calls).toEqual(["tap open-link", ...ASKED]);
    expect(run.notices).toHaveLength(1);
    expect(run.notices[0]).toMatch(/The GET came while the device was asked\.$/);
  });

  it("stops Maestro's view of the screen at its bound and lets it end before the log is read, and names each read that ran out", async () => {
    const run = standIn({ safari: [{ outlasts: true }], front: [{ hangs: true }] });
    const bounds = { ...LINK_BOUNDS, safariMs: 15, screenMs: 20 };
    await expect(opensInSafari(LINK, run.device, bounds)).rejects.toThrow(
      "Then whether Safari runs couldn't be read: it timed out after 0.015 s; the screen couldn't be read: it timed out after 0.02 s;",
    );
    expect(run.calls).toEqual([
      "tap open-link",
      "front 0 s",
      "front stopped",
      "safari 0 s",
      expect.stringMatching(/^log since \d+ s, 60 s$/),
      "screenshot 30 s",
    ]);
  });

  it("names a log or screenshot that failed, and still decides", async () => {
    const run = standIn({
      get: { tap: 2, after: 1_000 },
      log: [{ throws: true }],
      shot: [{ throws: true }],
    });
    await expect(opensInSafari(LINK, run.device)).resolves.toBe(2);
    expect(run.notices[0]).toContain(
      "the app's log couldn't be read: it threw; the screen couldn't be saved: it threw.",
    );
  });

  it("prints only the fixed records of the app's log since the tap, and none of an address or token", async () => {
    const run = standIn({
      get: { tap: 2, after: 1_000 },
      log: [
        `${OPENED_LOG}\n2026-11-28 10:15:03.000 Df Clawtrate[4242:9f1c] Opening ${LISTENER}/notes ${TOKEN}`,
      ],
    });
    await opensInSafari(LINK, run.device);
    expect(run.notices[0]).toContain(
      `the app's log since the tap: [FBSSystemService] Sending request to open "com.apple.mobilesafari" | [FBSSystemService] Request successful | Deactivation reason added: 12;`,
    );
    expect(run.notices.join("\n")).not.toContain(TOKEN);
    expect(run.notices.join("\n")).not.toContain(LISTENER);
    // The log is read from before the tap: the first bound and the tap's steps, and five seconds.
    const since = Number(
      /^log since (\d+) s/.exec(run.calls.find((c) => c.startsWith("log"))!)![1],
    );
    expect(since * 1000).toBeGreaterThanOrEqual(LINK_BOUNDS.firstMs + 2_000 + 5_000);
  });

  it("says when the app's log since the tap holds nothing of opening a link, and how many lines it left out", async () => {
    const quiet = standIn({ get: { tap: 2, after: 1_000 }, log: [""] });
    await opensInSafari(LINK, quiet.device);
    expect(quiet.notices[0]).toContain(
      "the app's log since the tap says nothing of opening a link",
    );
    const many = Array.from({ length: 14 }, () => OPENED_LOG.split("\n")[2]).join("\n");
    const busy = standIn({ get: { tap: 2, after: 1_000 }, log: [many] });
    await opensInSafari(LINK, busy.device);
    expect(busy.notices[0]).toContain("| (and 4 more);");
  });

  it("throws Maestro's failure of the first tap as it was, asking the device nothing", async () => {
    const run = standIn({ tapFails: [1] });
    await expect(opensInSafari(LINK, run.device)).rejects.toThrow(
      /^Steps "open-link" failed:\nTap on point\.\.\. FAILED$/,
    );
    expect(run.calls).toEqual(["tap open-link"]);
  });

  it.each([
    ["came while the second tap's steps ran", 67_000],
    ["comes in the second bound", 150_000],
  ])("passes when the GET %s, though the steps failed, and says so", async (_when, after) => {
    const run = standIn({ get: { tap: 1, after }, tapFails: [2] });
    await expect(opensInSafari(LINK, run.device)).resolves.toBe(1);
    expect(run.calls).toEqual(["tap open-link", ...ASKED, "tap open-link-again"]);
    expect(run.notices[1]).toMatch(
      /Safari's GET was seen \d+\.\d s after the first tap's steps ended, which took 2\.0 s\. The second tap's steps failed\.$/,
    );
  });

  it("fails with what the device said both times when the second tap's steps fail and no GET comes", async () => {
    const run = standIn({ tapFails: [2] });
    const failure = opensInSafari(LINK, run.device);
    await expect(failure).rejects.toThrow(
      /the app is in front with the link in view;[^\n]*\nTapping it once more failed:\nSteps "open-link-again" failed:/,
    );
    await expect(failure).rejects.toThrow(
      /\nNo GET in 120 s after tapping once more\. Then [^\n]*second-miss\.png\.$/,
    );
    await expect(failure).rejects.toHaveProperty("cause.message", FAILED_AGAIN);
    expect(run.calls).toEqual(["tap open-link", ...ASKED, "tap open-link-again", ...ASKED]);
  });
});
