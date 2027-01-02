import {
  noDesktopUpdates,
  type DesktopUpdates,
  type DesktopUpdateOutcome,
  type DesktopUpdateSnapshot,
  type DesktopUpdateState,
  type UpdateTrack,
} from "@clawtrate/core";
import { THIS_MAC_NOTES, thisMacStandIn } from "./this-mac.ts";

/**
 * The betas' lists the fixture's Beta source serves beside its feed (F-554), in
 * the shape of whats-new.json, newest first: the offered beta, one skipped, and
 * the running beta. Read only after a check, as the app does. The renderer may
 * not import the update module, so the fixture places them by these versions.
 */
export const FIXTURE_BETA_NOTES: Array<{ version: string; items: string[] }> = [
  {
    version: "0.2.0-beta.20261116.1",
    items: [
      "Settings shows what an update adds",
      "The download page lists what each beta added",
      "Conversations hide a bot's thinking unless you turn it on",
    ],
  },
  {
    version: "0.1.1-beta.20261115.4",
    items: [
      "iPhone Settings can show chats from Discord, Telegram and others",
      "Holding a message on a touch screen opens its actions",
    ],
  },
  {
    version: "0.1.0-beta.20261115.1",
    items: [
      "Pictures a bot makes appear in the conversation",
      "Provider limits show the share used and reset in larger type",
    ],
  },
];

/**
 * The same lists for Beta builds numbered with three numbers (F-561, `short=1`):
 * the offered build, one skipped, and the running build.
 */
export const FIXTURE_SHORT_NOTES: Array<{ version: string; items: string[] }> = [
  { version: "0.2.4", items: ["Settings shows the build's date and commit"] },
  { version: "0.2.3", items: ["The download page lists what each beta added"] },
  { version: "0.2.2", items: ["Pictures a bot makes appear in the conversation"] },
];

/** A build's date and commit, for `build=1` (F-561); an invented commit. */
export const FIXTURE_BUILD = {
  releaseDate: "2026-12-01T10:00:00.000Z",
  commit: "0123456789abcdef0123456789abcdef01234567",
} as const;

/** The Beta build numbered with three numbers that `buildTrack=nightly&short=1` runs (F-561). */
export const FIXTURE_SHORT_BETA = "0.2.2";

