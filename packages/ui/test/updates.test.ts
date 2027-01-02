import {
  initialState,
  noDesktopUpdates,
  type ClawtrateBridge,
  type DesktopUpdateFailure,
  type DesktopUpdateSnapshot,
  type DesktopUpdateState,
  type FailedUpdateTry,
  type UpdateTrack,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { filledUpdate, shownUpdateAction, Updates, showUpdateFooter } from "../src/Updates.tsx";
import { UpdateButton } from "../src/TitleBar.tsx";
import { updateEntry } from "../src/update-entry.ts";
import { versionLabel } from "../src/version-label.ts";
import {
  attemptLine,
  chatStillSending,
  cleanupLine,
  inspectionFailureDetails,
  inspectionFailureLine,
  needsRoomLine,
} from "../src/update-restart.ts";

const snapshot: DesktopUpdateSnapshot = {
  runningVersion: "1.0.0",
  runningTrack: "stable",
  selectedTrack: "stable",
  tracks: [
    { track: "stable", source: "stable.example" },
    { track: "nightly", source: "beta.example" },
  ],
  revision: 1,
  lastCheck: null,
  pendingTrack: null,
  preferenceIssue: null,
  state: { kind: "not-checked" },
  lastAttempt: null,
  install: { kind: "unavailable-in-this-build", reason: "no-verified-download" },
};
/** Not on the engine: its update says nothing on this page. */
const withBridge = (children: ReturnType<typeof createElement>) =>
  createElement(BridgeProvider, {
    bridge: {
      getState: () => initialState,
      subscribe: () => () => {},
    } as unknown as ClawtrateBridge,
    children,
  });
const idleReading = {
  host: noDesktopUpdates,
  localChoice: null,
  computer: { name: "this Mac", own: true },
  working: false,
  message: null,
  retryRead: async () => {},
  chooseTrack: async () => {},
  check: async () => {},
  restart: async () => {},
  download: async () => {},
  setBackgroundDownload: async () => {},
  setIdleInstall: async () => {},
  moveToApplications: async () => {},
};

function render(
  state: DesktopUpdateState,
  extra: Partial<DesktopUpdateSnapshot> = {},
  pending: UpdateTrack | null = null,
  onOpenSending: (() => void) | null = null,
  device?: string,
) {
  const s = { ...snapshot, ...extra, state };
  const html = renderToStaticMarkup(
    withBridge(
      createElement(Updates, {
        pending: pending ?? s.pendingTrack,
        snapshot: s,
        ...idleReading,
        onOpenSending,
        device,
      }),
    ),
  ).replaceAll("&#x27;", "'");
  return {
    html,
    actions: [...html.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]),
    footer: showUpdateFooter(s, pending ?? s.pendingTrack),
  };
}
const cases: Array<[DesktopUpdateState, string, string[], boolean]> = [
  [{ kind: "not-checked" }, "Not checked yet.", ["Check for updates"], false],
  [{ kind: "checking" }, "Checking stable.example…", [], false],
  [{ kind: "nothing-newer" }, "Up to date.", ["Check for updates"], false],
  [
    { kind: "offered", version: "1.1.0", releaseDate: "2026-10-01", offerId: "opaque" },
    "Clawtrate 1.1.0 is available.",
    ["Download"],
    true,
  ],
  [
    { kind: "downloading", version: "1.1.0", received: 12_345_678, expected: 98_765_432 },
    "Downloading Clawtrate 1.1.0… 11.7 MB of 94.2 MB",
    [],
    true,
  ],
  [
    { kind: "verified", offerId: "opaque", version: "1.1.0", size: 100 },
    "Clawtrate 1.1.0 is downloaded and checked. It can't be installed from this screen.",
    [],
    true,
  ],
  // A definite refusal leaves nothing pending, so the person can check again.
  [
    { kind: "handoff-failed", version: "1.1.0", reason: "mac-updater-refused" },
    "The macOS updater refused the update before receiving it. Nothing was installed.",
    ["Check for updates"],
    true,
  ],
  [
    { kind: "handoff-failed", version: "1.1.0", reason: "installer-failed" },
    "Couldn't hand the update to the installer.",
    ["Check for updates"],
    true,
  ],
  [
    { kind: "handoff-unconfirmed", version: "1.1.0", offerId: "opaque" },
    "Clawtrate couldn't confirm that the macOS updater accepted the update.",
    [],
    true,
  ],
];
it.each(cases)(
  "F-231 F-030: shows the host reading %j and its actions",
  (state, line, actions, footer) => {
    const result = render(state);
    expect(result.html).toContain(line);
    expect(result.actions).toEqual(actions);
    expect(result.footer).toBe(footer);
  },
);
const failures = {
  "development-build": "A development build. It doesn't update itself.",
  "not-configured": "This copy can't check for updates: no update source is set up for it.",
  "no-updater": "This copy can't check for updates: no update source is set up for it.",
  "no-file-for-this-system": "The update source has no file for this system.",
  "invalid-version": "This build can't check for updates.",
  "unsupported-system": "This build can't check for updates on this system.",
  "artifact-changed": null,
  unreachable: null,
  "timed-out": null,
  "proxy-sign-in":
    "Couldn't check for updates. The proxy on this computer asks for a sign-in, which Clawtrate can't do.",
  "proxy-refused": "Couldn't check for updates. The proxy on this computer refused the connection.",
  "proxy-unreachable": "Couldn't check for updates. The proxy set on this computer didn't answer.",
  "proxy-unsupported":
    "Couldn't check for updates. Clawtrate can't use the kind of proxy set on this computer.",
  "certificate-refused":
    "Couldn't check for updates. The connection to the update source couldn't be verified.",
  "http-status": null,
  "address-refused": null,
  "redirect-refused": null,
  "too-large": null,
  "malformed-feed": null,
  "feed-signature-refused": null,
  "wrong-track": null,
  "size-mismatch": null,
  "hash-mismatch": null,
  "write-failed": null,
} satisfies Record<DesktopUpdateFailure, string | null>;
it.each(Object.keys(failures) as DesktopUpdateFailure[])(
  "F-231 F-030: explains %s and offers only the matching action",
  (reason) => {
    const result = render({ kind: "failed", stage: "check", reason });
    const unsupported = [
      "development-build",
      "not-configured",
      "no-updater",
      "invalid-version",
      "unsupported-system",
    ].includes(reason);
    expect(result.html).toContain(failures[reason] ?? "Couldn't check for updates.");
    expect(result.actions).toEqual(
      unsupported ? [] : [reason === "no-file-for-this-system" ? "Check for updates" : "Try again"],
    );
    expect(result.footer).toBe(!unsupported);
    if (unsupported) expect(result.html).not.toContain("radio");
    else {
      const dl = render({ kind: "failed", stage: "download", reason });
      const downloadErrors: Partial<Record<DesktopUpdateFailure, string>> = {
        "hash-mismatch": "The downloaded file doesn't match the update source.",
        "size-mismatch": "The downloaded file doesn't match the update source.",
        "artifact-changed": "Couldn't verify the saved update again.",
        "write-failed": "Couldn't save the update on this device.",
      };
      expect(dl.html).toContain(downloadErrors[reason] ?? "Couldn't download the update.");
      expect(dl.actions).toEqual(["Check for updates"]);
      expect(dl.footer).toBe(true);
    }
  },
);
const PROXY_LINES = [
  [
    "proxy-sign-in",
    (here: string) => `The proxy on ${here} asks for a sign-in, which Clawtrate can't do.`,
  ],
  ["proxy-refused", (here: string) => `The proxy on ${here} refused the connection.`],
  ["proxy-unreachable", (here: string) => `The proxy set on ${here} didn't answer.`],
  ["proxy-unsupported", (here: string) => `Clawtrate can't use the kind of proxy set on ${here}.`],
] as const;
const BY_BROWSER = " You can download the new version in your browser.";
const NO_WAY_BY_HAND =
  /Open download page|download\/windows|Install the update yourself|download the new|in your browser/i;
