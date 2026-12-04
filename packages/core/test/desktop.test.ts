// The gateway's own computer in the Computer tab (`desktop.ts`), driven through the Computer
// tab's engine as a viewer drives it: what is read and written on the gateway, what the
// observer sends, and where the computer's sign-in goes.

import { afterEach, describe, expect, it } from "vitest";
import { fromBase64, toBase64, utf8Bytes } from "../src/bytes.ts";
import { ComputerViews, initialComputerState, type ComputerState } from "../src/computer.ts";
import {
  DESKTOP_READ_BYTES,
  desktopSignInKey,
  desktopSignIns,
  HOST_DESKTOP_PATCH,
  type DesktopSignIn,
} from "../src/desktop.ts";
import { vncResponse } from "../src/des.ts";
import type { WebSocketLike } from "../src/host.ts";
import { FAST, openTask, URL_A } from "./client-harness.ts";
import { deferred, FakeGateway, memoryStorage, testHost } from "./fake-gateway.ts";
import { ClawtrateClient } from "../src/client.ts";

const KEY = "agent:pip:trip";
// Invented, built here so no literal looks like a secret.
const TOKEN = "c0ffee".repeat(8);
const SIGN_IN: DesktopSignIn = { username: "person", password: ["pass", "word", "42"].join("-") };

