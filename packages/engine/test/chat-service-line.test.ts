// The engine's one connection to the channel service (#4187): when it is there at all, whom it
// speaks to, and what a cut, a sleep or a lie does to it. Stand-ins only, on loopback.
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { CHAT_FRAME_MAX_BYTES, CHAT_PROTOCOL } from "@clawtrate/core/chat-service";
import { expect, it, onTestFinished } from "vitest";
import { WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { CHAT_KEY_FILE, chatKey } from "../src/chat/service-key.ts";
import {
  CHAT_DIAL_MS,
  CHAT_LOOK_MS,
  CHAT_REFUSED_MAX_MS,
  ChatSocket,
} from "../src/chat/service-socket.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  DIRECT,
  discord,
  DISCORD_DIRECT,
  soon,
} from "./chat-service-stand-in.ts";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("#4187: an engine whose build names no service offers neither Slack nor Discord and answers no call of them", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { config: null });
  expect(engine.links()).toBeUndefined();
  const asked = await engine.ask("call", "serviceLinks.start", { service: "slack" });
  expect(asked.ok).toBe(false);
  expect(service.tried).toBe(0);
});

it("#4187: Discord is offered only by a build that has its key", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await expect(engine.call("start", { service: "discord" })).rejects.toThrow("doesn't offer");
  expect(service.tried).toBe(0);
});

it("#4187: the engine connects for a link alone, and leaves once the last is gone", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await pause(50);
  expect(service.tried).toBe(0);
  const linkId = await engine.link();
  expect(service.signedIn).toHaveLength(1);
  await engine.call("unlink", { linkId });
  await soon(() => expect(service.socket?.readyState).toBe(3));
  await soon(() => expect(engine.links()).toMatchObject({ links: [], reachable: false }));
  const { tried } = service;
  engine.clock.advance(120_000);
  await pause(50);
  expect(service.tried).toBe(tried);
});

it("#4187: with its last Discord link gone the engine leaves at once", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: discord().key },
  });
  const linkId = await engine.link(DISCORD_DIRECT.placeId);
  await engine.call("unlink", { linkId });
  await soon(() => expect(service.links.size).toBe(0));
  await soon(() => expect(service.socket?.readyState).toBe(3));
  expect(service.tried).toBe(1);
});

it("#4187: an unlinked row stays while Slack hasn't confirmed the end of the app's sign-in there", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  service.revoking = true;
  const channel = await engine.link(CHANNEL.placeId);
  const direct = await engine.link();
  // The workspace still has a link, so nothing there ends yet.
  await engine.call("unlink", { linkId: channel });
  await soon(() => expect(engine.links()?.links).toMatchObject([{ id: direct, trouble: null }]));
  // Word of an older sign-in says nothing about a link that is there.
  service.frame({ t: "unrevoked", service: "slack", workspaceId: DIRECT.workspaceId });
  expect(await service.got(service.deliver("none"))).toBe("gone");
  expect(engine.links()?.links).toMatchObject([{ id: direct, trouble: null }]);
  await engine.call("unlink", { linkId: direct });
  await soon(() => expect(service.links.size).toBe(0));
  const cleanup = [{ id: direct, trouble: "cleanup" }];
  await soon(() => expect(engine.links()?.links).toMatchObject(cleanup));
  // Nothing takes it off before that, and the word on another workspace is not on this one.
  await engine.call("unlink", { linkId: direct });
  service.ends("revoked", "W-other");
  expect(await service.got(service.deliver("none"))).toBe("gone");
  expect(engine.links()?.links).toMatchObject(cleanup);

  // Told while the engine was off.
  await engine.close();
  service.ends("revoked");
  const again = await chatEngine(service, { home: engine.home });
  await soon(() => expect(again.links()?.links).toEqual([]));
  await soon(() => expect(service.socket?.readyState).toBe(3));
});

it("#4187: a sign-in Slack never confirmed as ended is said until its person takes it off", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const unlinked = async () => {
    service.revoking = true;
    const linkId = await engine.link();
    await engine.call("unlink", { linkId });
    await soon(() => expect(service.links.size).toBe(0));
    expect(await service.got(service.deliver("none"))).toBe("gone");
    expect(engine.links()?.links).toMatchObject([{ trouble: "cleanup" }]);
    return linkId;
  };
  const said = async (linkId: string) => {
    await soon(() =>
      expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: "unrevoked" }]),
    );
    // Nothing more can come of it, so the engine leaves.
    await soon(() => expect(service.socket?.readyState).toBe(3));
  };
  const first = await unlinked();
  service.ends("unrevoked");
  await said(first);
  await engine.call("unlink", { linkId: first });
  await soon(() => expect(engine.links()?.links).toEqual([]));
  // A day without a word is no confirmation.
  service.revoked = [];
  const second = await unlinked();
  engine.clock.advance(24 * 60 * 60_000);
  await said(second);
});

