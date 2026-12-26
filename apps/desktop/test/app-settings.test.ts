// The app carries out what a bot asks of its own settings on this device (#3873). The app decides:
// its own list of settings, each request's exact fields, and one change at a time. The engine and
// the window here are stand-ins the test drives.
import { PAGE_SETTINGS, type AppSettingAnswer, type AppSettingAsk } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  askOf,
  carryAppSettings,
  carryOn,
  MAX_KEPT_REQUESTS,
  PAGE_WAIT_MS,
  pageSettings,
  type AppSettingsPart,
} from "../src/host/app-settings.ts";
import { APP_SETTINGS } from "../../../packages/engine/src/app-settings.ts";

type Listener = (request: unknown, answer: (value: unknown) => void) => void;
const DARK = { do: "set", setting: "appearance", value: "dark" } as const;
const DONE: AppSettingAnswer = {
  set: { from: { value: "light", name: "Light" }, to: { value: "dark", name: "Dark" } },
};
/** The engine that asked; the page keeps nothing of one. */
const HOME = { id: "home-1", state: {} } as never;
const now = <T>(work: () => Promise<T>) => work();

/** A client the test drives: what the app says it carries, and the requests it is sent. */
function standClient() {
  let listener: Listener | null = null;
  let said: readonly string[] = [];
  return {
    client: {
      carryAppSettings(given: Listener, settings: readonly string[]) {
        [listener, said] = [given, settings];
        return () => (listener = null);
      },
    } as never,
    said: () => said,
    listening: () => listener !== null,
    ask: (request: unknown) => new Promise<unknown>((resolve) => listener!(request, resolve)),
    /** Whether a request is answered at all. */
    answered(request: unknown) {
      const answer = vi.fn();
      listener!(request, answer);
      return answer;
    },
  };
}
const part = (answer: (ask: AppSettingAsk) => AppSettingAnswer = () => DONE) => {
  const asked: AppSettingAsk[] = [];
  const made: AppSettingsPart = {
    settings: PAGE_SETTINGS,
    ask(ask) {
      asked.push(ask);
      return answer(ask);
    },
  };
  return { made, asked };
};