it.each(PROXY_LINES)(
  "#8656: a check or a download that fails with %s says why, and has the installer on Windows",
  (reason, why) => {
    for (const stage of ["check", "download"] as const) {
      const state = { kind: "failed", stage, reason } as const;
      const failed =
        stage === "check" ? "Couldn't check for updates." : "Couldn't download the update.";
      const again = stage === "check" ? "Try again" : "Check for updates";
      const windows = render(state, {}, null, null, "Windows");
      expect(windows.html).toContain(
        `${failed} ${why("this PC")}${reason === "proxy-sign-in" && stage === "download" ? BY_BROWSER : ""}<`,
      );
      expect(windows.html).toContain("Install the update yourself");
      expect(windows.html).toContain('href="https://clawtrate.dev/download/windows/"');
      expect(windows.html.match(/data-variant="primary"/g)).toHaveLength(1);
      expect(windows.actions).toEqual([again]);
      expect(shownUpdateAction({ ...snapshot, state }, null, true)).toBe("Open download page");
      // Nothing to download from here, so no words about it either.
      for (const [device, here] of [
        ["Mac", "this Mac"],
        ["Linux", "this computer"],
        [undefined, "this computer"],
      ] as const) {
        const { html, actions } = render(state, {}, null, null, device);
        expect(html).toContain(`${failed} ${why(here)}<`);
        expect(html).not.toMatch(NO_WAY_BY_HAND);
        expect(actions).toEqual([again]);
      }
    }
  },
);
it("#8656: other failed checks on Windows have no installer beside them", () => {
  for (const reason of ["unreachable", "timed-out", "http-status", "malformed-feed"] as const)
    expect(
      render({ kind: "failed", stage: "check", reason }, {}, null, null, "Windows").html,
    ).not.toMatch(NO_WAY_BY_HAND);
});
it("#8656: a download that fails with unreachable on Windows has the installer beside it", () => {
  const state = { kind: "failed", stage: "download", reason: "unreachable" } as const;
  const { html } = render(state, {}, null, null, "Windows");
  expect(html).toContain("Couldn't download the update.<");
  expect(html).toContain("Install the update yourself");
  expect(html).toContain("Open download page");
});
it("#8656: a connection that couldn't be verified sends nobody to fetch an installer", () => {
  const why = " The connection to the update source couldn't be verified.";
  const installs = [
    snapshot.install,
    ...(["windows-all-users", "windows-folder-quote", "windows-registration-failed"] as const).map(
      (reason) => ({ kind: "unavailable-in-this-build", reason }) as const,
    ),
  ];
  const other = {
    version: "1.1.0",
    track: "stable",
    state: { kind: "failed", stage: "download", reason: "write-failed" },
  } as const;
  for (const stage of ["check", "download"] as const) {
    const state = { kind: "failed", stage, reason: "certificate-refused" } as const;
    const failed =
      stage === "check" ? "Couldn't check for updates." : "Couldn't download the update.";
    for (const device of ["Windows", "Mac"])
      for (const install of installs)
        // Nor does another failed try that still stands beside it.
        for (const tried of [{}, { lastFailure: other }]) {
          const { html } = render(state, { install, ...tried }, null, null, device);
          expect(html).toContain(failed + why + "<");
          expect(html).not.toMatch(NO_WAY_BY_HAND);
          expect(shownUpdateAction({ ...snapshot, install, ...tried, state }, null, true)).toBe(
            stage === "check" ? "Try again" : "Check for updates",
          );
        }
  }
  // The same beside a later offer, while the page still says why the last try failed.
  const lastFailure = {
    version: "1.1.0",
    track: "stable",
    state: { kind: "failed", stage: "download", reason: "certificate-refused" },
  } as const;
  const offer = {
    kind: "offered",
    version: "1.1.0",
    releaseDate: "2026-10-01",
    offerId: "opaque",
  } as const;
  const { html } = render(offer, { lastFailure }, null, null, "Windows");
  expect(html).toContain(`Clawtrate 1.1.0 wasn't installed. Couldn't download the update.${why}`);
  expect(html).not.toMatch(NO_WAY_BY_HAND);
});
it("F-231: names the running and selected tracks and shows choices only with two sources", () => {
  const one = render({ kind: "not-checked" }, { tracks: snapshot.tracks.slice(0, 1) });
  expect(one.html).not.toContain("radio");
  expect(one.html).toContain("This copy is a Stable build.");
  const two = render({ kind: "nothing-newer" }, { selectedTrack: "nightly" });
  expect(two.html).toContain("Update track");
  expect(two.html).toContain("No newer Beta build was offered. Clawtrate 1.0.0 is still running.");
  expect(two.html).toContain("Checks beta.example for a newer build.");
  expect(
    render({ kind: "not-checked" }, { tracks: snapshot.tracks.slice(1), selectedTrack: "nightly" })
      .html,
  ).toContain("The next check asks the Beta source.");
});

it("F-231: names the host it checks, but not as where a download comes from", () => {
  // A Beta download starts at GitHub, not at the feed's host.
  const offered = render(
    { kind: "offered", version: "1.1.0", releaseDate: "2026-10-01", offerId: "opaque" },
    { selectedTrack: "nightly" },
  );
  // A three-number Beta build names Beta beside its number (F-561).
  expect(offered.html).toContain("Clawtrate Beta · 1.1.0 is available.");
  expect(offered.html).not.toContain("beta.example");
});

it.each([
  ["attempt-not-read", "Couldn't read the last update attempt."],
  ["preferences-not-read", "Couldn't read the saved update settings."],
  ["last-check-not-saved", "Couldn't save the time of the last check."],
  ["update-folder-unavailable", "Couldn't prepare update storage on this device."],
  ["track-not-saved", "Couldn't save the track. Stable is still selected."],
] as const)(
  "F-231 F-030: shows %s independently of the release result",
  (preferenceIssue, line) => {
    const r = render(
      { kind: "nothing-newer" },
      { preferenceIssue, lastCheck: { track: "stable", readAt: "2026-11-16T22:41:00Z" } },
    );
    expect(r.html).toContain(line);
    // The screen's own locale call, so the test holds under any system locale (#2359).
    const time = new Date("2026-11-16T22:41:00Z").toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    expect(r.html).toContain(`Up to date. Checked at ${time}.`);
    expect(r.footer).toBe(false);
  },
);
it.each([
  ["nightly", "2026-11-16T22:41:00Z"],
  ["stable", "invalid"],
] as const)("F-231: ignores an inapplicable last check %s %s", (track, readAt) => {
  expect(render({ kind: "nothing-newer" }, { lastCheck: { track, readAt } }).html).not.toContain(
    "Checked at",
  );
});
it("F-231: announces download milestones while the line says how much has arrived in MB", () => {
  const download = (received: number) =>
    render({ kind: "downloading", version: "2.0.0", received, expected: 1000 }).html;
  expect(download(110)).toContain('role="status">Downloading Clawtrate 2.0.0… 10%');
  expect(download(119)).toContain('role="status">Downloading Clawtrate 2.0.0… 10%');
  const line = (received: number) =>
    render({ kind: "downloading", version: "2.0.0", received, expected: 98_765_432 }).html;
  expect(line(0)).toContain("Downloading Clawtrate 2.0.0… 0.0 MB of 94.2 MB");
  expect(line(12_345_678)).toContain("11.7 MB of 94.2 MB");
  expect(line(12_400_000)).toContain("11.8 MB of 94.2 MB");
  expect(line(12_500_000)).toContain("11.9 MB of 94.2 MB");
  expect(line(12_345_678)).not.toContain("bytes");
  // Short of its last byte, it never reads as its whole size (or more).
  expect(line(98_765_431)).toContain("94.1 MB of 94.2 MB");
  const whole = 120 * 1_048_576;
  expect(
    render({ kind: "downloading", version: "2.0.0", received: whole - 1, expected: whole }).html,
  ).toContain("119.9 MB of 120.0 MB");
  for (const bytes of [1000, 1001]) {
    const html = download(bytes);
    const checking = "Checking the downloaded update for Clawtrate 2.0.0…";
    expect(html).toContain('data-testid="update-line">' + checking);
    expect(html).toContain('role="status">' + checking);
    expect(html).not.toMatch(/Downloading|<progress|100%/);
  }
  expect(download(200)).toContain('role="status">Downloading Clawtrate 2.0.0… 20%');
});

it("F-231 F-030: a pending choice hides the retired offer, action and source", () => {
  const result = render(
    { kind: "offered", offerId: "retired", version: "2.0.0", releaseDate: "2026-11-01" },
    { pendingTrack: "nightly" },
  );
  expect(result.html).toContain("Saving Beta as the update track…");
  expect(result.html).toContain("Not checked yet.");
  expect(result.html).not.toMatch(/stable.example|2.0.0/);
  expect(result.actions).toEqual([]);
  expect(result.footer).toBe(false);
});

