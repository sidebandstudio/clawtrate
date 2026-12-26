// Checks compare codes, links and pins as yes or no, so a failure never prints one.
import { createHash, randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { createDevices } from "../../engine/src/devices/devices.ts";
import { testRecord } from "../../engine/test/helpers.ts";
import { manualClock } from "../../engine/test/socket.ts";
import { engineLink, isEngineLink, parseEngineLink } from "../src/link.ts";
import {
  CODE_MS,
  engineEnrollment,
  enrollLink,
  parseEnrollLink,
  phoneEnrollment,
  REQUEST_MS,
  scanAdvice,
  type Ask,
  type Service,
} from "./device-enrollment.ts";

const MINUTE = 60_000;
const OWNER = { person: "ada", role: "owner" };
/** Shaped as an engine's pin. No key is behind it. */
const pinFor = (name: string) => createHash("sha256").update(name).digest("base64url");
const ADVICE =
  "This iPhone wasn't added. On your Mac, look in Paired devices and remove any phone you don't know. Then show a new code.";
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
  const clock = manualClock();
  type Engine = ReturnType<typeof engineEnrollment>;
  type Computer = {
    readonly pin: string;
    readonly warnings: string[];
    online: boolean;
    link: { account: string; person: string } | null;
    engine: Engine;
    restart(): void;
    /** The code's link, for a test that needs one. */
    show(ask: Ask): string;
    shows(ask: Ask, by?: typeof OWNER): boolean;
    /** Whether the entrance is open to a key that has the link. */
    admits(link: string, key: string): boolean;
    /** Goes straight to the computer with a photo of the link, past the phone's own checks. */
    redeems(link: string, key: string): boolean;
    works(key: string): boolean;
  };
  type Route = { computer: Computer; account: string; id: string; selector: string };
  const computers: Computer[] = [];
  const routes: Route[] = [];
  const tickets = new Map<string, Route>();
  const net = {
    /** Everything the account service was told. */
    seen: [] as unknown[],
    /** What the phone's end of each TLS session did, in order. */
    log: [] as string[],
    /** Keeps the service's notices in `held` for the test to let through. */
    holding: false,
    held: [] as (() => void)[],
    /** Another computer's pin, answering in place of the one the code names. */
    impostor: null as string | null,
    /** Holds back the computer's yes or no. */
    receipt: null as PromiseWithResolvers<void> | null,
    /** Holds back the phone's own connection once the computer has accepted it. */
    device: null as PromiseWithResolvers<void> | null,
    /** Holds back the phone's word to keep it. */
    sending: null as PromiseWithResolvers<void> | null,
    /** Holds back the computer's word that it kept the phone. */
    kept: null as PromiseWithResolvers<void> | null,
    devicePin: null as string | null,
    release() {
      net.holding = false;
      for (const notice of net.held.splice(0)) notice();
    },
    notify(ask: Ask) {
      for (const each of computers) {
        tell(each, () => {
          const selector = each.engine.asked(ask);
          if (selector) routes.push({ computer: each, account: ask.account, id: ask.id, selector });
        });
      }
    },
  };

  function tell(to: Computer, notice: () => void) {
    if (!to.online) return;
    if (net.holding) net.held.push(notice);
    else notice();
  }

  function computer(name: string): Computer {
    const pin = pinFor(name);
    const make = (): Engine =>
      engineEnrollment({
        pin,
        clock,
        linked: () => self.link,
        conflict: (message) => {
          self.warnings.push(message);
        },
      });
    const self: Computer = {
      pin,
      warnings: [],
      online: true,
      link: { account: "account-1", person: "ada" },
      engine: make(),
      restart() {
        self.engine = make();
      },
      show(ask) {
        const link = self.engine.showCode(ask.id, OWNER);
        if (link === null) throw new Error("no code was shown");
        return link;
      },
      shows: (ask, by = OWNER) => self.engine.showCode(ask.id, by) !== null,
      admits: (link, key) => self.engine.enter(parseEnrollLink(link)!.target, key) !== null,
      redeems(link, key) {
        const { target, code } = parseEnrollLink(link)!;
        return self.engine.enter(target, key)?.redeem(code) ?? false;
      },
      works: (key) => !!self.engine.connect(key)?.settle(),
    };
    computers.push(self);
    return self;
  }

  const service: Service = {
    ask(ask) {
      net.seen.push(ask);
      net.notify(ask);
    },
    async selectors(account, id) {
      net.seen.push({ account, id });
      return routes
        .filter((route) => route.account === account && route.id === id)
        .map(({ selector }) => selector);
    },
    async ticket(account, id, selector) {
      net.seen.push({ account, id, selector });
      const route = routes.find(
        (each) => each.account === account && each.id === id && each.selector === selector,
      );
      if (!route) return null;
      const ticket = `ticket-${tickets.size + 1}`;
      tickets.set(ticket, route);
      return ticket;
    },
    ended(id) {
      net.seen.push({ id });
      for (const each of computers) tell(each, () => each.engine.ended(id));
    },
  };

  function phone(name: string, signedIn = "account-1") {
    let keys = 0;
    const self = { account: signedIn as string | null };
    const enrollment = phoneEnrollment({
      clock,
      service,
      account: () => self.account,
      newKey: () => `${name}-key-${++keys}`,
      async connect(target, key, expectedPin) {
        net.log.push("connect");
        const to = routes.find((r) => r.selector === target)?.computer;
        const own = to?.online ? to.engine.connect(key) : null;
        await net.device?.promise;
        if (!own || (net.devicePin ?? to?.pin) !== expectedPin) return null;
        return {
          async settle() {
            net.log.push("settle");
            await net.sending?.promise;
            const kept = own.settle() !== null;
            await net.kept?.promise;
            return kept;
          },
        };
      },
      async dial(ticket, key) {
        net.log.push("dial");
        const { impostor } = net;
        const { computer: to, selector } = tickets.get(ticket)!;
        const entrance = impostor ? { redeem: () => true } : to.engine.enter(selector, key);
        if (!entrance) return null;
        return {
          get peerPin() {
            net.log.push("pin");
            return impostor ?? to.pin;
          },
          async redeem(code) {
            net.log.push("code");
            const answer = entrance.redeem(code);
            await net.receipt?.promise;
            return answer;
          },
          close: () => void net.log.push("close"),
        };
      },
    });
    return Object.assign(self, enrollment, {
      ask(): Ask {
        const ask = enrollment.start(true);
        if (!ask) throw new Error("nothing was asked");
        return ask;
      },
      /** Whether this phone joined that computer and its own fresh connection may work. */
      worksOn(to: Computer): boolean {
        const joined = enrollment.joined();
        return joined?.pin === to.pin && to.works(joined.key);
      },
    });
  }
  return { clock, net, computer, phone };
}