describe("#3873: a bot's change to the app's own settings, as the app carries it out", () => {
  it("#3873: a request is taken only with exactly its fields", () => {
    const requestId = "r-1";
    expect(askOf({ requestId, do: "read" })).toEqual({ do: "read" });
    expect(askOf({ requestId, ...DARK })).toEqual(DARK);
    const of = { ...DARK, setting: "bot_notifications", value: "off", of: "ada" };
    expect(askOf({ requestId, ...of })).toEqual(of);
    expect(askOf({ requestId, do: "read", of: "t-1" })).toEqual({ do: "read", of: "t-1" });
    const back = { ...DARK, do: "put-back", was: "light" };
    expect(askOf({ requestId, ...back })).toEqual(back);
    for (const act of ["check", "download"]) {
      expect(askOf({ requestId, do: act })).toEqual({ do: act });
      expect(askOf({ requestId, do: act, setting: "theme" })).toBeUndefined();
    }
    for (const bad of [
      null,
      "read",
      { do: "read" },
      { requestId: "a b", do: "read" },
      { requestId, do: "read", setting: "appearance" },
      { requestId, do: "read", of: "" },
      { requestId, ...DARK, of: 1 },
      { requestId, do: "restart" },
      { requestId, ...DARK, was: "light" },
      { requestId, ...DARK, force: true },
      { requestId, ...DARK, value: "" },
      { requestId, ...DARK, value: 1 },
      { requestId, ...DARK, value: "x".repeat(301) },
      { requestId, ...DARK, do: "put-back" },
    ])
      expect(askOf(bad), JSON.stringify(bad)).toBeUndefined();
  });

  it("#3873: a setting off the app's own list is refused, whatever the engine asks, and nothing is asked of the page", async () => {
    const { client, ask, said } = standClient();
    const { made, asked } = part();
    carryOn(client, [made], now);
    expect(said()).toEqual([...PAGE_SETTINGS]);
    expect(await ask({ requestId: "r-1", ...DARK, setting: "restart" })).toEqual({
      refused: "not-allowed",
    });
    expect(await ask({ requestId: "r-2", ...DARK, force: true })).toEqual({
      refused: "not-allowed",
    });
    // Nothing here keeps the app's updates.
    expect(await ask({ requestId: "r-4", do: "check" })).toEqual({ refused: "not-allowed" });
    expect(asked).toEqual([]);
    expect(await ask({ requestId: "r-3", ...DARK })).toEqual(DONE);
    expect(asked).toEqual([DARK]);
  });

  it("#3873: every setting the page keeps is one the engine's tools name", () => {
    expect(Object.keys(APP_SETTINGS)).toEqual(expect.arrayContaining([...PAGE_SETTINGS]));
  });

  it("#3873: a request sent twice is carried out once", async () => {
    const { client, ask, answered } = standClient();
    const { made, asked } = part();
    carryOn(client, [made], now);
    await ask({ requestId: "r-1", ...DARK });
    const again = answered({ requestId: "r-1", ...DARK });
    for (let n = 2; n <= MAX_KEPT_REQUESTS; n++) await ask({ requestId: `r-${n}`, ...DARK });
    const still = answered({ requestId: "r-1", ...DARK });
    await Promise.resolve();
    expect([again, still].map((each) => each.mock.calls.length)).toEqual([0, 0]);
    expect(asked).toHaveLength(MAX_KEPT_REQUESTS);
  });

  it("#3873: changes run one at a time, from every engine the app is connected to, and stop with it", async () => {
    const [one, two] = [standClient(), standClient()];
    const homes = new Map([["home-1", one.client]]);
    let look = () => {};
    const runtime = {
      homeClients: () => homes,
      client: {
        store: { subscribe: (heard: () => void) => ((look = heard), () => (look = () => {})) },
      },
    } as never;
    const order: string[] = [];
    let release = () => {};
    const made: AppSettingsPart = {
      settings: PAGE_SETTINGS,
      async ask(ask) {
        const value = "value" in ask ? ask.value : ask.do;
        order.push(`${value} starts`);
        if (value === "dark") await new Promise<void>((resolve) => (release = resolve));
        order.push(`${value} ends`);
        return DONE;
      },
    };
    const stop = carryAppSettings(runtime, [made]);
    homes.set("home-2", two.client);
    look();
    const first = one.ask({ requestId: "r-1", ...DARK });
    const second = two.ask({ requestId: "r-1", ...DARK, value: "light" });
    await vi.waitFor(() => expect(order).toEqual(["dark starts"]));
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["dark starts", "dark ends", "light starts", "light ends"]);
    homes.delete("home-1");
    look();
    expect([one.listening(), two.listening()]).toEqual([false, true]);
    stop();
    expect(two.listening()).toBe(false);
  });

  it("#3873: a change that fails in the app says it isn't known, and the next one still runs", async () => {
    const { client, ask } = standClient();
    let fails = true;
    const { made } = part(() => {
      if (fails) throw new Error("gone");
      return DONE;
    });
    const stop = carryAppSettings(
      {
        homeClients: () => new Map([["home-1", client]]),
        client: { store: { subscribe: () => () => {} } },
      } as never,
      [made],
    );
    onTestFinished(stop);
    expect(await ask({ requestId: "r-1", ...DARK })).toEqual({ refused: "no-answer" });
    fails = false;
    expect(await ask({ requestId: "r-2", ...DARK })).toEqual(DONE);
  });

  it("#3873: a read gives the settings of every part, and one part's trouble leaves out only its own", async () => {
    const { client, ask } = standClient();
    const reads = (setting: string): AppSettingsPart => ({
      settings: [setting],
      ask: () => ({ settings: [{ setting, name: "On" }] }),
    });
    const none: AppSettingsPart = { settings: ["theme"], ask: () => ({ refused: "no-window" }) };
    carryOn(client, [none, reads("quiet_hours")], now);
    expect(await ask({ requestId: "r-1", do: "read" })).toEqual({
      settings: [{ setting: "quiet_hours", name: "On" }],
    });
    const alone = standClient();
    carryOn(alone.client, [none], now);
    expect(await alone.ask({ requestId: "r-1", do: "read" })).toEqual({ refused: "no-window" });
  });
});

describe("#3873: the settings the window's page keeps", () => {
  it("#3873: the page is asked once and its answer is taken once", async () => {
    const sent: [number, AppSettingAsk][] = [];
    const page = pageSettings((id, ask) => sent.push([id, ask]) > 0);
    const answer = page.ask(DARK, HOME);
    expect(sent).toEqual([[1, DARK]]);
    page.answered(7, { refused: "changed" });
    page.answered(1, "done");
    page.answered(1, DONE);
    page.answered(1, { refused: "changed" });
    expect(await answer).toEqual(DONE);
  });

  it("#3873: with no window of the app open, nothing is changed; a page that never answers leaves it unknown", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    expect(await pageSettings(() => false).ask(DARK, HOME)).toEqual({ refused: "no-window" });
    const waiting = pageSettings(() => true).ask(DARK, HOME);
    await vi.advanceTimersByTimeAsync(PAGE_WAIT_MS);
    expect(await waiting).toEqual({ refused: "no-answer" });
  });
});
