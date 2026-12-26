import type { ComputerAction, ComputerResult } from "@clawtrate/engine/computer";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  windowsScreen,
  type LocalWindow,
  type ScreenWindow,
  type WindowsDesktop,
  type WindowsScreen,
} from "../src/main/windows-screen.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const ready: WindowsDesktop = {
  user: "owner",
  session: "console",
  display: "primary",
  local: true,
  unlocked: true,
  elevated: false,
  securePrompt: false,
  administrator: "absent",
  excluded: { consent: true, pairing: true, keys: true, preview: true },
};

type Run = Parameters<ReturnType<typeof windowsScreen>>[0];

function fixture(overrides: Partial<Run> & { bot?: string } = {}) {
  const app = new AbortController();
  const connection = new AbortController();
  const ended = vi.fn();
  const inspect = vi.fn<WindowsScreen["inspect"]>(() => ready);
  const pressedHere = vi.fn<LocalWindow["pressedHere"]>(() => "physical");
  let change!: (desktop: WindowsDesktop | undefined) => void;
  let view!: ScreenWindow;
  const show = vi.fn<LocalWindow["show"]>((next) => {
    view = next;
    return true;
  });
  type Frame = Awaited<ReturnType<WindowsScreen["next"]>>;
  let request!: ReturnType<typeof Promise.withResolvers<Frame>>;
  const next = vi.fn<WindowsScreen["next"]>(() => {
    request = Promise.withResolvers<Frame>();
    return request.promise;
  });
  const begin = windowsScreen(
    {
      inspect,
      watch(_signal, changed) {
        change = changed;
      },
      next,
    },
    { ...ready, closed: app.signal, show, pressedHere },
    overrides.bot ?? "Scout",
  );
  const run: Run = {
    requestedBy: "Example Owner",
    program: "Example Agent",
    service: "Example Cloud",
    until: performance.now() + 60_000,
    disconnected: connection.signal,
    ended,
    ...overrides,
  };
  const host = begin(run)!;
  function perform(action: ComputerAction, signal: AbortSignal) {
    return new Promise<ComputerResult>((resolve, reject) => {
      void host.perform(action, signal, resolve).catch(reject);
    });
  }
  function question() {
    if (view.kind !== "ask") throw new Error("Missing consent");
    return view;
  }
  function panel() {
    if (view.kind !== "live" && view.kind !== "paused") throw new Error("Missing preview");
    return view;
  }
  const shot = (signal = new AbortController().signal) => perform({ action: "screenshot" }, signal);
  function allow() {
    const result = shot();
    question().allow.press();
    return result;
  }
  function send(desktop = ready, png = Uint8Array.of(1, 2, 3)) {
    request.resolve({ desktop, width: 2, height: 1, png });
    return png;
  }
  function checkEnd(reason: string) {
    expect(view).toEqual({ kind: "ended", reason });
    expect(ended).toHaveBeenCalledExactlyOnceWith(reason);
    expect(vi.getTimerCount()).toBe(0);
  }
  return {
    host,
    perform,
    again: (ended: Run["ended"]) => begin({ ...run, ended }),
    next,
    inspect,
    show,
    pressedHere,
    app,
    connection,
    ended,
    question,
    panel,
    shot,
    allow,
    send,
    checkEnd,
    change: (state: WindowsDesktop | undefined) => change(state),
    fail: () => request.reject(new Error("Private helper detail")),
  };
}

const failed = { status: "failed" };
const picture = { status: "picture", png: "AQID", width: 2, height: 1 };

