// F-557's picture at the protected address when the gateway is slow to answer its read (#878). The
// app gives a picture's read 30 s, its ticket and its bytes together, then says it didn't load,
// with Try again. The check taps it once when the protected front's requests say the gateway was
// only slow, and a second failure fails; anything else fails at once. On CI the picture almost always loads at once, so the other paths
// are proven here, against a stand-in for the Maestro commands F-557's steps use, for the task's
// two picture rows they look at, and for the front's record of what the app asked.

import { INBOUND_MEDIA_ROUTE, PICTURE_FETCH_MS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  farPictureSteps,
  farReadProblems,
  lit,
  PICTURE_AGAIN,
  PICTURE_LEFT_MS,
  PICTURE_TRY_AGAIN,
  PICTURE_WAIT_MS,
  readPictureFar,
  slowRead,
  triedPictureAgain,
  type FrontRequest,
  type Step,
} from "../simulator/harness.ts";
import { MAESTRO_LOOKUP_MS } from "../simulator/held-runs.ts";
import { SENT_PICTURE_LINES as LINES, sentPictureAlt } from "../src/presentation/sent-files.ts";

/** The token the gateway issued the device over the front. Made up. */
const TOKEN = "dGhpcy1kZXZpY2UtdG9rZW4";
const SHOT = "media://inbound/shot---0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0.png";
const MOVED = "media://inbound/moved---1a2b3c4d.png";
const SESSION = "agent:pip:check";
const TOO_SLOW_RECORD = "[picture] reason=too-slow";
const ALT = sentPictureAlt({ fileName: "shot.png", mimeType: "image/png", sizeBytes: null });
const line = (name: string, words: string) => `${lit(name)}, \\d+ KB\\. ${lit(words)}`;
/** F-557's own steps, as the check builds them. */
const STEPS = farPictureSteps(
  lit(ALT),
  line("shot.png", LINES.failed),
  line("moved.png", LINES["cannot-load"]),
);

/** A request to the front, as it keeps one. */
const asked = (query: Record<string, string>, more: Partial<FrontRequest>): FrontRequest => ({
  method: "GET",
  url: `${INBOUND_MEDIA_ROUTE}?${new URLSearchParams(query)}`,
  authorization: undefined,
  authorizations: 0,
  cookie: undefined,
  at: 0,
  ...more,
});
/** A ticket request, with the device's token in its one Authorization field. */
const ticket = (source: string, more: Partial<FrontRequest>) =>
  asked(
    { meta: "1", source, sessionKey: SESSION },
    { authorization: `Bearer ${TOKEN}`, authorizations: 1, ...more },
  );
/** A request for shot's bytes, with its ticket and no token. */
const bytes = (more: Partial<FrontRequest>) =>
  asked({ source: SHOT, sessionKey: SESSION, mediaTicket: "v1.c2NvcGU.c2lnbmF0dXJl" }, more);
/** Moved's ticket, which the front answers itself with a redirect the app doesn't follow. */
const moved = () => ticket(MOVED, { status: 302, ms: 3, ended: "sent" });
/** Shot's ticket and bytes from `at`, each answered 200 by the gateway. */
const loaded = (at: number) => [
  ticket(SHOT, { at, status: 200, ms: 40, ended: "sent", gateway: { status: 200, ms: 40 } }),
  bytes({ at: at + 50, status: 200, ms: 30, ended: "sent", gateway: { status: 200, ms: 30 } }),
];
/** Shot's ticket from `at`, which the gateway didn't answer in the app's 30 s, as on CI. */
const slow = (at: number, more: Partial<FrontRequest> = {}) =>
  ticket(SHOT, {
    at,
    ms: PICTURE_FETCH_MS + 1_380,
    ended: "closed",
    gateway: { status: 200, ms: 59_305 },
    ...more,
  });

/** Shot's ticket from `at`, which the gateway answered 200 after `ms`. */
const late = (at: number, ms: number) =>
  ticket(SHOT, { at, status: 200, ms, ended: "sent", gateway: { status: 200, ms } });