const restartFailures = [
  ["windows-install-pending-trial", "Restart to update on Windows is unavailable in this build."],
  ["build-not-signed", "This build can't install updates itself."],
  ["no-installer-path", "Clawtrate can't install updates on this system."],
  ["artifact-changed", "Couldn't verify the saved update again."],
  ["mac-designated-requirement", "The update doesn't meet this app's macOS signing requirement."],
  ["inspection-failed", "Couldn't finish checking the downloaded update."],
  ["running-signature-untrusted", "Couldn't verify the signature of the running app."],
  ["installer-version", "The downloaded app's version doesn't match the offered version."],
  ["mac-archive", "The downloaded archive can't be used for this update."],
  ["mac-bundle-identifier", "The downloaded Mac app has a different app identifier."],
  ["mac-architecture", "The downloaded Mac app is for a different processor."],
  ["attempt-not-saved", "Couldn't save the restart attempt on this device."],
  ["installer-failed", "Couldn't hand the update to the installer."],
] as const;
it.each([restartFailures[0], restartFailures[1], restartFailures[2]])(
  "F-231 F-030: an offer stays reachable but withholds Download for %s",
  (reason, line) => {
    const offer = render(
      { kind: "offered", version: "1.1.0", offerId: "shown", releaseDate: "2026-11-01" },
      {
        install: { kind: "unavailable-in-this-build", reason },
      },
    );
    expect(offer.actions).toEqual(["Check for updates"]);
    expect(offer.html).toContain("Clawtrate 1.1.0 is available.");
    expect(offer.html).toContain(line);
    expect(offer.html).not.toContain("Downloads Clawtrate");
    expect(offer.footer).toBe(true);
  },
);
const verified = { kind: "verified", offerId: "shown", version: "1.1.0", size: 100 } as const;
it.each(restartFailures)("F-231: explains the installer refusal %s", (reason, line) => {
  const failed = render({ kind: "handoff-failed", version: "1.1.0", reason });
  expect(failed.html).toContain(line);
  expect(failed.actions).toEqual(["Check for updates"]);
  expect(failed.footer).toBe(true);
  if (reason === "attempt-not-saved" || reason === "installer-failed") return;
  const unavailable = render(verified, { install: { kind: "unavailable-in-this-build", reason } });
  expect(unavailable.actions).toEqual(
    reason === "artifact-changed" || reason === "inspection-failed" ? ["Check for updates"] : [],
  );
  expect(unavailable.html).toContain(line);
  const spoken = unavailable.html.match(/role="status">([^<]*)</)?.[1];
  expect(spoken?.split(line)).toHaveLength(2);
});
it("#5946: an all-users Windows copy opens Updates with the installer page instead of Download or Restart", () => {
  const install = { kind: "unavailable-in-this-build", reason: "windows-all-users" } as const;
  const offered = {
    kind: "offered",
    version: "1.1.0",
    offerId: "shown",
    releaseDate: "2026-11-01",
  } as const;
  for (const state of [snapshot.state, offered, verified]) {
    const { actions, html } = render(state, { install, backgroundDownload: true });
    expect(html).toContain("Installed for everyone on this PC");
    expect(html).toContain("To update, download the new installer, quit Clawtrate, then run it.");
    expect(html).toContain(
      'href="https://clawtrate.dev/download/windows/" target="_blank" rel="noreferrer noopener">Open download page</a>',
    );
    expect(html).not.toMatch(/background-download|Restart to Update|Ready to install/);
    expect(actions).not.toContain("Download");
    expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
  }
  const shared = { ...snapshot, state: offered, install };
  expect(updateEntry(shared)?.press).toBe("updates");
  expect(filledUpdate(shownUpdateAction(shared, null))).toBe("app");
  const current = render({ kind: "nothing-newer" }, { install });
  expect(current.html).toContain("Open download page");
  expect(current.html).not.toContain('data-variant="primary"');
  expect(current.actions).toEqual(["Check for updates"]);
  const personal = render(offered);
  expect(personal.actions).toEqual(["Download"]);
  expect(personal.html).not.toContain("Open download page");
});
it("#6985: a Linux copy offered a new version says so and opens the Linux download page instead of Download", () => {
  const install = { kind: "unavailable-in-this-build", reason: "linux-package" } as const;
  const offered = {
    kind: "offered",
    version: "1.1.0",
    offerId: "shown",
    releaseDate: "2026-11-01",
  } as const;
  const { actions, html, footer } = render(offered, { install, backgroundDownload: true });
  expect(html).toContain("Clawtrate 1.1.0 is available.");
  expect(html).toContain("Install the update yourself");
  expect(html).toContain("To update, download the new package, quit Clawtrate, then install it.");
  expect(html).toContain(
    'href="https://clawtrate.dev/download/linux/" target="_blank" rel="noreferrer noopener">Open download page</a>',
  );
  expect(html).toContain(
    `<p class="updates-plain-note">On Linux, Clawtrate can't install updates itself.</p>`,
  );
  expect(actions).toEqual(["Check for updates"]);
  expect(html).not.toMatch(/background-download|Restart to Update|download\/windows/);
  expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
  expect(footer).toBe(true);
  const shown = { ...snapshot, state: offered, install };
  expect(updateEntry(shown)?.press).toBe("updates");
  expect(shownUpdateAction(shown, null)).toBe("Open download page");
  expect(filledUpdate(shownUpdateAction(shown, null))).toBe("app");
  // With nothing newer, or before a check, only the plain line says it.
  for (const state of [{ kind: "nothing-newer" }, { kind: "not-checked" }] as const) {
    const current = render(state, { install });
    expect(current.html).toContain("On Linux, Clawtrate can't install updates itself.");
    expect(current.html).not.toMatch(/Open download page|Install the update yourself/);
    expect(current.actions).toEqual(["Check for updates"]);
    expect(shownUpdateAction({ ...snapshot, state, install }, null)).toBe("Check for updates");
  }
});
const failedRegistration = {
  kind: "unavailable-in-this-build",
  reason: "windows-registration-failed",
} as const;
it("#5946: a failed Windows check with an update offers both a retry and the installer", () => {
  const state = {
    kind: "offered",
    version: "1.1.0",
    offerId: "shown",
    releaseDate: "2026-11-01",
  } as const;
  const { actions, html } = render(state, { install: failedRegistration });
  expect(actions).toEqual(["Try again"]);
  expect(html).not.toContain("update-source-fact");
  expect(html).toContain(
    "Clawtrate couldn't check how it's installed on this PC, so it can't download the update yet.",
  );
  expect(html).toContain("Install the update yourself");
  expect(html).toContain("To update, download the new installer, quit Clawtrate, then run it.");
  expect(html).toContain(
    'href="https://clawtrate.dev/download/windows/" target="_blank" rel="noreferrer noopener">Open download page</a>',
  );
  expect(html).not.toMatch(/Installed for everyone|Restart to Update/);
  expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
  expect(shownUpdateAction({ ...snapshot, state, install: failedRegistration }, null)).toBe(
    "Open download page",
  );
});
it("#5946: a failed Windows check without a known update offers a retry alone", () => {
  for (const state of [
    snapshot.state,
    { kind: "nothing-newer" },
    { kind: "failed", stage: "check", reason: "unreachable" },
  ] as const) {
    const { actions, html } = render(state, { install: failedRegistration });
    expect(actions).toEqual(["Try again"]);
    expect(html).toContain("Clawtrate couldn't check how it's installed on this PC.");
    expect(html).not.toMatch(
      /can't download the update yet|Installed for everyone|Install the update yourself|Open download page/,
    );
    expect(shownUpdateAction({ ...snapshot, state, install: failedRegistration }, null)).toBe(
      "Try again",
    );
  }
});
it("#309: a copy refused for a quote in its folder says to run the new installer by hand", () => {
  const steps =
    "This copy can't update itself because the path to its folder has an apostrophe. Download the new installer from clawtrate.dev/download/windows, quit Clawtrate, then run it.";
  const failed = render({
    kind: "handoff-failed",
    version: "1.1.0",
    reason: "windows-folder-quote",
  });
  expect(failed.html).toContain(steps);
  expect(failed.actions).toEqual(["Check for updates"]);
  // A new check finds the update, and the copy stays refused, so it offers no Download.
  const install = { kind: "unavailable-in-this-build", reason: "windows-folder-quote" } as const;
  const offer = render(
    { kind: "offered", version: "1.1.0", offerId: "shown", releaseDate: "2026-11-01" },
    { install },
  );
  expect(offer.actions).toEqual(["Check for updates"]);
  expect(offer.html).toContain(steps);
  // The others involve another copy or a machine-wide install, or Clawtrate can't confirm where
  // the installer would write, so they don't say it.
  for (const [reason] of restartFailures)
    expect(render({ kind: "handoff-failed", version: "1.1.0", reason }).html).not.toMatch(
      /download\/windows|run it/,
    );
});
it("#5730: a copy macOS runs from its hidden place offers the move, and no update it can't install", () => {
  const title = "Clawtrate can't update itself from where it is now.";
  const hidden = { kind: "unavailable-in-this-build", reason: "mac-translocated" } as const;
  const finder = { ...hidden, reason: "mac-translocated-finder" } as const;
  const offered = {
    kind: "offered",
    version: "1.1.0",
    offerId: "shown",
    releaseDate: "2026-11-01",
  } as const;
  // There from the first moment, whatever the last check said.
  for (const state of [{ kind: "not-checked" }, { kind: "nothing-newer" }, offered] as const) {
    const { html, actions } = render(state, { install: hidden });
    expect(actions).toEqual(["Check for updates", "Move to Applications"]);
    expect(html).toContain(title);
    expect(html).toContain("Move it to Applications.");
    expect(html).not.toMatch(/Ready to install|background-download|macOS updater refused/);
    expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
  }
  // Only the person can: no button, and no way out but Finder.
  const { html, actions } = render(offered, { install: finder });
  expect(actions).toEqual(["Check for updates"]);
  expect(html).toContain(title);
  expect(html).toContain("Quit Clawtrate and drag it to Applications in Finder.");
  expect(shownUpdateAction({ ...snapshot, install: hidden }, null)).toBe("Move to Applications");
  expect(filledUpdate("Move to Applications")).toBe("app");
  expect(shownUpdateAction({ ...snapshot, install: finder }, null)).toBe("Check for updates");
});
it("#5730: once somebody moved it to Applications while it was open, the row says to quit and open it", () => {
  const install = {
    kind: "unavailable-in-this-build",
    reason: "mac-in-applications",
  } as const;
  const { html, actions } = render({ kind: "nothing-newer" }, { install });
  expect(actions).toEqual(["Check for updates", "Quit and open"]);
  expect(html).toContain("Clawtrate is in Applications now.");
  expect(html).toContain("Quit and open it again to finish.");
  expect(html).not.toMatch(/can't update itself|Move|background-download/);
  expect(shownUpdateAction({ ...snapshot, install }, null)).toBe("Quit and open");
  expect(filledUpdate("Quit and open")).toBe("app");
});
it("doesn't call restart unavailable when it is offered or still possible", () => {
  const install = { kind: "restart-available", offerId: "shown" } as const;
  for (const html of [render(verified, { install }).html, render({ kind: "not-checked" }).html])
    expect(html).not.toContain("Automatic restart is unavailable");
});
it("F-231: only the matching verified offer can open Restart", () => {
  const install = { kind: "restart-available", offerId: "shown" } as const;
  expect(render(verified, { install }).actions).toEqual(["Restart to Update"]);
  expect(render(verified, { install: { ...install, offerId: "other" } }).actions).toEqual([]);
  expect(render({ kind: "checking" }, { install }).actions).toEqual([]);
  expect(
    render(verified, { install: { kind: "unavailable-in-this-build", reason: "future" as never } })
      .html,
  ).toContain("This update can't be installed from here.");
});
it.each([
  [
    "handoff-unconfirmed",
    "Clawtrate couldn't confirm that the macOS updater accepted the update. macOS may still install it when Clawtrate quits. After reopening, Clawtrate reports the version that is running.",
  ],
  ["preparing", "Preparing Clawtrate 1.1.0 for restart…"],
  ["handing-off", "Handing Clawtrate 1.1.0 to the system updater…"],
  [
    "handed-to-system",
    "Clawtrate handed the update to the macOS updater. After restart, Clawtrate reports the version that is running.",
  ],
] as const)("F-231 F-030: locks actions during %s", (kind, line) => {
  const row = render({ kind, version: verified.version, offerId: verified.offerId });
  expect(row.html).toContain(line);
  expect(row.html).toMatch(/<fieldset disabled/);
  expect(row.actions).toEqual([]);
  expect(row.footer).toBe(true);
});
it.each([
  ["target-running", "2.0.0", "Clawtrate 2.0.0 is running."],
  [
    "old-version-running",
    "1.0.0",
    "Clawtrate 1.0.0 is running, not 2.0.0. Check for updates to try again.",
  ],
  [
    "unconfirmed",
    "1.5.0",
    "Clawtrate 1.5.0 is running. Clawtrate couldn't confirm that it restarted into 2.0.0.",
  ],
  ["unconfirmed", null, "Clawtrate couldn't confirm that it restarted into 2.0.0."],
] as const)("F-231: reports the observed %s version %s", (kind, running, line) => {
  expect(
    render(
      { kind: "not-checked" },
      {
        revision: 0,
        lastAttempt: { kind, running, target: "2.0.0", from: "1.0.0", track: "stable" },
      },
    ).html,
  ).toContain(line);
  expect(render({ kind: "not-checked" }).html).not.toContain(line);
});

it("F-231: the idle install capability adds no warning or restart", () => {
  for (const state of [{ kind: "not-checked" } as const, verified]) {
    const result = render(state, {
      install: { kind: "unavailable-in-this-build", reason: "no-verified-download" },
    });
    expect(result.html).not.toContain("b-note");
    expect(result.actions).not.toContain("Restart to Update");
  }
});

it("F-231: an unsupported desktop system explains the absent installer without an action", () => {
  const row = render(
    { kind: "failed", stage: "check", reason: "unsupported-system" },
    { install: { kind: "unavailable-in-this-build", reason: "no-installer-path" } },
  );
  expect(row.html).toContain("Clawtrate can't install updates on this system.");
  expect(row.actions).toEqual([]);
});

it("F-231: a previous attempt gives retry advice only on its idle startup track", () => {
  const lastAttempt = {
    kind: "old-version-running",
    from: "1.0.0",
    running: "1.0.0",
    target: "1.1.0",
    track: "stable",
  } as const;
  const startup = { revision: 0, lastAttempt };
  const idle = { kind: "not-checked" } as const;
  const advice = "Check for updates to try again.";
  expect(render(idle, startup).html).toContain(advice);
  for (const extra of [{ selectedTrack: "nightly" as const }, { pendingTrack: "nightly" as const }])
    expect(render(idle, { ...startup, ...extra }).html).not.toContain(advice);
  for (const state of [
    ...cases.filter(([state]) => state.kind !== "not-checked").map(([state]) => state),
    ...(["preparing", "handing-off", "handed-to-system", "handoff-unconfirmed"] as const).map(
      (kind) => ({ kind, version: "1.1.0", offerId: "shown" }),
    ),
  ])
    expect(render(state, startup).html).not.toContain(advice);
});

it("#8654: an update that didn't go in is said beside the offer, until the person tries again", () => {
  const lastAttempt = {
    kind: "old-version-running",
    from: "1.0.0",
    running: "1.0.0",
    target: "1.1.0",
    track: "stable",
  } as const;
  const said = "Clawtrate 1.0.0 is running, not 1.1.0.";
  const offered = {
    kind: "offered",
    version: "1.1.0",
    offerId: "shown",
    releaseDate: "2026-11-01",
  } as const;
  const states: DesktopUpdateState[] = [
    { kind: "not-checked" },
    { kind: "checking" },
    offered,
    { kind: "failed", stage: "check", reason: "unreachable" },
    // Downloaded with no press.
    { kind: "verified", offerId: "opaque", version: "1.1.0", size: 100 },
  ];
  for (const state of states) {
    const { html } = render(state, { lastAttempt });
    // On the screen and for a screen reader.
    expect(html.split(said), state.kind).toHaveLength(3);
    expect(render(state, { lastAttempt: { ...lastAttempt, triedAgain: true } }).html).not.toContain(
      said,
    );
  }
  const beside = render(offered, { lastAttempt });
  expect(beside.actions).toEqual(["Download"]);
  expect(beside.html).not.toContain("Check for updates to try again.");
  // No installer waits by now, so nothing may suggest quitting for one.
  const stopped = render(offered, { lastAttempt: { ...lastAttempt, quit: "not-finished" } });
  expect(stopped.html).toContain(`${said} No finished quit was recorded for this update.</small>`);
  expect(render({ kind: "nothing-newer" }, { lastAttempt }).html).not.toContain(said);
  // The progress of a download is read out again and again, and this line isn't.
  const running = { kind: "downloading", version: "1.1.0", received: 1, expected: 9 } as const;
  expect(render(running, { lastAttempt }).html.split(said)).toHaveLength(2);
  // What else a start finds is still said once.
  const other = { ...lastAttempt, kind: "unconfirmed", running: "1.5.0" } as const;
  expect(render(offered, { lastAttempt: other }).html).not.toContain("couldn't confirm");
});

it("#8654: on Windows a failed download or hand-over also offers the installer to run by hand", () => {
  const failures: DesktopUpdateState[] = [
    { kind: "handoff-failed", version: "1.1.0", reason: "installer-failed" },
    { kind: "handoff-failed", version: "1.1.0", reason: "artifact-changed" },
    { kind: "handoff-failed", version: "1.1.0", reason: "no-installer-path" },
    { kind: "failed", stage: "download", reason: "write-failed" },
    { kind: "failed", stage: "download", reason: "hash-mismatch" },
  ];
  const link =
    'href="https://clawtrate.dev/download/windows/" target="_blank" rel="noreferrer noopener">Open download page</a>';
  for (const state of failures) {
    const { actions, html } = render(state, {}, null, null, "Windows");
    expect(actions).toEqual(["Check for updates"]);
    expect(html).toContain("Install the update yourself");
    expect(html).toContain("To update, download the new installer, quit Clawtrate, then run it.");
    expect(html).toContain(link);
    expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
    expect(shownUpdateAction({ ...snapshot, state }, null, true)).toBe("Open download page");
    for (const device of ["Mac", "Linux", undefined])
      expect(render(state, {}, null, null, device).html).not.toContain("Open download page");
    expect(shownUpdateAction({ ...snapshot, state }, null)).toBe("Check for updates");
  }
  for (const [state] of cases.filter(([{ kind }]) => kind !== "handoff-failed"))
    expect(render(state, {}, null, null, "Windows").html).not.toContain("Open download page");
});

it("#8696: the reason and the installer to run by hand stay beside a later offer", () => {
  const offered = (version: string) =>
    ({ kind: "offered", version, offerId: "shown", releaseDate: "2026-11-01" }) as const;
  const kept = (state: FailedUpdateTry) =>
    ({ lastFailure: { version: "1.1.0", track: "stable", state } }) as const;
  const handOver = kept({ kind: "handoff-failed", version: "1.1.0", reason: "installer-failed" });
  const said = "Clawtrate 1.1.0 wasn't installed. Couldn't hand the update to the installer.";
  const row = "Install the update yourself";
  const shown = (
    state: DesktopUpdateState,
    extra: Partial<DesktopUpdateSnapshot> = handOver,
    pending: UpdateTrack | null = null,
  ) => render(state, extra, pending, null, "Windows");

  const beside = shown(offered("1.1.0"));
  expect(beside.actions).toEqual(["Download"]);
  // On the screen and for a screen reader.
  expect(beside.html.split(said)).toHaveLength(3);
  expect(beside.html).toContain(row);
  expect(beside.html.match(/data-variant="primary"/g)).toHaveLength(1);
  const now = { ...snapshot, ...handOver, state: offered("1.1.0") };
  expect(shownUpdateAction(now, null, true)).toBe("Open download page");
  // A newer version is offered: the reason still names the one that failed.
  const newer = shown(offered("1.2.0")).html;
  expect(newer).toContain("Clawtrate 1.2.0 is available.");
  expect(newer).toContain(said);
  expect(newer).toContain(row);
  const download = kept({ kind: "failed", stage: "download", reason: "write-failed" });
  expect(shown(offered("1.1.0"), download).html).toContain(
    "Clawtrate 1.1.0 wasn't installed. Couldn't save the update on this device.",
  );
  // Where the app can't tell how it's installed, that comes first.
  const install = {
    kind: "unavailable-in-this-build",
    reason: "windows-registration-failed",
  } as const;
  expect(shown(offered("1.1.0"), { ...handOver, install }).html).toContain(
    "so it can't download the update yet.",
  );
  // The progress of a download is read out again and again, and this line isn't.
  const running = { kind: "downloading", version: "1.1.0", received: 1, expected: 9 } as const;
  expect(shown(running).html.split(said)).toHaveLength(2);

  // Downloaded again and ready: nothing beside it may say that no update installs here.
  const elsewhere = kept({
    kind: "handoff-failed",
    version: "1.1.0",
    reason: "no-installer-path",
  });
  const ready = shown(
    { kind: "verified", offerId: "opaque", version: "1.1.0", size: 100 },
    { ...elsewhere, install: { kind: "restart-available", offerId: "opaque" } },
  );
  expect(ready.html).toContain("Ready to install.");
  expect(ready.html).toContain("Clawtrate 1.1.0 wasn't installed. Couldn't install it from here.");
  expect(ready.html).not.toContain("can't install updates on this system");
  expect(ready.actions).toEqual(["Restart to Update"]);
  expect(ready.html.match(/data-variant="primary"/g)).toHaveLength(1);
  // Stopped for too little room since: the way by hand says so first, as it takes that room too.
  const didNotFit = { lastFailure: { ...handOver.lastFailure, noRoom: "1.1.0" } };
  const downloaded = (version: string) =>
    shown(
      { kind: "verified", offerId: "opaque", version, size: 100 },
      { ...didNotFit, install: { kind: "restart-available", offerId: "opaque" } },
    ).html;
  const noRoom = downloaded("1.1.0");
  expect(noRoom).toContain(said);
  expect(noRoom).toContain(
    `${row}</span><small class="sp-line">The update didn't fit on the disk. Free up space first, then download the new installer, quit Clawtrate and run it.</small>`,
  );
  expect(noRoom).toContain("Open download page");
  expect(noRoom).not.toContain("To update, download the new installer");
  expect(ready.html).toContain("To update, download the new installer");
  expect(ready.html).not.toContain("didn't fit");
  // Nobody measured a newer one, whether it is found, ready or couldn't be downloaded.
  const unreachable = {
    kind: "failed",
    stage: "download",
    reason: "unreachable",
    lastOffer: { version: "1.2.0", releaseDate: "2026-11-01" },
  } as const;
  for (const html of [
    shown(offered("1.2.0"), didNotFit).html,
    downloaded("1.2.0"),
    shown(unreachable, didNotFit).html,
    // Nor any at all, where the first download fails.
    shown(unreachable, {}).html,
  ]) {
    expect(html).toContain("To update, download the new installer");
    expect(html).not.toContain("didn't fit");
  }
  // A folder no update can go into has its own notice, and that alone.
  const quoted = {
    ...kept({ kind: "handoff-failed", version: "1.1.0", reason: "windows-folder-quote" }),
    install: { kind: "unavailable-in-this-build", reason: "windows-folder-quote" },
  } as const;
  const alone = shown(offered("1.1.0"), quoted).html;
  expect(alone).toBe(shown(offered("1.1.0"), { install: quoted.install }).html);
  expect(alone).toContain("has an apostrophe");
  // Beside an attempt at the same version, that version is named once, on one line.
  const lastAttempt = {
    kind: "old-version-running",
    from: "1.0.0",
    running: "1.0.0",
    target: "1.1.0",
    track: "stable",
  } as const;
  expect(shown(offered("1.2.0"), { ...download, lastAttempt }).html).toContain(
    ">Clawtrate 1.0.0 is running, not 1.1.0. Couldn't save the update on this device.</small>",
  );
  const other = { ...lastAttempt, target: "1.0.5" } as const;
  expect(shown(offered("1.1.0"), { ...download, lastAttempt: other }).html).toContain(
    "is running, not 1.0.5. Clawtrate 1.1.0 wasn't installed. Couldn't save",
  );

  // A check that failed is no failed update: it offers no installer, and hides no earlier reason.
  const offline = { kind: "failed", stage: "check", reason: "unreachable" } as const;
  expect(shown(offline, {}).html).not.toContain(row);
  expect(shown(offline).html).toContain(said);
  expect(shown(offline).html).toContain(row);

  // The failure itself says it once, and a check with nothing newer leaves nothing to install.
  expect(shown(handOver.lastFailure.state).html).not.toContain("wasn't installed");
  const quiet = [
    shown({ kind: "nothing-newer" }),
    shown(offered("1.2.0"), { ...handOver, selectedTrack: "nightly" }),
    shown({ kind: "not-checked" }, handOver, "nightly"),
    shown(offered("1.1.0"), {}),
  ];
  for (const { html } of quiet) {
    expect(html).not.toContain(said);
    expect(html).not.toContain(row);
  }
});

const failure = {
  stage: "running-signature",
  exitCode: 0,
  signal: null,
  output: "reported",
  helperStep: "parent-code -67065",
  errorCode: null,
  durationMs: 84,
  system: "macOS 27.2.1",
} as const;
it("#1903: Updates reports the download and the unfinished check when inspection fails", () => {
  for (const details of [{ failure }, {}]) {
    const { html } = render(verified, {
      install: { kind: "unavailable-in-this-build", reason: "inspection-failed", ...details },
    });
    expect(firstRow(html)).toContain("Clawtrate 1.1.0 was downloaded.");
    expect(html).toContain(
      `role="status">Clawtrate 1.1.0 was downloaded. Couldn't finish checking the downloaded update.`,
    );
    expect(html).not.toContain("downloaded and checked");
  }
});
it("F-231: a failed inspection says where it stopped, under the message it explains", () => {
  const install = {
    kind: "unavailable-in-this-build",
    reason: "inspection-failed",
    failure,
  } as const;
  const shown = render(verified, { install });
  const message = shown.html.indexOf("Couldn't finish checking the downloaded update.");
  const reason = shown.html.indexOf(
    "The update checker stopped while checking this app's signature: it couldn't read a signature.",
  );
  expect(message).toBeGreaterThan(-1);
  expect(reason).toBeGreaterThan(message);
  expect(shown.actions).toEqual(["Copy details", "Check for updates"]);
  const failed = render(
    { kind: "handoff-failed", version: "1.1.0", reason: "inspection-failed", failure },
    { install },
  );
  expect(failed.html.indexOf("checking this app's signature")).toBeGreaterThan(
    failed.html.indexOf("Couldn't finish checking the downloaded update."),
  );
  expect(failed.actions).toEqual(["Copy details", "Check for updates"]);
  // Without a record, nothing more is said.
  const bare = render(verified, {
    install: { kind: "unavailable-in-this-build", reason: "inspection-failed" },
  });
  expect(bare.actions).toEqual(["Check for updates"]);
  expect(bare.html).not.toContain("update checker");
});
it.each([
  [
    { stage: "hold-archive", errorCode: "ENOSPC" },
    "It stopped while keeping a private copy of the download (ENOSPC).",
  ],
  [
    { stage: "start-helper", output: null, errorCode: "ENOENT" },
    "The update checker didn't start (ENOENT).",
  ],
  [
    { stage: "archive", signal: "SIGKILL", output: "empty" },
    "The update checker stopped while checking the downloaded app: macOS stopped it with SIGKILL.",
  ],
  [
    { stage: "archive", exitCode: 1, output: "empty" },
    "The update checker stopped while checking the downloaded app: it exited with code 1.",
  ],
  [{ output: "empty" }, "it gave no answer."],
  [{ output: "no-line-ending" }, "its answer was cut off."],
  [{ output: "too-long" }, "its answer was too long."],
  [{ output: "unrecognized" }, "it gave an answer Clawtrate doesn't know."],
] as const)("F-231: words a failed inspection %#", (change, line) => {
  expect(inspectionFailureLine({ ...failure, ...change })).toContain(line);
});
it("F-231: the details to copy are codes, counts and versions only", () => {
  expect(inspectionFailureDetails(failure, "0.1.1-beta.20261122.4")).toBe(
    [
      "Clawtrate update inspection failed",
      "Version: 0.1.1-beta.20261122.4",
      "System: macOS 27.2.1",
      "Stage: running-signature",
      "Exit code: 0",
      "Signal: none",
      "Output: reported",
      "Helper step: parent-code -67065",
      "Error code: none",
      "Duration: 84 ms",
    ].join("\n"),
  );
});

it("F-231: says when the check left a copy it couldn't remove, and that it tries again", () => {
  const install = {
    kind: "restart-available",
    offerId: "shown",
    cleanup: { copy: "checked-copy", errorCode: "ENOTEMPTY" },
  } as const;
  const line =
    "Clawtrate couldn't remove the copy of the app it checked (ENOTEMPTY). It tries again at the next start or check.";
  expect(cleanupLine({ ...snapshot, install })).toBe(line);
  expect(render(verified, { install }).html).toContain(line);
  expect(
    cleanupLine({
      ...snapshot,
      install: { ...install, cleanup: { copy: "held-copy", errorCode: "EPERM" } },
    }),
  ).toContain("its private copy of the download (EPERM)");
  expect(
    render(verified, { install: { kind: "restart-available", offerId: "shown" } }).html,
  ).not.toContain("couldn't remove");
});

it.each([
  [
    { quit: "not-finished" },
    "Clawtrate 1.0.0 is running, not 1.1.0. No finished quit was recorded for this update. Check for updates to try again.",
  ],
  [
    { quit: "finished", quitMs: 23_400 },
    "Clawtrate 1.0.0 is running, not 1.1.0. The app quit for the update after 23 s. Check for updates to try again.",
  ],
  [
    { quit: "finished" },
    "Clawtrate 1.0.0 is running, not 1.1.0. The app finished quitting. Check for updates to try again.",
  ],
  [{}, "Clawtrate 1.0.0 is running, not 1.1.0. Check for updates to try again."],
] as const)(
  "F-231: after an update that didn't take, says whether the app finished quitting %#",
  (quit, line) => {
    expect(
      attemptLine(
        {
          kind: "old-version-running",
          target: "1.1.0",
          from: "1.0.0",
          track: "stable",
          running: "1.0.0",
          ...quit,
        },
        "stable",
      ),
    ).toBe(line);
  },
);

it("#6315: after an update that didn't take, says that the record of the quit couldn't be read, and nothing about the quit", () => {
  const attempt = {
    kind: "old-version-running",
    target: "1.1.0",
    from: "1.0.0",
    track: "stable",
    running: "1.0.0",
    quit: "not-read",
  } as const;
  expect(attemptLine(attempt, "stable")).toBe(
    "Clawtrate 1.0.0 is running, not 1.1.0. Clawtrate couldn't read whether the app finished quitting for the update. Check for updates to try again.",
  );
  expect(attemptLine({ ...attempt, kind: "unconfirmed", running: "1.0.1" }, "stable")).toBe(
    "Clawtrate 1.0.1 is running. Clawtrate couldn't confirm that it restarted into 1.1.0. Clawtrate couldn't read whether the app finished quitting for the update.",
  );
});

it("F-554: an offer's list is open, a skipped build's and the running build's closed, as plain text; nothing without lists", () => {
  const offered: DesktopUpdateState = {
    kind: "offered",
    version: "1.2.0",
    releaseDate: "2026-11-20T00:00:00Z",
    offerId: "stable-1",
  };
  const { html } = render(offered, {
    whatsNew: {
      coming: [
        { version: "1.2.0", items: ["The offer (#3)", "A <b>tag</b> stays text (#4)"] },
        { version: "1.1.0", items: ["Skipped (#2)"] },
      ],
      running: ["This build (#1)"],
    },
  });
  const sections = [
    ...html.matchAll(/<details class="b-disclosure whats-new"[^>]*>[\s\S]*?<\/details>/g),
  ].map((m) => m[0]);
  const read = (section: string) => ({
    open: /^<details[^>]* open=""/.test(section),
    title: /<\/svg>([^<]*)<\/summary>/.exec(section)?.[1],
    lines: [...section.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1]),
  });
  // The coming builds' notes first; this build's last in the card, before its credits.
  expect(sections.map(read)).toEqual([
    {
      open: true,
      title: "What's new in 1.2.0",
      lines: ["The offer (#3)", "A &lt;b&gt;tag&lt;/b&gt; stays text (#4)"],
    },
    { open: false, title: "What's new in 1.1.0", lines: ["Skipped (#2)"] },
    { open: false, title: "What's new in this build", lines: ["This build (#1)"] },
  ]);
  expect(sections.join("")).not.toMatch(/<a|<img|<b>/);
  // The notes are not part of the app's own status: they follow its group, Download included.
  expect(html.indexOf(">Download</button>")).toBeGreaterThan(
    html.indexOf('aria-label="Update status"'),
  );
  expect(html.indexOf("What's new in 1.2.0")).toBeGreaterThan(html.indexOf(">Download</button>"));
  // Before a check, and when the lists name nothing, there is no section.
  expect(render({ kind: "not-checked" }).html).not.toContain("whats-new");
  expect(render(offered).html).not.toContain("whats-new");
});