class Stream implements WebSocketLike {
  readyState = 0;
  binaryType?: string;
  closed: number | null = null;
  readonly sent: number[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string): void {
    this.sent.push(...(data as unknown as Uint8Array));
  }
  /** An error the socket emitted with no listener: `ws` throws it, and the host would end. */
  unheard = false;
  close(code = 1000): void {
    const connecting = this.readyState === 0;
    this.closed = code;
    this.readyState = 3;
    // As `ws` does for a socket closed during its upgrade: an error on the next tick.
    if (connecting)
      setTimeout(() => {
        if (this.onerror) this.onerror({});
        else this.unheard = true;
      }, 0);
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  server(bytes: number[]) {
    this.onmessage?.({ data: new Uint8Array(bytes).buffer });
  }
  end(code: number, reason: string) {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const flush = async (times = 8) => {
  for (let i = 0; i < times; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const views: ComputerViews[] = [];
afterEach(() => {
  for (const each of views.splice(0)) each.reset();
});

function harness(
  options: {
    admin?: boolean;
    write?: boolean;
    same?: boolean;
    enabled?: boolean;
    /** A computer that signs in with a VNC password the gateway doesn't hold. */
    vnc?: boolean;
    /** The VNC password the gateway's own config gives, for such a computer. */
    gatewayPassword?: string;
    saveSignIn?: Promise<void>;
  } = {},
) {
  let state: ComputerState = initialComputerState;
  let enabled = options.enabled ?? true;
  /** Reads left before a setting switched on elsewhere applies. */
  let unappliedReads = 0;
  let hash = 1;
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const streams: Stream[] = [];
  const logs: string[] = [];
  let kept: DesktopSignIn | null = null;
  const store = { saves: 0, clears: 0 };
  const handlers: Record<string, (p: Record<string, unknown>) => unknown> = {
    "config.get": () => {
      const unapplied = unappliedReads > 0;
      if (unapplied) unappliedReads -= 1;
      return {
        hash: `h${hash}`,
        valid: true,
        config: { desktop: { host: { enabled, port: 19209 } } },
        configRevisionHash: `r${hash}`,
        appliedConfigHash: unapplied ? `r${hash - 1}` : `r${hash}`,
      };
    },
    "config.patch": (p) => {
      if (p.baseHash !== `h${hash}`) throw new Error("config changed since last load");
      const patch = JSON.parse(String(p.raw)) as { desktop: { host: { enabled: boolean } } };
      enabled = patch.desktop.host.enabled;
      hash += 1;
      return { ok: true };
    },
    "desktop.observe": (p) => {
      if (!enabled || unappliedReads > 0) throw new Error("desktop is disabled");
      const credentials = p.credentials as DesktopSignIn | undefined;
      if (options.vnc)
        return {
          transport: "rfb",
          wsPath: `/desktop/observe?token=${TOKEN}`,
          expiresAtMs: Date.now() + 60_000,
          control: p.control,
          auth: "vnc-password",
          ...(options.gatewayPassword ? { vncPassword: options.gatewayPassword } : {}),
        };
      if (!credentials)
        throw Object.assign(new Error("macOS account credentials are required"), {
          gatewayCode: "INVALID_REQUEST",
          details: { code: "DESKTOP_CREDENTIALS_REQUIRED", auth: "ard-account" },
        });
      return {
        transport: "rfb",
        wsPath: `/desktop/observe?token=${TOKEN}`,
        expiresAtMs: Date.now() + 60_000,
        control: p.control,
        auth: "ard-account",
      };
    },
    "desktop.release": () => ({ released: true }),
  };
  const engine = new ComputerViews({
    sign: async () => {
      throw new Error("Desktop observation unexpectedly requested a browser stream signature");
    },
    request: async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      requests.push({ method, params: p });
      const handler = handlers[method];
      if (!handler) throw new Error(`unscripted ${method}`);
      return handler(p);
    },
    openStream: (url) => {
      const stream = new Stream(url);
      streams.push(stream);
      return stream;
    },
    gatewayUrl: () => "wss://gateway.example:443",
    canWrite: () => options.write ?? true,
    canAdmin: () => options.admin ?? true,
    online: () => true,
    now: () => Date.now(),
    get: () => state,
    set: (next) => {
      state = next;
    },
    pendingQuestion: () => null,
    questionStatus: () => null,
    answer: async () => {},
    withdraw: () => {},
    stopTask: async () => ({ runIds: [], aborted: false }),
    sameComputer: () => options.same ?? false,
    signIns: {
      load: async () => kept,
      save: async (signIn) => {
        store.saves += 1;
        if (options.saveSignIn) await options.saveSignIn;
        kept = signIn;
      },
      clear: async () => {
        store.clears += 1;
        kept = null;
      },
    },
    log: (_level, message) => logs.push(message),
  });
  views.push(engine);
  engine.hello(["desktop.observe", "desktop.release"]);
  const viewer = engine.newViewer();
  const desktop = () => state.panes[viewer]!.desktop;
  const calls = (method: string) => requests.filter((each) => each.method === method);
  const write = (bytes: number[]) =>
    engine.desktopWrite(viewer, desktop().n, toBase64(new Uint8Array(bytes)));
  return {
    engine,
    viewer,
    desktop,
    requests,
    calls,
    streams,
    logs,
    store,
    write,
    keep: (signIn: DesktopSignIn | null) => {
      kept = signIn;
    },
    state: () => state,
    show: () => engine.show(viewer, KEY),
    /** Host Desktop switched on by another device, applied after `reads` more reads. */
    enableElsewhere: (reads: number) => {
      enabled = true;
      hash += 1;
      unappliedReads = reads;
    },
  };
}

const VERSION = [..."RFB 003.008\n"].map((c) => c.charCodeAt(0));
/** The gateway's side once it signed in on the computer: version, security None, success. */
const SIGNED = [...VERSION, 1, 1, 0, 0, 0, 0];
/** The computer's size, pixel format and name ("Desk"). */
const SERVER_INIT = [5, 0, 3, 32, ...Array(16).fill(0), 0, 0, 0, 4, 68, 101, 115, 107];
/** The first update's header. */
const UPDATE = [0, 0, 0, 0];
/** Signed in, the computer's name, and its first update: the stream is live. */
const SIGNED_IN = [...SIGNED, ...SERVER_INIT, ...UPDATE];
const KEY_EVENT = [4, 1, 0, 0, 0, 0, 0, 0x61];
const POINTER_EVENT = [5, 1, 0, 10, 0, 20];
const UPDATE_REQUEST = [3, 0, 0, 0, 0, 0, 0, 100, 0, 100];

describe("the gateway's own computer", () => {
  it("watching sends no key or pointer; take control does", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    expect(h.desktop().status).toBe("connecting");
    expect(h.calls("desktop.observe")[0]!.params.control).toBe(false);
    const watching = h.streams[0]!;
    watching.open();
    watching.server(SIGNED_IN);
    expect(h.desktop()).toMatchObject({ status: "live", control: false });
    // The viewer's handshake, then its keys and pointer between two update requests.
    h.write([...VERSION, 1, 1]);
    h.write([...UPDATE_REQUEST, ...KEY_EVENT, ...POINTER_EVENT, ...UPDATE_REQUEST]);
    expect(watching.sent).toEqual([...VERSION, 1, 1, ...UPDATE_REQUEST, ...UPDATE_REQUEST]);

    await h.engine.desktopControl(h.viewer, true);
    await flush();
    expect(watching.closed).toBe(1000);
    expect(h.calls("desktop.observe")[1]!.params.control).toBe(true);
    const control = h.streams[1]!;
    control.open();
    control.server(SIGNED_IN);
    h.write([...VERSION, 1, 1, ...KEY_EVENT, ...POINTER_EVENT]);
    expect(control.sent).toEqual([...VERSION, 1, 1, ...KEY_EVENT, ...POINTER_EVENT]);

    // Watching again: a new view-only observer, and the person's input stops at this host.
    await h.engine.desktopControl(h.viewer, false);
    await flush();
    const again = h.streams[2]!;
    again.open();
    h.write([...VERSION, 1, 1, ...KEY_EVENT]);
    expect(again.sent).toEqual([...VERSION, 1, 1]);
  });

  it("keeps the computer's sign-in out of the state, the logs and the address", async () => {
    const h = harness();
    h.show();
    await flush();
    expect(h.desktop().status).toBe("sign-in");
    await h.engine.desktopSignIn(h.viewer, SIGN_IN);
    await flush();
    expect(h.store.saves).toBe(1);
    // It goes to the gateway in the observe request, and nowhere else.
    expect(h.calls("desktop.observe").at(-1)!.params.credentials).toEqual(SIGN_IN);
    const stream = h.streams[0]!;
    stream.open();
    stream.server(SIGNED_IN);
    expect(h.desktop().status).toBe("live");
    const everywhere = [JSON.stringify(h.state()), ...h.logs, ...h.streams.map((s) => s.url)];
    for (const text of everywhere) {
      expect(text).not.toContain(SIGN_IN.password);
      expect(text).not.toContain(SIGN_IN.username);
    }
    expect(stream.url).toBe(`wss://gateway.example/desktop/observe?token=${TOKEN}`);
  });

  it("forgets a refused sign-in and asks again", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    const stream = h.streams[0]!;
    stream.open();
    stream.server([...VERSION, 1, 1]);
    stream.end(1008, "macOS denied desktop access; check credentials");
    await flush();
    expect(h.store.clears).toBe(1);
    expect(h.desktop()).toMatchObject({ status: "sign-in", refused: true });
  });

  it("turns on Host Desktop alone, held to its read, and reads it back", async () => {
    const h = harness({ enabled: false });
    h.keep(SIGN_IN);
    h.show();
    await flush();
    expect(h.desktop().status).toBe("off");
    expect(h.calls("config.patch")).toHaveLength(0);
    await h.engine.desktopSetUp(h.viewer);
    await flush();
    const patches = h.calls("config.patch");
    expect(patches).toEqual([
      { method: "config.patch", params: { raw: HOST_DESKTOP_PATCH, baseHash: "h1" } },
    ]);
    expect(JSON.parse(HOST_DESKTOP_PATCH)).toEqual({ desktop: { host: { enabled: true } } });
    const after = h.requests.findIndex((each) => each.method === "config.patch");
    expect(h.requests.slice(after + 1).map((each) => each.method)).toEqual([
      "config.get",
      "desktop.observe",
    ]);
    expect(h.desktop().status).toBe("connecting");
  });

  it("writes nothing and opens nothing below admin or on a read-only connection", async () => {
    for (const options of [{ admin: false }, { write: false }]) {
      const h = harness({ ...options, enabled: false });
      h.show();
      await flush();
      expect(h.desktop().status).toBe(options.write === false ? "read-only" : "needs-admin");
      await h.engine.desktopSetUp(h.viewer);
      await h.engine.desktopSignIn(h.viewer, SIGN_IN);
      await flush();
      const desktopCalls = h.requests.filter((each) =>
        ["config.get", "config.patch", "desktop.observe"].includes(each.method),
      );
      expect(desktopCalls).toEqual([]);
      expect(h.streams).toEqual([]);
      expect(h.store.saves).toBe(0);
    }
  });

  it("closes the observer when the tab is hidden, and its reader ends", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    const stream = h.streams[0]!;
    stream.open();
    stream.server(SIGNED_IN);
    const n = h.desktop().n;
    const read = await h.engine.desktopRead(h.viewer, n);
    expect(read && "data" in read ? [...fromBase64(read.data)!] : null).toEqual(SIGNED_IN);
    const waiting = h.engine.desktopRead(h.viewer, n);
    h.engine.leave(h.viewer);
    expect(stream.closed).toBe(1000);
    await expect(waiting).resolves.toEqual({ end: true });
    expect(h.desktop().status).toBe("unknown");
    // Nothing starts again until the tab is shown again.
    await flush();
    expect(h.streams).toHaveLength(1);
  });

  it("gives a large picture in order, in reads a web host can carry", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    const stream = h.streams[0]!;
    stream.open();
    stream.server(SIGNED_IN);
    const picture = Array.from({ length: 2 * DESKTOP_READ_BYTES + 5000 }, (_, i) => i % 251);
    stream.server(picture.slice(0, 1000));
    stream.server(picture.slice(1000));
    const n = h.desktop().n;
    const got: number[] = [];
    while (got.length < SIGNED_IN.length + picture.length) {
      const read = await h.engine.desktopRead(h.viewer, n);
      const bytes = read && "data" in read ? fromBase64(read.data)! : null;
      expect(bytes).not.toBeNull();
      expect(bytes!.length).toBeLessThanOrEqual(DESKTOP_READ_BYTES);
      for (const byte of bytes!) got.push(byte);
    }
    expect(got).toEqual([...SIGNED_IN, ...picture]);
  });

  it("opens no observer on the gateway's own computer", async () => {
    const h = harness({ same: true });
    h.keep(SIGN_IN);
    h.show();
    await flush();
    expect(h.desktop().status).toBe("same-computer");
    await h.engine.desktopSetUp(h.viewer);
    await flush();
    expect(h.calls("desktop.observe")).toEqual([]);
    expect(h.calls("config.patch")).toEqual([]);
    expect(h.streams).toEqual([]);
  });

  it("keeps the computer's sign-in for the gateway it was typed for, never another at its address", async () => {
    const storage = memoryStorage();
    let gatewayId: string | null = "gateway-a";
    const store = desktopSignIns({
      storage,
      secure: async () => true,
      gatewayId: () => gatewayId,
      deviceId: () => "device-1",
      gatewayUrl: () => "wss://gateway.example:443",
      session: new Map(),
    });
    await store.save(SIGN_IN);
    expect(await store.load()).toEqual(SIGN_IN);
    // Another gateway at the same address, after A was forgotten or not: nothing is offered to it.
    gatewayId = "gateway-b";
    expect(await store.load()).toBeNull();
    // A record moved under B's key is still A's, and goes to no one else.
    storage.data.set(
      desktopSignInKey("gateway-b", "device-1"),
      storage.data.get(desktopSignInKey("gateway-a", "device-1"))!,
    );
    expect(await store.load()).toBeNull();
    // An unknown identity keeps nothing and sends nothing.
    gatewayId = null;
    await store.save(SIGN_IN);
    expect(await store.load()).toBeNull();
    gatewayId = "gateway-a";
    await store.forget({ gatewayId: "gateway-a", gatewayUrl: "wss://gateway.example:443" });
    expect(storage.data.has(desktopSignInKey("gateway-a", "device-1"))).toBe(false);
    expect(await store.load()).toBeNull();
  });

  it("leaves no sign-in behind a forget that lands while it is being saved", async () => {
    const storage = memoryStorage();
    let release!: () => void;
    const slow = new Promise<boolean>((resolve) => (release = () => resolve(true)));
    let gatewayId: string | null = "gateway-a";
    const store = desktopSignIns({
      storage,
      secure: () => slow,
      gatewayId: () => gatewayId,
      deviceId: () => "device-1",
      gatewayUrl: () => "wss://gateway.example:443",
      session: new Map(),
    });
    const saving = store.save(SIGN_IN);
    const forgetting = store.forget({
      gatewayId: "gateway-a",
      gatewayUrl: "wss://gateway.example:443",
    });
    gatewayId = null;
    release();
    await Promise.all([saving, forgetting]);
    expect([...storage.data.keys()].filter((key) => key.includes("desktop-sign-in"))).toEqual([]);
  });

  it("forgets the sign-in of a gateway whose identity this run never learnt", async () => {
    const storage = memoryStorage();
    const saved = desktopSignIns({
      storage,
      secure: async () => true,
      gatewayId: () => "gateway-a",
      deviceId: () => "device-1",
      gatewayUrl: () => "wss://gateway.example:443",
      session: new Map(),
    });
    await saved.save(SIGN_IN);
    // The next start, disconnected: no identity yet.
    const later = desktopSignIns({
      storage,
      secure: async () => true,
      gatewayId: () => null,
      deviceId: () => "device-1",
      gatewayUrl: () => "wss://gateway.example:443",
      session: new Map(),
    });
    await later.forget({ gatewayId: null, gatewayUrl: "wss://gateway.example:443" });
    expect([...storage.data.keys()].filter((key) => key.includes("desktop-sign-in"))).toEqual([]);
  });

  it("forgets the computer's sign-in with the gateway", async () => {
    const { client, storage } = await openTask();
    await expect.poll(() => client.state.connection.gatewayId).toBe("gateway-test");
    const key = desktopSignInKey("gateway-test", "device-1");
    storage.data.set(
      key,
      JSON.stringify({
        token: SIGN_IN.password,
        username: SIGN_IN.username,
        gatewayId: "gateway-test",
      }),
    );
    await client.disconnect();
    expect(storage.data.has(key)).toBe(false);
    client.stop();
  });

  it("forgets the computer's sign-in of a gateway after a start that didn't connect", async () => {
    // A first run: connected, its computer's sign-in kept for it.
    const first = await openTask();
    await expect.poll(() => first.client.state.connection.gatewayId).toBe("gateway-test");
    const deviceId = first.client.state.connection.deviceId!;
    const store = desktopSignIns({
      storage: first.storage,
      secure: async () => true,
      gatewayId: () => "gateway-test",
      deviceId: () => deviceId,
      gatewayUrl: () => URL_A,
      session: new Map(),
    });
    await store.save(SIGN_IN);
    first.client.stop();
    // The next start doesn't connect, so the gateway's identity is unknown when it is forgotten.
    const client = new ClawtrateClient(testHost(new FakeGateway(), first.storage), FAST);
    await client.start({ resume: "disconnected" });
    expect(client.state.connection.gatewayId).toBeNull();
    await client.disconnect();
    expect([...first.storage.data.keys()].filter((key) => key.includes("desktop-sign-in"))).toEqual(
      [],
    );
    client.stop();
  });

  it("leaves the tab during the stream's upgrade without an error nobody hears", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    const stream = h.streams[0]!;
    expect(stream.readyState).toBe(0);
    h.engine.leave(h.viewer);
    await flush();
    expect(stream.closed).toBe(1000);
    expect(stream.unheard).toBe(false);
  });