/** A request for shot's bytes from `at`, which the app closed after `ms`, the front sending none. */
const cut = (at: number, ms: number, gateway: NonNullable<FrontRequest["gateway"]> = {}) =>
  bytes({ at, ms, ended: "closed", gateway });

/**
 * One read of shot's picture by the app: how long after it begins it settles, what its row shows
 * then, and what the front keeps of the requests it made, from when it began.
 */
type Read = {
  ms: number;
  shows: "picture" | "failed" | "cannot-load";
  asks: (at: number) => FrontRequest[];
};
const LOADS: Read = { ms: 2_000, shows: "picture", asks: loaded };
/** The app gives up at its 30 s, and the gateway answers 200 after 59 s. */
const TOO_SLOW: Read = { ms: PICTURE_FETCH_MS + 1_380, shows: "failed", asks: (at) => [slow(at)] };
/**
 * As on CI: the gateway's 200 to the ticket came after 28.8 s, and the app closed its request for
 * the bytes 79 ms after it began, the gateway's 200 to it coming 1 s after that.
 */
const LATE_TICKET: Read = {
  ms: 29_279,
  shows: "failed",
  asks: (at) => [late(at, 28_775), cut(at + 29_200, 79, { status: 200, ms: 1_023 })],
};

/**
 * Run F-557's steps as Maestro does, on a clock, against the task's two picture rows and the
 * front: the first steps begin shot's first read, and each tap on Try again the next, as `reads`
 * say they go. Moved's row says at once that this connection can't load it, or `movedLine`. A wait
 * passes once what it waits for shows within its limit, an assertion or a tap once it shows within
 * Maestro's lookup; otherwise the steps fail there, with Maestro's output, as `steps` throws it.
 */