it("#2880: only a local press in Clawtrate allows this session and names everyone who can see it", async () => {
  const f = fixture();
  expect(Object.keys(f.host).sort()).toEqual(["close", "perform"]);
  expect(await f.perform({ action: "check" }, new AbortController().signal)).toEqual({
    status: "ready",
  });
  expect(f.show).not.toHaveBeenCalled();
  const first = f.shot();
  const ask = f.question();
  expect(ask).toMatchObject({
    title: "Scout wants to see this PC",
    requestedBy: "Requested by Example Owner",
    detail:
      "For up to 2 minutes in this session, Scout, its agent program Example Agent and the Example Cloud service can see everything visible on this screen, including notifications.",
    allow: { label: "Allow" },
    decline: { label: "Don't allow" },
  });
  f.pressedHere.mockReturnValue("remote");
  ask.allow.press();
  expect(await f.shot()).toEqual(failed);
  expect(f.next).not.toHaveBeenCalled();
  f.pressedHere.mockReturnValue("physical");
  ask.allow.press();
  expect(f.panel()).toMatchObject({ kind: "live", preview: null, stop: { label: "Stop" } });
  const bytes = f.send();
  expect(await first).toEqual(picture);
  expect(f.panel().preview).toEqual(Uint8Array.of(1, 2, 3));
  const second = f.shot();
  f.send();
  await Promise.resolve();
  expect(bytes).toEqual(new Uint8Array(3));
  expect(f.next.mock.calls.map(([kind]) => kind)).toEqual(["screenshot", "preview", "screenshot"]);
  f.send();
  expect(await second).toEqual(picture);
  f.panel().stop.press();
  ask.allow.press();
  expect(await f.shot()).toEqual(failed);
  f.checkEnd("Computer use stopped.");
  const next = fixture();
  const again = next.shot();
  next.question().decline.press();
  expect(await again).toEqual(failed);
  expect(next.next).not.toHaveBeenCalled();
});

it("#2880: the local view-only host refuses settings and input even after Allow", async () => {
  const f = fixture();
  const first = f.allow();
  for (const action of [
    { action: "settings", permission: "recording" },
    { action: "click", x: 1, y: 1 },
    { action: "type", text: "test" },
    { action: "quiet" },
  ] as const)
    expect(await f.perform(action, new AbortController().signal)).toEqual(failed);
  f.send();
  expect(await first).toEqual(picture);
  expect(await f.perform({ action: "move", x: 0, y: 0 }, new AbortController().signal)).toEqual(
    failed,
  );
  f.host.close();
});

const unsafe: [string, WindowsDesktop | undefined, string][] = [
  ["lock", { ...ready, unlocked: false }, "This PC is locked."],
  ["no display", { ...ready, display: "" }, "This PC has no available display."],
  ["another user", { ...ready, user: "other" }, "The Windows user or session changed."],
  ["session switch", { ...ready, session: "second" }, "The Windows user or session changed."],
  ["unknown session", undefined, "Clawtrate couldn't verify the session on this PC."],
  [
    "remote session",
    { ...ready, local: false },
    "Clawtrate couldn't verify the session on this PC.",
  ],
  ["elevation", { ...ready, elevated: true }, "Clawtrate couldn't verify the session on this PC."],
  [
    "secure prompt",
    { ...ready, securePrompt: true },
    "Windows needs a person to answer a secure prompt.",
  ],
  [
    "administrator window",
    { ...ready, administrator: "unsafe" },
    "Clawtrate couldn't hide an administrator window.",
  ],
];

it.each(unsafe)(
  "#2880: %s refuses a request, invalidates Allow and ends an active preview",
  async (_, state, reason) => {
    const before = fixture();
    before.inspect.mockReturnValue(state);
    expect(await before.shot()).toEqual(failed);
    before.checkEnd(reason);
    expect(before.next).not.toHaveBeenCalled();

    const asking = fixture();
    const pending = asking.shot();
    asking.inspect.mockReturnValue(state);
    asking.question().allow.press();
    expect(await pending).toEqual(failed);
    asking.checkEnd(reason);
    expect(asking.next).not.toHaveBeenCalled();

    const live = fixture();
    const shot = live.allow();
    const old = live.send();
    expect(await shot).toEqual(picture);
    live.change(state);
    live.change(ready);
    expect(old).toEqual(new Uint8Array(3));
    expect(await live.shot()).toEqual(failed);
    live.checkEnd(reason);
  },
);

it("#2880: a display change or an unsafe capture never reaches the preview or the bot", async () => {
  for (const state of [
    { ...ready, display: "second" },
    { ...ready, securePrompt: true },
  ]) {
    const f = fixture();
    const shot = f.allow();
    const bytes = f.send(state);
    expect(await shot).toEqual(failed);
    expect(bytes).toEqual(new Uint8Array(3));
    expect(f.ended).toHaveBeenCalledOnce();
    expect(f.show.mock.calls.some(([v]) => v.kind === "live" && v.preview)).toBe(false);
  }
});