  it("gives back a ticket whose upgrade was refused, and keeps no screen bytes after the stream ends", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    h.streams[0]!.end(1006, "");
    await flush();
    expect(h.calls("desktop.release").map((each) => each.params.wsPath)).toEqual([
      `/desktop/observe?token=${TOKEN}`,
    ]);
    await h.engine.desktopRetry(h.viewer);
    await flush();
    const stream = h.streams[1]!;
    stream.open();
    stream.server(SIGNED_IN);
    stream.server([0, 0, 0, 1]);
    stream.end(1000, "");
    // Opened, the ticket was used: nothing more is given back.
    expect(h.calls("desktop.release")).toHaveLength(1);
    await expect(h.engine.desktopRead(h.viewer, h.desktop().n)).resolves.toEqual({ end: true });
  });

  it("says live only once the first update arrives", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    const stream = h.streams[0]!;
    stream.open();
    stream.server([...SIGNED, ...SERVER_INIT]);
    expect(h.desktop().status).toBe("connecting");
    stream.server(UPDATE);
    expect(h.desktop().status).toBe("live");
  });

  it("signs in to a VNC password computer on this host, and the viewer never sees the password", async () => {
    const h = harness({ vnc: true });
    h.show();
    await flush();
    // No password yet: the ticket goes back, and the form asks for the password alone.
    expect(h.desktop()).toMatchObject({ status: "sign-in", asks: "password" });
    expect(h.calls("desktop.release")).toHaveLength(1);
    const typed = { username: "", password: SIGN_IN.password };
    await h.engine.desktopSignIn(h.viewer, typed);
    await flush();
    expect(h.calls("desktop.observe").at(-1)!.params.credentials).toBeUndefined();
    const stream = h.streams[0]!;
    stream.open();
    // The viewer is given a stream that needs no sign-in, a step at a time as the gateway gives
    // one (an RFB client reads each step only after answering the one before), and its own
    // answers stop here.
    const read = async () => {
      const got = await h.engine.desktopRead(h.viewer, h.desktop().n);
      return got && "data" in got ? [...fromBase64(got.data)!] : [];
    };
    expect(await read()).toEqual(VERSION);
    h.write(VERSION);
    expect(await read()).toEqual([1, 1]);
    // The computer's handshake, answered here.
    stream.server(VERSION);
    expect(stream.sent).toEqual(VERSION);
    stream.server([1, 2]);
    expect(stream.sent).toEqual([...VERSION, 2]);
    const challenge = Array.from({ length: 16 }, (_, i) => i * 7);
    stream.server(challenge);
    const answer = vncResponse(utf8Bytes(typed.password), Uint8Array.from(challenge));
    expect(stream.sent).toEqual([...VERSION, 2, ...answer]);
    stream.server([0, 0, 0, 0]);
    // Success waits for the viewer's choice.
    h.write([1]);
    expect(stream.sent).toEqual([...VERSION, 2, ...answer]);
    expect(await read()).toEqual([0, 0, 0, 0]);
    // The viewer's first message goes on, shared, as watching always is.
    h.write([0]);
    expect(stream.sent.slice(-1)).toEqual([1]);
    stream.server([...SERVER_INIT, ...UPDATE]);
    expect(await read()).toEqual([...SERVER_INIT, ...UPDATE]);
    expect(h.desktop().status).toBe("live");
    for (const text of [JSON.stringify(h.state()), ...h.logs, stream.url])
      expect(text).not.toContain(typed.password);
  });

  it("forgets a refused VNC password and asks for it again", async () => {
    const h = harness({ vnc: true });
    h.keep({ username: "", password: "wrong" });
    h.show();
    await flush();
    const stream = h.streams[0]!;
    stream.open();
    stream.server([...VERSION, 1, 2, ...Array(16).fill(1), 0, 0, 0, 1]);
    await flush();
    expect(stream.closed).toBe(1000);
    expect(h.store.clears).toBe(1);
    expect(h.desktop()).toMatchObject({ status: "sign-in", asks: "password", refused: true });
  });

  it("F-660: has no observer to read while a VNC sign-in is being saved securely", async () => {
    const saved = deferred<void>();
    const { engine, viewer, desktop, calls, streams } = harness({
      vnc: true,
      saveSignIn: saved.promise,
    });
    engine.show(viewer, KEY);
    await flush();
    const previous = desktop().n;
    expect(previous).toBeGreaterThan(0);
    expect(desktop().status).toBe("sign-in");

    const signingIn = engine.desktopSignIn(viewer, { ...SIGN_IN, username: "" });
    expect(desktop()).toMatchObject({ status: "connecting", n: 0 });
    await expect(engine.desktopRead(viewer, previous)).resolves.toEqual({ end: true });
    expect(calls("desktop.observe")).toHaveLength(1);

    saved.resolve();
    await signingIn;
    expect(desktop().n).toBeGreaterThan(previous);
    expect(calls("desktop.observe")).toHaveLength(2);
    expect(streams).toHaveLength(1);
  });

  it.each([false, true])("F-660: retries a VNC desktop with a kept password: %s", async (kept) => {
    const h = harness({ vnc: true });
    h.keep({ username: "", password: SIGN_IN.password });
    h.show();
    await flush();
    h.streams[0]!.open();
    h.streams[0]!.end(1006, "");
    expect(h.desktop().status).toBe("unreachable");
    if (!kept) h.keep(null);

    await h.engine.desktopRetry(h.viewer);
    if (!kept) {
      expect(h.desktop()).toMatchObject({ status: "sign-in", asks: "password" });
      expect(h.streams).toHaveLength(1);
      return;
    }
    const observer = h.streams[1]!;
    observer.open();
    h.write(VERSION);
    observer.server([...VERSION, 1, 2, ...Array(16).fill(1), 0, 0, 0, 0]);
    h.write([1]);
    observer.server([...SERVER_INIT, ...UPDATE]);
    expect(h.desktop().status).toBe("live");
  });

  it("tries the password the person typed over the gateway's own, which may be out of date", async () => {
    const h = harness({ vnc: true, gatewayPassword: "stale" });
    h.show();
    await flush();
    let stream = h.streams[0]!;
    stream.open();
    stream.server([...VERSION, 1, 2, ...Array(16).fill(1), 0, 0, 0, 1]);
    await flush();
    expect(h.desktop()).toMatchObject({ status: "sign-in", asks: "password", refused: true });
    const typed = { username: "", password: "fresh-password" };
    await h.engine.desktopSignIn(h.viewer, typed);
    await flush();
    stream = h.streams[1]!;
    stream.open();
    const challenge = Array.from({ length: 16 }, (_, i) => i + 3);
    stream.server([...VERSION, 1, 2, ...challenge]);
    await flush();
    const answer = vncResponse(utf8Bytes(typed.password), Uint8Array.from(challenge));
    expect(stream.sent.slice(-16)).toEqual([...answer]);
    // And on the next observer too (Take control), once kept.
    stream.server([0, 0, 0, 0]);
    await flush();
    h.write(VERSION);
    h.write([1]);
    await flush();
    await h.engine.desktopControl(h.viewer, true);
    await flush();
    stream = h.streams.at(-1)!;
    stream.open();
    stream.server([...VERSION, 1, 2, ...challenge]);
    await flush();
    expect(stream.sent.slice(-16)).toEqual([...answer]);
  });

  it("waits for Host Desktop another device switched on to apply before watching", async () => {
    const h = harness({ enabled: false });
    h.show();
    await flush();
    expect(h.desktop().status).toBe("off");
    // Switched on elsewhere meanwhile, not applied for two more reads.
    h.enableElsewhere(2);
    await h.engine.desktopSetUp(h.viewer);
    await flush(40);
    expect(h.calls("config.patch")).toEqual([]);
    expect(h.calls("desktop.observe")).toHaveLength(1);
    expect(h.desktop().status).not.toBe("off");
  });

  it("watches again when the tab is shown again, for the same task or another", async () => {
    const h = harness();
    h.keep(SIGN_IN);
    h.show();
    await flush();
    h.streams[0]!.open();
    h.streams[0]!.server(SIGNED_IN);
    expect(h.desktop().status).toBe("live");
    h.engine.leave(h.viewer);
    h.show();
    await flush();
    expect(h.desktop().status).toBe("connecting");
    h.engine.leave(h.viewer);
    h.engine.show(h.viewer, "agent:otto:other");
    await flush();
    expect(h.desktop().status).toBe("connecting");
  });
});
