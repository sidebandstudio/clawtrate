// A command's line names its program once (#2470): "Ran cat AGENTS.md", on the card and in its
// accessible name, while the line's `command`, Raw and Copy keep the whole command. Every text is
// invented.

import { lineOf, readableOf, type ActionCall } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { rawContentOf } from "../src/actions/raw-content.ts";
import { formatJson } from "../src/cards/raw-format.ts";

const ran = (command: string): ActionCall => ({
  id: "c1",
  name: "exec",
  args: { command },
  status: "returned",
  isError: false,
  text: "ok",
  details: { exitCode: 0 },
  commandBearing: true,
  startedAt: 1_000,
  endedAt: 1_600,
  fromHistory: true,
});
/** What the card's summary shows: the verb, the object and the detail, in that order. */
const shown = (c: ActionCall, quiet = false) => {
  const l = lineOf(c, { quiet });
  return [l.verb, l.object, l.detail].filter(Boolean).join(" ");
};
const spoken = (c: ActionCall, quiet = false) => lineOf(c, { quiet }).spoken;

describe("a command's line names its program once", () => {
  it("reads 'Ran cat AGENTS.md', and so does its accessible name and tooltip", () => {
    const c = ran("cat AGENTS.md");
    expect(shown(c)).toBe("Ran cat AGENTS.md");
    expect(spoken(c)).toBe("Ran cat AGENTS.md, 0.6 seconds");
    expect(lineOf(c).title).toBe("Ran cat AGENTS.md");
    expect(shown(ran("ls"))).toBe("Ran ls");
  });

  it("keeps a path, a wrapper and a real repeat as they are", () => {
    for (const command of ["/bin/cat x", "sudo cat x", "env X=1 cat x"]) {
      expect(shown(ran(command))).toBe(`Ran cat ${command}`);
      expect(spoken(ran(command))).toContain(`Ran cat, ${command},`);
    }
    expect(shown(ran("echo echo"))).toBe("Ran echo echo");
    expect(spoken(ran("echo echo"))).toBe("Ran echo echo, 0.6 seconds");
  });

  it("leaves a refusal's reason whole, even when it starts with the program", () => {
    const refused: ActionCall = {
      ...ran("curl x"),
      text: "",
      details: { status: "forbidden", error: "curl is not on the allowlist" },
    };
    expect(lineOf(refused).outcome).toBe("refused");
    expect(lineOf(refused).detail).toBe("curl is not on the allowlist");
    expect(spoken(refused)).toContain("curl is not on the allowlist");
  });

  it("with commands hidden, shows no command text, as before", () => {
    const c = ran("cat AGENTS.md");
    expect(shown(c, true)).toBe("Ran a command");
    expect(spoken(c, true)).not.toMatch(/cat|AGENTS/);
    expect(lineOf(c, { quiet: true }).title).toBe("Ran a command");
    expect(
      readableOf(c, { quiet: true })
        .rows.map((r) => r.value)
        .join(" "),
    ).not.toMatch(/cat/);
  });

  it("the line keeps the whole command for Copy, Readable doesn't say it again, and Raw has it", () => {
    const c = ran("cat AGENTS.md");
    expect(lineOf(c).command).toBe("cat AGENTS.md");
    // The line shows it, so Readable doesn't repeat it (#2428).
    expect(readableOf(c).rows.map((r) => r.label)).not.toContain("Command");
    const raw = rawContentOf(c, {
      sessionKey: "agent:otto:notes",
      stepOf: () => undefined,
      rawState: () => {
        throw new Error("A call with no step has no read.");
      },
    }).content;
    if (raw.state !== "loaded") throw new Error("Raw should be loaded.");
    // Raw shows its arguments, and its Copy copies, exactly this text.
    expect(formatJson(raw.args)).toContain('"command": "cat AGENTS.md"');
  });
});
