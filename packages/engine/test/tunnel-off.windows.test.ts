// Turn off on Windows while Tailscale may still finish the engine's add, with real processes: the add
// ends at its time, and the engine removes the entry once it shows, or leaves another program's.
// Tailscale is the stand-in in `tailscale-stand-in.ts`; nothing here reaches the computer's own.
// Skipped elsewhere: the windows job in ci.yml runs every *.windows.test.ts file.
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  TUNNEL_ADD_WAIT_MS,
  TUNNEL_COMMAND_MS,
  TUNNEL_OFF_LOOK_MS,
  TUNNEL_RECORD,
} from "../src/index.ts";
import { readTunnelRecord } from "../src/tunnel/tunnel.ts";
import { otherEntry, running } from "./tailscale-stand-in.ts";
import { changes, installed, tunnelOn } from "./tailscale-windows.ts";

describe.runIf(process.platform === "win32")(
  "#2112: turned off on Windows while its add may still show",
  () => {
    /** A tunnel whose add hangs and is ended at its time, so Tailscale may still finish it. */
    async function cutAdd() {
      const { stand, starter } = installed({ hang: ["serve"] });
      const made = tunnelOn(starter);
      const press = async (kind: "tunnel.on" | "tunnel.off" | "tunnel.look") => {
        const answered = await made.tunnel.callers[kind]!({}, new AbortController().signal);
        if (!("value" in answered)) throw new Error(answered.refused);
        return answered.value;
      };
      const pressed = press("tunnel.on");
      const add = await vi.waitFor(
        () => {
          const call = changes(stand)[0];
          if (call === undefined || !running(call.pid)) throw new Error("not yet");
          return call;
        },
        { timeout: 10_000, interval: 50 },
      );
      made.clock.advance(TUNNEL_COMMAND_MS);
      expect(await pressed).toEqual({ result: "failed", reason: "failed" });
      await vi.waitFor(() => expect(running(add.pid)).toBe(false), { timeout: 10_000 });
      stand.change((state) => void (state.hang = []));
      const recorded = () => readTunnelRecord(join(made.home, TUNNEL_RECORD));
      return { ...made, stand, press, recorded, add: add.args };
    }

    it("#2112: is pending, never off, and the engine removes its entry once it shows", async () => {
      const { stand, tunnel, clock, press, recorded, add } = await cutAdd();
      expect(await press("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
      expect(tunnel.shell()).toMatchObject({ available: true, on: false, offPending: true });
      expect(recorded()).toMatchObject([{ httpsPort: 443, confirmed: false, off: true }]);
      // Tailscale finishes the add: exactly the entry it was asked for.
      stand.change((state) => void (state.served = otherEntry(443, add.at(-1))));
      clock.advance(TUNNEL_OFF_LOOK_MS);
      await vi.waitFor(() => expect(stand.read().served).toEqual({ TCP: {}, Web: {} }), {
        timeout: 10_000,
      });
      await vi.waitFor(() => expect(recorded()).toEqual([]), { timeout: 10_000 });
      expect(changes(stand).map(({ args }) => args)).toEqual([
        add,
        ["serve", "--https=443", "--set-path=/", "off"],
      ]);
      expect(tunnel.shell()).toMatchObject({ on: false });
      expect(tunnel.shell()).not.toHaveProperty("offPending");
    });

    it("#2112: is pending until its add's wait is over, and leaves another program's entry at its port", async () => {
      const { stand, tunnel, clock, press, recorded } = await cutAdd();
      expect(await press("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
      const replaced = otherEntry(443, "http://127.0.0.1:9");
      stand.change((state) => void (state.served = replaced));
      clock.advance(TUNNEL_OFF_LOOK_MS);
      // A look asked for takes its turn once the engine's own look has ended.
      await press("tunnel.look");
      expect(tunnel.shell()).toMatchObject({ offPending: true });
      // Its wait is over: no longer pending, and nothing more is looked at by itself.
      clock.jump(TUNNEL_ADD_WAIT_MS);
      clock.advance(TUNNEL_OFF_LOOK_MS);
      expect(tunnel.shell()).not.toHaveProperty("offPending");
      const calls = stand.calls().length;
      // One look asked for: its three commands alone, and it forgets the add.
      await press("tunnel.look");
      expect(stand.calls()).toHaveLength(calls + 3);
      expect(recorded()).toEqual([]);
      expect(changes(stand)).toHaveLength(1);
      expect(stand.read().served).toEqual(replaced);
    });
  },
);
