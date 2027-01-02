import { EventEmitter } from "node:events";
import type { ChatLinkDelivery } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import {
  argumentsToOpenAgain,
  givesSwitch,
  LinkInbox,
  linkArgument,
  receiveLink,
} from "../src/main/links.ts";
import { givenSetupLink } from "../src/main/other-computer-commands.ts";
import { ServicePages } from "../src/main/service-pages.ts";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { createDesktopBridge } from "../src/renderer/bridge-desktop.ts";

const GATEWAY = "ab".repeat(32);
const LINK = `clawtrate://chat?bot=marlow&gateway=${GATEWAY}&text=Hi`;

describe("links from the operating system", () => {
  it("F-248: takes the link from after `--`, as the registered command passes it, and nothing else", () => {
    expect(linkArgument(["/app/Clawtrate", "--", LINK])).toBe(LINK);
    // Switches Chromium adds, and those of a development launch, come before it.
    expect(
      linkArgument([
        "/app/Clawtrate",
        "--allow-file-access-from-files",
        "/path/to/app",
        "--",
        LINK,
      ]),
    ).toBe(LINK);
    // Without `--` an argument is no link: Chromium has read its switches already.
    expect(linkArgument(["/app/Clawtrate", LINK])).toBeNull();
    expect(linkArgument(["/app/Clawtrate", "/path/to/app", "--user-data-dir=/tmp/x"])).toBeNull();
    expect(linkArgument(["/app/Clawtrate", "--"])).toBeNull();
    expect(linkArgument(["/app/Clawtrate", "--", "https://example.com/clawtrate:"])).toBeNull();
    expect(linkArgument([])).toBeNull();
    // Another case is still a link, so it is shown as invalid rather than ignored.
    expect(linkArgument(["/app/Clawtrate", "--", "CLAWTRATE://chat?x"])).toBe("CLAWTRATE://chat?x");
  });

  it("F-248: a link Windows split into several arguments is one invalid link, and passes no switch", () => {
    // A link with a quote in it, as `"<app>" -- "%1"` hands it over once Windows splits it.
    const split = ["/app/Clawtrate", "--", `${LINK}`, "--user-data-dir=/tmp/other", "--x"];
    const raw = linkArgument(split);
    expect(raw).toBe(`${LINK} --user-data-dir=/tmp/other --x`);
    const inbox = new LinkInbox(() => {});
    inbox.receive(raw!);
    expect(inbox.take()).toEqual({ id: 1, status: "invalid" });
    // Only the first `--` ends the switches; a later one is part of the link.
    expect(linkArgument(["/app/Clawtrate", "--", LINK, "--", "x"])).toBe(`${LINK} -- x`);
  });

  it("F-248: a piece of a split link that looks like a switch does not make the launch automated", () => {
    const split = ["/app/Clawtrate", "--", LINK, "--remote-debugging-port=0", "--inspect"];
    expect(givesSwitch(split, "remote-debugging-port")).toBe(false);
    expect(givesSwitch(split, "inspect")).toBe(false);
    expect(
      givesSwitch(
        ["/app/Clawtrate", "--", "--clawtrate-setup-sandbox=/tmp/x"],
        "clawtrate-setup-sandbox",
      ),
    ).toBe(false);
    // Before `--`, with or without a value, it is one.
    expect(
      givesSwitch(
        ["/app/Clawtrate", "--remote-debugging-port=0", "--", LINK],
        "remote-debugging-port",
      ),
    ).toBe(true);
    expect(givesSwitch(["/app/Clawtrate", "--inspect"], "inspect")).toBe(true);
    // Another switch that starts the same is not it.
    expect(givesSwitch(["/app/Clawtrate", "--inspect-brk"], "inspect")).toBe(false);
  });

  it("#6419: opening again keeps the app's own switches, and a split link stays one link that passes none", () => {
    const argv = ["/app/Clawtrate", "--user-data-dir=/tmp/x", "--", LINK];
    expect(argumentsToOpenAgain(argv, null)).toEqual(["--user-data-dir=/tmp/x"]);
    expect(argumentsToOpenAgain(["/app/Clawtrate"], null)).toEqual([]);
    const split = linkArgument(["/app/Clawtrate", "--", LINK, "--inspect"])!;
    const again = ["/app/Clawtrate", ...argumentsToOpenAgain(argv, split)];
    expect(again).toEqual(["/app/Clawtrate", "--user-data-dir=/tmp/x", "--", split]);
    expect(linkArgument(again)).toBe(split);
    expect(givesSwitch(again, "inspect")).toBe(false);
  });

  it("#4187: an address for Slack's or Discord's page reaches the window as that page, and a way back nobody waits for as late", () => {
    const inbox = new LinkInbox(() => {});
    inbox.receive("clawtrate://connections/slack");
    expect(inbox.take()).toEqual({ id: 1, status: "connections", service: "slack" });
    inbox.receive("clawtrate://chat-link?request=engine.one&code=c0de");
    expect(inbox.take()).toEqual({ id: 2, status: "connections", service: null });
  });

  it("#4187: the address behind Open Clawtrate asks the window for what waits, once, and holds nothing else", () => {
    let told = 0;
    const inbox = new LinkInbox(() => (told += 1));
    inbox.receive("clawtrate://open");
    expect(told).toBe(1);
    expect(inbox.take()).toEqual({ id: 1, status: "waiting" });
    expect(inbox.take()).toBeNull();
    // With anything more or less, it is no such link.
    for (const raw of [
      ...["/", "?bot=marlow", "#x", "/chat?bot=marlow&text=Hi", "er"].map(
        (more) => `clawtrate://open${more}`,
      ),
      "clawtrate://ope",
      "clawtrate://",
      "clawtrate:open",
      "CLAWTRATE://open",
      " clawtrate://open",
    ]) {
      inbox.receive(raw);
      expect(inbox.take(), raw).toMatchObject({ status: "invalid" });
    }
  });

  it("#5730: the link itself waits as long as the window hasn't taken it, never the way back from Slack", () => {
    const inbox = new LinkInbox(() => {});
    expect(inbox.waiting()).toBeNull();
    inbox.receive("clawtrate://open");
    inbox.receive(LINK);
    expect(inbox.waiting()).toBe(LINK);
    inbox.take();
    expect(inbox.waiting()).toBeNull();
    inbox.receive(LINK);
    inbox.back({ engine: "engine-1", service: "slack" });
    expect(inbox.waiting()).toBeNull();
  });

  it("#4187: back from Slack in time, the window is told to show Slack's page, and gets nothing the link held", async () => {
    let told = 0;
    const inbox = new LinkInbox(() => (told += 1));
    const pages = new ServicePages(async () => {});
    const finish = vi.fn(async () => {});
    const url = "https://chat.example/link/engine.one";
    await pages.open({
      url,
      request: "engine.one",
      service: "slack",
      engine: "engine-1",
      stands: () => "waiting",
      finish,
    });
    receiveLink("clawtrate://chat-link?request=engine.one&code=c0de", pages, inbox);
    expect(finish.mock.calls).toEqual([["c0de"]]);
    expect(told).toBe(1);
    expect(inbox.take()).toEqual({
      id: 1,
      status: "connections",
      service: "slack",
      engine: "engine-1",
    });
    // Any other link goes where it always did.
    receiveLink(LINK, pages, inbox);
    expect(inbox.take()).toMatchObject({ id: 2, status: "valid" });
  });

  it("#4187: a way back this app has no open linking for sends nothing to the engine and only says that it came too late", async () => {
    const inbox = new LinkInbox(() => {});
    const finish = vi.fn(async () => {});
    let stands: "waiting" | "on" | "over" = "waiting";
    const page = {
      url: "https://chat.example/link/engine.one",
      request: "engine.one",
      service: "slack",
      engine: "engine-1",
      stands: () => stands,
      finish,
    } as const;
    const pages = new ServicePages(async () => {});
    const came = (request: string, code: string, to = pages) => {
      receiveLink(`clawtrate://chat-link?request=${request}&code=${code}`, to, inbox);
      const { id: _, ...said } = inbox.take()!;
      return said;
    };
    const late = { status: "connections", service: null };
    const shown = { status: "connections", service: "slack", engine: "engine-1" };

    expect(came("engine.one", "c0de"), "before any page was opened").toEqual(late);
    await pages.open(page);
    expect(came("engine.two", "c0de"), "another request").toEqual(late);
    expect(finish).not.toHaveBeenCalled();
    expect(came("engine.one", "c0de")).toEqual(shown);
    expect(came("engine.one", "other"), "a second code").toEqual(shown);
    expect(finish.mock.calls).toEqual([["c0de"]]);
    stands = "over";
    expect(came("engine.one", "c0de"), "after it ended").toEqual(late);

    // One that ended before anything came back, as by Cancel.
    stands = "waiting";
    await pages.open(page);
    stands = "over";
    expect(came("engine.one", "c0de"), "cancelled first").toEqual(late);
    stands = "waiting";
    expect(came("engine.one", "c0de", new ServicePages(async () => {})), "after a restart").toEqual(
      late,
    );
    expect(finish).toHaveBeenCalledOnce();
  });

  it("hands another computer's setup link over as the host writes it, and a malformed one as invalid", () => {
    const inbox = new LinkInbox(() => {});
    inbox.receive("CLAWTRATE://pair?code=abcdefghijklmnopqrst&host=Studio.example.net");
    expect(inbox.take()).toEqual({
      id: 1,
      status: "pair",
      // The host as written; the code in the engine's case.
      link: "clawtrate://pair?host=Studio.example.net&code=ABCDEFGHIJKLMNOPQRST",
    });
    inbox.receive("clawtrate://pair?host=127.0.0.1&code=ABCDEFGHIJKLMNOPQRST");
    expect(inbox.take()).toEqual({ id: 2, status: "invalid" });
    // A spelling a URL parser would read as another address is no setup link.
    inbox.receive("clawtrate://pair?host=0x7f.1:4410&code=ABCDEFGHIJKLMNOPQRST");
    expect(inbox.take()).toEqual({ id: 3, status: "invalid" });
  });

  it("#4124: a link a computer made for itself keeps its key when it is opened, as when it is pasted, and one for an address stays as it is", () => {
    const inbox = new LinkInbox(() => {});
    const key = "k".repeat(43);
    const code = "ABCDEFGHIJKLMNOPQRST";
    for (const [host, kept] of [
      ["127.0.0.1%3A4790", `&key=${key}`],
      ["studio.example.net", ""],
    ]) {
      const link = `clawtrate://pair?host=${host}&code=${code}`;
      inbox.receive(`${link}&key=${key}`);
      expect(inbox.take()).toMatchObject({ status: "pair", link: `${link}${kept}` });
      expect(givenSetupLink(`${link}&key=${key}`)).toBe(`${link}${kept}`);
    }
  });

  it("#4364: hands over the start alone of a link for a newer Clawtrate, for the setup code's sheet to say so", () => {
    const inbox = new LinkInbox(() => {});
    inbox.receive("clawtrate://enroll?host=studio.example.net&secret=x");
    expect(inbox.take()).toEqual({ id: 1, status: "pair", link: "clawtrate://enroll?" });
    inbox.receive("clawtrate://enrolled?a=b");
    expect(inbox.take()).toEqual({ id: 2, status: "invalid" });
  });

  it("F-248: holds the latest link, validated, until the window takes it once", () => {
    let told = 0;
    const inbox = new LinkInbox(() => (told += 1));
    expect(inbox.take()).toBeNull();
    inbox.receive(LINK);
    inbox.receive(`${LINK}&send=1`);
    expect(told).toBe(2);
    expect(inbox.take()).toEqual({ id: 2, status: "invalid" });
    expect(inbox.take()).toBeNull();
    inbox.receive(LINK);
    expect(inbox.take()).toEqual({
      id: 3,
      status: "valid",
      link: { bot: "marlow", gateway: GATEWAY, text: "Hi" },
    });
  });

  it("F-248: refuses a link without logging it", () => {
    const logged = (["debug", "error", "info", "log", "trace", "warn"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    try {
      const inbox = new LinkInbox(() => {});
      inbox.receive(`${LINK}%C3`);
      expect(inbox.take()).toEqual({ id: 1, status: "invalid" });
      for (const spy of logged) expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

const sent = (id: number, text: string): ChatLinkDelivery => ({
  id,
  status: "valid",
  link: { bot: "marlow", gateway: GATEWAY, text },
});
const invalid = (id: number): ChatLinkDelivery => ({ id, status: "invalid" });

/** The preload's API over a fake `ipcRenderer`, whose takes wait for the test's answers. */
async function preload() {
  const waiting: { resolve(link: ChatLinkDelivery | null): void; reject(error: Error): void }[] =
    [];
  const events = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    invoke: vi.fn(
      (..._args: unknown[]) =>
        new Promise<ChatLinkDelivery | null>((resolve, reject) =>
          waiting.push({ resolve, reject }),
        ),
    ),
  });
  const expose = vi.fn();
  vi.resetModules();
  vi.doMock("electron", () => ({
    ipcRenderer: events,
    contextBridge: { exposeInMainWorld: expose },
  }));
  await import("../src/preload/index.ts");
  const api: DesktopHostApi = expose.mock.calls[0]![1];
  /** Answer the take on its way, the only one there may be, and let the page act on it. */
  const answer = async (link: ChatLinkDelivery | null | Error) => {
    expect(waiting, "one take at a time").toHaveLength(1);
    const take = waiting.shift()!;
    if (link instanceof Error) take.reject(link);
    else take.resolve(link);
    await Promise.resolve();
  };
  return { api, events, waiting, answer };
}

it("#8669: a window takes the menu press at startup and while open, only on the connection that offered it", async () => {
  const { api, events } = await preload();
  const state = { connection: { gatewayId: "here", target: 1, hello: 3 } };
  const bridge = await createDesktopBridge({
    ...api,
    hello: async () => ({ state }),
  } as unknown as DesktopHostApi);
  const listener = vi.fn();
  const stop = bridge.onConnectDevice!(listener);
  expect(events.send).toHaveBeenCalledWith("clawtrate:device-menu:take");
  events.emit("clawtrate:device-menu:show", {}, JSON.stringify([null, "here", 1, 2]));
  expect(listener).not.toHaveBeenCalled();
  events.emit("clawtrate:device-menu", {});
  expect(events.send).toHaveBeenCalledTimes(2);
  events.emit("clawtrate:device-menu:show", {}, JSON.stringify([null, "here", 1, 3]));
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
  events.emit("clawtrate:device-menu", {});
  expect(events.send).toHaveBeenCalledTimes(2);
});

describe("links in the page", () => {
  it("F-248: the page takes a link waiting from before it loaded, then each one announced", async () => {
    const { api, events, waiting, answer } = await preload();
    const received: ChatLinkDelivery[] = [];
    const stop = api.onChatLink((link) => received.push(link));
    await answer(sent(1, "Hi"));
    expect(received).toEqual([sent(1, "Hi")]);
    events.emit("clawtrate:link", {});
    await answer(null);
    events.emit("clawtrate:link", {});
    await answer(invalid(2));
    expect(received).toEqual([sent(1, "Hi"), invalid(2)]);
    // Only the channel crosses: the page sends nothing of its own.
    expect(events.invoke.mock.calls).toEqual(Array(3).fill(["clawtrate:link:take"]));
    stop();
    expect(events.listenerCount("clawtrate:link")).toBe(0);
    expect(waiting).toHaveLength(0);
  });

  it("F-248: asks while a take is on its way make one more take, and only its newer link is handed over", async () => {
    const { api, events, waiting, answer } = await preload();
    const listener = vi.fn();
    api.onChatLink(listener);
    events.emit("clawtrate:link", {});
    events.emit("clawtrate:link", {});
    api.onChatLink(() => {})();
    expect(events.invoke).toHaveBeenCalledOnce();
    await answer(sent(3, "Older"));
    expect(listener, "held for the take asked for meanwhile").not.toHaveBeenCalled();
    await answer(sent(4, "Newer"));
    expect(listener.mock.calls).toEqual([[sent(4, "Newer")]]);
    expect(events.invoke).toHaveBeenCalledTimes(2);
    expect(waiting).toHaveLength(0);
  });

  it("F-248: a subscription made while an older take is on its way gets the newer link waiting, not the older", async () => {
    const { api, answer } = await preload();
    const gone = vi.fn();
    api.onChatLink(gone)();
    const fresh = vi.fn();
    api.onChatLink(fresh);
    await answer(sent(5, "Older"));
    expect(fresh).not.toHaveBeenCalled();
    await answer(sent(6, "Newer"));
    expect(fresh.mock.calls).toEqual([[sent(6, "Newer")]]);
    expect(gone).not.toHaveBeenCalled();
  });

  it("F-248: when the take asked for meanwhile brings nothing or fails, the link taken before still arrives", async () => {
    const { api, events, waiting, answer } = await preload();
    const listener = vi.fn();
    api.onChatLink(listener);
    events.emit("clawtrate:link", {});
    await answer(sent(7, "Taken"));
    await answer(null);
    expect(listener.mock.calls).toEqual([[sent(7, "Taken")]]);
    events.emit("clawtrate:link", {});
    events.emit("clawtrate:link", {});
    await answer(sent(8, "Taken too"));
    await answer(new Error("No handler registered for 'clawtrate:link:take'"));
    expect(listener.mock.calls).toEqual([[sent(7, "Taken")], [sent(8, "Taken too")]]);
    // A failed take is not tried again on its own.
    expect(waiting).toHaveLength(0);
    expect(events.invoke).toHaveBeenCalledTimes(4);
  });

  it("F-248: a link taken with no one subscribed waits for the next subscription, which asks first", async () => {
    const { api, answer } = await preload();
    api.onChatLink(() => {})();
    await answer(sent(9, "Waiting"));
    const next = vi.fn();
    const stopNext = api.onChatLink(next);
    expect(next, "not before its own take answers").not.toHaveBeenCalled();
    await answer(null);
    expect(next.mock.calls).toEqual([[sent(9, "Waiting")]]);
    stopNext();
    // A newer link the main process holds replaces the one waiting here.
    api.onChatLink(() => {})();
    await answer(sent(10, "Replaced"));
    const last = vi.fn();
    api.onChatLink(last);
    await answer(sent(11, "Newest"));
    expect(last.mock.calls).toEqual([[sent(11, "Newest")]]);
    expect(next).toHaveBeenCalledOnce();
  });

  it("F-248: a link goes to the listeners there are as it is handed over: none closed meanwhile, none added by a call", async () => {
    const { api, answer } = await preload();
    let stopSecond = () => {};
    const added = vi.fn();
    const first = vi.fn(() => {
      stopSecond();
      api.onChatLink(added);
    });
    const second = vi.fn();
    api.onChatLink(first);
    stopSecond = api.onChatLink(second);
    await answer(null);
    await answer(sent(12, "Now"));
    expect(first.mock.calls).toEqual([[sent(12, "Now")]]);
    expect(second, "closed by the first listener").not.toHaveBeenCalled();
    expect(added, "added by the first listener").not.toHaveBeenCalled();
    // The added subscription's own take finds nothing newer, and the link is not given twice.
    await answer(null);
    expect(added).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledOnce();
  });

  it("F-248: a listener that throws, or a take that fails, leaves the others their link and no unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { api, events, answer } = await preload();
      const throws = vi.fn(() => {
        throw new Error("screen gone");
      });
      const other = vi.fn();
      api.onChatLink(throws);
      api.onChatLink(other);
      await answer(null);
      await answer(invalid(1));
      expect(throws).toHaveBeenCalledOnce();
      expect(other.mock.calls).toEqual([[invalid(1)]]);
      events.emit("clawtrate:link", {});
      await answer(new Error("No handler registered for 'clawtrate:link:take'"));
      // One turn of the event loop, after which Node reports any rejection left unhandled.
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("F-248: the renderer's bridge hands its listener to the preload and returns its stop", async () => {
    const stop = () => {};
    const onChatLink = vi.fn(() => stop);
    const api = {
      hello: async () => ({ info: {}, state: {} }),
      onState: () => () => {},
      onChatLink,
    };
    const bridge = await createDesktopBridge(api as unknown as DesktopHostApi);
    const listener = () => {};
    expect(bridge.onChatLink?.(listener)).toBe(stop);
    expect(onChatLink).toHaveBeenCalledWith(listener);
  });
});