it("#4187: an unlinking whose answer was lost asks again, and still hears that Slack isn't done", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  service.revoking = true;
  const linkId = await engine.link();
  // The service ends the link, and the line goes before it can say so.
  service.calling = (call) => {
    if (call.kind !== "end") return undefined;
    service.calling = () => undefined;
    service.links.delete(linkId);
    service.cut();
    return new Promise(() => {});
  };
  await engine.call("unlink", { linkId });
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(service.calls.filter(({ kind }) => kind === "end")).toHaveLength(2));
  expect(await service.got(service.deliver("none"))).toBe("gone");
  expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: "cleanup" }]);
  service.ends("revoked");
  await soon(() => expect(engine.links()?.links).toEqual([]));
});

it("#4187: a sign-in that never ended is said also when the unlinking's own answer never came", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  // The service ends the link, the line goes, and Slack is given up on before the engine is back.
  service.calling = (call) => {
    if (call.kind !== "end") return undefined;
    service.calling = () => undefined;
    service.links.delete(linkId);
    service.cut();
    service.ends("unrevoked");
    return new Promise(() => {});
  };
  await engine.call("unlink", { linkId });
  await soon(() => expect(service.calls.filter(({ kind }) => kind === "end")).toHaveLength(2));
  await soon(() => expect(service.socket?.readyState).toBe(3));
  expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: "unrevoked" }]);
  await engine.call("unlink", { linkId });
  await soon(() => expect(engine.links()?.links).toEqual([]));
});

it("#4187: a new link in the workspace takes the place of a sign-in that never ended", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  service.revoking = true;
  await engine.call("unlink", { linkId: await engine.link() });
  await soon(() => expect(engine.links()?.links).toMatchObject([{ trouble: "cleanup" }]));
  service.ends("unrevoked");
  await soon(() => expect(engine.links()?.links).toMatchObject([{ trouble: "unrevoked" }]));
  const linkId = await engine.link(CHANNEL.placeId);
  expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: null }]);
});