/** A fixed host reading for the screenshot fixture. No transfer or clock runs here. */
export function fixtureUpdates(params: URLSearchParams): DesktopUpdates {
  const runningTrack = params.get("buildTrack") === "nightly" ? "nightly" : "stable";
  // Beta builds numbered with three numbers (F-561).
  const short = params.get("short") === "1";
  const notes = short ? FIXTURE_SHORT_NOTES : FIXTURE_BETA_NOTES;
  const runningVersion =
    runningTrack === "nightly" ? (short ? FIXTURE_SHORT_BETA : "0.1.0-beta.20261115.1") : "0.1.0";
  const selection = params.get("track") ?? runningTrack;
  const selectedTrack =
    params.get("tracks") === "nightly"
      ? "nightly"
      : params.get("tracks") === "one"
        ? runningTrack
        : selection === "nightly"
          ? "nightly"
          : "stable";
  const versionFor = (track: UpdateTrack | null) =>
    track === "nightly" ? (short ? "0.2.4" : "0.2.0-beta.20261116.1") : "0.2.0";
  const version = versionFor(selectedTrack);
  const offer = { version, releaseDate: "2026-11-01T00:00:00Z", offerId: "fixture-offer" };
  const states = {
    unsigned: { kind: "offered", ...offer },
    ready: { kind: "verified", version, size: 120000, offerId: offer.offerId },
    preparing: { kind: "preparing", ...offer },
    "handing-off": { kind: "handing-off", ...offer },
    "handed-to-system": { kind: "handed-to-system", ...offer },
    "handoff-unconfirmed": { kind: "handoff-unconfirmed", version, offerId: offer.offerId },
    "installer-failed": { kind: "handoff-failed", version, reason: "installer-failed" },
    "inspection-failed": { kind: "verified", version, size: 120000, offerId: offer.offerId },
    "not-checked": { kind: "not-checked" },
    checking: { kind: "checking" },
    "nothing-newer": { kind: "nothing-newer" },
    offered: { kind: "offered", ...offer },
    inspecting: { kind: "downloading", version, received: 120000, expected: 120000 },
    downloading: {
      kind: "downloading",
      version,
      received: 41 * 1_048_576,
      expected: 120 * 1_048_576,
    },
    verified: { kind: "verified", version, size: 120000, offerId: offer.offerId },
    preferences: { kind: "not-checked" },
    pending: { kind: "not-checked" },
    storage: { kind: "not-checked" },
    history: { kind: "nothing-newer" },
    invalid: { kind: "failed", stage: "check", reason: "invalid-version" },
    unsupported: { kind: "failed", stage: "check", reason: "unsupported-system" },
    failcheck: { kind: "failed", stage: "check", reason: "unreachable" },
    faildl: { kind: "failed", stage: "download", reason: "size-mismatch" },
    nofile: { kind: "failed", stage: "check", reason: "no-file-for-this-system" },
    dev: { kind: "failed", stage: "check", reason: "development-build" },
    "no-source": { kind: "failed", stage: "check", reason: "not-configured" },
  } as const satisfies Record<string, DesktopUpdateState>;
  // This Mac's update from chat starts from an offer the host found.
  const kind = (params.get("updates") ?? (params.has("thisMac") ? "offered" : null)) as
    | keyof typeof states
    | null;
  if (!kind || !Object.hasOwn(states, kind)) return noDesktopUpdates;
  const tracks: UpdateTrack[] =
    kind === "no-source"
      ? []
      : params.get("tracks") === "nightly"
        ? ["nightly"]
        : params.get("tracks") === "one"
          ? [runningTrack]
          : ["stable", "nightly"];
  const after = params.get("after");
  const observed =
    after === "unreadable"
      ? null
      : after === "target-running"
        ? version
        : after === "unconfirmed"
          ? "0.3.0"
          : runningVersion;
  // `signed=1`: a build that can install updates itself, in any state.
  const supportsRestart =
    kind === "ready" || kind === "offered" || kind === "inspecting" || params.get("signed") === "1";
  // `place=hidden`: macOS runs this copy from its hidden place; `place=finder`: and only the person
  // can move it to Applications; `place=arrived`: the person did, while it was open.
  // On Windows, all-users needs a new installer. registration-failed lets the person retry.
  // download=registration-failed gives that same answer after a press in the update panel.
  // `place=linux`: a Linux copy, which only says a new version exists.
  const place = params.get("place");
  let registrationFailed = place === "registration-failed";
  function installFor(state: DesktopUpdateState): DesktopUpdateSnapshot["install"] {
    if (place === "all-users")
      return { kind: "unavailable-in-this-build", reason: "windows-all-users" };
    if (place === "linux") return { kind: "unavailable-in-this-build", reason: "linux-package" };
    if (registrationFailed && state.kind === "offered")
      return { kind: "unavailable-in-this-build", reason: "windows-registration-failed" };
    if (place === "hidden" || place === "finder" || place === "arrived")
      return {
        kind: "unavailable-in-this-build",
        reason:
          place === "hidden"
            ? "mac-translocated"
            : place === "finder"
              ? "mac-translocated-finder"
              : "mac-in-applications",
      };
    if (kind === "inspection-failed" && state.kind === "verified")
      return {
        kind: "unavailable-in-this-build",
        reason: "inspection-failed",
        failure: {
          stage: "running-signature",
          exitCode: 0,
          signal: null,
          output: "reported",
          helperStep: "parent-code -67065",
          errorCode: null,
          durationMs: 84,
          system: "macOS 27.2.1",
        },
      };
    if (supportsRestart && state.kind === "verified")
      return {
        kind: "restart-available",
        offerId: state.offerId,
        // Only macOS may finish it at a later quit.
        ...(params.get("platform") !== "win32" && { completesOnQuit: true as const }),
        // `room=short`: this Mac has too little for the copy the update's first start makes.
        ...(params.get("room") === "short" && {
          needsRoom: { needed: 2_960_000_000, free: 1_870_000_000 },
        }),
      };
    return {
      kind: "unavailable-in-this-build",
      reason: supportsRestart
        ? "no-verified-download"
        : kind === "unsupported"
          ? "no-installer-path"
          : "build-not-signed",
    };
  }
  const initialState = after === "unreadable" ? states.invalid : states[kind];
  let snapshot: DesktopUpdateSnapshot = {
    state: initialState,
    revision: 0,
    preferenceIssue:
      kind === "preferences"
        ? "preferences-not-read"
        : kind === "storage"
          ? "update-folder-unavailable"
          : kind === "history"
            ? "last-check-not-saved"
            : null,
    pendingTrack: kind === "pending" ? "nightly" : null,
    runningVersion: kind === "invalid" ? null : observed,
    runningTrack: kind === "invalid" || after === "unreadable" ? null : runningTrack,
    selectedTrack: tracks.length ? selectedTrack : null,
    tracks: tracks.map((track) => ({
      track,
      source: params.has("longhost")
        ? "a".repeat(63) + ".example.test"
        : (track === "nightly" ? "beta" : track) + ".updates.example",
    })),
    lastCheck: ["nothing-newer", "history"].includes(kind)
      ? {
          track: params.get("lastTrack") === "nightly" ? "nightly" : selectedTrack,
          readAt: "2026-11-16T22:41:00Z",
        }
      : null,
    lastAttempt:
      after === "target-running" ||
      after === "old-version-running" ||
      after === "unconfirmed" ||
      after === "unreadable"
        ? {
            kind: after === "unreadable" ? "unconfirmed" : after,
            from: runningVersion,
            target: version,
            track: selectedTrack,
            running: observed,
            // quit=not-read: its record of the quit is there and can't be read.
            ...(params.get("quit") === "not-read" && { quit: "not-read" as const }),
          }
        : null,
    // `failed=VERSION`: on Windows, the hand-over of that version failed before this offer.
    // `noroom=VERSION`: and a restart into that one since then stopped for too little room.
    ...(params.has("failed") && {
      lastFailure: {
        version: params.get("failed")!,
        track: selectedTrack,
        state: states["installer-failed"],
        noRoom: params.get("noroom") ?? undefined,
      },
    }),
    install: installFor(initialState),
    idleInstall: true,
    // `leave=on`: the update also installs by itself.
    ...(params.get("leave") === "on" && { installsByItself: true as const }),
    ...(params.get("build") === "1" && { build: FIXTURE_BUILD }),
  };
  /**
   * What the lists show for `next` (F-554): only once a check has run, only from
   * the Beta source, and none with `whatsNew=none`.
   */
  function withNotes(next: DesktopUpdateSnapshot): DesktopUpdateSnapshot {
    const rest = { ...next };
    delete rest.whatsNew;
    const state = next.state;
    // This Mac's update: its list before, and the running build's after.
    if (params.has("thisMac"))
      return {
        ...rest,
        whatsNew:
          next.runningVersion === version
            ? { coming: [], running: THIS_MAC_NOTES }
            : { coming: [{ version, items: THIS_MAC_NOTES }], running: null },
      };
    if (
      params.get("whatsNew") === "none" ||
      next.selectedTrack !== "nightly" ||
      state.kind === "not-checked" ||
      state.kind === "checking" ||
      // As the app: a check that failed read no lists.
      (state.kind === "failed" && state.stage === "check")
    )
      return rest;
    // One Mac update with its installation tip and a short or long list of changes.
    const count = params.get("whatsNew");
    if ("version" in state && (count === "3" || count === "4" || count === "27")) {
      const items = [
        "If it says “Couldn't install”: quit Clawtrate, drag it to Applications and open it again",
        ...FIXTURE_BETA_NOTES[0]!.items,
        ...Array.from({ length: Number(count) - 3 }, (_, i) => `Another change ${i + 4}`),
      ];
      return { ...rest, whatsNew: { coming: [{ version: state.version, items }], running: null } };
    }
    const [offered, skipped] = notes;
    const coming =
      "version" in state && state.version === offered!.version ? [offered!, skipped!] : [];
    // The running build's own list, whichever build that is: after an update, the one installed.
    const own = notes.find((build) => build.version === next.runningVersion)?.items ?? null;
    return coming.length || own ? { ...rest, whatsNew: { coming, running: own } } : rest;
  }
  const thisMac = thisMacStandIn(params, runningVersion, version);
  // After this Mac's update, the new version runs and has nothing newer.
  if (thisMac && params.get("thisMac")?.startsWith("done"))
    snapshot = { ...snapshot, runningVersion: version, state: states["nothing-newer"] };
  snapshot = withNotes(snapshot);
  const listeners = new Set<(s: DesktopUpdateSnapshot) => void>();
  function publish(patch: Partial<Omit<DesktopUpdateSnapshot, "install">>) {
    const state = patch.state ?? snapshot.state;
    snapshot = withNotes({
      ...snapshot,
      ...patch,
      install: installFor(state),
      revision: snapshot.revision + 1,
    });
    for (const listener of listeners) listener(snapshot);
  }
  const reply = (outcome: DesktopUpdateOutcome) => ({ outcome, snapshot });
  return {
    ...thisMac,
    get: async () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check: async (track, revision) => {
      if (snapshot.pendingTrack) return reply("busy");
      if (!snapshot.selectedTrack || !Number.isSafeInteger(revision) || revision < 0)
        return reply("invalid");
      if (snapshot.selectedTrack !== track || revision !== snapshot.revision) return reply("stale");
      publish({
        state: {
          ...states.offered,
          version: versionFor(track),
          offerId: "offer-" + (snapshot.revision + 1),
        },
      });
      return reply("accepted");
    },
    chooseTrack: async (track) => {
      if (snapshot.pendingTrack) return reply("busy");
      if (!tracks.includes(track)) return reply("invalid");
      publish({ pendingTrack: track, state: states["not-checked"], preferenceIssue: null });
      await Promise.resolve();
      if (params.get("save") === "failed")
        publish({ pendingTrack: null, preferenceIssue: "track-not-saved" });
      else publish({ pendingTrack: null, selectedTrack: track });
      return reply("accepted");
    },
    restart: async (id) => {
      // `restart=busy|stale|invalid|silent`: the host refuses, or the request gets no reply (it fails).
      const refusal = params.get("restart");
      if (refusal === "silent") throw new Error("no reply");
      if (refusal === "busy" || refusal === "stale" || refusal === "invalid") return reply(refusal);
      if (snapshot.state.kind !== "verified" || snapshot.state.offerId !== id)
        return reply("stale");
      if (snapshot.install.kind !== "restart-available" || snapshot.install.offerId !== id)
        return reply("invalid");
      // Looked again, and there is no more room than before.
      if (snapshot.install.needsRoom) return reply("accepted");
      publish({ state: { kind: "preparing", version: snapshot.state.version, offerId: id } });
      return reply("accepted");
    },
    setBackgroundDownload: async (on) => {
      const rest = { ...snapshot };
      delete rest.backgroundDownload;
      snapshot = on ? { ...rest, backgroundDownload: true } : rest;
      publish({});
      return reply("accepted");
    },
    setIdleInstall: async (on) => {
      publish({ idleInstall: on });
      return reply("accepted");
    },
    // The copy goes on until the app is gone; `move=ends`: nothing moved.
    moveToApplications: () =>
      params.get("move") === "ends" ? Promise.resolve() : new Promise(() => {}),
    download: async (id) => {
      if (snapshot.pendingTrack) return reply("busy");
      if (snapshot.state.kind !== "offered" || snapshot.state.offerId !== id) return reply("stale");
      if (!registrationFailed && params.get("download") === "registration-failed") {
        registrationFailed = true;
        publish({});
        return reply("invalid");
      }
      // `download=hold`: the transfer runs and its request stays unanswered, as a long one does.
      if (params.get("download") === "hold") {
        publish({ state: { ...states.downloading, version: snapshot.state.version } });
        return new Promise(() => {});
      }
      publish({ state: { ...states.verified, version: snapshot.state.version, offerId: id } });
      return reply("accepted");
    },
  };
}
