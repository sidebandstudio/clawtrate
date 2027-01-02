import type {
  DesktopUpdateReply,
  DesktopUpdateSnapshot,
  DesktopUpdateState,
} from "@clawtrate/core";
import type { MessageBoxOptions } from "electron";
import { expect, it, vi } from "vitest";
import { quitAsker, updateRestartQuestion } from "../../src/main/menu-bar.ts";
import type { RestartQuestion } from "../../src/main/update/service.ts";
import { menuUpdates } from "../../src/main/update-menu.ts";

const offer = { version: "1.2.4", offerId: "release" };
const offered = { kind: "offered", ...offer, releaseDate: "2026-01-01" } as const;
const verified = { kind: "verified", ...offer, size: 100 } as const;

function snapshot(state: DesktopUpdateState): DesktopUpdateSnapshot {
  return {
    revision: 12,
    runningVersion: "1.2.3",
    runningTrack: "stable",
    selectedTrack: "stable",
    pendingTrack: null,
    tracks: [{ track: "stable", source: "example.org" }],
    lastCheck: null,
    lastAttempt: null,
    preferenceIssue: null,
    state,
    install:
      state.kind === "verified"
        ? { kind: "restart-available", offerId: state.offerId, completesOnQuit: true }
        : { kind: "unavailable-in-this-build", reason: "no-verified-download" },
  };
}

function setup(state: DesktopUpdateState = { kind: "not-checked" }) {
  const initial = snapshot(state);
  const accepted = (next: DesktopUpdateState): DesktopUpdateReply => ({
    outcome: "accepted",
    snapshot: snapshot(next),
  });
  let current = initial;
  const service = {
    get: () => current,
    check: vi.fn(async () => accepted({ kind: "nothing-newer" })),
    download: vi.fn(async () => {
      const reply = accepted(verified);
      current = reply.snapshot;
      return reply;
    }),
    askRestart: vi.fn(async (_id: unknown, _seen: unknown, question: () => unknown) => {
      question();
      return accepted({ kind: "handed-to-system", ...offer });
    }),
  };
  const show = vi.fn(async (options: MessageBoxOptions) => options.defaultId ?? 0);
  let exit = new AbortController();
  const inFront = vi.fn(() => true);
  const open = vi.fn();
  const send = vi.fn((_id: number) => false);
  const guard = vi.fn((): "cancel" | undefined => undefined);
  const question = vi.fn((): RestartQuestion => guard);
  const menu = menuUpdates({
    signal: () => exit.signal,
    inFront,
    service: () => service,
    show,
    open,
    send,
    question,
  });
  return {
    ...service,
    exit,
    /** The person cancelled the quit: the next press has a signal of its own. */
    stayed: () => void (exit = new AbortController()),
    inFront,
    checkSource: service.check,
    initial,
    accepted,
    show,
    open,
    send,
    guard,
    question,
    ...menu,
  };
}

it("#8174: the menu checks the selected track and shows the running version without a page", async () => {
  const m = setup();
  await m.check();
  expect(m.checkSource).toHaveBeenCalledExactlyOnceWith("stable", 12);
  expect(m.show).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("up to date"),
      detail: expect.stringContaining("1.2.3"),
    }),
  );
  expect(m.send).not.toHaveBeenCalled();
});

it("#8174: Download leads to a separate restart choice and Later leaves the download alone", async () => {
  const m = setup();
  m.checkSource.mockResolvedValue(m.accepted(offered));
  m.show.mockResolvedValueOnce(0);
  await m.check();
  expect(m.show.mock.calls[0]![0]).toMatchObject({
    message: expect.stringContaining("1.2.4"),
    buttons: ["Download", "Later"],
  });
  expect(m.download).toHaveBeenCalledExactlyOnceWith("release");
  expect(m.show.mock.calls[1]![0]).toMatchObject({
    buttons: ["Restart to Update", "Later"],
    defaultId: 1,
    cancelId: 1,
    detail: expect.stringContaining("unsent words"),
  });
  expect(m.askRestart).not.toHaveBeenCalled();
});

it("#8174: when the page cannot answer, the person can still restart with the usual quit question", async () => {
  const m = setup(verified);
  m.send.mockImplementation(() => {
    throw new Error("page gone");
  });
  m.show.mockResolvedValue(0);
  await m.check();
  expect(m.checkSource).not.toHaveBeenCalled();
  expect(m.show.mock.calls[0]![0]).toMatchObject({
    detail: expect.stringContaining("unsent words"),
    defaultId: 1,
  });
  expect(m.show.mock.calls[0]![0].detail).toContain("1.2.4");
  expect(m.askRestart).toHaveBeenCalledExactlyOnceWith("release", 12, expect.any(Function));
  expect(m.guard).toHaveBeenCalledOnce();
});

