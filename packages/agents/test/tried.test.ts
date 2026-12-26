// The first number of an agent's version its bots run on: how it is read, and what a Codex later
// than any tried does for a bot that asks before changes. Codex here is a scripted transport.
import { describe, expect, it } from "vitest";
import {
  CodexAdapter,
  untriedLine,
  untriedOf,
  UntriedVersionError,
  type PermissionMode,
} from "../src/index.ts";
import { majorOf, untriedMajor } from "../src/tried.ts";
import { OUR_CHECK, OUR_HOOK } from "./codex/replay.ts";

describe("the first number of a version", () => {
  it.each([
    ["1.19.6", 1],
    ["v2.0.1", 2],
    ["opencode v2.5.1\n", 2],
    ["\u001b[1mopencode\u001b[0m \u001b[2mv2.6.7\u001b[0m\n", 2],
    ["2.0.0-beta.1", 2],
    ["10.0.0", 10],
    ["3", 3],
    ["local", undefined],
    ["", undefined],
    ["a newer version 2.0.0 is out", undefined],
  ])("#5467: of %j is read as %s", (said, major) => {
    expect(majorOf(said)).toBe(major);
  });

  it("#5467: only one later than any tried is untried", () => {
    expect(["0.9.0", "1.99.0", "local"].map((each) => untriedMajor(each, [1]))).toEqual([
      ...[undefined, undefined, undefined],
    ]);
    expect(untriedMajor("2.6.7", [1])).toBe(2);
    expect(untriedMajor("2.6.7", [1, 2])).toBeUndefined();
  });
});

it("#5467: what the person reads names the agent, its number and the bot", () => {
  expect(untriedLine("OpenCode", { major: 2, asks: false }, "Otto")).toBe(
    "Otto can't run on OpenCode 2 yet. Let Otto run on something else.",
  );
  expect(untriedLine("Codex", { major: 1, asks: true }, "Otto")).toBe(
    "Ask before changes doesn't work with Codex 1 yet. Turn it off for Otto, or let Otto run on something else.",
  );
});

it("#5467: what another computer says of one counts only as it should be", () => {
  expect(untriedOf({ major: 2, asks: false, more: 1 })).toEqual({ major: 2, asks: false });
  for (const given of [undefined, null, "2", {}, { major: "2", asks: true }, { major: 2 }])
    expect(untriedOf(given)).toBeUndefined();
  for (const major of [-1, 1.5, Number.NaN])
    expect(untriedOf({ major, asks: true })).toBeUndefined();
});

describe("a Codex later than any tried", () => {
  /** Opens a session of a Codex that calls itself `userAgent`: how it went, and what it was sent. */
  const opening = async (userAgent: string | undefined, permissionMode: PermissionMode) => {
    const sent: string[] = [];
    let stops = 0;
    const adapter = new CodexAdapter({
      version: "0.0.0",
      start: () => {
        let hear = (_frame: unknown): void => {};
        return {
          stop: () => void stops++,
          transport: {
            send(frame) {
              const { id, method } = frame as { id?: number; method: string };
              sent.push(method);
              if (id === undefined) return;
              const results: Record<string, object> = {
                initialize: { userAgent },
                "config/read": { config: {}, layers: [] },
                "hooks/list": { data: [{ hooks: [OUR_HOOK, OUR_CHECK] }] },
              };
              const result = results[method] ?? { thread: { id: "t-1" } };
              queueMicrotask(() => hear({ id, result }));
            },
            onFrame: (listener) => ((hear = listener), () => {}),
            onExit: () => () => {},
          },
        };
      },
    });
    const opened = await adapter
      .openSession({ cwd: "/work", instructions: "Hi", env: {}, permissionMode })
      .then(
        () => "opened",
        (error: unknown) => error,
      );
    return { opened, sent, stops };
  };

  it("#5467: starts no conversation for a bot that asks before changes, and one for any other", async () => {
    const named = "Clawtrate/1.0.0 (Mac OS 26.0; arm64) unknown";
    const asks = await opening(named, "ask");
    expect(asks.opened).toBeInstanceOf(UntriedVersionError);
    expect(asks.opened).toMatchObject({ untried: { major: 1, asks: true } });
    expect(asks.sent).toEqual(["initialize", "initialized"]);
    expect(asks.stops).toBe(1);
    expect((await opening(named, "full-access")).opened).toBe("opened");
  });

  it.each([undefined, "", "Codex", "Clawtrate/next (Linux)"])(
    "#5467: one whose version can't be read (%j) doesn't start for a bot that asks",
    async (userAgent) => {
      const asks = await opening(userAgent, "ask");
      expect(asks.opened).toMatchObject({ needs: "version" });
      expect(asks.sent).not.toContain("thread/start");
      expect((await opening(userAgent, "full-access")).opened).toBe("opened");
    },
  );

  it("#5467: one tried here starts for a bot that asks, whatever follows its first number", async () => {
    for (const version of ["0.180.0", "0.999.0", "0.200.0-alpha.1"])
      expect((await opening(`Clawtrate/${version} (Linux)`, "ask")).opened).toBe("opened");
  });
});
