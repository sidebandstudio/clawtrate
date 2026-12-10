import { describe, expect, it } from "vitest";
import { look, LOOK_COMMAND, WINDOWS_PROBE } from "../src/look.ts";
import { reach, TRUE_COMMAND } from "../src/reach.ts";
import { shownCommands } from "../src/shown.ts";
import { fakeTransport } from "./fake.ts";

describe("shownCommands", () => {
  it("shows the very commands the package runs for the connected step", async () => {
    const transport = fakeTransport({
      resolve: { stdout: "user sam\nhostname box\nport 22\n" },
      known: { code: 0 },
      run: {
        [TRUE_COMMAND]: { code: 0 },
        [LOOK_COMMAND]: { code: 1 },
        [WINDOWS_PROBE]: { code: 1 },
      },
    });
    await reach(transport, "studio");
    await look(transport, "studio");
    const ran = transport.calls.filter((call) => call.method === "run").map((call) => call.args[1]);
    expect(ran).toEqual([TRUE_COMMAND, LOOK_COMMAND, WINDOWS_PROBE]);
    expect(shownCommands("connected", "studio")).toEqual(
      ran.map(
        (command) =>
          `ssh -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o VerifyHostKeyDNS=no studio ${String(command)}`,
      ),
    );
  });

  it("shows nothing for a step not built yet or a name that is not one", () => {
    expect(shownCommands("installing", "studio")).toEqual([]);
    expect(shownCommands("keep-running", "studio")).toEqual([]);
    expect(shownCommands("connect", "studio")).toEqual([]);
    expect(shownCommands("connected", "studio; reboot")).toEqual([]);
  });
});