it("#8174: a frozen page times out and only a fresh answer can describe messages before restart", async () => {
  vi.useFakeTimers();
  try {
    const m = setup(verified);
    m.send.mockReturnValue(true);
    const waiting = m.check();
    await vi.advanceTimersByTimeAsync(1500);
    await waiting;
    expect(m.show.mock.calls[0]![0].detail).toContain("unsent words");
    const again = m.check();
    m.answered(m.send.mock.calls[0]![0], "");
    m.answered(m.send.mock.calls[1]![0], "1 unsent file will be lost.");
    await again;
    expect(m.show.mock.calls[1]![0].detail).toContain("1 unsent file will be lost.");
    expect(m.show.mock.calls[1]![0].detail).toContain("next time you quit");
    expect(m.askRestart).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("#8174: a second press during a check starts no other check or dialog", async () => {
  const m = setup();
  const held = Promise.withResolvers<DesktopUpdateReply>();
  m.checkSource.mockReturnValueOnce(held.promise);
  const first = m.check();
  await m.check();
  held.resolve(m.accepted(offered));
  await first;
  expect(m.checkSource).toHaveBeenCalledOnce();
  expect(m.show).toHaveBeenCalledOnce();
  expect(m.download).not.toHaveBeenCalled();
});

it.each<DesktopUpdateState>([
  { kind: "checking" },
  { kind: "downloading", version: offer.version, received: 20, expected: 100 },
  { kind: "preparing", ...offer },
  { kind: "handing-off", ...offer },
  { kind: "handed-to-system", ...offer },
  { kind: "handoff-unconfirmed", ...offer },
])("#8174: the menu leaves a running update alone during $kind", async (state) => {
  const m = setup(state);
  await m.check();
  expect(m.show).toHaveBeenCalledOnce();
  expect(m.checkSource).not.toHaveBeenCalled();
  expect(m.download).not.toHaveBeenCalled();
  expect(m.askRestart).not.toHaveBeenCalled();
});

it("#8174: a failed check explains why and opens the website only on request", async () => {
  const m = setup();
  m.checkSource.mockResolvedValue(
    m.accepted({ kind: "failed", stage: "check", reason: "timed-out" }),
  );
  await m.check();
  expect(m.open).not.toHaveBeenCalled();
  expect(m.show.mock.calls[0]![0]).toMatchObject({
    detail: expect.stringContaining("too long"),
    buttons: ["Open Website", "Later"],
  });
  m.show.mockResolvedValueOnce(0);
  await m.check();
  expect(m.open).toHaveBeenCalledExactlyOnceWith("https://clawtrate.dev/");
});

it.each([
  ["mac-translocated", "Move it to Applications."],
  ["mac-translocated-finder", "Quit Clawtrate and drag it to Applications in Finder."],
  ["mac-in-applications", "Quit and open it again to finish."],
] as const)(
  "#8174: %s gives the same directions as Settings without starting an update",
  async (reason, detail) => {
    const m = setup();
    m.initial.install = { kind: "unavailable-in-this-build", reason };
    await m.check();
    expect(m.show.mock.calls[0]![0].detail).toBe(detail);
    expect(m.checkSource).not.toHaveBeenCalled();
  },
);

it("#8174: an administrator password is explained before a manual restart", async () => {
  const m = setup(verified);
  m.initial.asksPassword = true;
  await m.check();
  expect(m.show.mock.calls[0]![0].detail).toContain("administrator's password");
  expect(m.askRestart).not.toHaveBeenCalled();
});

it("#8174: an offer withdrawn while waiting for the page cannot restart", async () => {
  const m = setup(verified);
  m.send.mockReturnValue(true);
  m.show.mockResolvedValue(0);
  const waiting = m.check();
  m.initial.install = { kind: "unavailable-in-this-build", reason: "artifact-changed" };
  m.answered(m.send.mock.calls[0]![0], "");
  await waiting;
  expect(m.askRestart).not.toHaveBeenCalled();
  expect(m.show.mock.calls[0]![0].message).toContain("Check again");
});

it.each(["check", "download"] as const)(
  "#8174: quitting during a %s suppresses its answer and all later actions",
  async (phase) => {
    const m = setup();
    const held = Promise.withResolvers<DesktopUpdateReply>();
    m.show.mockResolvedValue(0);
    if (phase === "check") m.checkSource.mockReturnValueOnce(held.promise);
    else {
      m.checkSource.mockResolvedValueOnce(m.accepted(offered));
      m.download.mockReturnValueOnce(held.promise);
    }
    const run = m.check();
    if (phase === "download") await vi.waitFor(() => expect(m.download).toHaveBeenCalledOnce());
    m.exit.abort();
    held.resolve(m.accepted(phase === "check" ? offered : verified));
    await run;
    await m.check();
    expect(m.checkSource).toHaveBeenCalledOnce();
    expect(m.show).toHaveBeenCalledTimes(phase === "check" ? 0 : 1);
    expect(m.send).not.toHaveBeenCalled();
    expect(m.askRestart).not.toHaveBeenCalled();
  },
);

it.each(["an answer", "an error"])(
  "#8174: after a cancelled quit the menu checks again, and %s to the check before it says nothing",
  async (late) => {
    const m = setup();
    const held = Promise.withResolvers<DesktopUpdateReply>();
    m.checkSource.mockReturnValueOnce(held.promise);
    const before = m.check();
    m.exit.abort();
    m.stayed();
    const source = Promise.withResolvers<DesktopUpdateReply>();
    m.checkSource.mockReturnValueOnce(source.promise);
    const again = m.check();
    if (late === "an answer") held.resolve(m.accepted(offered));
    else held.reject(new Error("gone"));
    await before;
    expect(m.show).not.toHaveBeenCalled();
    // The one before took nothing of it along: this one goes on from its own answer.
    m.show.mockResolvedValueOnce(0).mockResolvedValue(1);
    source.resolve(m.accepted(offered));
    await again;
    expect(m.download).toHaveBeenCalledOnce();
    expect(m.show).toHaveBeenCalledTimes(2);
  },
);

it("#8174: quitting dismisses the open sheet and even a late Download answer starts nothing", async () => {
  const m = setup();
  const box = Promise.withResolvers<number>();
  m.checkSource.mockResolvedValueOnce(m.accepted(offered));
  m.show.mockReturnValueOnce(box.promise);
  const run = m.check();
  await vi.waitFor(() => expect(m.show).toHaveBeenCalledOnce());
  m.exit.abort();
  expect(m.show.mock.calls[0]![0].signal?.aborted).toBe(true);
  box.resolve(0);
  await run;
  expect(m.download).not.toHaveBeenCalled();
});

it.each(["away", "slow"])(
  "#8174: after a download while %s, Restart waits for a fresh press",
  async (reason) => {
    const m = setup();
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      m.checkSource.mockResolvedValueOnce(m.accepted(offered));
      m.show.mockResolvedValueOnce(0);
      const download = m.download.getMockImplementation()!;
      m.download.mockImplementationOnce(async () => {
        if (reason === "slow") now.mockReturnValue(62000);
        else m.inFront.mockReturnValue(false);
        return download();
      });
      await m.check();
      expect(m.show).toHaveBeenCalledOnce();
      expect(m.send).not.toHaveBeenCalled();
      m.inFront.mockReturnValue(true);
      await m.check();
      expect(m.show.mock.calls[1]![0].buttons).toEqual(["Restart to Update", "Later"]);
      expect(m.checkSource).toHaveBeenCalledOnce();
    } finally {
      now.mockRestore();
    }
  },
);

it.each([false, true])(
  "#8174: a refused pause explains the engine did not answer unless the person cancelled (%s)",
  async (cancel) => {
    const m = setup(verified);
    m.show.mockResolvedValueOnce(0);
    m.guard.mockReturnValue("cancel");
    m.askRestart.mockImplementationOnce(async (_id, _seen, question) => {
      if (cancel) question();
      return m.accepted(verified);
    });
    await m.check();
    expect(m.show).toHaveBeenCalledTimes(cancel ? 1 : 2);
    if (!cancel)
      expect(m.show.mock.calls[1]![0]).toMatchObject({
        detail: expect.stringContaining("didn't answer"),
        buttons: ["Open Website", "Later"],
        defaultId: 1,
        cancelId: 1,
      });
  },
);

it("#9097: a recording made while the menu asks is named before the restart, and Cancel keeps it", async () => {
  const m = setup(verified);
  let recording: string | null = null;
  const asked: string[] = [];
  const ask = quitAsker({
    now: () => ({
      ...{ own: null, background: null },
      lost: new Map(recording ? [["recording one", "A recording is waiting in Ada's chat."]] : []),
    }),
    show({ message, buttons }) {
      asked.push(message);
      return buttons.indexOf("Cancel");
    },
    caughtUp: async () => {},
    quit: () => {},
    stayed: () => {},
  });
  m.question.mockImplementation(() =>
    updateRestartQuestion(
      () => recording,
      () => null,
      ask,
      ask.losses,
    ),
  );
  m.show.mockImplementationOnce(async () => {
    recording = "first";
    return 0;
  });
  const answers: unknown[] = [];
  m.askRestart.mockImplementationOnce(async (_id, _seen, question) => {
    answers.push(question());
    return m.accepted(verified);
  });
  await m.check();
  expect(asked).toEqual(["A recording is waiting in Ada's chat. Quit and lose it?"]);
  expect(answers).toEqual(["cancel"]);
  expect(m.show).toHaveBeenCalledOnce();
});

it("#8174: a restart without enough room says how much it needs, not that the engine is silent", async () => {
  const m = setup(verified);
  m.show.mockResolvedValueOnce(0);
  m.askRestart.mockImplementationOnce(async () => {
    const reply = m.accepted(verified);
    const needsRoom = { needed: 2_960_000_000, free: 1_870_000_000 };
    const install = { kind: "restart-available" as const, offerId: offer.offerId, needsRoom };
    return { ...reply, snapshot: { ...reply.snapshot, install } };
  });
  await m.check();
  expect(m.show.mock.calls[1]![0]).toMatchObject({
    message: "Couldn't restart to update.",
    detail: "This update needs 3 GB free. You have 1.8 GB. Clawtrate stays on 1.2.3 until then.",
  });
  expect(m.show.mock.calls[1]![0].buttons).toBeUndefined();
});

it("#8174: a check that a proxy stopped names the proxy", async () => {
  const m = setup();
  m.checkSource.mockResolvedValueOnce(
    m.accepted({ kind: "failed", stage: "check", reason: "proxy-refused" }),
  );
  await m.check();
  expect(m.show.mock.calls[0]![0]).toMatchObject({
    message: "Couldn't check for updates.",
    detail: "The proxy on this Mac refused the connection.",
  });
});

it("#8174: a second press reports the current download percentage without starting another download or stacking sheets", async () => {
  const m = setup();
  const held = Promise.withResolvers<DesktopUpdateReply>();
  const progress = Promise.withResolvers<number>();
  m.checkSource.mockResolvedValueOnce(m.accepted(offered));
  m.show.mockResolvedValueOnce(0).mockReturnValueOnce(progress.promise);
  m.download.mockImplementationOnce(() => {
    m.initial.state = { kind: "downloading", version: offer.version, received: 23, expected: 50 };
    return held.promise;
  });
  const run = m.check();
  await vi.waitFor(() => expect(m.download).toHaveBeenCalledOnce());
  const second = m.check();
  await m.check();
  expect(m.show).toHaveBeenCalledTimes(2);
  expect(m.show.mock.calls[1]![0].message).toMatch(/downloading.*46%/i);
  expect(m.download).toHaveBeenCalledOnce();
  expect(m.checkSource).toHaveBeenCalledOnce();
  progress.resolve(0);
  await second;
  held.resolve(m.accepted(verified));
  await run;
});

it("#8174: an error from the update source and a busy updater have different answers", async () => {
  const m = setup();
  m.checkSource
    .mockResolvedValueOnce(m.accepted({ kind: "failed", stage: "check", reason: "http-status" }))
    .mockResolvedValueOnce({ outcome: "busy", snapshot: m.initial });
  await m.check();
  await m.check();
  expect(m.show.mock.calls[0]![0].detail).toContain("answered with an error");
  expect(m.show.mock.calls[1]![0].message).toContain("in progress");
});

it("#8174: a restart error names the restart and a staged update explains the next quit", async () => {
  const m = setup(verified);
  m.show.mockResolvedValueOnce(0);
  m.askRestart.mockRejectedValueOnce(new Error("no answer"));
  await m.check();
  expect(m.show.mock.calls[1]![0].message).toContain("restart");
  m.initial.state = { kind: "handed-to-system", ...offer };
  await m.check();
  expect(m.show.mock.calls[2]![0].message).toContain("when you quit");
});