it("#638: only the exact signed-in link is read, and a bad one asks nobody", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  const good = mac.show(mine.ask());
  const { target, code, pin } = parseEnrollLink(good)!;
  expect(enrollLink({ target, code, pin }) === good).toBe(true);

  const start = "clawtrate://enroll?";
  const bad: Record<string, string> = {
    empty: "",
    "another scheme spelling": good.replace("clawtrate", "Clawtrate"),
    "a path": good.replace("enroll?", "enroll/?"),
    "another order": `${start}code=${code}&target=${target}&pin=${pin}`,
    "no target": `${start}code=${code}&pin=${pin}`,
    "no code": `${start}target=${target}&pin=${pin}`,
    "no pin": `${start}target=${target}&code=${code}`,
    "a target in upper case": enrollLink({
      target: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
      code,
      pin,
    }),
    "a target of another version": enrollLink({
      target: `${target.slice(0, 14)}1${target.slice(15)}`,
      code,
      pin,
    }),
    "a code in lower case": enrollLink({ target, code: code.toLowerCase(), pin }),
    "a short code": enrollLink({ target, code: code.slice(1), pin }),
    "a pin no key has": enrollLink({ target, code, pin: `${pin.slice(0, -1)}B` }),
    "a second code": `${good}&code=${code}`,
    "a host": `${good}&host=mac.example.com`,
    "a fragment": `${good}#`,
    "an escape": good.replace("target=", "%74arget="),
    "a space": ` ${good}`,
    "a new line": `${good}\n`,
    "too long": good + "A".repeat(100_000),
  };
  const before = net.seen.length;
  const read: string[] = [];
  for (const [name, text] of Object.entries(bad)) {
    if (parseEnrollLink(text) !== null || (await mine.scan(text)) !== "not-a-link") read.push(name);
  }
  expect(read).toEqual([]);
  expect(net.seen).toHaveLength(before);
  expect(net.log).toEqual([]);
  expect(await mine.scan(good)).toBe("joined");
});

