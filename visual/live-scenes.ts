// The live conversation's fixture scenes, with what shows once each is
// ready and the parity rows it illustrates. Shared by the baseline and the
// legibility checks.
import { expect, type Page } from "@playwright/test";
import { paintedFinal } from "./fixture.ts";

/** Each scene, and what shows once it is ready. */
export const LIVE_VIEWS: Array<{
  scene: string;
  rows: string;
  /** More of the fixture's address, after the scene's. */
  query?: string;
  ready: (page: Page) => Promise<void>;
}> = [
  {
    scene: "main",
    rows: "F-456",
    // A device that reads; this Mac's engine lets its owner write.
    query: "&access=read",
    ready: (page) => expect(page.getByTestId("access-bar")).toContainText("Read-only."),
  },
  {
    scene: "access-asking",
    rows: "F-456",
    ready: (page) => expect(page.getByTestId("access-bar")).toContainText("Asking the gateway"),
  },
  {
    scene: "access-requested",
    rows: "F-456",
    ready: (page) =>
      expect(page.getByTestId("access-bar")).toContainText("Waiting for the gateway's owner"),
  },
  {
    scene: "access-denied",
    rows: "F-456",
    ready: (page) => expect(page.getByTestId("access-bar")).toContainText("denied"),
  },
  {
    scene: "access-expired",
    rows: "F-456",
    ready: (page) => expect(page.getByTestId("access-bar")).toContainText("expired"),
  },
  {
    scene: "access-error",
    rows: "F-456",
    ready: (page) =>
      expect(page.getByTestId("access-bar")).toContainText("Couldn't send the request"),
  },
  {
    scene: "access-granted",
    rows: "F-456",
    ready: (page) => expect(page.getByTestId("status-strip")).toContainText("Access granted"),
  },
  {
    scene: "steer-no-reply",
    rows: "F-616",
    ready: (page) =>
      expect(page.getByTestId("no-reply")).toHaveText("Otto finished without replying."),
  },
  {
    scene: "read-wait",
    rows: "F-086",
    ready: (page) => expect(page.getByTestId("status-line")).toContainText("Waiting for an answer"),
  },
  {
    scene: "run-stopped-timeouts",
    query: "&gateway=on",
    rows: "F-101",
    ready: (page) => expect(page.getByTestId("stop-note")).toContainText("got no answer"),
  },
  {
    scene: "run-stopped-with",
    query: "&gateway=on",
    rows: "F-298 F-296 F-297",
    ready: (page) => expect(page.getByTestId("stopped-with")).toBeVisible(),
  },
  {
    scene: "run-stopped-follow-up",
    query: "&gateway=on",
    rows: "F-296 F-298",
    ready: (page) =>
      expect(page.getByTestId("stop-note").last()).toContainText(
        "The gateway started this turn on its own",
      ),
  },
  {
    scene: "message-actions",
    rows: "F-283 F-067",
    ready: (page) => expect(page.getByTestId("reactions")).toBeVisible(),
  },
  {
    scene: "message-actions-read",
    rows: "F-283",
    ready: (page) => expect(page.getByTestId("reactions")).toBeVisible(),
  },
  {
    scene: "composer",
    rows: "F-068",
    ready: (page) => expect(page.getByTestId("composer-input")).toBeVisible(),
  },
  {
    scene: "run-thinking",
    rows: "F-081 F-085",
    ready: (page) => expect(page.getByTestId("status-line")).toContainText("Thinking"),
  },
  {
    scene: "run-reasoning",
    rows: "F-529",
    // The thinking under the status line shows with "Show thinking" on (F-551).
    query: "&thinking=show",
    ready: (page) => expect(page.getByTestId("status-thought")).toContainText("transcode cache"),
  },
  {
    scene: "run-working",
    rows: "F-082 F-086",
    ready: (page) => expect(page.getByTestId("status-line")).toContainText("Reading"),
  },
  {
    scene: "run-streaming",
    rows: "F-095 F-433",
    ready: (page) => expect(page.getByTestId("live-turn")).toBeVisible(),
  },
  {
    scene: "run-quiet",
    query: "&gateway=on",
    rows: "F-642",
    // Opened while its run goes on: counted from the newest time its history read gives (F-642).
    ready: (page) =>
      expect(page.getByTestId("status-nothing-new")).toHaveText("· nothing new for 3 min"),
  },
  {
    scene: "run-waiting",
    rows: "F-292",
    ready: (page) => expect(page.getByTestId("needs-you")).toBeVisible(),
  },
  {
    scene: "run-question",
    rows: "F-468",
    // On the engine a message sent while the question waits goes into the turn at once.
    ready: (page) => expect(page.getByTestId("steer-waiting")).toBeVisible(),
  },
  {
    scene: "run-queued",
    rows: "F-061 F-096 F-280 F-281",
    ready: (page) => expect(page.getByTestId("shelf-row")).toContainText("Sends when it's done"),
  },
  {
    scene: "run-stopping",
    rows: "F-097 F-421",
    ready: (page) => expect(page.getByTestId("status-line")).toContainText("Stopping…"),
  },
  {
    scene: "run-stopped",
    rows: "F-097 F-299 F-433",
    ready: (page) => expect(page.getByTestId("stop-note")).toBeVisible(),
  },
  {
    scene: "run-stopped-elsewhere",
    query: "&gateway=on",
    rows: "F-097",
    ready: (page) =>
      expect(page.getByTestId("stop-note")).toContainText("with no local Stop confirmed."),
  },
  {
    scene: "run-finished-before-stop",
    query: "&gateway=on",
    rows: "F-419",
    ready: (page) => expect(page.getByTestId("stop-note")).toContainText("Finished before Stop"),
  },
  {
    scene: "not-run-api-key",
    query: "&gateway=on",
    rows: "F-480",
    ready: (page) => expect(page.getByTestId("turn-error")).toContainText("Change account"),
  },
  {
    scene: "not-run-other",
    query: "&gateway=on",
    rows: "F-480",
    ready: (page) =>
      expect(page.getByTestId("turn-error")).toContainText(
        "The gateway's reason is under Details.",
      ),
  },
  {
    scene: "not-run-setting-up",
    query: "&gateway=on",
    rows: "F-480",
    ready: (page) =>
      expect(page.getByTestId("turn-error")).toContainText(
        "The gateway was still setting up this task, so this message didn't run. Try again.",
      ),
  },
  {
    scene: "not-run-files-gone",
    rows: "F-480",
    ready: (page) =>
      expect(page.getByTestId("turn-error")).toContainText(
        "This device can no longer resend the files. To try again, attach them to a new message.",
      ),
  },
  {
    scene: "not-run-computer-use",
    rows: "F-480",
    ready: (page) =>
      expect(page.getByTestId("turn-error")).toContainText("This sometimes clears by itself."),
  },
  {
    scene: "not-run-computer-use-repeat",
    rows: "F-480",
    ready: (page) =>
      expect(
        page.getByRole("button", { name: "Turn off Computer Use on this gateway" }),
      ).toBeVisible(),
  },
  {
    scene: "not-run-computer-use-off",
    rows: "F-480",
    ready: (page) => expect(page.getByRole("button", { name: "Put back" })).toBeVisible(),
  },
  {
    scene: "not-run-computer-use-off-request",
    rows: "F-480",
    ready: (page) =>
      expect(
        page.locator('[data-testid="turn-error"][data-run="run-live"]').getByRole("button", {
          name: "Details",
        }),
      ).toBeVisible(),
  },
  {
    scene: "not-run-computer-use-unreceipted",
    rows: "F-480",
    ready: (page) => expect(page.getByRole("button", { name: "Turn it back on" })).toBeVisible(),
  },
  {
    scene: "not-run-computer-use-unreceipted-access",
    rows: "F-480",
    ready: (page) =>
      expect(
        page
          .getByTestId("turn-error")
          .getByText("A device with full control of the gateway can turn it back on.", {
            exact: true,
          }),
      ).toBeVisible(),
  },
  {
    scene: "not-run-computer-use-access",
    rows: "F-480",
    ready: (page) =>
      expect(
        page
          .getByTestId("turn-error")
          .filter({ hasText: "Turning off Computer Use needs full control of the gateway." }),
      ).toBeVisible(),
  },
  {
    scene: "not-started",
    query: "&gateway=on",
    rows: "",
    ready: (page) => expect(page.getByTestId("turn-error")).toContainText("didn't start a run"),
  },
  {
    scene: "run-failed",
    rows: "F-102 F-433",
    ready: (page) => expect(page.getByTestId("turn-error")).toBeVisible(),
  },
  {
    scene: "run-too-long",
    rows: "#4332",
    ready: (page) =>
      expect(page.getByTestId("turn-error")).toContainText("This conversation got too long for"),
  },
  {
    scene: "run-rules-not-held",
    query: "&access=admin",
    rows: "#4320",
    ready: (page) =>
      expect(
        page.getByTestId("turn-error").getByRole("button", { name: "Open Rules" }),
      ).toBeVisible(),
  },
  {
    scene: "run-rules-not-checked",
    query: "&access=admin",
    rows: "#4320",
    ready: (page) =>
      expect(
        page.getByTestId("turn-error").getByRole("button", { name: "Open Rules" }),
      ).toBeVisible(),
  },
  {
    scene: "run-turn-limit",
    rows: "F-100",
    ready: (page) =>
      expect(page.getByTestId("turn-error")).toContainText("turn reached the time limit"),
  },
  {
    scene: "stop-failed",
    query: "&gateway=on",
    rows: "F-103",
    ready: (page) => expect(page.getByRole("alert")).toContainText("Couldn't stop Otto."),
  },
  {
    scene: "send-failed",
    query: "&gateway=on",
    rows: "F-075",
    ready: (page) => expect(page.getByTestId("outgoing")).toContainText("Failed to send"),
  },
  {
    scene: "stopped-not-sent",
    query: "&gateway=on",
    rows: "F-468",
    ready: (page) => expect(page.getByTestId("shelf-row")).toContainText("Not sent"),
  },
  {
    scene: "not-sent-stopped-before-it-ran",
    query: "&gateway=on",
    rows: "F-468",
    ready: (page) =>
      expect(page.getByTestId("shelf-row")).toContainText("Stopped before it reached the bot."),
  },
  {
    scene: "not-sent-another-gateway",
    query: "&gateway=on",
    rows: "F-480",
    ready: (page) =>
      expect(page.getByTestId("shelf-row")).toContainText("It was written for another gateway"),
  },
  {
    scene: "not-sent-files-unavailable",
    query: "&gateway=on",
    rows: "F-480",
    ready: (page) =>
      expect(page.getByTestId("shelf-row")).toContainText(
        "Clawtrate couldn't tell which gateway its files were for",
      ),
  },
  {
    scene: "queued-refused",
    query: "&gateway=on",
    rows: "F-061",
    // The one refused start on the shelf, and the frame final around it.
    ready: async (page) => {
      await expect(page.getByTestId("shelf-row")).toHaveCount(1);
      await expect(page.getByTestId("shelf-row")).toContainText("Couldn't start");
      await paintedFinal(page);
    },
  },
  {
    scene: "send-unknown",
    query: "&gateway=on",
    rows: "F-075",
    ready: (page) =>
      expect(page.getByTestId("outgoing")).toContainText(
        "Not known whether the gateway received it",
      ),
  },
  {
    scene: "offline-send",
    query: "&gateway=on",
    rows: "F-287 F-104",
    ready: (page) =>
      expect(page.getByTestId("outgoing").last()).toContainText("Sends when reconnected"),
  },
];
