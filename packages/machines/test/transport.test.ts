import { describe, expect, it } from "vitest";
import {
  SSH_CHECK_OPTIONS,
  SSH_FORWARD_OPTIONS,
  SSH_QUIET_OPTIONS,
  SSH_RUN_OPTIONS,
  SSH_SAFE_OPTIONS,
  SSH_STREAM_OPTIONS,
} from "../src/transport.ts";

const pairs = (options: readonly string[]) =>
  options.filter((_, at) => options[at - 1] === "-o").map((option) => option.toLowerCase());

describe("the options the transport gives ssh", () => {
  it("never accept a host key, add one, prompt, try a password or share this computer's things", () => {
    expect(pairs(SSH_SAFE_OPTIONS)).toEqual([
      "stricthostkeychecking=yes",
      "updatehostkeys=no",
      "verifyhostkeydns=no",
      "nohostauthenticationforlocalhost=no",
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
    // Only a call that listens for Tailscale's check lets its banner through.
    expect(pairs(SSH_CHECK_OPTIONS)).toEqual(["loglevel=info"]);
    expect(pairs(SSH_FORWARD_OPTIONS)).toEqual(["exitonforwardfailure=yes"]);
    expect(pairs(SSH_STREAM_OPTIONS)).toEqual([
      "clearallforwardings=yes",
      "exitonforwardfailure=yes",
      "stdinnull=no",
      "forkafterauthentication=no",
    ]);
    // Each `-o` is followed by its value; nothing else stands alone but `-T` and `-N`.
    const all = [
      ...SSH_SAFE_OPTIONS,
      ...SSH_QUIET_OPTIONS,
      ...SSH_RUN_OPTIONS,
      ...SSH_FORWARD_OPTIONS,
      ...SSH_STREAM_OPTIONS,
    ];
    expect(all.filter((option, at) => option !== "-o" && all[at - 1] !== "-o")).toEqual([
      "-T",
      "-N",
    ]);
  });

  it("check the key on this computer's own addresses too, on every run and every forward", () => {
    // The two argument lists as the contract gives them, before `-L`, `--` and the name.
    const run = [...SSH_SAFE_OPTIONS, ...SSH_QUIET_OPTIONS, ...SSH_RUN_OPTIONS];
    const forward = [...SSH_SAFE_OPTIONS, ...SSH_QUIET_OPTIONS, ...SSH_FORWARD_OPTIONS];
    for (const list of [run, forward]) {
      expect(pairs(list)).toContain("nohostauthenticationforlocalhost=no");
      expect(pairs(list)).toContain("stricthostkeychecking=yes");
    }
  });
});