it.each(["consent", "pairing", "keys", "preview"] as const)(
  "#2880: failure to exclude Clawtrate's %s window pauses visibly until a fresh local press",
  async (name) => {
    const f = fixture();
    const shot = f.allow();
    const bytes = f.send({ ...ready, excluded: { ...ready.excluded, [name]: false } });
    expect(await shot).toEqual(failed);
    expect(bytes).toEqual(new Uint8Array(3));
    expect(f.panel()).toMatchObject({
      kind: "paused",
      title: "Paused because Clawtrate couldn't hide its own windows.",
      preview: null,
      stop: { label: "Stop" },
    });
    f.change(ready);
    expect(await f.shot()).toEqual(failed);
    const resume = f.panel().resume!;
    f.pressedHere.mockReturnValueOnce("injected");
    resume.press();
    expect(f.next).toHaveBeenCalledTimes(1);
    resume.press();
    expect(f.panel().kind).toBe("live");
    f.change({ ...ready, excluded: { ...ready.excluded, keys: false } });
    resume.press();
    expect(f.panel().kind).toBe("paused");
    f.panel().stop.press();
    f.checkEnd("Computer use stopped.");
  },
);

it.each([
  ["Stop", "Computer use stopped."],
  ["disconnect", "The connection to the bot ended."],
  ["expiry", "The time to view this PC ran out."],
  ["exit", "Clawtrate closed on this PC."],
] as const)(
  "#2880: %s clears the preview, queued pictures and a frame arriving late",
  async (cause, reason) => {
    const f = fixture({ until: performance.now() + 1000 });
    const first = f.allow();
    const previous = f.send();
    expect(await first).toEqual(picture);
    const pending = f.shot();
    const active = f.next.mock.calls.at(-1)![1];
    const late = f.send();
    switch (cause) {
      case "Stop":
        f.panel().stop.press();
        break;
      case "disconnect":
        f.connection.abort();
        break;
      case "expiry":
        vi.advanceTimersByTime(1000);
        break;
      case "exit":
        f.app.abort();
        break;
    }
    expect(active.aborted).toBe(true);
    expect(await pending).toEqual(failed);
    expect(previous).toEqual(new Uint8Array(3));
    expect(late).toEqual(new Uint8Array(3));
    expect(await f.shot()).toEqual(failed);
    f.checkEnd(reason);
  },
);

it("#2880: a late Allow, an idle preview and a stale frame expire without restarting", async () => {
  const f = fixture();
  const ask = f.shot();
  const button = f.question().allow;
  vi.advanceTimersByTime(30_000);
  button.press();
  expect(await ask).toEqual(failed);
  expect(f.next).not.toHaveBeenCalled();
  f.checkEnd("The screen request expired.");
  const idle = fixture();
  const shot = idle.allow();
  vi.advanceTimersByTime(4000);
  expect(await shot).toEqual(failed);
  idle.checkEnd("Clawtrate couldn't keep the preview and Stop visible.");
  const stale = fixture();
  const old = stale.allow();
  vi.advanceTimersByTime(1200);
  stale.send();
  expect(await old).toEqual(failed);
  stale.checkEnd("Clawtrate couldn't get a fresh picture of this PC.");
});

it.each([99, 100])(
  "#2880: Allow at 29.9 seconds leaves the original deadline for a picture %i ms later",
  async (delay) => {
    const f = fixture();
    f.inspect.mockImplementationOnce(() => {
      vi.advanceTimersByTime(10);
      return ready;
    });
    const first = f.shot();
    vi.advanceTimersByTime(29_890);
    f.question().allow.press();
    vi.advanceTimersByTime(delay);
    const bytes = f.send();
    if (delay === 99) {
      expect(await first).toEqual(picture);
      vi.advanceTimersByTime(1);
      expect(f.panel().kind).toBe("live");
      f.host.close();
    } else {
      expect(await first).toEqual(failed);
      expect(bytes).toEqual(new Uint8Array(3));
      f.checkEnd("The screen request expired.");
    }
  },
);