// F-561: Beta is the channel, shown beside a three-number version; every other
// version reads as it did, so a dated beta shows exactly what it showed before.
const beta: Partial<DesktopUpdateSnapshot> = {
  runningVersion: "0.2.3",
  runningTrack: "nightly",
  selectedTrack: "nightly",
  tracks: [{ track: "nightly", source: "beta.example" }],
};
it("F-561: a Beta build says Beta in Build details, under its version", () => {
  expect(versionLabel("0.2.3", "nightly")).toBe("Beta · 0.2.3");
  expect(versionLabel("0.2.3", "stable")).toBe("0.2.3");
  expect(versionLabel("0.2.3", null)).toBe("0.2.3");
  expect(versionLabel("0.1.1-beta.20261124.2", "nightly")).toBe("0.1.1-beta.20261124.2");
  const short = render({ kind: "not-checked" }, beta).html;
  expect(short).toContain("Version 0.2.3</span>");
  expect(short).toContain('<span class="build-details-value">Beta</span></summary>');
  expect(short).toContain("This copy is a Beta build.");
  const dated = render(
    { kind: "not-checked" },
    { ...beta, runningVersion: "0.1.1-beta.20261124.2" },
  ).html;
  expect(dated).toContain("Version 0.1.1-beta.20261124.2</span>");
  expect(dated).toContain("This copy is a Beta build.");
});
it("F-561: every line that names a Beta build's three-number version names Beta beside it", () => {
  const offer = { version: "0.2.4", releaseDate: "2026-12-01", offerId: "opaque" };
  for (const [state, line] of [
    [{ kind: "offered", ...offer }, "Clawtrate Beta · 0.2.4 is available."],
    [
      { kind: "downloading", version: "0.2.4", received: 1_048_576, expected: 4_194_304 },
      "Downloading Clawtrate Beta · 0.2.4… 1.0 MB of 4.0 MB",
    ],
    [
      { kind: "downloading", version: "0.2.4", received: 4, expected: 4 },
      "Checking the downloaded update for Clawtrate Beta · 0.2.4…",
    ],
    [{ kind: "preparing", ...offer }, "Preparing Clawtrate Beta · 0.2.4 for restart…"],
    [{ kind: "handing-off", ...offer }, "Handing Clawtrate Beta · 0.2.4 to the system updater…"],
    [
      { kind: "verified", version: "0.2.4", size: 4, offerId: "opaque" },
      "Clawtrate Beta · 0.2.4 is downloaded",
    ],
  ] as Array<[DesktopUpdateState, string]>)
    expect(render(state, beta).html, state.kind).toContain(line);
  expect(render({ kind: "offered", ...offer }, beta).html).toContain(
    "Clawtrate Beta · 0.2.4 is available.",
  );
  const lists = render(
    { kind: "offered", ...offer },
    {
      ...beta,
      whatsNew: { coming: [{ version: "0.2.4", items: ["A change (#1)"] }], running: null },
    },
  ).html;
  expect(lists).toContain("What's new in Beta · 0.2.4");
  // On Stable, and for a dated beta, the lines read as before.
  expect(render({ kind: "offered", ...offer }).html).toContain("Clawtrate 0.2.4 is available.");
  expect(
    render({ kind: "offered", ...offer, version: "0.2.0-beta.20261201.1" }, beta).html,
  ).toContain("Clawtrate 0.2.0-beta.20261201.1 is available.");
  const attempt = {
    kind: "target-running",
    from: "0.2.3",
    target: "0.2.4",
    track: "nightly",
  } as const;
  expect(attemptLine({ ...attempt, running: "0.2.4" }, "nightly")).toBe(
    "Clawtrate Beta · 0.2.4 is running.",
  );
  expect(
    attemptLine({ ...attempt, kind: "old-version-running", running: "0.2.3" }, "nightly"),
  ).toBe("Clawtrate Beta · 0.2.3 is running, not Beta · 0.2.4. Check for updates to try again.");
  expect(
    attemptLine(
      {
        ...attempt,
        from: "0.1.1-beta.20261124.2",
        target: "0.2.0",
        running: "0.1.1-beta.20261124.2",
        kind: "old-version-running",
      },
      "nightly",
    ),
  ).toBe(
    "Clawtrate 0.1.1-beta.20261124.2 is running, not Beta · 0.2.0. Check for updates to try again.",
  );
});
it("F-561: the running version takes the running build's track, and the target the attempt's", () => {
  // A Stable build with both feeds chose Beta and didn't reach 0.2.0: it is still a Stable build.
  const tried = {
    from: "0.1.0",
    target: "0.2.0",
    track: "nightly",
    running: "0.1.0",
  } as const;
  expect(attemptLine({ ...tried, kind: "old-version-running" }, "stable")).toBe(
    "Clawtrate 0.1.0 is running, not Beta · 0.2.0. Check for updates to try again.",
  );
  expect(attemptLine({ ...tried, kind: "unconfirmed" }, "stable")).toBe(
    "Clawtrate 0.1.0 is running. Clawtrate couldn't confirm that it restarted into Beta · 0.2.0.",
  );
  // And a Beta build that tried a Stable one.
  const stable = { from: "0.2.3", target: "0.3.0", track: "stable", running: "0.2.3" } as const;
  expect(attemptLine({ ...stable, kind: "old-version-running" }, "nightly")).toBe(
    "Clawtrate Beta · 0.2.3 is running, not 0.3.0. Check for updates to try again.",
  );
  expect(attemptLine({ ...stable, kind: "unconfirmed" }, "nightly")).toBe(
    "Clawtrate Beta · 0.2.3 is running. Clawtrate couldn't confirm that it restarted into 0.3.0.",
  );
  // On the screen, the Version line and the attempt agree.
  const html = render(
    { kind: "not-checked" },
    {
      revision: 0,
      runningVersion: "0.1.0",
      runningTrack: "stable",
      selectedTrack: "nightly",
      lastAttempt: { ...tried, kind: "old-version-running" },
    },
  ).html;
  expect(html).toContain("This copy is a Stable build.");
  expect(html).toContain("Clawtrate 0.1.0 is running, not Beta · 0.2.0.");
  expect(html).not.toContain("Beta · 0.1.0");
});
it("F-561: the build's date and commit sit in Build details, for both forms, and only when the build has them", () => {
  const build = {
    releaseDate: "2026-12-01T10:00:00.000Z",
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
  for (const runningVersion of ["0.2.3", "0.1.1-beta.20261124.2"]) {
    const html = render({ kind: "not-checked" }, { ...beta, runningVersion, build }).html;
    expect(html).toContain("Build details");
    expect(html).toContain("2026-12-01 10:00 UTC");
    expect(html).toContain(`<code>${build.commit}</code>`);
  }
  // Without them, Build details holds only the standing facts: no date, no commit.
  const factsOnly = render({ kind: "not-checked" }, beta).html;
  expect(factsOnly).not.toContain(" UTC");
  expect(factsOnly).not.toContain("<code>");
  const dateOnly = render(
    { kind: "not-checked" },
    { ...beta, build: { ...build, commit: null } },
  ).html;
  expect(dateOnly).toContain("2026-12-01 10:00 UTC");
  expect(dateOnly).not.toContain("Commit");
});

it("F-231: offers background downloads only where Download itself is offered", () => {
  const label = "Download updates in the background";
  expect(render({ kind: "nothing-newer" }).html).toContain(label);
  for (const reason of [
    "build-not-signed",
    "windows-install-pending-trial",
    "no-installer-path",
    "linux-package",
  ] as const)
    expect(
      render({ kind: "nothing-newer" }, { install: { kind: "unavailable-in-this-build", reason } })
        .html,
    ).not.toContain(label);
});

it("#5864: an update that installs by itself says that it waits for a message, with a way to its chat", () => {
  const state = { kind: "verified", version: "1.1.0", size: 9, offerId: "o" } as const;
  const install = { kind: "restart-available", offerId: "o" } as const;
  const waits = { install, backgroundDownload: true, idleInstall: true } as const;
  const line = "Waiting for a message that hasn't been sent yet.";
  const byItself = { ...waits, installsByItself: true } as const;
  const shown = render(state, byItself, null, () => {});
  expect(shown.html).toContain(line);
  expect(shown.actions).toEqual(expect.arrayContaining(["Restart to Update", "Open chat"]));
  // With none on its way, or an update left for Restart to Update, nothing waits for one.
  expect(render(state, byItself).html).not.toContain(line);
  expect(render(state, waits, null, () => {}).html).not.toContain(line);
});

it("#8342: the idle install switch names the screen saver as well as a locked screen", () => {
  const { html } = render(
    { kind: "nothing-newer" },
    { backgroundDownload: true, idleInstall: true },
  );
  expect(html).toContain("the screen is locked or the screen saver is on");
  expect(html).toContain("no bot on this Mac");
});

it("#7455: where an install asks for a password, the switch says that the update waits for the person", () => {
  const on = { backgroundDownload: true, idleInstall: true } as const;
  const waits = "an update needs an administrator's password";
  const idle = "Only when the screen is locked";
  const asks = render({ kind: "nothing-newer" }, { ...on, asksPassword: true }).html;
  expect([asks.includes(waits), asks.includes(idle)]).toEqual([true, false]);
  const free = render({ kind: "nothing-newer" }, on).html;
  expect([free.includes(waits), free.includes(idle)]).toEqual([false, true]);
});

it("#5864: the chat an update waits for is the one with a message still on its way", () => {
  const at = (...outbox: object[]) =>
    chatStillSending({
      connection: { ...initialState.connection, engine: true },
      bots: [{ id: "ada" }, { id: "otto" }],
      tasksByBot: { ada: [{ key: "t1" }], otto: [{ key: "t2" }] },
      transcripts: { t1: { outbox: [] }, t2: { outbox } },
    } as never);
  expect(at({ status: "sending", onItsWay: true })).toEqual({ botId: "otto", key: "t2" });
  expect(at()).toBeNull();
  // The engine has these already.
  expect(
    at({ status: "queued" }, { status: "sending", onItsWay: true, unanswered: true }),
  ).toBeNull();
});

it("Settings › Updates as cards: one card, this build and its action first; Credits and licenses are in Advanced (#3888)", () => {
  const html = renderToStaticMarkup(
    withBridge(
      createElement(Updates, {
        pending: null,
        snapshot: {
          ...snapshot,
          state: { kind: "offered", version: "1.1.0", releaseDate: "2026-10-01", offerId: "o" },
          build: { releaseDate: "2026-10-01T00:00:00Z", commit: "abc" },
          whatsNew: { coming: [{ version: "1.1.0", items: ["New (#2)"] }], running: ["Old (#1)"] },
        },
        host: noDesktopUpdates,
        localChoice: null,
        computer: { name: "this Mac", own: true },
        working: false,
        message: null,
        retryRead: async () => {},
        chooseTrack: async () => {},
        check: async () => {},
        restart: async () => {},
        download: async () => {},
        setBackgroundDownload: async () => {},
        setIdleInstall: async () => {},
        moveToApplications: async () => {},
      }),
    ),
  ).replaceAll("&#x27;", "'");
  expect(html.match(/class="sp-card updates-card"/g)).toHaveLength(1);
  const at = (needle: string) => {
    const index = html.indexOf(needle);
    expect(index, needle).toBeGreaterThan(-1);
    return index;
  };
  const order = [
    'data-testid="update-version">Version 1.0.0',
    ">Download</button>",
    ">Update track<",
    ">Download updates in the background<",
    "What's new in 1.1.0",
    ">Build details",
    "What's new in this build",
  ].map(at);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // The card's label stands alone: no line under it.
  expect(html).not.toContain("Applies on this device.");
  expect(html).not.toContain("Credits and licenses");
});

/** A download that can be installed now, for the offer "o". */
const RESTART_READY = { kind: "restart-available", offerId: "o" } as const;

/** The card's first row: from its start to the next row. */
const firstRow = (html: string) => {
  const start = html.indexOf('class="update-result');
  const rest = html.slice(start + 1);
  const next = rest.search(/class="(sp-row|settings-card-row|b-disclosure|b-open)/);
  return html.slice(start, next === -1 ? undefined : start + 1 + next);
};
const greyLines = (row: string) => (row.match(/<small[ >]/g) ?? []).length;

it("the first row carries one grey line, the state, in each state; the standing facts are in Build details", () => {
  const ready = { kind: "verified", version: "1.1.0", offerId: "o", size: 100 } as const;
  const states: DesktopUpdateState[] = [
    { kind: "not-checked" },
    { kind: "checking" },
    { kind: "nothing-newer" },
    { kind: "offered", version: "1.1.0", releaseDate: "2026-10-01", offerId: "o" },
    { kind: "downloading", version: "1.1.0", received: 1, expected: 10 },
    ready,
    { kind: "failed", stage: "check", reason: "unsupported-system" },
  ];
  for (const state of states) {
    const { html } = render(state, {
      install: RESTART_READY,
    } as Partial<DesktopUpdateSnapshot>);
    expect(greyLines(firstRow(html)), state.kind).toBe(1);
    expect(firstRow(html), state.kind).not.toMatch(
      /This copy is a|for a newer build|only when you choose/,
    );
  }
  // A dated Beta build says so in Build details; where it checks, there too.
  const dated = render(
    { kind: "not-checked" },
    { runningVersion: "0.1.1-beta.20261124.2", runningTrack: "nightly", selectedTrack: "nightly" },
  ).html;
  const details = dated.slice(dated.indexOf('data-testid="build-details"'));
  expect(details).toContain("This copy is a Beta build.");
  expect(details).toContain("Checks beta.example for a newer build.");
  // Check for Updates is still described by where it checks.
  expect(dated).toMatch(/aria-describedby="update-source-fact"[^>]*>Check for updates</);
});

it("the two lines in plain words, and the size and checksum in Build details when a download is ready", () => {
  const offer = { version: "1.1.0", releaseDate: "2026-10-01", offerId: "o" };
  expect(render({ kind: "offered", ...offer }).html).toContain("Clawtrate 1.1.0 is available.");
  const ready = render({ kind: "verified", offerId: "o", version: "1.1.0", size: 100 }, {
    install: RESTART_READY,
  } as Partial<DesktopUpdateSnapshot>).html;
  expect(firstRow(ready)).toContain("Clawtrate 1.1.0 is downloaded and checked. Ready to install.");
  expect(ready.slice(ready.indexOf('data-testid="build-details"'))).toContain(
    "The download's size and checksum match the update source.",
  );
});

it("a checked download that can't be installed here says so in one line, the size and checksum in Build details", () => {
  const html = render({ kind: "verified", offerId: "o", version: "1.1.0", size: 100 }).html;
  expect(firstRow(html)).toContain(
    "Clawtrate 1.1.0 is downloaded and checked. It can't be installed from this screen.",
  );
  expect(firstRow(html)).not.toContain("size and checksum");
  expect(html.slice(html.indexOf('data-testid="build-details"'))).toContain(
    "The download's size and checksum match the update source.",
  );
});

it('the background switch\'s line says what the switch does, never "only when you choose to" (#2921)', () => {
  const shown = render(
    { kind: "offered", version: "1.1.0", releaseDate: "2026-10-01", offerId: "o" },
    { install: RESTART_READY } as Partial<DesktopUpdateSnapshot>,
  ).html;
  const background = shown.slice(shown.indexOf("background-download"));
  expect(background.slice(0, background.indexOf("</div>"))).toContain(
    "Downloads each newer build as soon as it's found.",
  );
  expect(shown).not.toContain("only when you choose to");
  expect(shown).toMatch(/role="switch"[^>]*aria-describedby="background-download-line"/);
  // Download, beside it, is described by nothing the switch says.
  expect(shown).toMatch(/<button type="button" class="button" data-variant="primary">Download</);
});

it("one filled button on the page: Restart to Update, else Download, else Update OpenClaw", () => {
  expect(filledUpdate("Restart to Update")).toBe("app");
  expect(filledUpdate("Download")).toBe("app");
  for (const quiet of ["Check for updates", "Try again", null] as const)
    expect(filledUpdate(quiet)).toBe("openclaw");
  const offer = { version: "1.1.0", releaseDate: "2026-10-01", offerId: "o" };
  const filled = (html: string) =>
    [...html.matchAll(/<button[^>]*data-variant="primary"[^>]*>([^<]+)</g)].map((m) => m[1]);
  const available = {
    install: RESTART_READY,
  } as Partial<DesktopUpdateSnapshot>;
  expect(filled(render({ kind: "offered", ...offer }, available).html)).toEqual(["Download"]);
  expect(
    filled(render({ kind: "verified", offerId: "o", version: "1.1.0", size: 100 }, available).html),
  ).toEqual(["Restart to Update"]);
  expect(filled(render({ kind: "not-checked" }).html)).toEqual([]);
});

/** An update that waits for `needed` bytes where `free` are. */
const waitsForRoom = (needed: number, free: number): DesktopUpdateSnapshot => ({
  ...snapshot,
  state: { kind: "verified", version: "1.1.0", offerId: "o", size: 100 },
  install: { ...RESTART_READY, needsRoom: { needed, free } },
});

it("#8386: needed is rounded up and free down", () => {
  for (const [needed, free, words] of [
    [3_000_000_000, 1_800_000_000, "3 GB free. You have 1.8 GB."],
    [2_910_000_001, 2_899_999_999, "3 GB free. You have 2.8 GB."],
    // A hair short never reads as enough.
    [3_000_000_000, 2_999_999_999, "3 GB free. You have 2.9 GB."],
    [1_000_000_000, 999_999_999, "1 GB free. You have 999 MB."],
    [999_100_000, 67_108_864, "1 GB free. You have 67 MB."],
    [67_108_864, 0, "68 MB free. You have 0 MB."],
  ] as const)
    expect(needsRoomLine(waitsForRoom(needed, free))).toBe(
      `This update needs ${words} Clawtrate stays on 1.0.0 until then.`,
    );
  expect(needsRoomLine({ ...waitsForRoom(2, 1), install: RESTART_READY })).toBeNull();
});

it("#8386: Settings and the panel say why the update waits, and offer Try again alone", () => {
  const s = waitsForRoom(3_000_000_000, 1_800_000_000);
  const line = "This update needs 3 GB free. You have 1.8 GB. Clawtrate stays on 1.0.0 until then.";
  const { html, actions } = render(s.state, { install: s.install });
  expect(firstRow(html)).toContain(line);
  expect(greyLines(firstRow(html))).toBe(1);
  expect(actions).toEqual(["Try again"]);
  // Not a check: nothing says where one would look.
  expect(html).not.toContain("for a newer build");
  const panel = renderToStaticMarkup(
    withBridge(
      createElement(UpdateButton, {
        reading: { ...idleReading, pending: null, snapshot: s },
        waitingMessages: "",
        onOpenUpdates: () => {},
      }),
    ),
  );
  expect(panel).toContain(`role="status">${line}</p>`);
  expect(panel).toContain(">Try again</button>");
  expect(panel).not.toContain(">Restart</button>");
  expect(panel).not.toContain("keep working");
});

it("#6836: the panel shows three changes and counts only the remaining changes across upcoming builds", () => {
  const tip =
    "If it says “Couldn't install”: quit Clawtrate, drag it to Applications and open it again";
  for (const count of [3, 4, 27]) {
    for (const prefix of [[], [tip]]) {
      const items = Array.from({ length: count }, (_, i) => `Change ${i + 1}`);
      const html = renderToStaticMarkup(
        withBridge(
          createElement(UpdateButton, {
            reading: {
              ...idleReading,
              pending: null,
              snapshot: {
                ...snapshot,
                state: { kind: "verified", version: "1.2.0", size: 100, offerId: "A" },
                install: { kind: "restart-available", offerId: "A" },
                whatsNew: {
                  coming: [
                    { version: "1.2.0", items: [...prefix, ...items.slice(0, 2)] },
                    { version: "1.1.0", items: [...prefix, ...items.slice(2)] },
                  ],
                  running: ["Old change"],
                },
              },
            },
            waitingMessages: "",
            onOpenUpdates: () => {},
          }),
        ),
      ).replaceAll("&#x27;", "'");
      expect([...html.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1])).toEqual([
        ...prefix,
        ...items.slice(0, 3),
      ]);
      expect(html).toContain('data-variant="primary"');
      expect(html).toContain(">Restart</button>");
      if (count === 3) expect(html).not.toContain("more change");
      else expect(html).toContain(`>${count - 3} more change${count === 4 ? "" : "s"}</button>`);
    }
  }
});
