// The gateway's reasons the Computer tab puts behind an "i" (#1243): the whole first sentence,
// without a leading code, and never a sentence that tells a person to run something, has a
// command anywhere in it or names a credential.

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

  it("shows no i when the first sentence has a command anywhere in it, quoted or not", () => {
    // A command later in the sentence, without quotes, and an instruction that doesn't open it.
    expect(
      reasonDetail("The browser is closed, so run openclaw browser start to open it."),
    ).toBeNull();
    expect(reasonDetail("You must run openclaw browser doctor first.")).toBeNull();
    expect(reasonDetail("The profile is locked; pass --force to take it.")).toBeNull();
    expect(reasonDetail("Chrome isn't installed here; sudo apt-get install chromium")).toBeNull();
    // The product's name is not a command.
    expect(reasonDetail("Can't reach the OpenClaw browser control service.")).toBe(
      "Can't reach the OpenClaw browser control service.",
    );
  });

  it("takes the whole first sentence: an abbreviation's full stop does not end it", () => {
    expect(
      reasonDetail(
        "A page that needs a sign-in, e.g. a bank's, can't be opened here. Sign in first.",
      ),
    ).toBe("A page that needs a sign-in, e.g. a bank's, can't be opened here.");
    expect(reasonDetail("لا توجد شاشة متصلة؟ ثم شغّل openclaw")).toBe("لا توجد شاشة متصلة؟");
    // A long sentence is checked whole, then cut: a command past the cut still hides the i.
    const long = `The desktop couldn't start because ${"the display ".repeat(25)}needs openclaw doctor.`;
    expect(reasonDetail(long)).toBeNull();
    const plainLong = `The desktop couldn't start because ${"the display ".repeat(25)}was busy.`;
    expect(reasonDetail(plainLong)!.length).toBeLessThanOrEqual(240);
    expect(reasonDetail(plainLong)!.endsWith("…")).toBe(true);
  });

  it("shows no i when the sentence names a credential with its value", () => {
    expect(
      reasonDetail('The desktop refused the sign-in: password=make-believe-"device"-credential.'),
    ).toBeNull();
    expect(reasonDetail("Unauthorized: Bearer make-believe-credential was refused.")).toBeNull();
    expect(reasonDetail("token: make-believe-credential is not valid.")).toBeNull();
  });

  it("shows no i for a credential label in capitals, checked before the label is taken off", () => {
    expect(reasonDetail("TOKEN: abc123xyz is not valid.")).toBeNull();
    expect(reasonDetail("Error: PASSWORD= hunter-made-up was refused.")).toBeNull();
    // A code that is not a credential's label still comes off, and the reason stays.
    expect(reasonDetail("COMPUTER_HOST_BUSY: The desktop is busy.")).toBe("The desktop is busy.");
  });

  it("ends the first sentence at a full-width mark with no space after it", () => {
    expect(reasonDetail("画面がありません。ゲートウェイを再起動してください。")).toBe(
      "画面がありません。",
    );
    expect(reasonDetail("画面がありません！再起動してください。")).toBe("画面がありません！");
  });

  it("the i says what went wrong and never passes on the gateway's advice", () => {
    expect(reasonDetail("You must restart the gateway.")).toBeNull();
    expect(reasonDetail("You should check the display cable.")).toBeNull();
    expect(reasonDetail("You need to sign in again.")).toBeNull();
    expect(reasonDetail("Please reconnect the display.")).toBeNull();
    expect(reasonDetail("Try again in a minute.")).toBeNull();
    expect(reasonDetail("Restart the gateway.")).toBeNull();
    expect(reasonDetail("Reconnect the display, then prepare it again.")).toBeNull();
    // A plain description keeps its "i".
    expect(reasonDetail("No display is attached.")).toBe("No display is attached.");
    expect(reasonDetail("Your display was disconnected.")).toBe("Your display was disconnected.");
  });

  it("shows no i for advice after an introductory phrase, or a shell command anywhere (#1296)", () => {
    expect(reasonDetail("To fix this, restart the gateway.")).toBeNull();
    expect(reasonDetail("If this persists, contact your administrator.")).toBeNull();
    expect(reasonDetail("In that case, try again in a minute.")).toBeNull();
    expect(reasonDetail("If this persists, you can reconnect the display.")).toBeNull();
    expect(reasonDetail("The display was lost, and you should sign in again.")).toBeNull();
    expect(reasonDetail("The display was lost; then wait a minute.")).toBeNull();
    expect(reasonDetail("To fix this, export FOO=bar.")).toBeNull();
    expect(reasonDetail("The display needs DISPLAY=:99 to start.")).toBeNull();
    expect(reasonDetail("The display needs export DISPLAY first.")).toBeNull();
    expect(reasonDetail("The display needs /usr/bin/Xvfb -screen 0 to start.")).toBeNull();
    // A plain description keeps its "i", a word that could be advice used as a name included.
    expect(reasonDetail("No display is attached.")).toBe("No display is attached.");
    expect(reasonDetail("When the display slept, the browser closed.")).toBe(
      "When the display slept, the browser closed.",
    );
    expect(reasonDetail("Update failed.")).toBe("Update failed.");
    expect(reasonDetail("Sign-in expired for this page.")).toBe("Sign-in expired for this page.");
    expect(reasonDetail("The page is locked, so you can't use it here.")).toBe(
      "The page is locked, so you can't use it here.",
    );
    // An adjective, not a name: still advice.
    expect(reasonDetail("Restart failed services first.")).toBeNull();
  });

  it("shows no i for advice after a compound joining word, or a joining word with no mark before it", () => {
    expect(reasonDetail("The display was lost, and then reconnect the display.")).toBeNull();
    expect(reasonDetail("The page may still be loading, or else retry in a minute.")).toBeNull();
    expect(reasonDetail("The display was lost so reconnect the display.")).toBeNull();
    expect(reasonDetail("The browser closed and then wait a minute.")).toBeNull();
    // Please, or you must, should or need, is advice wherever it stands, with no clause of its own.
    expect(reasonDetail("The browser closed please retry.")).toBeNull();
    expect(reasonDetail("The browser closed because you must sign in again.")).toBeNull();
    // A description joined the same way keeps its "i".
    expect(reasonDetail("The display closed, and then the browser stopped.")).toBe(
      "The display closed, and then the browser stopped.",
    );
    expect(reasonDetail("The page is locked so you can't use it here.")).toBe(
      "The page is locked so you can't use it here.",
    );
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