it.each([1199, 1200])(
  "#2880: a picture must still be fresh after the preview takes %i ms to appear",
  async (delay) => {
    const f = fixture();
    const first = f.allow();
    f.show.mockImplementationOnce(() => {
      vi.advanceTimersByTime(delay);
      return true;
    });
    const bytes = f.send();
    if (delay === 1199) {
      expect(await first).toEqual(picture);
      f.host.close();
    } else {
      expect(await first).toEqual(failed);
      expect(bytes).toEqual(new Uint8Array(3));
      f.checkEnd("Clawtrate couldn't get a fresh picture of this PC.");
    }
  },
);

it("#2880: without visible Stop, verified recipients or a working screen the host fails closed", async () => {
  for (const missing of [{ requestedBy: "" }, { bot: "" }, { program: " " }, { service: "" }]) {
    const f = fixture(missing);
    expect(await f.shot()).toEqual(failed);
    f.checkEnd("Clawtrate couldn't identify who would see this PC.");
  }
  const hidden = fixture();
  const waiting = hidden.shot();
  hidden.show.mockReturnValueOnce(false);
  hidden.question().allow.press();
  expect(await waiting).toEqual(failed);
  expect(hidden.next).not.toHaveBeenCalled();
  hidden.checkEnd("Clawtrate couldn't keep the preview and Stop visible.");
  const broken = fixture();
  const result = broken.allow();
  broken.fail();
  expect(await result).toEqual(failed);
  broken.checkEnd("Clawtrate couldn't capture the screen on this PC.");
});

it("#2880: cancelling while asking or capturing retires the local buttons and discards a late screenshot", async () => {
  for (const allowed of [false, true]) {
    const f = fixture();
    const cancel = new AbortController();
    const pending = f.shot(cancel.signal);
    const ask = f.question();
    if (allowed) ask.allow.press();
    cancel.abort();
    ask.allow.press();
    const late = allowed ? f.send() : undefined;
    expect(await pending).toEqual(failed);
    expect(f.next).toHaveBeenCalledTimes(allowed ? 1 : 0);
    if (late) expect(late).toEqual(new Uint8Array(3));
    f.checkEnd("Computer use stopped.");
  }
});

it("#2880: a lock before delivery or a lost Stop as the picture appears withholds the screenshot", async () => {
  for (const lock of [true, false]) {
    const f = fixture();
    const pending = f.allow();
    const bytes = f.send();
    if (lock) f.inspect.mockReturnValue({ ...ready, unlocked: false });
    else f.show.mockReturnValueOnce(false);
    expect(await pending).toEqual(failed);
    expect(bytes).toEqual(new Uint8Array(3));
    f.checkEnd(
      lock ? "This PC is locked." : "Clawtrate couldn't keep the preview and Stop visible.",
    );
  }
});

it.each(["remote", "injected", "unknown"] as const)(
  "#2880: a %s press cannot approve, refuse for future runs or resume a paused preview",
  async (source) => {
    const f = fixture();
    const pending = f.shot();
    f.pressedHere.mockReturnValue(source);
    f.question().decline.press();
    f.question().allow.press();
    expect(f.next).not.toHaveBeenCalled();
    f.pressedHere.mockReturnValueOnce("physical");
    f.question().allow.press();
    f.change({ ...ready, excluded: { ...ready.excluded, consent: false } });
    expect(await pending).toEqual(failed);
    f.panel().resume!.press();
    expect(f.panel().kind).toBe("paused");
    expect(f.pressedHere).toHaveBeenLastCalledWith("Resume");
    f.panel().stop.press();
  },
);

it("#2880: Don't allow holds across runs for the bot in the open window", async () => {
  const f = fixture();
  const pending = f.shot();
  const ended = vi.fn();
  expect(f.again(ended)).toBeUndefined();
  expect(ended).toHaveBeenCalledWith("This PC is already in use.");
  f.question().decline.press();
  expect(await pending).toEqual(failed);
  expect(f.again(ended)).toBeUndefined();
  expect(ended).toHaveBeenLastCalledWith("Screen access wasn't allowed.");
  expect(f.show).toHaveBeenCalledTimes(2);
  expect(f.next).not.toHaveBeenCalled();
});