it("#638: an ordinary setup code and a signed-in one never work in each other's place", async () => {
  const { clock, net, computer, phone } = setup();
  const devices = createDevices({
    rows: testRecord().deviceRows(),
    clock,
    ended() {},
    sharingChanged() {},
  });
  onTestFinished(() => devices.close());
  const via = { host: "127.0.0.1", deviceHost: false };
  const mac = computer("mac");
  const mine = phone("mine");
  const link = mac.show(mine.ask());
  const signedIn = parseEnrollLink(link)!;
  const { code: plain } = devices.makeCode(null) as { code: string };

  // Today's reader takes neither the link nor its code.
  expect(isEngineLink(link)).toBe(false);
  expect(parseEngineLink(link) === null).toBe(true);
  expect(devices.findCode(signedIn.code, via) === undefined).toBe(true);

  // The new reader takes neither the ordinary link nor its code in the new spelling.
  const before = net.seen.length;
  for (const ordinary of [
    engineLink("mac.example.com", plain),
    engineLink("mac.example.com", plain, mac.pin),
  ]) {
    expect(parseEngineLink(ordinary) !== null).toBe(true);
    expect(await mine.scan(ordinary)).toBe("not-a-link");
  }
  expect(net.seen).toHaveLength(before);
  expect(await mine.scan(enrollLink({ ...signedIn, code: plain }))).toBe("refused");

  // Each still works in its own place. The ordinary pairing stays unmarked.
  devices.redeem(devices.findCode(plain, via)!, "Phone");
  expect(devices.list(() => false, "owner").map((each) => each.ownerDevice)).toEqual([undefined]);
  expect(await mine.scan(link)).toBe("joined");
  expect(mac.engine.connect(mine.joined()!.key)?.settle()).toEqual({ ownerDevice: true });
});

it("#638: signing in alone opens nothing, and only the linked local owner shows a code", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const signedOut = phone("signed-out");
  signedOut.account = null;
  const mine = phone("mine");
  expect(signedOut.start(true)).toBeNull();
  expect(mine.start(false)).toBeNull();
  expect(net.seen).toEqual([]);

  const ask = mine.ask();
  // The computer has the request. Until Show code its entrance is closed, even to the right key.
  const selector = mac.engine.asked(ask)!;
  expect(selector === null).toBe(false);
  expect(mac.engine.enter(selector, ask.key)).toBeNull();
  for (const by of [
    { person: "ada", role: "manager" },
    { person: "ada", role: "member" },
    { person: "grace", role: "owner" },
  ]) {
    expect(mac.shows(ask, by)).toBe(false);
  }
  expect(mac.shows(phone("stranger", "account-2").ask())).toBe(false);
  expect(mac.works(ask.key)).toBe(false);
  expect(await mine.scan(mac.show(ask))).toBe("joined");
});

it("#638: a second phone with a photo of the code is refused before and after the right one", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  const second = phone("second");
  const stranger = phone("stranger", "account-2");
  const link = mac.show(mine.ask());
  const others = [second, stranger].map((each) => ({ each, key: each.ask().key }));

  async function refuseOthers() {
    const dialed = net.log.length;
    for (const { each, key } of others) {
      // Its own app stops at the service. Going straight to the computer fails on its key.
      expect(await each.scan(link)).toBe("not-this-request");
      expect(mac.admits(link, key)).toBe(false);
      expect(mac.redeems(link, key)).toBe(false);
      expect(mac.works(key)).toBe(false);
    }
    expect(net.log).toHaveLength(dialed);
  }
  await refuseOthers();
  expect(await mine.scan(link)).toBe("joined");
  await refuseOthers();
  expect(mine.worksOn(mac)).toBe(true);
  // The right phone can't use it twice either.
  expect(mac.redeems(link, mine.joined()!.key)).toBe(false);
  expect(await mine.scan(link)).toBe("no-request");
  expect(mac.warnings).toEqual([]);
});

