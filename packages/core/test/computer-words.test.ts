// The gateway's reasons the Computer tab puts behind an "i" (#1243): the first sentence only,
// without a leading code, and never a sentence that tells a person to run something.

import { describe, expect, it } from "vitest";
import {
  browserFailedLine,
  nothingBody,
  nothingTitle,
  prepareFailedLine,
  reasonDetail,
  timesLine,
} from "../src/computer-words.ts";

describe('a gateway\'s reason behind an "i" (#1243)', () => {
  it("keeps the first sentence and drops what follows, a terminal command included", () => {
    expect(
      reasonDetail(
        "Can't reach the OpenClaw browser control service. Run `openclaw browser doctor` and check the Gateway logs. (timeout)",
      ),
    ).toBe("Can't reach the OpenClaw browser control service.");
    expect(reasonDetail("No display is attached.")).toBe("No display is attached.");
    expect(reasonDetail("no display")).toBe("no display");
    expect(reasonDetail("first line\nsecond line")).toBe("first line");
  });

  it("drops a leading code", () => {
    expect(reasonDetail("COMPUTER_DRIVER_UNAVAILABLE: Gateway computer generation is closed")).toBe(
      "Gateway computer generation is closed",
    );
    expect(reasonDetail("Error: DESKTOP_START_FAILED: The display didn't start. Try later.")).toBe(
      "The display didn't start.",
    );
  });

  it("shows nothing when the first sentence tells a person to run something or names a command", () => {
    expect(reasonDetail("Run `openclaw browser doctor` and check the Gateway logs.")).toBeNull();
    expect(reasonDetail("Restart the gateway to try again.")).toBeNull();
    expect(reasonDetail("Please install Chrome first.")).toBeNull();
    expect(reasonDetail("The browser failed: see `openclaw logs`.")).toBeNull();
    expect(reasonDetail("ERR_CODE: Run the setup again.")).toBeNull();
  });

  it("shows nothing for no reason", () => {
    expect(reasonDetail(null)).toBeNull();
    expect(reasonDetail("")).toBeNull();
    expect(reasonDetail("   ")).toBeNull();
  });

  it("says each state in the approved words", () => {
    expect(browserFailedLine("Juniper")).toBe("Juniper couldn't use the browser.");
    expect(nothingTitle).toBe("Nothing to show yet");
    expect(nothingBody("Juniper")).toBe(
      "When Juniper uses the browser or runs a command in this task, it shows here.",
    );
    expect(timesLine(4)).toBe("4 times");
    expect(prepareFailedLine).toBe("Couldn't prepare the gateway's desktop.");
  });
});
