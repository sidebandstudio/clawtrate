import {
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  noDesktopUpdates,
  type DesktopUpdateSnapshot,
  type DesktopUpdates,
  type DesktopUpdateReply,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { EngineUpdate } from "../src/Updates.tsx";
import { engineBehind, RESTART_ANSWER_MS, UpdateReading } from "../src/update-reading.ts";

const base: DesktopUpdateSnapshot = {
  revision: 3,
  runningVersion: "1.0.0",
  runningTrack: "stable",
  tracks: [
    { track: "stable", source: "stable.example" },
    { track: "nightly", source: "beta.example" },
  ],
  selectedTrack: "stable",
  pendingTrack: null,
  preferenceIssue: null,
  lastCheck: null,
  lastAttempt: null,
  install: { kind: "unavailable-in-this-build", reason: "no-verified-download" },
  state: { kind: "not-checked" },
};
function harness() {
  const first = Promise.withResolvers<DesktopUpdateSnapshot>();
  const reply = Promise.withResolvers<DesktopUpdateReply>();
  let event = (s: DesktopUpdateSnapshot) => {
    void s;
  };
  const stop = vi.fn();
  const host = {
    ...noDesktopUpdates,
    get: vi.fn(() => first.promise),
    subscribe: vi.fn((fn) => {
      event = fn;
      return stop;
    }),
    check: vi.fn(() => reply.promise),
    restart: vi.fn((_id: string, _seen: number) => reply.promise),
    download: vi.fn(() => reply.promise),
    chooseTrack: vi.fn(() => reply.promise),
  } satisfies DesktopUpdates;
  const reader = new UpdateReading(host);
  const disconnect = reader.connect();
  return {
    reader,
    host,
    first,
    reply,
    stop,
    disconnect,
    event: (s: DesktopUpdateSnapshot) => event(s),
  };
}
it("F-231: a newer offer survives an old check reply and an older initial read", async () => {
  const h = harness();
  h.event({ ...base, revision: 2 });
  const check = h.reader.check("stable", 2);
  void h.reader.check("stable", 2);
  const newest: DesktopUpdateSnapshot = {
    ...base,
    revision: 5,
    state: { kind: "offered", version: "1.1.0", releaseDate: "2026-11-01", offerId: "offer-B" },
  };
  h.event(newest);
  h.reply.resolve({ outcome: "stale", snapshot: { ...base, revision: 4 } });
  await check;
  h.first.resolve(base);
  await h.first.promise;
  expect(h.reader.get()).toMatchObject({ snapshot: newest, message: null, working: false });
  expect(h.host.check.mock.calls).toEqual([["stable", 2]]);
  expect(h.host.subscribe).toHaveBeenCalledTimes(1);
  h.disconnect();
  expect(h.stop).toHaveBeenCalledOnce();
});
it("F-231: a stale download carries only the displayed identity and accepts its replacement", async () => {
  const h = harness();
  h.event(base);
  const done = h.reader.download("A");
  h.reply.resolve({
    outcome: "stale",
    snapshot: {
      ...base,
      revision: 4,
      state: { kind: "offered", version: "2.0.0", releaseDate: "2026-11-01", offerId: "B" },
    },
  });
  await done;
  expect(h.host.download.mock.calls).toEqual([["A"]]);
  expect(h.reader.get().snapshot?.state).toMatchObject({ offerId: "B" });
  expect(h.reader.get().message).toBeNull();
});
it.each(["busy", "superseded", "stale", "invalid"] as const)(
  "F-231: handles %s once at the same revision",
  async (outcome) => {
    const h = harness();
    h.event(base);
    const done = h.reader.check("stable", base.revision);
    h.reply.resolve({ snapshot: base, outcome });
    await done;
    expect(h.reader.get().message).toBe(
      outcome === "busy"
        ? null
        : outcome === "invalid"
          ? "Couldn't start the update check."
          : "The update result changed. Review it before checking again.",
    );
    expect(h.host.check).toHaveBeenCalledOnce();
  },
);
it("F-231: rejected reads and commands release the action without replay", async () => {
  const h = harness();
  h.first.reject(Error());
  await vi.waitFor(() => expect(h.reader.get().message).toBe("Couldn't read update settings."));
  h.event(base);
  h.host.check.mockRejectedValueOnce(Error());
  await h.reader.check("stable", base.revision);
  expect(h.reader.get().message).toBe("Couldn't get a reply to the update check.");
  expect(h.host.check.mock.calls).toEqual([["stable", base.revision]]);
  expect(h.reader.get().working).toBe(false);
  h.reply.resolve({ outcome: "busy", snapshot: base });
  await h.reader.check("stable", base.revision);
  expect(h.host.check).toHaveBeenCalledTimes(2);
});

it("F-231: retrying an unreadable Settings page reads once without contacting the update source", async () => {
  const h = harness();
  h.first.reject(Error());
  await vi.waitFor(() => expect(h.reader.get().message).toBe("Couldn't read update settings."));
  const retry = Promise.withResolvers<DesktopUpdateSnapshot>();
  h.host.get.mockReturnValueOnce(retry.promise);
  const done = h.reader.retryRead();
  void h.reader.retryRead();
  expect(h.reader.get().working).toBe(true);
  expect(h.host.get).toHaveBeenCalledTimes(2);
  retry.resolve(base);
  await done;
  expect(h.reader.get()).toMatchObject({ snapshot: base, message: null, working: false });
  expect(h.host.check).not.toHaveBeenCalled();
  expect(h.host.download).not.toHaveBeenCalled();
});

it("F-231: a track choice masks the old offer immediately and rejects overlapping local commands", async () => {
  const h = harness();
  h.event(base);
  const saving = h.reader.chooseTrack("nightly");
  expect(h.reader.get().localChoice).toBe("nightly");
  await h.reader.check("stable", base.revision);
  await h.reader.download("retired");
  await h.reader.chooseTrack("nightly");
  expect(h.host.check).not.toHaveBeenCalled();
  expect(h.host.download).not.toHaveBeenCalled();
  expect(h.host.chooseTrack).toHaveBeenCalledOnce();
  h.event({ ...base, revision: 4, pendingTrack: "nightly" });
  h.reply.resolve({
    outcome: "accepted",
    snapshot: { ...base, revision: 5, preferenceIssue: "track-not-saved" },
  });
  await saving;
  expect(h.reader.get()).toMatchObject({
    localChoice: null,
    snapshot: {
      selectedTrack: "stable",
      state: { kind: "not-checked" },
      preferenceIssue: "track-not-saved",
    },
  });
});

it("F-231: explains a refused offer when its snapshot has no new result", async () => {
  const h = harness();
  const offer: DesktopUpdateSnapshot = {
    ...base,
    state: { kind: "offered", version: "2.0.0", releaseDate: "2026-11-01", offerId: "stale" },
  };
  h.event(offer);
  const pending = h.reader.download("stale");
  h.reply.resolve({ outcome: "stale", snapshot: offer });
  await pending;
  expect(h.reader.get().message).toBe("This offer is no longer current.");
  h.event({ ...offer, revision: 4 });
  expect(h.reader.get().message).toBeNull();
});

it.each(["check", "download", "choose"] as const)(
  "F-231: explains an idle stale %s beside an unrelated settings notice",
  async (action) => {
    const h = harness();
    const previous: DesktopUpdateSnapshot = { ...base, preferenceIssue: "preferences-not-read" };
    h.event(previous);
    const pending =
      action === "check"
        ? h.reader.check("stable", previous.revision)
        : action === "download"
          ? h.reader.download("A")
          : h.reader.chooseTrack("nightly");
    const current: DesktopUpdateSnapshot = {
      ...previous,
      revision: 4,
      selectedTrack: action === "choose" ? "stable" : "nightly",
    };
    h.reply.resolve({ outcome: "stale", snapshot: current });
    await pending;
    expect(h.reader.get()).toMatchObject({
      snapshot: current,
      message: {
        check: "The update track changed. Check the selected source again.",
        download: "This offer is no longer current.",
        choose: "This update track choice is no longer current.",
      }[action],
    });
  },
);

it("F-231: releases unanswered download and track requests without replaying them", async () => {
  const h = harness();
  h.event(base);
  h.host.download.mockRejectedValueOnce(Error());
  await h.reader.download("A");
  expect(h.host.download.mock.calls).toEqual([["A"]]);
  expect(h.reader.get()).toMatchObject({
    working: false,
    message: "Couldn't get a reply to the download request.",
  });
  h.host.chooseTrack.mockRejectedValueOnce(Error());
  await h.reader.chooseTrack("nightly");
  expect(h.host.chooseTrack.mock.calls).toEqual([["nightly"]]);
  expect(h.reader.get()).toMatchObject({
    localChoice: null,
    message: "Couldn't get a reply to the track change.",
  });
});

it.each([
  ["busy", "Another update action is in progress."],
  ["stale", "This offer is no longer current."],
  ["invalid", "Couldn't start the restart."],
  ["superseded", "This offer is no longer current."],
  ["rejected", "Couldn't get a reply to the restart request."],
  ["accepted", null],
] as const)(
  "F-231: consumes one %s restart reply for the confirmed offer",
  async (outcome, message) => {
    const h = harness();
    const snapshot = {
      ...base,
      state: { kind: "verified", version: "1.1.0", offerId: "shown", size: 10 },
      install: { kind: "restart-available", offerId: "shown" },
    } as const;
    h.event(snapshot);
    await h.reader.restart("retired");
    expect(h.host.restart).not.toHaveBeenCalled();
    const pending = h.reader.restart("shown");
    await h.reader.restart("shown");
    await h.reader.chooseTrack("nightly");
    expect(h.host.chooseTrack).not.toHaveBeenCalled();
    expect(h.host.restart.mock.calls).toEqual([["shown", 3]]);
    if (outcome === "rejected") h.reply.reject(Error());
    else h.reply.resolve({ outcome, snapshot });
    await pending;
    expect(h.reader.get()).toMatchObject({ message, working: false });
  },
);
describe("#385: a restart request without an answer", () => {
  const ready = {
    ...base,
    state: { kind: "verified", version: "1.1.0", offerId: "shown", size: 10 },
    install: { kind: "restart-available", offerId: "shown" },
  } as const;
  const silent = {
    message: "There's been no answer to the restart request yet. Clawtrate may still restart.",
    working: false,
  };
  function asked() {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const h = harness();
    h.event(ready);
    return { ...h, pending: h.reader.restart("shown") };
  }
  it("#385: is given up on after 30 seconds, and can be asked for again", async () => {
    const h = asked();
    vi.advanceTimersByTime(RESTART_ANSWER_MS - 1);
    expect(h.reader.get()).toMatchObject({ message: null, working: true });
    vi.advanceTimersByTime(1);
    expect(h.reader.get()).toMatchObject(silent);
    void h.reader.restart("shown");
    // The host tells by the revision seen that this one is the first again.
    expect(h.host.restart.mock.calls).toEqual([
      ["shown", 3],
      ["shown", 3],
    ]);
    expect(h.reader.get()).toMatchObject({ message: null, working: true });
  });
  it("#385: is waited for once its host took it, as while it asks the person", async () => {
    const h = asked();
    h.event({ ...ready, revision: 4 });
    vi.advanceTimersByTime(10 * RESTART_ANSWER_MS);
    expect(h.reader.get()).toMatchObject({ message: null, working: true });
    h.reply.resolve({ outcome: "accepted", snapshot: { ...ready, revision: 4 } });
    await h.pending;
    expect(h.reader.get()).toMatchObject({ message: null, working: false });
  });
  it.each([
    ["accepted", null],
    ["invalid", "Couldn't start the restart."],
    ["busy", "Another update action is in progress."],
    ["rejected", "Couldn't get a reply to the restart request."],
  ] as const)("#385: gives way to an answer that comes late (%s)", async (outcome, message) => {
    const h = asked();
    vi.advanceTimersByTime(RESTART_ANSWER_MS);
    expect(h.reader.get()).toMatchObject(silent);
    if (outcome === "rejected") h.reply.reject(Error());
    else h.reply.resolve({ outcome, snapshot: ready });
    await h.pending;
    expect(h.reader.get()).toMatchObject({ message, working: false });
  });
  const newer = { ...ready, revision: 4 } as const;
  const gone = { ...base, revision: 4, state: { kind: "nothing-newer" } } as const;
  it.each([
    ["busy", newer, "Another update action is in progress."],
    ["stale", gone, "This offer is no longer current."],
  ] as const)(
    "#385: a refusal (%s) is said after a newer snapshot too, before the 30 seconds and after",
    async (outcome, snapshot, message) => {
      for (const late of [false, true]) {
        const h = asked();
        if (late) vi.advanceTimersByTime(RESTART_ANSWER_MS);
        h.event(snapshot);
        expect(h.reader.get()).toMatchObject({ message: null, working: !late });
        h.reply.resolve({ outcome, snapshot });
        await h.pending;
        expect(h.reader.get()).toMatchObject({ message, working: false });
      }
    },
  );
  const lost = "Couldn't get a reply to the restart request.";
  it.each([
    ["the update is still there", newer, lost],
    ["the update is gone", gone, lost],
    [
      "the restart is under way",
      { ...newer, state: { kind: "preparing", version: "1.1.0", offerId: "shown" } },
      null,
    ],
    [
      "the restart failed",
      {
        ...newer,
        state: { kind: "handoff-failed", version: "1.1.0", reason: "installer-failed" },
      },
      null,
    ],
    ["the track is changing", { ...newer, pendingTrack: "nightly" }, null],
  ] satisfies [string, DesktopUpdateSnapshot, string | null][])(
    "#385: a restart request that fails after a newer snapshot says so unless that does (%s)",
    async (_what, snapshot, message) => {
      for (const late of [false, true]) {
        const h = asked();
        if (late) vi.advanceTimersByTime(RESTART_ANSWER_MS);
        h.event(snapshot);
        h.reply.reject(Error());
        await h.pending;
        expect(h.reader.get()).toMatchObject({ message, working: false });
      }
    },
  );
  it("#385: a restart request that fails late says nothing once something else was asked for", async () => {
    const h = asked();
    vi.advanceTimersByTime(RESTART_ANSWER_MS);
    h.event(newer);
    h.host.check.mockResolvedValueOnce({ outcome: "accepted", snapshot: newer });
    await h.reader.check("stable", 4);
    h.reply.reject(Error());
    await h.pending;
    expect(h.reader.get()).toMatchObject({ message: null, working: false });
  });
  it.each(["busy", "stale"] as const)(
    "#385: a late refusal (%s) says nothing once something else was asked for",
    async (outcome) => {
      const snapshot = outcome === "busy" ? newer : gone;
      for (const [check, message] of [
        [() => Promise.reject(Error()), "Couldn't get a reply to the update check."],
        [() => Promise.resolve({ outcome: "accepted", snapshot } as const), null],
      ] as const) {
        const h = asked();
        vi.advanceTimersByTime(RESTART_ANSWER_MS);
        h.event(snapshot);
        h.host.check.mockImplementationOnce(check);
        await h.reader.check("stable", 4);
        expect(h.reader.get()).toMatchObject({ message, working: false });
        h.reply.resolve({ outcome, snapshot });
        await h.pending;
        expect(h.reader.get()).toMatchObject({ message, working: false });
      }
    },
  );
  it("#385: leaves nothing waiting once it was answered", async () => {
    const h = asked();
    h.reply.resolve({ outcome: "busy", snapshot: ready });
    await h.pending;
    expect(vi.getTimerCount()).toBe(0);
  });
});
it("F-231: a stale restart reply cannot replace or contradict a newer handoff", async () => {
  const h = harness();
  const snapshot = {
    ...base,
    state: { kind: "verified", version: "1.1.0", offerId: "shown", size: 10 },
    install: { kind: "restart-available", offerId: "shown" },
  } as const;
  h.event(snapshot);
  const pending = h.reader.restart("shown");
  h.event({
    ...snapshot,
    revision: 5,
    state: { kind: "handed-to-system", version: "1.1.0", offerId: "shown" },
  });
  h.reply.resolve({ outcome: "stale", snapshot });
  await pending;
  expect(h.reader.get()).toMatchObject({ snapshot: { revision: 5 }, message: null });
});

it("F-524: a stale restart reply says why when the offer is gone and no restart began", async () => {
  const h = harness();
  const snapshot = {
    ...base,
    state: { kind: "verified", version: "1.1.0", offerId: "shown", size: 10 },
    install: { kind: "restart-available", offerId: "shown" },
  } as const;
  h.event(snapshot);
  const pending = h.reader.restart("shown");
  // The offer was retired meanwhile: a newer check found nothing to restart into.
  const gone = { ...base, revision: 5, state: { kind: "nothing-newer" } } as const;
  h.reply.resolve({ outcome: "stale", snapshot: gone });
  await pending;
  expect(h.reader.get()).toMatchObject({
    snapshot: { revision: 5 },
    message: "This offer is no longer current.",
    working: false,
  });
});

it("F-554: the lists arriving at the same revision are shown, and older ones never replace them", async () => {
  const h = harness();
  h.first.resolve(base);
  await vi.waitFor(() => expect(h.reader.get().snapshot?.revision).toBe(3));
  const lists = { coming: [], running: ["This build (#1)"] };
  h.event({ ...base, listsRevision: 1, whatsNew: lists });
  expect(h.reader.get().snapshot?.whatsNew).toEqual(lists);
  h.event({ ...base, listsRevision: 1 });
  h.event(base);
  expect(h.reader.get().snapshot?.whatsNew).toEqual(lists);
  // A newer revision still replaces it, whatever its lists.
  h.event({ ...base, revision: 4 });
  expect(h.reader.get().snapshot?.whatsNew).toBeUndefined();
});

it("F-554: lists arriving keep a command's feedback on the screen", async () => {
  const h = harness();
  h.first.resolve(base);
  await vi.waitFor(() => expect(h.reader.get().snapshot?.revision).toBe(3));
  const check = h.reader.check("stable", 3);
  h.reply.reject(new Error("no reply"));
  await check;
  expect(h.reader.get().message).toBe("Couldn't get a reply to the update check.");
  h.event({ ...base, listsRevision: 1, whatsNew: { coming: [], running: ["This build (#1)"] } });
  expect(h.reader.get().snapshot?.whatsNew?.running).toEqual(["This build (#1)"]);
  expect(h.reader.get().message).toBe("Couldn't get a reply to the update check.");
});

const paired: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  engine: true,
  computer: "Devbox",
  serverVersion: "0.2.9",
  scopes: ["read", "operate", "manage"],
};

