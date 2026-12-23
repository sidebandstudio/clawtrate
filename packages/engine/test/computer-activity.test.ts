import { expect, it, vi } from "vitest";
import type { ComputerHost } from "../src/computer.ts";
import { computerActivity } from "../src/tools/computer-activity.ts";

it("#3348: the local Stop action follows people without restarting the session or reading the screen", () => {
  vi.useFakeTimers();
  try {
    const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
    const preview = vi.fn();
    const stop = vi.fn();
    const stopTurn = vi.fn();
    const active = computerActivity({ activity, preview, perform: vi.fn(), close: vi.fn() }, stop)!;
    const first = new AbortController();
    const second = new AbortController();
    const current = () => activity.mock.lastCall![0];
    active.watch(first.signal, undefined, 4000, stopTurn);
    const initial = current()!;
    expect(initial).toMatchObject({ kind: "watching", name: undefined });
    active.watch(second.signal, "Office", 4000, stopTurn);
    active.watch(first.signal, undefined, 4000, stopTurn);
    expect(activity).toHaveBeenCalledOnce();
    active.bot("Ada");
    expect(current()).toMatchObject({ kind: "bot", name: "Ada" });
    active.control(second.signal);
    expect(current()).toMatchObject({ kind: "controlling", name: "Office" });
    active.watch(second.signal, "Studio", 4000, stopTurn);
    expect(current()).toMatchObject({ kind: "controlling", name: "Studio" });
    active.control(undefined);
    expect(current()).toMatchObject({ kind: "bot", name: "Ada" });
    active.bot(undefined);
    first.abort();
    expect(current()).toMatchObject({ kind: "watching", name: "Studio", stop: initial.stop });
    vi.advanceTimersByTime(3500);
    active.watch(second.signal, "Studio", 4000, stopTurn);
    vi.advanceTimersByTime(3500);
    expect(current()?.name).toBe("Studio");
    vi.advanceTimersByTime(500);
    expect(current()).toBeNull();
    expect(stop).not.toHaveBeenCalled();

    active.watch(second.signal, "Studio", 4000, stopTurn);
    initial.stop();
    expect(stopTurn).not.toHaveBeenCalled();
    expect(current()?.name).toBe("Studio");
    const end = current()!.stop;
    end();
    end();
    expect(stop).toHaveBeenCalledOnce();
    expect(stopTurn).toHaveBeenCalledOnce();
    expect(current()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(preview).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("#4626: the Mac is told as a bot starts and stops waiting for the person, under the same Stop", () => {
  const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
  const active = computerActivity({ activity, perform: vi.fn(), close: vi.fn() }, vi.fn())!;
  active.bot("Ada");
  active.bot("Ada", true);
  active.bot("Ada", true);
  active.bot("Ada");
  active.bot("Ada");
  const stop = activity.mock.calls[0]![0]!.stop;
  expect(activity.mock.calls).toEqual([
    [{ kind: "bot", name: "Ada", stop }],
    [{ kind: "bot", name: "Ada", waiting: true, stop }],
    [{ kind: "bot", name: "Ada", stop }],
  ]);
  active.clear();
});
