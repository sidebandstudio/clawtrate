import { describe, expect, it } from "vitest";
import { SSH_QUIET_OPTIONS, SSH_SAFE_OPTIONS } from "../src/transport.ts";

const pairs = (options: readonly string[]) =>
  options.filter((_, at) => options[at - 1] === "-o").map((option) => option.toLowerCase());

describe("the options the transport gives ssh", () => {
  it("never accept a host key, add one, prompt or try a password", () => {
    const all = [...SSH_SAFE_OPTIONS, ...SSH_QUIET_OPTIONS];
    expect(pairs(all)).toEqual(
      expect.arrayContaining([
        "stricthostkeychecking=yes",
        "updatehostkeys=no",
        "batchmode=yes",
        "passwordauthentication=no",
        "kbdinteractiveauthentication=no",
      ]),
    );
    // Each `-o` is followed by its value; nothing else stands alone but `-T`.
    expect(all.filter((option, at) => option !== "-o" && all[at - 1] !== "-o")).toEqual(["-T"]);
    expect(
      pairs(all).some((pair) => /accept-new|=no$/.test(pair) && pair.startsWith("strict")),
    ).toBe(false);
  });
});
