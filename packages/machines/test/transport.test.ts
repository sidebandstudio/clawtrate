import { describe, expect, it } from "vitest";
import { SSH_QUIET_OPTIONS, SSH_RUN_OPTIONS, SSH_SAFE_OPTIONS } from "../src/transport.ts";

const pairs = (options: readonly string[]) =>
  options.filter((_, at) => options[at - 1] === "-o").map((option) => option.toLowerCase());

describe("the options the transport gives ssh", () => {
  it("never accept a host key, add one, prompt, try a password or share this computer's things", () => {
    expect(pairs(SSH_SAFE_OPTIONS)).toEqual([
      "stricthostkeychecking=yes",
      "updatehostkeys=no",
      "verifyhostkeydns=no",
    ]);
    expect(pairs(SSH_QUIET_OPTIONS)).toEqual([
      "batchmode=yes",
      "passwordauthentication=no",
      "kbdinteractiveauthentication=no",
      "connecttimeout=15",
      "forwardagent=no",
      "forwardx11=no",
      "permitlocalcommand=no",
      "remotecommand=none",
      "controlmaster=no",
      "controlpath=none",
      "loglevel=error",
    ]);
    expect(pairs(SSH_RUN_OPTIONS)).toEqual(["clearallforwardings=yes"]);
    // Each `-o` is followed by its value; nothing else stands alone but `-T`.
    const all = [...SSH_SAFE_OPTIONS, ...SSH_QUIET_OPTIONS, ...SSH_RUN_OPTIONS];
    expect(all.filter((option, at) => option !== "-o" && all[at - 1] !== "-o")).toEqual(["-T"]);
  });
});