it("#4187: where the service doesn't take the sign-in the waits grow to ten minutes, and begin again after", async () => {
  // Its 15th to 17th tries find no service at all.
  let tries = 0;
  const away = () => ++tries > 14 && tries <= 17;
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", verifyClient: () => !away() });
  await once(wss, "listening");
  const origin = `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  const key = chatKey(tempDir("chat-key-"));
  let taken = false;
  wss.on("connection", (socket) => {
    const nonce = "n".repeat(22);
    socket.send(JSON.stringify({ t: "hello", protocol: CHAT_PROTOCOL, origin, nonce }));
    socket.on("message", () => {
      if (!taken) return socket.close(4401);
      const { engineId } = key;
      socket.send(
        JSON.stringify({ t: "ready", engineId, at: Date.now(), links: [], ended: [], stopped: [] }),
      );
      socket.close();
    });
  });
  /** Every wait before another try. None of them is waited out. */
  const waits: number[] = [];
  const socket = new ChatSocket({
    origin,
    key: () => key,
    clock: {
      now: Date.now,
      after(ms, fn) {
        if (ms === CHAT_LOOK_MS || ms === CHAT_DIAL_MS) return () => {};
        waits.push(ms);
        const soonest = setTimeout(fn, 1);
        return () => clearTimeout(soonest);
      },
    },
    wanted: () => true,
    ready: () => {},
    heard: () => {},
    changed: () => {},
  });
  onTestFinished(() => {
    socket.close();
    wss.close();
  });
  socket.update();
  await soon(() => expect(waits.length).toBeGreaterThan(24));
  expect(waits[0]).toBeLessThanOrEqual(1_000);
  expect(waits[12]).toBeGreaterThan(7 * 60_000);
  expect(Math.max(...waits)).toBeLessThanOrEqual(CHAT_REFUSED_MAX_MS);
  // Not even the first wait after a try that found nobody is one of the long ones.
  expect(Math.max(...waits.slice(14, 17))).toBeLessThanOrEqual(60_000);
  expect(waits[24]).toBeGreaterThan(7 * 60_000);
  taken = true;
  const before = waits.length;
  await soon(() => expect(waits.length).toBeGreaterThan(before + 12));
  // One more try may have been under way. A connection that is cut comes back as fast as ever.
  expect(Math.min(...waits.slice(before, before + 3))).toBeLessThanOrEqual(1_000);
  expect(Math.max(...waits.slice(before + 2))).toBeLessThanOrEqual(60_000);
  // Nor does it wait longer for a service that isn't there at all.
  for (const each of wss.clients) each.terminate();
  wss.close();
  const down = waits.length;
  await soon(() => expect(waits.length).toBeGreaterThan(down + 12));
  expect(Math.max(...waits.slice(down))).toBeLessThanOrEqual(60_000);
});

it("#4187: the key is made once, for its user alone, and one that others can read is never used", async () => {
  const home = tempDir("chat-key-");
  const first = chatKey(home);
  const path = join(home, CHAT_KEY_FILE);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const kept = readFileSync(path, "utf8");
  expect(chatKey(home).engineId).toBe(first.engineId);
  expect(readFileSync(path, "utf8")).toBe(kept);
  chmodSync(path, 0o644);
  expect(() => chatKey(home)).toThrow();
  // Windows has no such mode: Node says there that all may read and write it.
  chmodSync(path, 0o666);
  expect(chatKey(home, "win32").engineId).toBe(first.engineId);
  chmodSync(path, 0o600);
  writeFileSync(path, "not a key");
  expect(() => chatKey(home)).toThrow();
  expect(readFileSync(path, "utf8")).toBe("not a key");
});

it("#4187: a service that says it is another address, or takes the engine for another, gets nothing", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  service.hello = { origin: "https://other.example" };
  const refused = engine.call("start", { service: "slack" });
  await soon(() => expect(service.tried).toBeGreaterThan(0));
  engine.clock.advance(11_000);
  await expect(refused).rejects.toThrow("can't reach");
  expect(service.signedIn).toEqual([]);

  // One of before what the two say to each other changed would be misread.
  service.hello = { protocol: 1 };
  const older = engine.call("start", { service: "slack" });
  const tried = service.tried;
  await soon(() => expect(service.tried).toBeGreaterThan(tried));
  engine.clock.advance(11_000);
  await expect(older).rejects.toThrow("can't reach");
  expect(service.signedIn).toEqual([]);

  service.hello = {};
  service.ready = { engineId: "another-engine" };
  const again = engine.call("start", { service: "slack" });
  await soon(() => expect(service.signedIn.length).toBeGreaterThan(0));
  engine.clock.advance(11_000);
  await expect(again).rejects.toThrow("can't reach");
  expect(service.calls).toEqual([]);
});

it.each([
  ["mill", "mill can't reach Clawtrate's server right now."],
  [undefined, "This computer can't reach Clawtrate's server right now."],
])(
  "#9523: while the service can't be reached, linking says which computer to check: %s",
  async (computer, said) => {
    const service = await chatService();
    const engine = await chatEngine(service, { ...(computer !== undefined && { computer }) });
    service.away = true;
    const refused = engine.call("start", { service: "slack" });
    await soon(() => expect(service.tried).toBeGreaterThan(0));
    engine.clock.advance(11_000);
    await expect(refused).rejects.toThrow(`${said} Check its internet connection, then try again.`);
    expect(engine.links()?.links).toEqual([]);
  },
);

it("#5898: the first link keeps the update reason on its own device after the service disconnects", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const phone = await engine.device();
  await phone.marked();
  service.protocol++;
  const refused = engine.call("start", { service: "slack" });
  await soon(() =>
    expect(engine.links()).toMatchObject({ outdated: true, linking: { step: "browser" } }),
  );
  engine.clock.advance(11_000);
  await expect(refused).rejects.toThrow("Nothing was linked.");
  await soon(() =>
    expect(engine.links()).toMatchObject({
      links: [],
      reachable: false,
      linking: { step: "ended", service: "slack", why: "outdated" },
    }),
  );
  expect(engine.links()).not.toHaveProperty("outdated");
  expect(phone.shell().serviceLinks).toMatchObject({ linking: null });
  expect(service.calls).toEqual([]);
  service.protocol--;
  await expect(engine.call("start", { service: "slack" })).resolves.toMatchObject({
    url: expect.any(String),
  });
  await soon(() => expect(engine.links()?.linking).toEqual({ step: "browser", service: "slack" }));
  await engine.cancel();
  await soon(() => expect(engine.links()?.linking).toBeNull());
});

it("#5898: no update is asked for once the service takes the engine again", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  service.protocol += 1;
  service.cut();
  await soon(() => expect(engine.links()).toMatchObject({ outdated: true }));
  const refused = engine.call("start", { service: "slack" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "browser" }));
  engine.clock.advance(11_000);
  await expect(refused).rejects.toThrow("Nothing was linked.");
  await soon(() => expect(engine.links()?.linking).toMatchObject({ why: "outdated" }));
  service.protocol -= 1;
  await engine.call("retry");
  await soon(() => expect(engine.links()).toMatchObject({ reachable: true, linking: null }));
});

it("#5859: an engine too old for the service says so, tries again only after an hour, and is let in once updated", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  const outdated = () =>
    soon(() => expect(engine.links()).toMatchObject({ reachable: false, outdated: true }));
  /** The service has a new version, which it can only have after a restart. */
  service.protocol += 1;
  service.cut();
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  expect(engine.links()).not.toHaveProperty("outdated");
  engine.clock.advance(2_000);
  await outdated();
  expect(service.tried).toBe(2);
  // Nor does a computer that slept try sooner.
  engine.clock.advance(59 * 60_000);
  await pause(50);
  expect(service.tried).toBe(2);
  engine.clock.advance(17 * 60_000);
  await soon(() => expect(service.tried).toBe(3));
  // It says so since the try before. This one has ended once the next is set, over an hour away.
  const next = () => engine.clock.due().map((at) => (at - engine.clock.now()) / 60_000);
  await soon(() => expect(next().some((away) => away > 59 && away <= 75)).toBe(true));
  await outdated();
  // The person asks for it.
  await engine.call("retry");
  await soon(() => expect(service.tried).toBe(4));
  await outdated();
  expect(service.signedIn).toHaveLength(1);

  await engine.close();
  service.protocol -= 1;
  const updated = await chatEngine(service, { home: engine.home });
  await soon(() => expect(updated.links()?.reachable).toBe(true));
  expect(updated.links()).not.toHaveProperty("outdated");
  expect(await service.got(service.deliver(linkId))).toBe("running");
});

it("#5859: an engine newer than the service signs nothing there, and isn't said to need an update", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  service.protocol -= 1;
  service.cut();
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(2_000);
  await soon(() => expect(service.tried).toBe(2));
  await pause(50);
  expect(engine.links()).toMatchObject({ reachable: false });
  expect(engine.links()).not.toHaveProperty("outdated");
  expect(service.signedIn).toHaveLength(1);
});

it("#4187: a cut line comes back, and what was said meanwhile is taken once", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.cut();
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(2_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
  expect(new Set(service.signedIn).size).toBe(1);
  const eventId = service.deliver(linkId, { eventId: "Ev-again" });
  expect(await service.got(eventId)).toBe("running");
  service.gots.length = 0;
  service.deliver(linkId, { eventId: "Ev-again" });
  expect(await service.got(eventId)).toBe("duplicate");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
});

it("#4187: a silent line is dead after 45 seconds, and a Mac that slept looks at once", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  // Asleep for an hour: its first look says so, long before any wait would end.
  engine.clock.advance(60 * 60_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
});

it.each([
  ["ahead", 20 * 60_000],
  ["behind", -20 * 60_000],
])(
  "#5841: a computer whose clock was twenty minutes %s is linked, and takes questions also once that is set right",
  async (_, wrong) => {
    const service = await chatService();
    service.ahead = -wrong;
    const engine = await chatEngine(service);
    const linkId = await engine.link();
    await engine.call("use", { linkId, on: true });
    expect(await service.got(service.deliver(linkId))).toBe("running");
    await soon(() => expect(service.texts()).toHaveLength(1));
    engine.clock.advance(-wrong);
    // Its next look comes within five seconds.
    await soon(() => expect(service.signedIn).toHaveLength(2));
    await soon(() => expect(engine.links()?.reachable).toBe(true));
    expect(await service.got(service.deliver(linkId))).toBe("running");
    await soon(() => expect(service.texts()).toHaveLength(2));
    expect(service.signedIn).toHaveLength(2);
  },
  30_000,
);

it("#4187: a Mac that slept while the service was away doesn't wait out the pause it was in", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  service.away = true;
  service.cut();
  // Each try waits twice as long as the one before, up to a minute.
  for (let n = 2; n <= 8; n++) {
    await soon(() => {
      if (service.tried < n) engine.clock.advance(4_000);
      expect(service.tried).toBeGreaterThanOrEqual(n);
    });
    await pause(50);
  }
  service.away = false;
  engine.clock.advance(20_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
});

it("#4187: a frame too large, or one that is no frame, ends the line and nothing else", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.frame({ t: "event", text: "x".repeat(CHAT_FRAME_MAX_BYTES) });
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(2_000);
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  service.socket!.send("not json");
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(4_000);
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  // A frame of a kind it doesn't know is a newer service's, and harmless.
  service.frame({ t: "weather", rain: true });
  expect(await service.got(service.deliver(linkId))).toBe("running");
});

it("#4187: both sides end what the other no longer has, and the person sees why", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.cut();
  service.end(linkId, "app-removed");
  service.links.set("someone-elses", DIRECT);
  engine.clock.advance(2_000);
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: "app-removed" }]),
  );
  await soon(() =>
    expect(service.calls).toContainEqual(
      expect.objectContaining({ kind: "end", linkId: "someone-elses" }),
    ),
  );
  await soon(() => expect(service.gots.at(-1)).toMatchObject({ linkId, result: "gone" }));
  expect(service.ended.size).toBe(0);
  // It stays on the list until its person takes it off.
  await engine.call("unlink", { linkId });
  await soon(() => expect(engine.links()?.links).toEqual([]));

  // One it has no more, and gives no reason for, is over here too.
  const next = await engine.link();
  service.cut();
  service.links.clear();
  engine.clock.advance(2_000);
  await soon(() => expect(engine.links()?.links).toMatchObject([{ id: next, trouble: "ended" }]));
});

it("#4187: the service has the engine's word of an end, also when that was its last link", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const over = () =>
    soon(() => {
      expect(service.ended.size).toBe(0);
      expect(engine.links()?.reachable).toBe(false);
    });
  const first = await engine.link();
  service.end(first, "app-removed");
  await over();
  expect(engine.links()?.links).toMatchObject([{ id: first, trouble: "app-removed" }]);
  // And of one it was told as it signed in.
  const second = await engine.link();
  service.cut();
  service.end(second, "sign-in-ended");
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(2_000);
  await over();
  expect(engine.links()?.links).toMatchObject([{ id: second, trouble: "sign-in-ended" }]);
});

it("#4187: an end that is told again still says why, until its person takes it off", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const kept = await engine.link(CHANNEL.placeId);
  const linkId = await engine.link();
  service.end(linkId, "app-removed");
  const both = [
    { id: kept, trouble: null },
    { id: linkId, trouble: "app-removed" },
  ];
  await soon(() => expect(engine.links()?.links).toMatchObject(both));
  await soon(() => expect(service.ended.size).toBe(0));
  // As when the engine's word of it was lost.
  for (const signedIn of [2, 3]) {
    service.ended.set(linkId, "app-removed");
    service.cut();
    await soon(() => expect(engine.links()?.reachable).toBe(false));
    engine.clock.advance(2_000);
    await soon(() => expect(service.signedIn).toHaveLength(signedIn));
    await soon(() => expect(service.ended.size).toBe(0));
    expect(await service.got(service.deliver(kept, { eventId: `Ev-${signedIn}` }))).toBe("running");
    expect(engine.links()?.links).toMatchObject(both);
  }
  await engine.call("unlink", { linkId });
  await soon(() => expect(engine.links()?.links).toMatchObject([{ id: kept }]));
});

it.each([
  ["#4187: what the person was told won't run is stopped, and nothing of it is posted", 0],
  ["#5841: the same on a computer whose clock is twelve minutes ahead", -12 * 60_000],
])("%s", async (_, ahead) => {
  const service = await chatService();
  service.ahead = ahead;
  const engine = await chatEngine(service, {
    answer: () => [
      { type: "pause", ms: 1_000 },
      { type: "say", pieces: ["The light is on."] },
    ],
  });
  const linkId = await engine.link();
  // The engine's word of the first comes after the service gave up on it.
  service.slow = true;
  const first = service.deliver(linkId, { threadId: "100.1" });
  expect(await service.got(first)).toBe("running");
  service.slow = false;
  const second = service.deliver(linkId, { threadId: "100.2" });
  expect(await service.got(second)).toBe("running");
  await soon(() => expect(service.texts()).toHaveLength(1));
  const ends = await Promise.all(engine.tasks().map(({ id }) => engine.snapshot(id)));
  expect(ends.map(({ turns }) => turns[0]!.status).sort()).toEqual(["finished", "stopped"]);
  expect(service.posted.find(({ what }) => what.as === "post")?.threadId).toBe("100.2");
  // Once it was answered, there is nothing left to stop.
  service.frame({ t: "late", linkId, eventId: second });
  expect(await service.got(service.deliver(linkId))).toBe("running");
  await soon(() => expect(service.texts()).toHaveLength(2));
});