function phone(reads: Read[], movedLine: string = LINES["cannot-load"]) {
  let clock = 0;
  let read = -1;
  let began = 0;
  let taps = 0;
  const runs: string[] = [];
  const requests: FrontRequest[] = [];
  const next = () => {
    read += 1;
    began = clock;
    requests.push(...reads[read]!.asks(clock));
  };
  const rows = (at: number) => {
    const { ms, shows } = reads[read]!;
    const shot =
      at < began + ms
        ? [{ id: "sent-picture", text: `Loading ${ALT}` }]
        : shows === "picture"
          ? [{ id: "sent-picture", text: ALT }]
          : shows === "failed"
            ? [
                { id: "sent-picture", text: `shot.png, 1 KB. ${LINES.failed}` },
                { id: "sent-picture-retry", text: "Try again" },
              ]
            : [{ id: "sent-picture", text: `shot.png, 1 KB. ${LINES["cannot-load"]}` }];
    return [...shot, { id: "sent-picture", text: `moved.png, 1 KB. ${movedLine}` }];
  };
  const full = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`).test(value);
  const shows = (selector: { id?: string; text?: string }, at: number) =>
    rows(at).some(
      (row) =>
        (selector.id === undefined || full(selector.id, row.id)) &&
        (selector.text === undefined || full(selector.text, row.text)),
    );
  const run = async (name: string, commands: Step[]) => {
    runs.push(name);
    if (read < 0) {
      requests.push(moved());
      next();
    }
    const lines: string[] = [];
    for (const command of commands) {
      const [kind, args] = Object.entries(command as Record<string, Record<string, unknown>>)[0]!;
      if (!["extendedWaitUntil", "assertVisible", "tapOn"].includes(kind))
        throw new Error(`Unexpected command ${kind}`);
      const { label, timeout, visible, ...rest } = args;
      if (kind === "extendedWaitUntil" && typeof timeout !== "number")
        throw new Error("A wait with no limit");
      const selector = (kind === "extendedWaitUntil" ? visible : rest) as Record<string, string>;
      const within = kind === "extendedWaitUntil" ? (timeout as number) : MAESTRO_LOOKUP_MS;
      const named = `${(label as string | undefined) ?? `${kind} ${JSON.stringify(selector)}`}...`;
      // The rows change only when a read settles.
      const at = [clock, began + reads[read]!.ms].find(
        (t) => t >= clock && t <= clock + within && shows(selector, t),
      );
      if (at === undefined) {
        clock += within;
        throw new Error(`Steps "${name}" failed:\n${[...lines, `${named} FAILED`].join("\n")}`);
      }
      clock = at;
      lines.push(`${named} COMPLETED`);
      if (kind === "tapOn" && selector.id === "sent-picture-retry") {
        taps += 1;
        next();
      }
    }
    return `${lines.join("\n")}\n`;
  };
  return {
    run,
    front: { requests, issued: () => TOKEN },
    runs,
    taps: () => taps,
    clock: () => clock,
  };
}

const readOn = (app: ReturnType<typeof phone>) =>
  readPictureFar(app.run, app.front, STEPS.first, STEPS.again);
const failure = (reading: Promise<unknown>) =>
  reading.then(
    () => null,
    (error: unknown) => error as Error,
  );

describe("F-557: a picture the gateway is slow to read back at the protected address", () => {
  it("F-557: a picture that loads in the app's time shows with no tap", async () => {
    for (const ms of [2_000, PICTURE_FETCH_MS - 1_000]) {
      const app = phone([{ ...LOADS, ms }]);
      expect(await readOn(app)).toBeNull();
      expect(app.runs).toEqual(["picture-far"]);
      expect(app.taps()).toBe(0);
      expect(farReadProblems(app.front.requests, TOKEN, null)).toEqual([]);
    }
  });

  it.each([
    ["has answered 200 since", { status: 200, ms: 59_305 }],
    ["hasn't answered yet", {}],
  ])(
    "F-557: a ticket the gateway didn't answer in the app's 30 s gets one tap on Try again as soon as the line shows, and the picture then shows (the gateway %s)",
    async (_, gateway) => {
      const app = phone([{ ...TOO_SLOW, asks: (at) => [slow(at, { gateway })] }, LOADS]);
      const tapped = await readOn(app);
      expect(app.runs).toEqual(["picture-far", "picture-far-again"]);
      expect(app.taps()).toBe(1);
      // The line shows at the app's limit; the picture is looked for once, then Try again.
      expect(app.clock()).toBe(TOO_SLOW.ms + MAESTRO_LOOKUP_MS + LOADS.ms);
      expect(tapped).toHaveLength(1);
      expect(tapped![0]).toBe(app.front.requests[1]);
      expect(farReadProblems(app.front.requests, TOKEN, tapped)).toEqual([]);
    },
  );

  it.each<[string, Read]>([
    ["its bytes request closed 79 ms after it began, as on CI", LATE_TICKET],
    [
      "its bytes request closed, the gateway not yet answering it",
      { ...LATE_TICKET, asks: (at) => [late(at, 28_775), cut(at + 29_200, 79)] },
    ],
    [
      "no bytes request, the 200 coming 1.5 s before the app's limit",
      { ms: 28_500, shows: "failed", asks: (at) => [late(at, 28_500)] },
    ],
    [
      "a quick 200, then a bytes request the gateway held to the app's limit",
      { ms: PICTURE_FETCH_MS, shows: "failed", asks: (at) => [late(at, 40), cut(at + 50, 29_950)] },
    ],
  ])(
    "F-557: a ticket the gateway answered 200, then the app's limit spent (%s), gets one tap on Try again, and the picture then shows",
    async (_, first) => {
      const app = phone([first, LOADS]);
      const tapped = await readOn(app);
      expect(app.runs).toEqual(["picture-far", "picture-far-again"]);
      expect(app.taps()).toBe(1);
      // The first read's own requests, after moved's ticket, the same ones the front keeps.
      const read = app.front.requests.slice(1, 1 + first.asks(0).length);
      expect(tapped).toHaveLength(read.length);
      expect(tapped!.every((request, index) => request === read[index])).toBe(true);
      expect(farReadProblems(app.front.requests, TOKEN, tapped)).toEqual([]);
    },
  );

  it("F-557: a ticket the gateway answered 200 earns the tap only when its read, with the bytes request or without, left at most PICTURE_LEFT_MS of the app's limit by the front's clock", () => {
    const spent = PICTURE_FETCH_MS - PICTURE_LEFT_MS;
    for (const [used, earns] of [
      [spent, true],
      [spent - 1, false],
    ] as const) {
      const withBytes = [late(1_000, 20_000), cut(1_000 + used - 100, 100)];
      const without = [late(1_000, used)];
      for (const read of [withBytes, without])
        expect(slowRead([moved(), ...read], TOKEN)).toEqual(earns ? read : null);
    }
  });

  it("F-557: a second failure fails at the wait after the one tap, though a third read would load", async () => {
    const app = phone([TOO_SLOW, TOO_SLOW, LOADS]);
    const failed = await failure(readOn(app));
    expect(app.runs).toEqual(["picture-far", "picture-far-again"]);
    expect(app.taps()).toBe(1);
    expect(failed!.message.split("\n").slice(-2)).toEqual([
      `${PICTURE_TRY_AGAIN}... COMPLETED`,
      `${PICTURE_AGAIN}... FAILED`,
    ]);
  });

  it("F-557: moved's line, which the first steps didn't reach, is still needed after the tap", async () => {
    const app = phone([TOO_SLOW, LOADS], LINES.gone);
    const failed = await failure(readOn(app));
    expect(app.taps()).toBe(1);
    expect(failed!.message.split("\n").at(-1)).toMatch(/^assertVisible .*moved.*\.\.\. FAILED$/);
  });

  it("F-557: the read after the tap gets as long as the first, past the app's own limit, and every wait has one", async () => {
    expect(PICTURE_WAIT_MS).toBeGreaterThan(PICTURE_FETCH_MS);
    const waits = JSON.stringify([...STEPS.first, ...STEPS.again]).match(/"timeout":\d+/g);
    expect(waits).toEqual([`"timeout":${PICTURE_WAIT_MS}`, `"timeout":${PICTURE_WAIT_MS}`]);
    const app = phone([TOO_SLOW, { ...LOADS, ms: PICTURE_WAIT_MS - 1_000 }]);
    expect(await readOn(app)).toEqual([app.front.requests[1]]);
  });

  /** A first read no tap is earned for, which settles at once: its row, and what the front kept. */
  const once = (shows: Read["shows"], asks: Read["asks"]): Read => ({ ms: 400, shows, asks });
  const slowWith = (more: (at: number) => Partial<FrontRequest>): Read => ({
    ...TOO_SLOW,
    asks: (at) => [slow(at, more(at))],
  });
  it.each<[string, Read]>([
    [
      "the gateway answered 503 in time",
      once("failed", (at) => [
        ticket(SHOT, {
          at,
          status: 503,
          ms: 400,
          ended: "sent",
          gateway: { status: 503, ms: 400 },
        }),
      ]),
    ],
    [
      "the gateway answered 503 after the app gave up",
      slowWith(() => ({ gateway: { status: 503, ms: 40_000 } })),
    ],
    [
      "the connection to the gateway failed",
      once("failed", (at) => [
        ticket(SHOT, { at, ms: 20, ended: "closed", gateway: { failed: true, ms: 10 } }),
      ]),
    ],
    [
      "the front refused the ticket itself",
      once("cannot-load", (at) => [ticket(SHOT, { at, status: 403, ms: 2, ended: "sent" })]),
    ],
    [
      "the front redirected the ticket itself",
      once("cannot-load", (at) => [ticket(SHOT, { at, status: 302, ms: 2, ended: "sent" })]),
    ],
    ["the gateway's 200 was cut off", slowWith(() => ({ status: 200 }))],
    [
      "the app hadn't given up on the ticket",
      { ...TOO_SLOW, asks: (at) => [ticket(SHOT, { at, gateway: {} })] },
    ],
    [
      "the ticket's 200 came with time left, and no bytes request",
      { ms: 20_000, shows: "failed", asks: (at) => [late(at, 20_000)] },
    ],
    [
      "the bytes request closed with time left",
      once("failed", (at) => [late(at, 40), cut(at + 50, 79)]),
    ],
    [
      "the ticket's late 200 was the front's own",
      {
        ...LATE_TICKET,
        asks: (at) => [
          ticket(SHOT, { at, status: 200, ms: 28_775, ended: "sent" }),
          cut(at + 29_200, 79),
        ],
      },
    ],
    [
      "the gateway answered the ticket 503 late",
      {
        ...LATE_TICKET,
        asks: (at) => [
          ticket(SHOT, { at, status: 503, ms: 28_775, ended: "sent", gateway: { status: 503 } }),
        ],
      },
    ],
    [
      "the gateway answered the bytes 503",
      {
        ...LATE_TICKET,
        asks: (at) => [
          late(at, 28_775),
          bytes({ at: at + 29_200, status: 503, ms: 79, ended: "sent", gateway: { status: 503 } }),
        ],
      },
    ],
    [
      "the gateway answered the bytes 503 after the app gave up",
      {
        ...LATE_TICKET,
        asks: (at) => [late(at, 28_775), cut(at + 29_200, 79, { status: 503, ms: 1_023 })],
      },
    ],
    [
      "the connection to the gateway failed for the bytes",
      {
        ...LATE_TICKET,
        asks: (at) => [late(at, 28_775), cut(at + 29_200, 79, { failed: true, ms: 10 })],
      },
    ],
    [
      "the front refused the bytes itself",
      {
        ...LATE_TICKET,
        asks: (at) => [
          late(at, 28_775),
          bytes({ at: at + 29_200, status: 403, ms: 2, ended: "sent" }),
        ],
      },
    ],
    [
      "a second bytes request came",
      {
        ...LATE_TICKET,
        asks: (at) => [late(at, 28_775), cut(at + 29_000, 79), cut(at + 29_200, 79)],
      },
    ],
    [
      "a bytes request came with no ticket before it",
      { ...TOO_SLOW, asks: (at) => [cut(at, PICTURE_FETCH_MS + 1_380)] },
    ],
    [
      "another request for shot came after a ticket the app gave up on",
      { ...TOO_SLOW, asks: (at) => [slow(at), cut(at + 31_400, 79)] },
    ],
    [
      "a second ticket request came in place of the bytes",
      { ...LATE_TICKET, asks: (at) => [late(at, 28_775), slow(at + 29_200, { ms: 79 })] },
    ],
    ["the app asked nothing", once("failed", () => [])],
    ["the slow ticket carried a cookie", slowWith(() => ({ cookie: "clawtrate-front=1" }))],
    ["the slow ticket carried two Authorization fields", slowWith(() => ({ authorizations: 2 }))],
    [
      "the slow ticket carried another token",
      slowWith(() => ({ authorization: "Bearer c29tZW9uZS1lbHNlcw" })),
    ],
    [
      "the slow ticket's address held the token",
      slowWith((at) => ({ url: `${slow(at).url}&token=${TOKEN}` })),
    ],
    ["the slow ticket wasn't a GET", slowWith(() => ({ method: "POST" }))],
    [
      "another request came with it",
      {
        ...TOO_SLOW,
        asks: (at) => [
          { ...asked({}, { at, status: 404, ms: 1, ended: "sent" }), url: "/elsewhere" },
          slow(at),
        ],
      },
    ],
  ])("F-557: no tap is earned, and the first failure stands, when %s", async (_, first) => {
    const app = phone([first, LOADS]);
    const failed = await failure(readOn(app));
    expect(failed!.message).toMatch(/^Steps "picture-far" failed:/);
    expect(app.runs).toEqual(["picture-far"]);
    expect(app.taps()).toBe(0);
    expect(slowRead(app.front.requests, TOKEN)).toBeNull();
  });

  it("F-557: the run's report says it tapped, with the slow request's time and the gateway's, and nothing of an address, a path or a token", () => {
    const tried = triedPictureAgain([slow(497_500)], [TOO_SLOW_RECORD]);
    expect(tried).toEqual({
      message:
        "F-557: the picture at the protected address didn't load in time, and one tap on Try again loaded it. The slow request: +497.5 s GET ticket for shot -> no answer: closed after 31380 ms; the gateway answered 200 after 59305 ms",
      type: "notice",
    });
    expect(triedPictureAgain([slow(0, { gateway: {} })], [TOO_SLOW_RECORD]).message).toMatch(
      / -> no answer: closed after 31380 ms; the gateway hadn't answered yet$/,
    );
    // The late 200 to the ticket, and its bytes request, as on CI: both lines, in order.
    const both = triedPictureAgain(
      [late(432_200, 28_775), cut(461_400, 79, { status: 200, ms: 1_023 })],
      [TOO_SLOW_RECORD],
    );
    expect(both.message).toBe(
      "F-557: the picture at the protected address didn't load in time, and one tap on Try again loaded it. The slow requests: +432.2 s GET ticket for shot -> 200 in 28775 ms; then +461.4 s GET media for shot -> no answer: closed after 79 ms; the gateway answered 200 after 1023 ms",
    );
    expect(triedPictureAgain([late(0, 28_500)], [TOO_SLOW_RECORD]).message).toMatch(
      /\. The slow request: \+0\.0 s GET ticket for shot -> 200 in 28500 ms$/,
    );
    const secrets = [TOKEN, SESSION, "0b1c2d3e", "sessionKey", "mediaTicket", "v1.", "/", "?", "%"];
    for (const secret of [...secrets, "__openclaw__"])
      for (const message of [tried.message, both.message]) expect(message).not.toContain(secret);
  });

  it("F-557: the tap stands only when the app gave up for the time alone, as its log says once the picture shows", () => {
    for (const reasons of [
      [],
      ["[picture] reason=connection-changed"],
      [TOO_SLOW_RECORD, "[picture] reason=unreachable"],
      ["[picture] reason=gateway-answered status=503"],
    ])
      expect(() => triedPictureAgain([slow(0)], reasons)).toThrow(
        `F-557: the picture loaded after one tap on Try again, but the app's reason for its first failure wasn't ${TOO_SLOW_RECORD}: ${reasons.join(", ") || "(none in the app's log)"}`,
      );
    expect(triedPictureAgain([slow(0)], [TOO_SLOW_RECORD, TOO_SLOW_RECORD]).type).toBe("notice");
  });
});

describe("F-557: the requests the protected front was asked, with a tap on Try again and without", () => {
  const plain = () => [moved(), ...loaded(100)];
  const retried = () => {
    const first = [slow(100)];
    return { first, asked: [moved(), ...first, ...loaded(50_000)] };
  };
  /** As `retried`, after a late 200 to the ticket and a bytes request the app closed. */
  const retriedLate = () => {
    const first = [late(100, 28_775), cut(29_300, 79)];
    return { first, asked: [moved(), ...first, ...loaded(50_000)] };
  };

  it("F-557: each request is counted: after the tap, one more ticket, and the closed bytes request in that shape alone", () => {
    expect(farReadProblems(plain(), TOKEN, null)).toEqual([]);
    const { first, asked: all } = retried();
    expect(farReadProblems(all, TOKEN, first)).toEqual([]);
    const lateRead = retriedLate();
    expect(farReadProblems(lateRead.asked, TOKEN, lateRead.first)).toEqual([]);
    // A tap left uncounted, and a tap counted that wasn't made.
    expect(farReadProblems(all, TOKEN, null)).toEqual([
      "it was asked for media for shot, ticket for moved, ticket for shot, ticket for shot",
    ]);
    const without = plain();
    expect(farReadProblems(without, TOKEN, [without[1]!])).toEqual([
      "it was asked for media for shot, ticket for moved, ticket for shot",
      "shot's first read isn't one the gateway was only slow to answer",
    ]);
    // The closed bytes request left uncounted, and counted where there was none.
    expect(farReadProblems(lateRead.asked, TOKEN, [lateRead.first[0]!])).toEqual([
      "it was asked for media for shot, media for shot, ticket for moved, ticket for shot, ticket for shot",
    ]);
    expect(farReadProblems(all, TOKEN, [...first, cut(29_300, 79)])).toEqual([
      "it was asked for media for shot, ticket for moved, ticket for shot, ticket for shot",
      "shot's first read isn't one the gateway was only slow to answer",
    ]);
  });

  it("F-557: an unexplained extra request fails, with the tap and without", () => {
    const extras = () => [
      bytes({ at: 90_000, status: 200, ms: 30, ended: "sent" }),
      moved(),
      ticket(SHOT, { at: 90_000, status: 200, ms: 40, ended: "sent" }),
      { ...asked({}, { at: 90_000, status: 404, ms: 1, ended: "sent" }), url: "/elsewhere" },
    ];
    for (const [index] of extras().entries()) {
      expect(farReadProblems([...plain(), extras()[index]!], TOKEN, null)).toEqual([
        expect.stringMatching(/^it was asked for /),
      ]);
      for (const { first, asked: all } of [retried(), retriedLate()])
        expect(farReadProblems([...all, extras()[index]!], TOKEN, first)).toEqual([
          expect.stringMatching(/^it was asked for /),
        ]);
    }
  });

  it("F-557: the read that showed the picture asked for its ticket and then its bytes, with the tap and without", () => {
    const wrong = ["shot's ticket wasn't asked for before its bytes"];
    const [movedTicket, shotTicket, shotBytes] = plain();
    expect(farReadProblems([movedTicket!, shotBytes!, shotTicket!], TOKEN, null)).toEqual(wrong);
    for (const { first, asked: all } of [retried(), retriedLate()]) {
      const swapped = [...all.slice(0, -2), all.at(-1)!, all.at(-2)!];
      expect(farReadProblems(swapped, TOKEN, first)).toEqual(wrong);
    }
  });

  it("F-557: the read the tap followed is shot's first requests, and one the gateway was only slow to answer, even later", () => {
    const later = retried();
    later.first[0]!.gateway = { status: 503, ms: 60_000 };
    const lateBytes = retriedLate();
    lateBytes.first[1]!.gateway = { status: 503, ms: 1_023 };
    for (const { first, asked: all } of [later, lateBytes])
      expect(farReadProblems(all, TOKEN, first)).toEqual([
        "shot's first read isn't one the gateway was only slow to answer",
      ]);
    const second = retried();
    const [movedTicket, first, again, shotBytes] = second.asked;
    expect(
      farReadProblems([movedTicket!, again!, first!, shotBytes!], TOKEN, second.first),
    ).toEqual(["shot's first read isn't one the gateway was only slow to answer"]);
    const third = retriedLate();
    const [, ticketFirst, bytesFirst, ticketAgain, bytesAgain] = third.asked;
    expect(
      farReadProblems(
        [third.asked[0]!, ticketFirst!, ticketAgain!, bytesFirst!, bytesAgain!],
        TOKEN,
        third.first,
      ),
    ).toEqual(["shot's first read isn't one the gateway was only slow to answer"]);
  });

  it.each<[string, (all: FrontRequest[]) => void, string]>([
    [
      "a cookie",
      (all) => void (all.at(-1)!.cookie = "clawtrate-front=1"),
      "a request carried a cookie",
    ],
    [
      "a bytes request with an Authorization field",
      (all) => void Object.assign(all.at(-1)!, { authorizations: 1, authorization: "Bearer x" }),
      "a bytes request carried an Authorization field",
    ],
    [
      "a ticket with two Authorization fields",
      (all) => void (all[0]!.authorizations = 2),
      "a ticket request didn't carry the device's token in its one Authorization field",
    ],
    [
      "the redirected ticket with another token",
      (all) => void (all[0]!.authorization = "Bearer c29tZW9uZS1lbHNlcw"),
      "a ticket request didn't carry the device's token in its one Authorization field",
    ],
    [
      "the token in an address",
      (all) => void (all.at(-1)!.url += `&ticket=${TOKEN}`),
      "an address held the token",
    ],
    [
      "a request that isn't a GET",
      (all) => void (all[0]!.method = "POST"),
      "a request wasn't a GET",
    ],
  ])("F-557: %s fails, with the tap and without", (_, spoil, problem) => {
    const without = plain();
    spoil(without);
    expect(farReadProblems(without, TOKEN, null)).toEqual([problem]);
    for (const { first, asked: all } of [retried(), retriedLate()]) {
      spoil(all);
      expect(farReadProblems(all, TOKEN, first)).toEqual([problem]);
    }
  });

  it("F-557: no token from the gateway fails", () => {
    expect(farReadProblems(plain(), null, null)).toEqual([
      "the gateway gave this device no token there",
      "a ticket request didn't carry the device's token in its one Authorization field",
    ]);
  });
});