it("#638: if the same live code reaches the Mac from two phones it removes both", async () => {
  for (const waiting of [true, false]) {
    const { net, clock, computer, phone } = setup();
    const mac = computer("mac");
    const first = phone("first");
    const a = first.ask();
    const link = mac.show(a);
    const { code } = parseEnrollLink(link)!;
    if (waiting) net.receipt = Promise.withResolvers<void>();
    const scan = first.scan(link);
    await settle();
    expect(net.log).toContain("code");
    expect(mac.admits(link, a.key)).toBe(false);
    clock.jump(CODE_MS - 1);
    // The second phone already has a separate, approved entrance. Presenting a used code
    // there cannot add it, and removes just the pairing made with the disputed code.
    const b = phone("second").ask();
    const other = mac.show(b);
    const target = parseEnrollLink(other)!.target;
    const second = mac.engine.enter(target, b.key)!;
    expect(second.redeem(code)).toBe(false);
    expect(mac.warnings).toEqual([
      "This code was used by two phones, so neither was added. Show a new code.",
    ]);
    expect(mac.redeems(other, b.key)).toBe(false);
    net.receipt?.resolve();
    expect(await scan).toBe(waiting ? "refused" : "joined");
    expect([mac.works(a.key), mac.works(b.key)]).toEqual([false, false]);
    expect(second.redeem(code)).toBe(false);
    expect(mac.warnings).toHaveLength(1);
  }
});

it("#638: a request that reaches the Mac twice under one key adds its phone once", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const ask = phone("mine").ask();
  const twin = { ...ask, id: randomUUID() };
  net.notify(twin);
  const [first, second] = [ask, twin].map((each) => {
    const { target, code } = parseEnrollLink(mac.show(each))!;
    return { code, entrance: mac.engine.enter(target, ask.key)! };
  });
  expect(first!.entrance.redeem(first!.code)).toBe(true);
  expect(second!.entrance.redeem(second!.code)).toBe(false);
  expect(mac.works(ask.key)).toBe(true);
  expect(mac.warnings).toEqual([]);
});

it("#638: another code or a receipt at its deadline cannot take a pairing away", async () => {
  const { clock, computer, phone } = setup();
  const mac = computer("mac");
  const first = phone("first");
  const link = mac.show(first.ask());
  const { code } = parseEnrollLink(link)!;
  expect(await first.scan(link)).toBe("joined");
  for (const expired of [false, true]) {
    // Only the time moves. The timer that drops the digest hasn't run.
    if (expired) clock.jump(CODE_MS);
    const ask = phone(expired ? "late" : "unrelated").ask();
    const target = parseEnrollLink(mac.show(ask))!.target;
    const entrance = mac.engine.enter(target, ask.key)!;
    const different = (code[0] === "A" ? "B" : "A") + code.slice(1);
    expect(entrance.redeem(expired ? code : different)).toBe(false);
    expect(mac.warnings).toEqual([]);
    expect(first.worksOn(mac)).toBe(true);
  }
  expect(mac.engine.remembered()).toBe(1);
  clock.advance(0);
  expect(mac.engine.remembered()).toBe(0);
});

it("#638: a changed key, account, person or approval after Show code opens nothing", async () => {
  const links = [
    null,
    { account: "account-2", person: "ada" },
    { account: "account-1", person: "grace" },
  ];
  for (const changed of links) {
    const { computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    const link = mac.show(ask);
    mac.link = changed;
    expect(await mine.scan(link)).toBe("refused");
    expect(mac.works(ask.key)).toBe(false);
  }

  // The same request again with another key changes nothing.
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  const ask = mine.ask();
  const link = mac.show(ask);
  net.notify({ ...ask, key: "swapped-key" });
  expect(mac.redeems(link, "swapped-key")).toBe(false);
  expect(await mine.scan(link)).toBe("joined");

  // A key swapped before the computer heard of the request shuts the right phone out.
  mac.online = false;
  const next = mine.ask();
  mac.online = true;
  net.notify({ ...next, key: "swapped-key" });
  expect(await mine.scan(mac.show(next))).toBe("refused");
  expect(mac.works(next.key)).toBe(false);

  // A scan after signing out asks for nothing, and ends the request on the computer too.
  const last = mine.ask();
  const unused = mac.show(last);
  mine.account = null;
  expect(await mine.scan(unused)).toBe("no-request");
  expect(mac.admits(unused, last.key)).toBe(false);
});

it("#638: a computer with another key gets no code, and the service never sees one", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  const link = mac.show(mine.ask());
  net.impostor = pinFor("another computer");
  const elsewhere = await mine.scan(link);
  expect(elsewhere).toBe("wrong-computer");
  expect(scanAdvice(elsewhere)).toBe(ADVICE);
  // One try, no code, and no other way to the computer.
  expect(net.log.splice(0)).toEqual(["dial", "pin", "close"]);
  expect(mine.joined() === null).toBe(true);

  net.impostor = null;
  expect(await mine.scan(link)).toBe("joined");
  expect(net.log).toEqual(["dial", "pin", "code", "close", "connect", "settle"]);
  const { code, pin } = parseEnrollLink(link)!;
  const told = JSON.stringify(net.seen);
  expect([link, code, pin].some((secret) => told.includes(secret))).toBe(false);
});

