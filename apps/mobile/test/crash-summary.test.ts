// Invented report bodies only. The summary goes in a public log.
import { expect, it } from "vitest";
import { crashSummary } from "../simulator/harness.ts";

const body = {
  exception: { type: "EXC_CRASH", signal: "SIGABRT" },
  faultingThread: 1,
  threads: [{}, { frames: [{ symbol: "abort" }, { imageIndex: 0 }] }],
  usedImages: [{ name: "Clawtrate" }],
};
const original = { exception: "EXC_CRASH (SIGABRT)", frames: ["abort", "Clawtrate"] };
const code = "A".repeat(20);
const privateText = `Setup code ${code} in /private/example at 0x1234`;

it("#6261: an uncaught native exception names its class and the first five calls behind the throw", () => {
  expect(
    crashSummary({
      ...body,
      asi: {
        "libsystem_c.dylib": ["abort() called"],
        CoreFoundation: [
          `*** Terminating app due to uncaught exception 'NSInvalidArgumentException', reason: '${privateText}'`,
        ],
      },
      lastExceptionBacktrace: [
        "__exceptionPreprocess",
        "objc_exception_throw",
        "+[NSException raise:format:]",
        "__handleUncaughtException",
        "_objc_terminate",
        "__cxa_rethrow",
        "-[SampleView setItems:] 0x1234",
        "Clawtrate.App.run()",
        "facebook::react::callFunction",
        "render",
        "draw",
        "sixth",
      ].map((symbol) => ({ symbol })),
    }),
  ).toEqual({
    exception: "EXC_CRASH (SIGABRT), NSInvalidArgumentException",
    frames: [
      "-[SampleView setItems:]",
      "Clawtrate.App.run()",
      "facebook::react::callFunction",
      "render",
      "draw",
    ],
  });
});

it("#6261: Swift and C++ calls keep their names without revealing their parameters", () => {
  expect(
    crashSummary({
      ...body,
      lastExceptionBacktrace: [
        { symbol: "SampleView.render(_:)" },
        { symbol: "facebook::react::handleError(int)" },
        { symbol: `SampleView.update(${code})` },
        { symbol: "SampleView.load(/private/example)" },
        { symbol: `${code}(int)` },
        { symbol: "a private message(int)" },
        { symbol: "__cxa_throw(void*)" },
      ],
    }).frames,
  ).toEqual(["SampleView.render", "facebook::react::handleError", "SampleView.update"]);
});

it("#6261: a React Native fatal exception names the unhandled JS error without its message", () => {
  expect(
    crashSummary({
      ...body,
      asi: {
        "libc++abi.dylib": ["terminating due to uncaught exception of type NSException"],
        CoreFoundation: [
          `Terminating app due to uncaught exception 'RCTFatalException: Unhandled JS Exception: TypeError: ${privateText}', reason: '${privateText}'`,
        ],
      },
      lastExceptionBacktrace: [
        { symbol: "objc_exception_throw" },
        { symbol: "RCTFatal" },
        { symbol: "-[RCTExceptionsManager reportFatal:stack:exceptionId:]" },
      ],
    }),
  ).toEqual({
    exception: "EXC_CRASH (SIGABRT), RCTFatalException, Unhandled JS Exception, TypeError",
    frames: ["RCTFatal", "-[RCTExceptionsManager reportFatal:stack:exceptionId:]"],
  });
});

it("#6261: unknown exception names and messages stay private, even without a throw stack", () => {
  expect(
    crashSummary({
      ...body,
      asi: {
        CoreFoundation: [
          `uncaught exception '${code}', reason: 'Unhandled JS Exception: ${code}: ${privateText}'`,
        ],
      },
    }),
  ).toEqual({ ...original, exception: "EXC_CRASH (SIGABRT), Unhandled JS Exception" });
});

it("#6261: missing or unusable exception details leave the crashed thread's summary alone", () => {
  for (const fields of [
    {},
    { asi: ["Unhandled JS Exception: TypeError"], lastExceptionBacktrace: [] },
    { asi: "Unhandled JS Exception", lastExceptionBacktrace: { symbol: "wrong" } },
    { asi: { lib: [null, {}, 42, "abort() called"] }, lastExceptionBacktrace: [null, {}, false] },
    {
      asi: { lib: [`uncaught exception '${code}', reason: '${privateText}'`] },
      lastExceptionBacktrace: [
        { symbol: "objc_exception_throw" },
        { symbol: "0x1234" },
        { symbol: "/private/example", imageIndex: 0 },
        { symbol: code },
        { symbol: code.toLowerCase() },
        { symbol: "hidden" + code },
        { symbol: "private\\example" },
        { symbol: "a private message" },
      ],
    },
  ])
    expect(crashSummary({ ...body, ...fields })).toEqual(original);
});
