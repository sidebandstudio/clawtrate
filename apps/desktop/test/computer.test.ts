import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "../../../test/temp-dir.ts";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { macPermissionsOf } from "@clawtrate/core";
import type { ComputerAction, ComputerHost } from "@clawtrate/engine";
import { computerOnPort, serveComputer } from "../src/engine/computer.ts";
import {
  appComputer,
  screenPreview,
  macComputer,
  macPermissions,
  openPermission,
  startDriver,
  windowlessComputer,
  type Driver,
} from "@clawtrate/engine/mac";
import { APP_ID } from "../src/main/identity.ts";

// No input in these tests lands in Clawtrate. own-window.test.ts has the ones that would.
const outside = async () => true;

function channel(host: ComputerHost) {
  const a = new EventEmitter();
  const b = new EventEmitter();
  const port = (self: EventEmitter, peer: EventEmitter) =>
    Object.assign(self, {
      postMessage: (data: unknown) => queueMicrotask(() => peer.emit("message", { data })),
    });
  const end = serveComputer(port(a, b), host);
  return { engine: computerOnPort(port(b, a)), end };
}

describe("Mac computer", () => {
  it.each(["accessibility", "recording"] as const)(
    "F-721 opens only the missing %s pane without starting input",
    async (permission) => {
      const open = vi.fn(async () => {});
      const start = vi.fn<() => Promise<Driver>>();
      const host = macComputer(async () => permission, outside, start, open);
      const signal = new AbortController().signal;
      await host.perform(
        {
          action: "settings",
          permission: permission === "recording" ? "accessibility" : "recording",
        },
        signal,
      );
      expect(open).not.toHaveBeenCalled();
      await host.perform({ action: "settings", permission }, signal);
      expect(open).toHaveBeenCalledWith(permission);
      expect(start).not.toHaveBeenCalled();
    },
  );
  const PANE = "x-apple.systempreferences:com.apple.preference.security?";
  /**
   * A stand-in for the signed helper. `asks`: whether it can ask macOS; what it was asked is kept.
   * Like the real one it names Accessibility first while that is missing (`trust`).
   */
  function helper(asks: boolean) {
    const folder = tempDir("app-check-");
    const asked = join(folder, "asked");
    const says = join(folder, "says");
    writeFileSync(asked, "");
    writeFileSync(says, "accessibility");
    writeFileSync(
      join(folder, "ClawtrateConsole"),
      `#!${process.execPath}
      if (process.argv.length === 2) console.log("recording");
      else if (${asks} && process.argv.slice(2).join(" ") === "--paired check")
        process.stdin.once("data", (command) => {
          require("node:fs").appendFileSync(${JSON.stringify(asked)}, command);
          console.log(require("node:fs").readFileSync(${JSON.stringify(says)}, "utf8"));
          process.exit();
        });
      else process.exit(1);`,
      { mode: 0o700 },
    );
    return {
      folder,
      asked: () => readFileSync(asked, "utf8"),
      trust: () => writeFileSync(says, "recording"),
    };
  }

  it.skipIf(process.platform === "win32")(
    "#4657: a press on a permission that isn't given asks macOS for that one, once, and opens nothing itself",
    async () => {
      const { folder, asked, trust } = helper(true);
      const open = vi.fn(async () => {});
      let trusted = false;
      // From Settings, in either order: neither waits for the other.
      await openPermission(folder, "recording", () => trusted, open);
      await openPermission(folder, "accessibility", () => trusted, open);
      expect(asked()).toBe("ra");
      // From a bot's card, for the one it waits for.
      const host = appComputer(APP_ID, folder, () => trusted, open);
      const signal = new AbortController().signal;
      await host.perform({ action: "settings", permission: "accessibility" }, signal);
      trusted = true;
      trust();
      await host.perform({ action: "settings", permission: "recording" }, signal);
      expect(asked()).toBe("raar");
      expect(open).not.toHaveBeenCalled();
      // One given already is only looked at: its page opens, and macOS is asked nothing.
      await openPermission(folder, "accessibility", () => trusted, open);
      expect(asked()).toBe("raar");
      expect(open.mock.calls).toEqual([[`${PANE}Privacy_Accessibility`]]);
      host.close();
    },
  );

  it.skipIf(process.platform === "win32")(
    "#3348: the desktop app still opens each privacy pane on the local Mac",
    async () => {
      // A build whose helper can't ask macOS.
      const { folder } = helper(false);
      const open = vi.fn(async () => {});
      let trusted = false;
      const host = appComputer(APP_ID, folder, () => trusted, open);
      const signal = new AbortController().signal;
      await host.perform({ action: "settings", permission: "accessibility" }, signal);
      trusted = true;
      await host.perform({ action: "settings", permission: "recording" }, signal);
      expect(open.mock.calls).toEqual([
        [`${PANE}Privacy_Accessibility`],
        [`${PANE}Privacy_ScreenCapture`],
      ]);
      host.close();
    },
  );

  it.skipIf(process.platform === "win32")(
    "#4657: Settings reads both permissions without opening anything, and leaves out one it can't tell",
    async () => {
      const folder = tempDir("app-check-");
      const said = async (state: string, trusted: boolean) => {
        // Only the bare check: any argument could ask macOS for access.
        writeFileSync(
          join(folder, "ClawtrateConsole"),
          `#!${process.execPath}\nconsole.log(process.argv.length > 2 ? "asked" : "${state}");`,
          { mode: 0o700 },
        );
        return macPermissions(folder, () => trusted);
      };
      expect(await said("ready", true)).toEqual({ recording: true, accessibility: true });
      expect(await said("recording", false)).toEqual({ recording: false, accessibility: false });
      // One missing never hides the other.
      expect(await said("ready", false)).toEqual({ recording: true, accessibility: false });
      expect(await said("locked", true)).toEqual({ accessibility: true });
      expect(await macPermissions(join(folder, "gone"), () => true)).toEqual({
        accessibility: true,
      });
      // What crosses to the page is checked again: nothing but true or false is a state.
      expect(macPermissionsOf({ recording: "yes", accessibility: false, more: 1 })).toEqual({
        accessibility: false,
      });
      for (const raw of [undefined, null, "on"]) expect(macPermissionsOf(raw)).toEqual({});
    },
  );

  it.each(["locked", "display", "recording", "accessibility"] as const)(
    "F-141 %s starts no driver",
    async (status) => {
      const start = vi.fn<() => Promise<Driver>>();
      const host = macComputer(async () => status, outside, start);
      expect(await host.perform({ action: "screenshot" }, new AbortController().signal)).toEqual({
        status,
      });
      expect(start).not.toHaveBeenCalled();
    },
  );

  it("#8694: a timeout after driver startup or after capture sends no key or picture through the desktop port", async () => {
    expect(macPermissionsOf({ recording: null, accessibility: true })).toEqual({
      recording: null,
      accessibility: true,
    });
    const call = vi.fn<Driver["call"]>(async () => ({
      details: {
        screenshot_width: 800,
        screenshot_height: 600,
        screen_width: 800,
        screen_height: 600,
        scale_factor: 2,
      },
      png: "cG5n",
    }));
    const close = vi.fn();
    const check = vi
      .fn<() => Promise<"ready" | "check-timeout">>()
      .mockResolvedValueOnce("ready")
      .mockResolvedValueOnce("check-timeout")
      .mockResolvedValueOnce("ready")
      .mockResolvedValueOnce("ready")
      .mockResolvedValueOnce("check-timeout");
    const { engine, end } = channel(macComputer(check, outside, async () => ({ call, close })));
    const signal = new AbortController().signal;
    try {
      expect(await engine.perform({ action: "key", key: "b", modifiers: [] }, signal)).toEqual({
        status: "check-timeout",
      });
      expect(call).not.toHaveBeenCalled();
      expect(await engine.perform({ action: "screenshot" }, signal)).toEqual({
        status: "check-timeout",
      });
      expect(call.mock.calls.map(([method]) => method)).toEqual(["get_desktop_state"]);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      end();
    }
  });

  it("F-143 uses the latest picture and refuses points after a display change or disconnect", async () => {
    const size = { width: 1800, height: 1100, scale_factor: 2 };
    const call = vi.fn<Driver["call"]>(async (name) => {
      if (name === "get_desktop_state")
        return {
          details: {
            screenshot_width: 1440,
            screenshot_height: 880,
            screen_width: 1800,
            screen_height: 1100,
            scale_factor: 2,
          },
          png: "cG5n",
        };
      if (name === "get_screen_size") return { details: size };
      return { details: { effect: "unverifiable" } };
    });
    const close = vi.fn();
    const { engine, end } = channel(
      macComputer(
        async () => "ready",
        outside,
        async () => ({ call, close }),
      ),
    );
    const signal = new AbortController().signal;
    const click = { action: "click", x: 720, y: 440 } as const;
    expect(await engine.perform(click, signal)).toEqual({ status: "stale" });
    expect(await engine.perform({ action: "screenshot" }, signal)).toMatchObject({
      status: "picture",
      png: "cG5n",
    });
    expect(await engine.perform({ ...click, x: 1440 }, signal)).toEqual({ status: "stale" });
    expect(await engine.perform(click, signal)).toEqual({ status: "sent" });
    expect(call.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      "click",
      {
        x: 720,
        y: 440,
        button: "left",
        count: 1,
        target: { kind: "desktop", display_id: "primary" },
      },
    ]);
    size.scale_factor = 1;
    expect(await engine.perform(click, signal)).toEqual({ status: "stale" });
    expect(call.mock.calls.filter(([name]) => name === "click")).toHaveLength(1);
    end();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    { action: "key", key: "enter", modifiers: [] },
    { action: "type", text: "a" },
    { action: "click", x: 1, y: 1 },
    { action: "double_click", x: 1, y: 1 },
    { action: "right_click", x: 1, y: 1 },
    { action: "move", x: 1, y: 1 },
    { action: "drag", x: 1, y: 1, to: { x: 2, y: 2 } },
    { action: "scroll", x: 1, y: 1, direction: "up", amount: 1 },
  ] satisfies ComputerAction[])(
    "#3348: a dialog that appears during driver startup or a size check stops the bot’s $action",
    async (action) => {
      let dialog = false;
      const close = vi.fn();
      const call = vi.fn<Driver["call"]>(async (name) => {
        if (name === "get_desktop_state")
          return {
            details: {
              screenshot_width: 800,
              screenshot_height: 600,
              screen_width: 800,
              screen_height: 600,
              scale_factor: 2,
            },
            png: "cG5n",
          };
        dialog = true;
        return { details: { width: 800, height: 600, scale_factor: 2 } };
      });
      const host = macComputer(
        async (input) => (input && dialog ? "dialog" : "ready"),
        outside,
        async () => {
          if (!("x" in action)) dialog = true;
          return { call, close };
        },
      );
      const signal = new AbortController().signal;
      if ("x" in action)
        expect(await host.perform({ action: "screenshot" }, signal)).toMatchObject({
          status: "picture",
        });
      expect(await host.perform(action, signal)).toEqual({ status: "dialog" });
      expect(call.mock.calls.map(([name]) => name)).toEqual(
        "x" in action ? ["get_desktop_state", "get_screen_size"] : [],
      );
      expect(close).toHaveBeenCalledOnce();
    },
  );

  it("#3348: viewer keys use the bound screen and repeat the Mac checks before dispatch", async () => {
    let width = 800;
    let locked = false;
    let lockOnRead = false;
    const call = vi.fn<Driver["call"]>(async (name) => {
      if (name === "get_desktop_state")
        return {
          details: {
            screenshot_width: 800,
            screenshot_height: 600,
            screen_width: 800,
            screen_height: 600,
            scale_factor: 2,
          },
          png: "cG5n",
        };
      if (name === "get_screen_size") {
        if (lockOnRead) locked = true;
        return { details: { width, height: 600, scale_factor: 2 } };
      }
      return { details: { effect: "confirmed" } };
    });
    const close = vi.fn();
    const viewer = macComputer(
      async (botInput) => (botInput ? "dialog" : locked ? "locked" : "ready"),
      outside,
      async () => ({ call, close }),
      undefined,
      true,
    );
    const signal = new AbortController().signal;
    const keys = { action: "key", key: "s", modifiers: ["cmd"] } as const;
    const press = () => viewer.perform({ ...keys, modifiers: [...keys.modifiers] }, signal);
    expect(await press()).toEqual({ status: "stale" });
    expect(await viewer.perform({ action: "screenshot" }, signal)).toMatchObject({
      status: "picture",
    });
    expect(await press()).toEqual({ status: "confirmed" });
    width = 1000;
    expect(await press()).toEqual({ status: "stale" });
    width = 800;
    lockOnRead = true;
    expect(await press()).toEqual({ status: "locked" });
    expect(call.mock.calls.filter(([kind]) => kind === "press_key")).toHaveLength(1);
    expect(close).toHaveBeenCalledOnce();
  });

  it("F-140 the owner's preview stays separate from the screenshot being sent to a bot", async () => {
    const bot = Promise.withResolvers<Awaited<ReturnType<ComputerHost["perform"]>>>();
    const preview = vi.fn<NonNullable<ComputerHost["preview"]>>(async () => ({
      status: "frame",
      jpeg: "view",
    }));
    const { engine, end } = channel({ perform: () => bot.promise, preview, close: vi.fn() });
    const shot = engine.perform({ action: "screenshot" }, new AbortController().signal);
    expect(await engine.preview!(true)).toEqual({ status: "frame", jpeg: "view" });
    expect(preview).toHaveBeenCalledWith(true);
    bot.resolve({ status: "picture", width: 800, height: 600, png: "agent" });
    expect(await shot).toMatchObject({ png: "agent" });
    end();
  });

  it("F-141 discards a picture if the Mac locks during capture", async () => {
    let locked = false;
    const close = vi.fn();
    const host = macComputer(
      async () => (locked ? "locked" : "ready"),
      outside,
      async () => ({
        close,
        async call() {
          locked = true;
          return {
            details: {
              screenshot_width: 100,
              screenshot_height: 100,
              screen_width: 100,
              screen_height: 100,
              scale_factor: 1,
            },
            png: "cG5n",
          };
        },
      }),
    );
    expect(await host.perform({ action: "screenshot" }, new AbortController().signal)).toEqual({
      status: "locked",
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("F-143 cancellation during startup reaches the app and never posts delayed input", async () => {
    const starting = Promise.withResolvers<Driver>();
    const began = Promise.withResolvers<void>();
    const driver = { call: vi.fn(), close: vi.fn() };
    const { engine, end } = channel(
      macComputer(
        async () => "ready",
        outside,
        async () => {
          began.resolve();
          return starting.promise;
        },
      ),
    );
    const stop = new AbortController();
    const work = engine.perform({ action: "type", text: "example" }, stop.signal);
    await began.promise;
    stop.abort();
    starting.resolve(driver);
    expect(await work).toEqual({ status: "failed" });
    await vi.waitFor(() => expect(driver.close).toHaveBeenCalled());
    expect(driver.call).not.toHaveBeenCalled();
    end();
  });
});

describe("Stop at the Mac", () => {
  it("#3348: closes local input and capture before notifying the engine and drops late replies", async () => {
    const finishing = Promise.withResolvers<void>();
    const show = vi.fn<NonNullable<ComputerHost["activity"]>>();
    const close = vi.fn();
    const closePreview = vi.fn();
    const closeController = vi.fn();
    const pending: AbortSignal[] = [];
    const perform = vi.fn<ComputerHost["perform"]>(async (_action, signal) => {
      pending.push(signal);
      await finishing.promise;
      return { status: "confirmed" };
    });
    const preview = vi.fn<NonNullable<ComputerHost["preview"]>>(async () => {
      await finishing.promise;
      return { status: "frame", jpeg: "late" };
    });
    const host = windowlessComputer(
      () => ({
        perform,
        close,
        controller: () => ({ perform, close: closeController }),
        preview,
        closePreview,
      }),
      show,
    );
    const notify = vi.fn(() => {
      expect(close).toHaveBeenCalledOnce();
      expect(closeController).toHaveBeenCalledOnce();
      expect(closePreview).toHaveBeenCalledOnce();
      expect(pending.map((s) => s.aborted)).toEqual([true, true]);
      expect(show.mock.lastCall).toEqual([null]);
    });
    const actor = { kind: "bot" as const, name: "Ada", stop: notify };
    host.activity!(actor);
    const localStop = show.mock.lastCall![0]!.stop;
    const controller = host.controller!();
    const signal = new AbortController().signal;
    const key: ComputerAction = { action: "key", key: "enter", modifiers: [] };
    const frame = host.preview!(true);
    const bot = host.perform({ action: "screenshot" }, signal);
    const person = controller.perform({ action: "type", text: "test" }, signal);
    host.activity!({ kind: "controlling", name: "Desk", stop: notify });
    localStop();
    finishing.resolve();
    const failed = { status: "failed" };
    expect(await Promise.all([frame, bot, person])).toEqual([failed, failed, failed]);
    host.activity!(actor);
    expect(await controller.perform(key, signal)).toEqual(failed);
    expect(await host.perform(key, signal)).toEqual(failed);
    expect(await host.preview!(false)).toEqual(failed);
    expect(notify).toHaveBeenCalledOnce();
    expect(perform).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenCalledOnce();

    const next = vi.fn();
    host.activity!({ kind: "bot", name: "Bo", stop: next });
    localStop();
    host.activity!(actor);
    expect(next).not.toHaveBeenCalled();
    expect(await controller.perform(key, signal)).toEqual(failed);
    expect(await host.perform(key, signal)).toEqual({ status: "confirmed" });
    host.activity!(null);
    expect(next).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it.skipIf(process.platform === "win32")(
    "#3348: ends the session when macOS stops a stream during or between reads, and ignores a preview failure",
    async () => {
      const folder = tempDir("mac-local-stop-");
      const binary = join(folder, "ClawtrateConsole");
      const stopFile = join(folder, "stop");
      writeFileSync(
        binary,
        `#!${process.execPath}
process.stdin.once("data", () => {
  const fs = require("node:fs");
  if (process.argv[2] === "mini") process.exit(fs.existsSync(${JSON.stringify(stopFile)}) ? 2 : 1);
  console.log("/9j/frame");
  setInterval(() => { if (fs.existsSync(${JSON.stringify(stopFile)})) process.exit(2); }, 10);
});`,
        { mode: 0o755 },
      );
      const notify = vi.fn();
      const close = vi.fn();
      const host = windowlessComputer((stop) => {
        const desktop = appComputer(APP_ID, folder, () => true, vi.fn(), stop);
        return {
          ...desktop,
          close() {
            desktop.close();
            close();
          },
        };
      }, vi.fn());
      host.activity!({ kind: "watching", name: undefined, stop: notify });
      try {
        expect(await host.preview!(false)).toEqual({ status: "failed" });
        expect(notify).not.toHaveBeenCalled();
        expect(await host.preview!(true)).toEqual({ status: "frame", jpeg: "/9j/frame" });
        writeFileSync(stopFile, "");
        await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
        expect(close).toHaveBeenCalledOnce();
        expect(await host.preview!(true)).toEqual({ status: "failed" });

        const second = vi.fn();
        host.activity!({ kind: "watching", name: "Desk", stop: second });
        expect(await host.preview!(false)).toEqual({ status: "failed" });
        expect(second).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledOnce();
      } finally {
        host.activity!(null);
      }
    },
  );
});

it.skipIf(process.platform === "win32")(
  "F-140 the preview drops old pictures on resize, lock, or close",
  async () => {
    const binary = join(tempDir("mac-view-"), "preview");
    writeFileSync(
      binary,
      `#!${process.execPath}
let first=true;
process.stdin.on("data",()=>{
  console.log(first?"/9j/"+process.argv[2]:"locked");
  first=false;
});`,
      { mode: 0o755 },
    );
    const view = screenPreview(binary);
    try {
      expect(await view.read(false)).toEqual({ status: "frame", jpeg: "/9j/mini" });
      expect(await Promise.all([view.read(true), view.read(true)])).toEqual([
        { status: "frame", jpeg: "/9j/full" },
        { status: "frame", jpeg: "/9j/full" },
      ]);
      expect(await view.read(true)).toEqual({ status: "locked" });
      const late = view.read(true);
      view.close();
      expect(await late).toEqual({ status: "failed" });
    } finally {
      view.close();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "F-143 the driver refuses a link in place of its socket",
  async () => {
    const binary = join(tempDir("test-driver-"), "driver");
    writeFileSync(
      binary,
      `#!${process.execPath}
const socket = process.argv[process.argv.indexOf("--socket") + 1];
require("node:fs").symlinkSync("missing", socket);
process.stdin.resume();
`,
      { mode: 0o700 },
    );
    await expect(
      startDriver(binary, new AbortController().signal, { appId: APP_ID }),
    ).rejects.toThrow("Computer socket is not private.");
  },
);

// Exercise both child lifetimes without ever launching a program that can see the real desktop.
it.skipIf(process.platform === "win32")(
  "F-143 a private daemon and proxy share just one session",
  async () => {
    const folder = tempDir("test-driver-");
    const binary = join(folder, "driver");
    writeFileSync(
      binary,
      `#!${process.execPath}
const net = require("node:net");
const fs = require("node:fs");
const { dirname } = require("node:path");
const args = process.argv.slice(2);
const socket = args[args.indexOf("--socket") + 1];
if (!args.includes("--embedded") || dirname(socket) !== process.env.HOME) process.exit(1);
if (args[0] === "serve") {
  if (!args.includes("--parent-liveness-stdio") || !args.includes("--host-bundle-id")) process.exit(1);
  // Leave enough time for several readiness checks between bind and chmod.
  process.umask(0o022);
  const server = net.createServer(connection => {
    if ((fs.lstatSync(socket).mode & 0o777) !== 0o600) process.exit(1);
    connection.end();
  });
  server.listen(socket, () => setTimeout(() => fs.chmodSync(socket, 0o600), 160));
  process.stdin.resume().once("end", () => server.close());
} else if (args[0] === "mcp") {
  if ((fs.lstatSync(socket).mode & 0o777) !== 0o600) process.exit(1);
  let session;
  require("node:readline").createInterface({input:process.stdin}).on("line", line => {
    const {id, method, params} = JSON.parse(line);
    if (id === undefined) return;
    let result = {protocolVersion:params.protocolVersion, capabilities:{tools:{}},
      serverInfo:{name:"fake", version:"1"}};
    if (method === "tools/call") {
      if (params.name === "start_session") session = params.arguments.session;
      if (!session || session !== params.arguments.session) process.exit(1);
      result = {content:[], structuredContent:{socket}};
    }
    console.log(JSON.stringify({jsonrpc:"2.0", id, result}));
  });
} else process.exit(1);
`,
      { mode: 0o700 },
    );
    const signal = new AbortController().signal;
    const driver = await startDriver(binary, signal, { appId: APP_ID });
    try {
      const { details } = await driver.call("get_screen_size", {}, signal);
      const socket = String(details.socket);
      expect(lstatSync(socket).mode & 0o777).toBe(0o600);
      driver.close();
      // #6835: whoever waits for the driver to be gone is told once it is.
      await driver.gone;
      await vi.waitFor(() => expect(existsSync(dirname(socket))).toBe(false), { timeout: 5000 });
    } finally {
      driver.close();
    }
  },
  20000,
);