it("#638: of two computers showing a code only the scanned one is joined", async () => {
  const { clock, computer, phone } = setup();
  const mac = computer("mac");
  const studio = computer("studio");
  const mine = phone("mine");
  const ask = mine.ask();
  const [first, other] = [mac.show(ask), studio.show(ask)];
  // Two scans at once are still one.
  expect(await Promise.all([mine.scan(first), mine.scan(other)])).toEqual(["joined", "no-request"]);
  expect([mine.worksOn(mac), studio.works(ask.key)]).toEqual([true, false]);
  expect([studio.admits(other, ask.key), studio.shows(ask)]).toEqual([false, false]);

  // Cancelling on one computer never moves the phone to the other. It takes another scan.
  const again = mine.ask();
  const [cancelled, open] = [mac.show(again), studio.show(again)];
  mac.engine.cancel(again.id);
  expect(await mine.scan(cancelled)).toBe("refused");
  expect(studio.works(again.key)).toBe(false);
  expect(await mine.scan(open)).toBe("joined");
  expect([mac.works(again.key), studio.works(again.key)]).toEqual([false, true]);

  // A computer that misses the news still stops at the deadline.
  const last = mine.ask();
  clock.advance(14 * MINUTE);
  const missed = studio.show(last);
  studio.online = false;
  expect(await mine.scan(mac.show(last))).toBe("joined");
  expect(studio.admits(missed, last.key)).toBe(true);
  clock.advance(MINUTE);
  expect([studio.admits(missed, last.key), studio.shows(last)]).toEqual([false, false]);
});

it("#638: a replaced code, a cancel on either end, a lost connection and a restart end a code", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  const ask = mine.ask();
  const old = mac.show(ask);
  const fresh = mac.show(ask);
  expect(await mine.scan(old)).toBe("refused");
  // A connection that was already open when the owner replaced the code is no way around it.
  const { target, code } = parseEnrollLink(fresh)!;
  const entrance = mac.engine.enter(target, ask.key)!;
  const newest = mac.show(ask);
  expect(entrance.redeem(code)).toBe(false);

  mac.engine.disconnected();
  net.notify(ask);
  expect(await mine.scan(newest)).toBe("refused");
  const back = mac.show(ask);
  mac.restart();
  expect(await mine.scan(back)).toBe("refused");
  net.notify(ask);
  expect(await mine.scan(back)).toBe("refused");
  expect(await mine.scan(mac.show(ask))).toBe("joined");

  for (const cancel of [() => mine.cancel(), (id: string) => mac.engine.cancel(id)]) {
    const next = mine.ask();
    const link = mac.show(next);
    cancel(next.id);
    expect(mac.redeems(link, next.key)).toBe(false);
    // Neither a repeated notice nor another press brings it back.
    net.notify(next);
    expect(mac.shows(next)).toBe(false);
    expect(mac.works(next.key)).toBe(false);
  }
});

