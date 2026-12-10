// Every exported function that takes a name checks it itself, first, and calls nothing with one
// that fails: walked over the package's whole surface with names that must never reach `ssh`.
import { describe, expect, it } from "vitest";
import * as machines from "../src/index.ts";
import { fakeTransport } from "./fake.ts";

const HOSTILE = [
  "-oProxyCommand=touch x",
  "-l",
  "box;reboot",
  "$(reboot)",
  "a b",
  "box\n",
  "1234",
  "sam@4294967295",
  "",
  "@box",
  "x".repeat(300),
];

describe("a name that is not one", () => {
  it("reaches no transport method from any export", async () => {
    const exported = (Object.entries(machines) as [string, unknown][]).filter(
      (entry): entry is [string, (...args: unknown[]) => unknown] => typeof entry[1] === "function",
    );
    expect(exported.map(([key]) => key)).toEqual(
      expect.arrayContaining(["reach", "look", "shownCommands"]),
    );
    for (const name of HOSTILE) {
      for (const [key, exportedFunction] of exported) {
        const transport = fakeTransport({ settings: [], peers: null });
        for (const args of [[transport, name], ["connected", name], [name]]) {
          try {
            await exportedFunction(...args);
          } catch {
            // A function that takes something else may throw; it must still call nothing.
          }
        }
        const named = transport.calls.filter(
          (call) => call.method !== "settingsText" && call.method !== "peersText",
        );
        expect(named, `${key}(${JSON.stringify(name)})`).toEqual([]);
      }
    }
  });

  it("is bad-name for reach and look, and shows nothing", async () => {
    for (const name of HOSTILE) {
      const transport = fakeTransport({});
      expect(await machines.reach(transport, name)).toEqual({ state: "bad-name" });
      expect(await machines.look(transport, name)).toEqual({ state: "bad-name" });
      expect(machines.shownCommands("connected", name)).toEqual([]);
      expect(transport.calls).toEqual([]);
    }
  });
});