it("#2880: an old Allow cannot answer a later run's question", async () => {
  const f = fixture();
  const pending = f.shot();
  const old = f.question().allow;
  f.host.close();
  expect(await pending).toEqual(failed);
  const next = f.again(vi.fn())!;
  const reply = vi.fn();
  const request = next.perform({ action: "screenshot" }, new AbortController().signal, reply);
  expect(f.question().allow).not.toBe(old);
  old.press();
  expect(f.next).not.toHaveBeenCalled();
  next.close();
  await request;
  expect(reply).toHaveBeenCalledExactlyOnceWith(failed);
});

it("#2880: pause aborts the read and discards a picture arriving after Resume", async () => {
  const f = fixture();
  const pending = f.allow();
  const active = f.next.mock.calls[0]![1];
  const late = f.send();
  f.change({ ...ready, excluded: { ...ready.excluded, keys: false } });
  expect(active.aborted).toBe(true);
  f.panel().resume!.press();
  expect(await pending).toEqual(failed);
  expect(late).toEqual(new Uint8Array(3));
  expect(f.panel()).toMatchObject({ kind: "live", preview: null });
  expect(f.next).toHaveBeenCalledTimes(2);
  f.panel().stop.press();
});

it("#2880: two minutes from Allow ends access even with a longer run and a late Resume", async () => {
  const f = fixture({ until: performance.now() + 300_000 });
  const pending = f.shot();
  vi.advanceTimersByTime(500);
  f.question().allow.press();
  f.change({ ...ready, excluded: { ...ready.excluded, keys: false } });
  expect(await pending).toEqual(failed);
  vi.advanceTimersByTime(119_999);
  f.panel().resume!.press();
  expect(f.panel().kind).toBe("live");
  vi.advanceTimersByTime(1);
  f.checkEnd("The time to view this PC ran out.");
});

it("#2880: a delayed timer cannot extend the time to press Allow", async () => {
  const f = fixture();
  const pending = f.shot();
  const now = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 30_001);
  try {
    f.question().allow.press();
  } finally {
    now.mockRestore();
  }
  expect(await pending).toEqual(failed);
  expect(f.next).not.toHaveBeenCalled();
  f.checkEnd("The screen request expired.");
});

it.each(["lock", "expiry"] as const)(
  "#2880: a %s during encoding withholds the picture before the next read",
  async (cause) => {
    const f = fixture();
    const pending = f.allow();
    const png = Uint8Array.of(1, 2, 3);
    const buffer = png.buffer;
    Object.defineProperty(png, "buffer", {
      get() {
        if (cause === "lock") f.inspect.mockReturnValue({ ...ready, unlocked: false });
        else vi.advanceTimersByTime(1200);
        return buffer;
      },
    });
    f.send(ready, png);
    expect(await pending).toEqual(failed);
    expect(f.next).toHaveBeenCalledTimes(1);
    expect(png).toEqual(new Uint8Array(3));
    f.checkEnd(
      cause === "lock"
        ? "This PC is locked."
        : "Clawtrate couldn't get a fresh picture of this PC.",
    );
  },
);

it.each(["lock", "Stop", "expiry"] as const)(
  "#2880: the caller checks for %s again before handing over the resolved picture",
  async (cause) => {
    const f = fixture();
    const pending = f.allow();
    const bytes = f.send();
    await Promise.resolve();
    expect(f.next).toHaveBeenCalledTimes(2);
    if (cause === "lock") f.inspect.mockReturnValue({ ...ready, unlocked: false });
    else if (cause === "Stop") f.panel().stop.press();
    else vi.advanceTimersByTime(1200);
    expect(await pending).toEqual(failed);
    expect(bytes).toEqual(new Uint8Array(3));
    expect(f.ended).toHaveBeenCalledOnce();
  },
);

it("#2880: the host has no file, log, record, transport or native adapter", () => {
  const source = readFileSync(new URL("../src/main/windows-screen.ts", import.meta.url), "utf8");
  expect(source.match(/from "[^"]+"/g)).toEqual(['from "@clawtrate/engine/computer"']);
  expect(source).not.toMatch(
    /\b(?:console|process|require|fetch|localStorage|indexedDB)\s*(?:\.\w+|\[|\()|\bimport\s*\(/,
  );
});
