import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ComputerAction } from "../src/computer.ts";
import { installedComputer } from "../src/mac/installed.ts";
import type { HeldKeyboard } from "../src/mac/own-window.ts";
import { windowlessComputer } from "../src/mac/session.ts";

const shot = { action: "screenshot" } as const;
const key: ComputerAction = { action: "key", key: "s", modifiers: ["cmd"] };
const click = { action: "click", x: 4, y: 7 } as const;
const signal = new AbortController().signal;

// The only two executables are stand-ins in a new folder. The console returns a state and
// the driver accepts one private session. Neither has a way to see or operate the desktop.
function desktop(held?: HeldKeyboard) {
  const folder = tempDir("installed-computer-");
  const state = join(folder, "state");
  const log = join(folder, "commands");
  const commands = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  const change = (status: string) => writeFileSync(state, status);
  const stub = (name: string, source: string) =>
    writeFileSync(
      join(folder, name),
      `#!${process.execPath}
const fs = require("node:fs");
const record = (command) => fs.appendFileSync(${JSON.stringify(log)}, command + "\\n");
const state = ${JSON.stringify(state)};
const status = () => fs.readFileSync(state, "utf8");
const args = process.argv.slice(2);
${source}`,
      { mode: 0o700 },
    );
  writeFileSync(log, "");
  change("ready");
  stub(
    "ClawtrateConsole",
    `
if (args.length === 1 && args[0] === "release") {
  const bytes = fs.readFileSync(0);
  record("release " + [...bytes].join(","));
  if (["refused", "broken"].includes(status())) process.exit(1);
  if (status() === "timeout") { setInterval(() => {}, 1000); return; }
  process.exit(0);
}
if (args[0] !== "--paired" || args.length !== 2) process.exit(1);
const role = args[1];
if (role === "session") {
  record("sharing");
  const timer = setInterval(() => {
    if (status() === "stop") process.exit(2);
    if (status() === "lost") process.exit(1);
  }, 20);
  process.stdin.once("end", () => clearInterval(timer));
}
process.stdin.on("data", data => {
  const command = String(data);
  if (/^[kp]/.test(command)) return console.log("clear");
  const use = "0 0 0 0 0 0 " + (status() === "used" ? "0.100" : "60.000");
  if (command === "u") {
    if (status() === "used") record("used?");
    return console.log(use);
  }
  if (command[0] === "w")
    return console.log("501 1 1 0;1 0 0 9999 9999 1|" + ["", "1", "1 1"][command[1]] + "|" + use);
  if (command === "f") {
    record("front?");
    return console.log(status() === "front" ? "driver" : "other");
  }
  if (role === "session") return console.log("ready");
  if (role !== "check") {
    record(role);
    if (status() === "stop") process.exit(2);
    return console.log("/9j/" + role);
  }
  record(command);
  if (status() === "waiting" && command === "s") return;
  if (status() === "dialog" && command === "i") return console.log("dialog");
  console.log(["holding", "behind", "broken", "dialog", "during", "confirmation", "failure", "front", "used"].includes(status()) ? "ready" : status());
});`,
  );
  stub(
    "cua-driver",
    `
const socket = args[args.indexOf("--socket") + 1];
const alert = process.env.CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT;
if (!args.includes("--embedded") || !args.includes("--socket") ||
    require("node:path").dirname(socket) !== process.env.HOME || process.env.TMPDIR !== process.env.HOME)
  process.exit(1);
if (args[0] === "serve") {
  if (alert !== "1" || args[args.indexOf("--host-bundle-id") + 1] !== "test.desktop" ||
      process.env.CUA_DRIVER_EMBEDDED_HOST_PID !== String(process.ppid)) process.exit(1);
  record("driver");
  process.umask(0o177);
  const server = require("node:net").createServer(conn => conn.end());
  server.listen(socket);
  process.stdin.resume().once("end", () => server.close());
} else if (args[0] === "mcp") {
  if (alert || process.env.CUA_DRIVER_EMBEDDED_HOST_PID) process.exit(1);
  record("proxy");
  require("node:readline").createInterface({input: process.stdin}).on("line", line => {
    const {method, id, params} = JSON.parse(line);
    if (id === undefined) return;
    let result = {protocolVersion:params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:"test",version:"1"}};
    if (method === "tools/call") {
      record(params.name);
      if (status() === "holding" && ["drag", "click", "press_key", "type_text"].includes(params.name)) return;
      if (params.name === "get_screen_size" && status() === "during") fs.writeFileSync(state, "dialog");
      if (params.name === "click" && status() === "behind") {
        result = {isError:true, content:[], structuredContent:{code:"background_unavailable"}};
      } else if (params.name === "click" && status() === "broken") {
        result = {isError:true, content:[]};
      } else if (params.name === "get_desktop_state" && ["failure","confirmation"].includes(status())) {
        const reason = status() === "confirmation" ? "direct_capture_consent_required: " : "";
        result = {isError:true, content:[{type:"text",text:reason + "private detail"}]};
      } else {
        result = {
          content:[{type:"image",mimeType:"image/png",data:"cG5n"}],
          structuredContent:{screenshot_width:16,screenshot_height:9,screen_width:16,screen_height:9,
            width:16,height:9,scale_factor:1,effect:"confirmed"}
        };
      }
    }
    console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
  });
} else process.exit(1);`,
  );
  const stop = vi.fn();
  const warn = vi.fn();
  const show = vi.fn();
  const host = windowlessComputer(
    (end) => installedComputer("test.desktop", folder, end, held, warn),
    show,
  );
  const begin = () => host.activity!({ kind: "bot", name: "Bo", stop });
  onTestFinished(() => host.activity!(null));
  return { commands, change, stop, warn, show, host, begin };
}