it("#638: a request that ended before the computer heard of it never opens there", async () => {
  const { net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  net.holding = true;
  const ask = mine.ask();
  mine.cancel();
  // The service brings the two notices in the other order.
  net.held.reverse();
  net.release();
  net.notify(ask);
  expect(mac.shows(ask)).toBe(false);
  expect(await mine.scan(mac.show(mine.ask()))).toBe("joined");
});

it("#638: a cancellation that arrives after the code was used takes the pairing back", async () => {
  // The computer said yes, but the phone cancelled before hearing it.
  {
    const { net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    const link = mac.show(ask);
    net.receipt = Promise.withResolvers<void>();
    const scan = mine.scan(link);
    await settle();
    expect(net.log).toContain("code");
    net.holding = true;
    mine.cancel();
    net.receipt.resolve();
    expect(await scan).toBe("over");
    expect(mine.joined() === null).toBe(true);
    // The notice is still on its way, so only the yes can have closed the entrance.
    expect(mac.admits(link, ask.key)).toBe(false);
    net.release();
    expect(mac.works(ask.key)).toBe(false);
  }
  // The owner cancelled at the computer while its yes was on the way.
  {
    const { net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    const link = mac.show(ask);
    net.receipt = Promise.withResolvers<void>();
    const scan = mine.scan(link);
    await settle();
    mac.engine.cancel(ask.id);
    net.receipt.resolve();
    // The phone heard yes. Only its own connection says whether it still stands.
    expect(await scan).toBe("refused");
    expect(mine.joined() === null).toBe(true);
    expect(mine.worksOn(mac)).toBe(false);
  }
  // Once the phone is back on its own connection, an old notice takes nothing away.
  {
    const { computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    expect(await mine.scan(mac.show(ask))).toBe("joined");
    expect(mine.worksOn(mac)).toBe(true);
    mac.engine.ended(ask.id);
    expect(mine.worksOn(mac)).toBe(true);
  }
});

it("#638: a scan needs a fresh connection to the pinned computer before reporting success", async () => {
  for (const finish of ["connected", "wrong-pin", "lost", "cancelled", "signed-out", "late"]) {
    const { clock, net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    clock.advance(REQUEST_MS - 1);
    net.device = Promise.withResolvers<void>();
    const scan = mine.scan(mac.show(ask));
    await settle();
    // The computer has accepted the connection. The phone hasn't heard, and has joined nothing.
    expect(net.log).toEqual(["dial", "pin", "code", "close", "connect"]);
    expect(mine.joined() === null).toBe(true);
    // What the phone tells the service from here on arrives after everything else.
    net.holding = true;
    if (finish === "wrong-pin") net.devicePin = pinFor("different");
    if (finish === "cancelled") mine.cancel();
    if (finish === "signed-out") mine.account = null;
    if (finish === "late") clock.jump(1);
    if (finish === "lost") net.device.reject(new Error("Connection lost."));
    else net.device.resolve();
    const result = await scan;
    const joined = finish === "connected";
    const failed = finish === "lost" || finish === "wrong-pin";
    expect(result).toBe(joined ? "joined" : failed ? "refused" : "over");
    expect(scanAdvice(result)).toBe(failed ? ADVICE : null);
    expect(mine.joined() !== null).toBe(joined);
    expect(net.log.includes("settle")).toBe(joined);
    net.release();
    expect(mac.works(ask.key)).toBe(joined);
  }
});

it("#638: once the phone settles, only the computer's answer says whether it was added", async () => {
  // Cancel comes too late to undo it, whether the phone's word is still on its way or the answer is.
  for (const way of ["sending", "kept"] as const) {
    const { net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    const held = (net[way] = Promise.withResolvers<void>());
    const scan = mine.scan(mac.show(ask));
    await settle();
    expect(net.log.at(-1)).toBe("settle");
    const told = net.seen.length;
    mine.cancel();
    expect(net.seen).toHaveLength(told);
    held.resolve();
    expect(await scan).toBe("joined");
    expect(mine.worksOn(mac)).toBe(true);
  }
  // The phone's word never arrives. The computer hasn't kept it, and drops it with the request,
  // or at its deadline if that news is lost too.
  for (const missed of [false, true]) {
    const { clock, net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    net.sending = Promise.withResolvers<void>();
    const scan = mine.scan(mac.show(ask));
    await settle();
    if (missed) mac.online = false;
    net.sending.reject(new Error("Connection lost."));
    const result = await scan;
    expect(result).toBe("refused");
    expect(scanAdvice(result)).toBe(ADVICE);
    expect(mine.joined() === null).toBe(true);
    if (missed) clock.jump(REQUEST_MS);
    expect(mac.works(ask.key)).toBe(false);
  }
  // Without an answer the computer may have kept it, so the phone says where to look, even when
  // the request's time ran out meanwhile.
  {
    const { clock, net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    net.kept = Promise.withResolvers<void>();
    const scan = mine.scan(mac.show(ask));
    await settle();
    clock.jump(REQUEST_MS);
    net.kept.reject(new Error("Connection lost."));
    const result = await scan;
    expect(result).toBe("refused");
    expect(scanAdvice(result)).toBe(ADVICE);
    expect(mine.joined() === null).toBe(true);
    expect(mac.works(ask.key)).toBe(true);
  }
  // A cancellation at the computer that comes first wins.
  {
    const { net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    net.device = Promise.withResolvers<void>();
    const scan = mine.scan(mac.show(ask));
    await settle();
    mac.engine.cancel(ask.id);
    net.device.resolve();
    expect(await scan).toBe("refused");
    expect(net.log.at(-1)).toBe("settle");
    expect(mac.works(ask.key)).toBe(false);
  }
  expect(scanAdvice("joined")).toBeNull();
  expect(scanAdvice("over")).toBeNull();
});

it("#638: an answer that is lost or comes after the deadline joins nothing", async () => {
  // Lost: the phone can't tell, so it ends the request instead of trying the other computer.
  {
    const { net, computer, phone } = setup();
    const [mac, studio] = [computer("mac"), computer("studio")];
    const mine = phone("mine");
    const ask = mine.ask();
    const [link, other] = [mac.show(ask), studio.show(ask)];
    net.receipt = Promise.withResolvers<void>();
    const scan = mine.scan(link);
    await settle();
    net.receipt.reject(new Error("The connection closed."));
    expect(await scan).toBe("refused");
    expect(await mine.scan(other)).toBe("no-request");
    expect([mac.works(ask.key), studio.works(ask.key)]).toEqual([false, false]);
  }
  // Late: used a moment before the deadline, answered at it. The computer needs no notice.
  for (const missed of [false, true]) {
    const { clock, net, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    clock.advance(REQUEST_MS - 1);
    const link = mac.show(ask);
    net.receipt = Promise.withResolvers<void>();
    const scan = mine.scan(link);
    await settle();
    expect(net.log).toContain("code");
    net.holding = missed;
    clock.jump(1);
    net.receipt.resolve();
    expect(await scan).toBe("over");
    expect(mine.joined() === null).toBe(true);
    expect(mac.works(ask.key)).toBe(false);
  }
});

it("#638: a code lasts five minutes from Show code, not from the request", async () => {
  for (const [age, result] of [
    [CODE_MS - 1, "joined"],
    [CODE_MS, "refused"],
  ] as const) {
    const { clock, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    clock.advance(7 * MINUTE);
    const link = mac.show(ask);
    // Only the time moves. No timer has run.
    clock.jump(age);
    expect(await mine.scan(link)).toBe(result);
    expect(mac.works(ask.key)).toBe(result === "joined");
  }
});

it("#638: both ends stop 15 minutes after the request, whatever arrives late or again", async () => {
  // A code replaced at minute 14 has one minute.
  for (const [age, result] of [
    [REQUEST_MS - 1, "joined"],
    [REQUEST_MS, "no-request"],
  ] as const) {
    const { clock, computer, phone } = setup();
    const mac = computer("mac");
    const mine = phone("mine");
    const ask = mine.ask();
    mac.show(ask);
    clock.advance(14 * MINUTE);
    const link = mac.show(ask);
    clock.jump(age - 14 * MINUTE);
    expect(await mine.scan(link)).toBe(result);
  }

  // The computer hears late, reconnects and is told a later end. It keeps the first one, and
  // never needs to hear that the request is over.
  const { clock, net, computer, phone } = setup();
  const mac = computer("mac");
  const mine = phone("mine");
  net.holding = true;
  const ask = mine.ask();
  clock.advance(13 * MINUTE);
  net.release();
  mac.show(ask);
  clock.advance(MINUTE);
  mac.engine.disconnected();
  net.notify({ ...ask, endsAt: ask.endsAt + REQUEST_MS });
  const link = mac.show(ask);
  net.holding = true;
  clock.jump(MINUTE - 1);
  expect(mac.admits(link, ask.key)).toBe(true);
  clock.jump(1);
  expect([mac.admits(link, ask.key), mac.shows(ask)]).toEqual([false, false]);

  // A first notice at the deadline opens nothing. A new request needs a new yes on the phone.
  const late = computer("late");
  net.release();
  net.notify(ask);
  expect(late.shows(ask)).toBe(false);
  expect(mine.start(false)).toBeNull();
  const next = mine.ask();
  expect(next.key === ask.key).toBe(false);

  // If the service claims a longer request, the computer allows at most 15 minutes from hearing it.
  const told = computer("told");
  net.notify({ ...next, endsAt: next.endsAt + REQUEST_MS });
  clock.advance(REQUEST_MS - 1);
  expect(told.shows(next)).toBe(true);
  clock.jump(1);
  expect(told.shows(next)).toBe(false);
});