it("F-748: only an older release of a connected engine needs an update", () => {
  const app = { ...base, runningVersion: "0.2.10" };
  const host = { kind: "desktop", version: "0.2.10" } as const;
  expect(engineBehind(paired, app, host)).toEqual({
    computer: "Devbox",
    version: "0.2.9",
    app: "0.2.10",
  });
  for (const serverVersion of [
    "0.2.10",
    "0.2.11",
    "0.3.0",
    "1.0.0",
    "0.0.0-ci.1",
    "source",
    "unversioned",
    "0.2",
    null,
  ])
    expect(engineBehind({ ...paired, serverVersion }, app, host), String(serverVersion)).toBeNull();
  for (const runningVersion of ["0.3.0-beta.1", "dev", null])
    expect(engineBehind(paired, { ...app, runningVersion }, host)).toBeNull();
  expect(
    engineBehind(
      paired,
      { ...app, state: { kind: "failed", stage: "check", reason: "development-build" } },
      host,
    ),
  ).toBeNull();
  expect(engineBehind({ ...paired, status: "disconnected" }, app, host)).toBeNull();
  const gateway = { ...paired };
  delete gateway.engine;
  expect(engineBehind(gateway, app, host)).toBeNull();
});

it("F-748: an owner sees the update for a service on this Mac, but not the bundled engine", () => {
  const owner = { ...paired, computer: "this Mac", scopes: [...paired.scopes, "owner"] };
  const row = (connection: ConnectionState) => {
    const engine = engineBehind(connection, base, {
      kind: "desktop",
      version: "1.0.0",
    });
    // The engine answered the check: Update engine is offered only then.
    const engineUpdate = { phase: "available", current: "0.2.9", newest: "1.0.0" } as const;
    const bridge = {
      getState: () => ({ ...initialState, connection, engineUpdate }),
      subscribe: () => () => {},
    } as unknown as ClawtrateBridge;
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(EngineUpdate, { engine: engine ?? undefined }),
      }),
    ).replace(/<[^>]*>/g, "");
  };
  expect(row(paired)).toContain(
    "Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer.",
  );
  expect(row(owner)).toContain(
    "Updating restarts the engine on this Mac. This usually takes about a minute. With a long chat history it can take longer.",
  );
  expect(row({ ...owner, bundledEngine: true })).toBe("");
  expect(row({ ...paired, bundledEngine: true })).toBe("");
});

it("F-748: the web host supplies its version when there is no desktop updater", async () => {
  const host = { kind: "web", version: "1.0.0" } as const;
  const snapshot = await noDesktopUpdates.get();
  expect(engineBehind(paired, snapshot, host)?.app).toBe("1.0.0");
  expect(engineBehind({ ...paired, bundledEngine: true }, snapshot, host)).toBeNull();
});

it("#5730: Move to Applications is asked of the host once at a time, and is over when nothing moved", async () => {
  const { reader, host } = harness();
  const ended = Promise.withResolvers<void>();
  const move = vi.fn(() => ended.promise);
  Object.assign(host, { moveToApplications: move });
  const pressed = reader.moveToApplications();
  void reader.moveToApplications();
  expect(move).toHaveBeenCalledOnce();
  expect(reader.get().moving).toBe(true);
  ended.reject(new Error("no reply"));
  await pressed;
  expect(reader.get().moving).toBe(false);
});
