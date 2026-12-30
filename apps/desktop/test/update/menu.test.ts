import type {
  DesktopUpdateReply,
  DesktopUpdateSnapshot,
  DesktopUpdateState,
} from "@clawtrate/core";
import type { MessageBoxSyncOptions } from "electron";
import { expect, it, vi } from "vitest";
import { menuUpdates } from "../../src/main/update/menu.ts";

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
    askRestart: vi.fn(async () => accepted({ kind: "handed-to-system", ...offer })),
  };
  const show = vi.fn((options: MessageBoxSyncOptions) => options.defaultId ?? 0);
  const open = vi.fn();
  const send = vi.fn((_id: number) => false);
  const guard = vi.fn(() => "cancel" as const);
  const menu = menuUpdates({ service: () => service, show, open, send, question: () => guard });
  return {
    ...service,
    checkSource: service.check,
    initial,
    accepted,
    show,
    open,
    send,
    guard,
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
  m.show.mockReturnValueOnce(0);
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
  m.show.mockReturnValue(0);
  await m.check();
  expect(m.checkSource).not.toHaveBeenCalled();
  expect(m.show.mock.calls[0]![0]).toMatchObject({
    detail: expect.stringContaining("unsent words"),
    defaultId: 1,
  });
  expect(m.show.mock.calls[0]![0].detail).toContain("1.2.4");
  expect(m.askRestart).toHaveBeenCalledExactlyOnceWith("release", 12, m.guard);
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
  m.show.mockReturnValueOnce(0);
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
  m.show.mockReturnValue(0);
  const waiting = m.check();
  m.initial.install = { kind: "unavailable-in-this-build", reason: "artifact-changed" };
  m.answered(m.send.mock.calls[0]![0], "");
  await waiting;
  expect(m.askRestart).not.toHaveBeenCalled();
  expect(m.show.mock.calls[0]![0].message).toContain("Check again");
});