describe.runIf(process.platform !== "win32")(
  "installed Mac app with a stand-in console and driver",
  () => {
    it("#3348: permission checks start no driver and only explicit setup asks for a discarded frame", async () => {
      const { host, commands, change, begin } = desktop();
      expect(await host.perform(shot, signal)).toEqual({ status: "failed" });
      expect(await host.prepareCapture!(signal)).toEqual({ status: "capture-failed" });
      expect(commands()).toEqual([]);
      begin();
      for (const status of ["locked", "display", "accessibility", "recording"]) {
        change(status);
        expect(await host.perform(shot, signal)).toEqual({ status });
      }
      expect(commands()).toEqual(["?", "?", "?", "?"]);
      await host.perform({ action: "settings", permission: "accessibility" }, signal);
      expect(commands()).not.toContain("a");
      await host.perform({ action: "settings", permission: "recording" }, signal);
      expect(commands().at(-1)).toBe("r");
      change("ready");
      expect(await host.perform({ action: "check" }, signal)).toEqual({ status: "ready" });
      expect(commands()).not.toContain("s");
      expect(await host.prepareCapture!(signal)).toEqual({ status: "ready" });
      expect(commands().filter((entry) => entry === "s")).toHaveLength(1);
      expect(commands()).not.toContain("driver");
    });

    // Whatever engine asks: an older one hears it in words of its own (`accept.ts`, #7296).
    it("#4626: the signed helper says that the person uses the Mac, and the app holds the bot", async () => {
      const { host, commands, change, begin } = desktop();
      begin();
      expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
      change("used");
      expect(await host.perform(key, signal)).toEqual({ status: "person" });
      expect(commands()).toContain("used?");
      expect(commands()).not.toContain("press_key");
      // A device in control is the person's own.
      const control = host.controller!();
      await control.perform(shot, signal);
      expect(await control.perform(click, signal)).toEqual({ status: "confirmed" });
      control.close();
    });

    it("#4583: a bot's first picture gives a person writing in Clawtrate the keyboard back, once", async () => {
      const back = vi.fn();
      const held = vi.fn(() => back as (() => void) | undefined);
      const { host, commands, change, begin } = desktop(held);
      const asked = () => commands().filter((entry) => entry === "front?").length;
      begin();
      change("front");
      expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
      expect(commands().slice(-2)).toEqual(["?", "front?"]);
      expect(back).toHaveBeenCalledTimes(1);
      // Later in the same run the front belongs to whatever the bot or the person went to.
      await host.perform(shot, signal);
      expect([asked(), back.mock.calls.length, held.mock.calls.length]).toEqual([1, 1, 1]);
      // Another app is in front by then.
      host.close();
      change("ready");
      await host.perform(shot, signal);
      expect([asked(), back.mock.calls.length]).toEqual([2, 1]);
      // Clawtrate didn't have the keyboard, and then a run that starts with a key.
      change("front");
      host.close();
      held.mockReturnValueOnce(undefined);
      await host.perform(shot, signal);
      host.close();
      await host.perform(key, signal);
      await host.perform(shot, signal);
      expect([asked(), back.mock.calls.length]).toEqual([2, 1]);
      // A person controlling the screen from another device.
      const control = host.controller!();
      expect(await control.perform(shot, signal)).toMatchObject({ status: "picture" });
      expect([asked(), back.mock.calls.length]).toEqual([2, 1]);
    });

    it.each([
      ["a picture", shot, 1],
      ["a key", key, 0],
    ] as const)(
      "#4583: a driver starting again in a run that began with %s decides nothing new",
      async (_, first, times) => {
        const back = vi.fn();
        const held = vi.fn(() => back);
        const { host, commands, change, begin } = desktop(held);
        const drivers = () => commands().filter((entry) => entry === "driver").length;
        begin();
        change("front");
        await host.perform(first, signal);
        expect(back).toHaveBeenCalledTimes(times);
        // The driver answers the next picture with an error, and the host closes it.
        change("failure");
        expect(await host.perform(shot, signal)).not.toMatchObject({ status: "picture" });
        change("front");
        expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
        expect(drivers()).toBe(2);
        expect([held.mock.calls.length, back.mock.calls.length]).toEqual([times, times]);
        // The next run asks again.
        host.close();
        await host.perform(shot, signal);
        expect(back).toHaveBeenCalledTimes(times + 1);
      },
    );

    it("#4583: after a first picture that fails, the person may have gone to another app", async () => {
      const back = vi.fn();
      const held = vi.fn(() => back);
      const { host, change, begin } = desktop(held);
      begin();
      change("failure");
      await host.perform(shot, signal);
      change("front");
      expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
      expect([held.mock.calls.length, back.mock.calls.length]).toEqual([1, 0]);
    });

    it("#3348: a Mac dialog opening during the final display check blocks only the bot", async () => {
      const { host, commands, change, begin } = desktop();
      begin();
      expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
      change("during");
      expect(await host.perform(click, signal)).toEqual({ status: "dialog" });
      expect(commands().slice(-3)).toEqual(["i", "get_screen_size", "i"]);
      expect(commands()).not.toContain("click");
      const control = host.controller!();
      expect(await control.perform(shot, signal)).toMatchObject({ status: "picture" });
      expect(await control.perform(click, signal)).toEqual({ status: "confirmed" });
      expect(commands().filter((entry) => entry === "driver")).toHaveLength(2);
      expect(commands().filter((entry) => entry === "proxy")).toHaveLength(2);
      expect(commands().filter((entry) => entry === "click")).toHaveLength(1);
      control.close();
    });

    it.each(["accessibility", "recording", "locked", "display"])(
      "#3348: losing access (%s) drops input on both drivers without another capture",
      async (state) => {
        const { host, commands, change, begin } = desktop();
        begin();
        expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
        const control = host.controller!();
        expect(await control.perform(shot, signal)).toMatchObject({ status: "picture" });
        const count = commands().length;
        change(state);
        expect(await control.perform(click, signal)).toEqual({ status: state });
        expect(await host.perform(click, signal)).toEqual({ status: state });
        expect(commands().slice(count)).toEqual(["?", "i"]);
        control.close();
      },
    );

    it.each([
      ["confirmation", "confirmation"],
      ["failure", "capture-failed"],
    ])(
      "#3348: the installed driver returns only the screen capture status for %s",
      async (state, status) => {
        const { host, commands, change, begin } = desktop();
        begin();
        change(state);
        expect(await host.perform(shot, signal)).toEqual({ status });
        expect(commands().filter((entry) => entry === "get_desktop_state")).toHaveLength(1);
      },
    );

    it.each(["stop", "lost"])(
      "#3348: the Mac ends bot input between screenshots without an open viewer (%s)",
      async (cause) => {
        const { host, commands, change, begin, show, stop } = desktop();
        begin();
        expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
        expect(commands().filter((entry) => entry === "sharing")).toHaveLength(1);
        // Cross the preview's idle deadline. No request asks the helper for a second frame.
        await new Promise((resolve) => setTimeout(resolve, 1550));
        expect(stop).not.toHaveBeenCalled();
        change(cause);
        await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce(), { timeout: 3000 });
        expect(show).toHaveBeenLastCalledWith(null);
        change("ready");
        begin();
        expect(await host.perform({ action: "type", text: "late" }, signal)).toEqual({
          status: "failed",
        });
        expect(commands()).not.toContain("type_text");
        expect(commands()).not.toContain("mini");
        expect(commands()).not.toContain("full");
        expect(commands().filter((entry) => entry === "get_desktop_state")).toHaveLength(1);
      },
      15000,
    );

    it.each([
      ["drag", { action: "drag", x: 2, y: 2, to: { x: 8, y: 7 } }, "128"],
      ["click", { action: "right_click", x: 4, y: 3 }, "129"],
      ["press_key", { action: "key", key: "tab", modifiers: ["cmd", "shift"] }, "48,56,55"],
      ["type_text", { action: "type", text: "Private" }, "0"],
    ] satisfies [string, ComputerAction, string][])(
      "#7298: Take control waits for release of the interrupted %s before the next check",
      async (name, action, codes) => {
        const { host, change, commands, begin } = desktop();
        begin();
        expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
        change("holding");
        const input = new AbortController();
        const doing = host.perform(action, input.signal);
        await vi.waitFor(() => expect(commands()).toContain(name), { timeout: 5000 });
        input.abort();
        await doing;
        expect(await host.perform({ action: "check" }, signal)).toEqual({ status: "ready" });
        expect(commands().slice(-2)).toEqual([`release ${codes}`, "?"]);
        expect(commands().filter((each) => each.startsWith("release"))).toHaveLength(1);
      },
      15000,
    );

    it.each(["refused", "timeout"])(
      "#7298: an unconfirmed release warns once and cannot confirm Take control (%s)",
      async (why) => {
        const { host, change, commands, begin, warn } = desktop();
        begin();
        await host.perform(shot, signal);
        change("holding");
        const input = new AbortController();
        const doing = host.perform(
          { action: "drag", x: 2, y: 3, to: { x: 8, y: 7 } },
          input.signal,
        );
        await vi.waitFor(() => expect(commands()).toContain("drag"), { timeout: 5000 });
        change(why);
        input.abort();
        await doing;
        expect(await host.perform({ action: "check" }, signal)).toEqual({ status: "failed" });
        expect(warn).toHaveBeenCalledOnce();
        change("ready");
        expect(await host.perform({ action: "check" }, signal)).toEqual({ status: "ready" });
        expect(commands().filter((each) => each.startsWith("release"))).toEqual(["release 128"]);
        expect(warn).toHaveBeenCalledOnce();
      },
      15000,
    );

    it.each(["ready", "refused"])(
      "#7298: a closed viewer reports its own drag release (%s) without asking the bot driver",
      async (result) => {
        const { host, change, commands, begin, warn } = desktop();
        begin();
        const controller = host.controller!();
        await controller.perform(shot, signal);
        change("holding");
        const drag = controller.perform({ action: "drag", x: 2, y: 3, to: { x: 8, y: 7 } }, signal);
        await vi.waitFor(() => expect(commands()).toContain("drag"), { timeout: 5000 });
        change(result);
        controller.close();
        expect(await controller.released!()).toBe(result === "ready");
        expect(await drag).toEqual({ status: "failed" });
        expect(commands().filter((each) => each.startsWith("release"))).toEqual(["release 128"]);
        expect(warn).toHaveBeenCalledTimes(result === "ready" ? 0 : 1);
      },
      15000,
    );

    it("#7298: Stop warns of a refused release even when no one asks for control", async () => {
      const { host, change, commands, begin, show, warn } = desktop();
      begin();
      await host.perform(shot, signal);
      change("holding");
      const doing = host.perform(key, signal);
      await vi.waitFor(() => expect(commands()).toContain("press_key"), { timeout: 5000 });
      change("refused");
      show.mock.lastCall![0].stop();
      await doing;
      await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce(), { timeout: 5000 });
      expect(commands().filter((each) => each.startsWith("release"))).toEqual(["release 1,55"]);
    }, 15000);

    it("#7298: Stop releases a drag once and never releases a completed click", async () => {
      const { host, change, commands, begin, show, warn } = desktop();
      begin();
      await host.perform(shot, signal);
      expect(await host.perform(click, signal)).toEqual({ status: "confirmed" });
      host.close();
      await host.perform(shot, signal);
      expect(commands().some((each) => each.startsWith("release"))).toBe(false);
      change("holding");
      const doing = host.perform({ action: "drag", x: 2, y: 3, to: { x: 8, y: 7 } }, signal);
      await vi.waitFor(() => expect(commands()).toContain("drag"), { timeout: 5000 });
      show.mock.lastCall![0].stop();
      await doing;
      await host.perform({ action: "check" }, signal);
      expect(commands().filter((each) => each.startsWith("release"))).toEqual(["release 128"]);
      expect(warn).not.toHaveBeenCalled();
    }, 15000);

    it("#7298: a click the driver refused, as another app is in front, leaves nothing to release", async () => {
      const { host, change, commands, begin, warn } = desktop();
      begin();
      await host.perform(shot, signal);
      change("behind");
      expect(await host.perform(click, signal)).toEqual({ status: "behind" });
      // Any release would be refused here, with a warning.
      change("refused");
      host.close();
      await host.perform({ action: "check" }, signal);
      expect(commands()).toContain("click");
      expect(commands().some((each) => each.startsWith("release"))).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    }, 15000);

    it.each(["Take control", "the end of the run"])(
      "#7298: after a click whose release can't be confirmed nothing more of the bot's goes in before %s",
      async (until) => {
        const { host, change, commands, begin, warn } = desktop();
        const drivers = () => commands().filter((each) => each === "driver").length;
        begin();
        await host.perform(shot, signal);
        change("broken");
        expect(await host.perform(click, signal)).toEqual({ status: "failed" });
        await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce(), { timeout: 5000 });
        change("ready");
        expect(await host.perform(shot, signal)).toEqual({ status: "capture-failed" });
        expect(await host.perform(key, signal)).toEqual({ status: "failed" });
        expect(await host.perform(shot, signal)).toEqual({ status: "capture-failed" });
        expect(drivers()).toBe(1);
        // Those steps left the refusal for whoever asks next.
        if (until !== "Take control") host.close();
        expect(await host.perform({ action: "check" }, signal)).toEqual({ status: "failed" });
        expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
        expect(commands().filter((each) => each.startsWith("release"))).toEqual(["release 128"]);
        expect(warn).toHaveBeenCalledOnce();
      },
      15000,
    );

    it("#3348: stopping the paired stream cancels setup and cannot reconnect the same session", async () => {
      const { host, commands, change, begin, show, stop } = desktop();
      begin();
      expect(await host.preview!(false)).toEqual({ status: "frame", jpeg: "/9j/mini" });
      change("waiting");
      const setup = host.prepareCapture!(signal);
      await vi.waitFor(() => expect(commands()).toContain("s"), { timeout: 3000 });
      change("stop");
      expect(await host.preview!(true)).toEqual({ status: "failed" });
      expect(await setup).toEqual({ status: "capture-failed" });
      expect(stop).toHaveBeenCalledOnce();
      expect(show).toHaveBeenLastCalledWith(null);
      begin();
      expect(await host.preview!(false)).toEqual({ status: "failed" });
      expect(await host.perform(click, signal)).toEqual({ status: "failed" });
      expect(commands()).toEqual(["mini", "s", "full"]);
    });
  },
);
