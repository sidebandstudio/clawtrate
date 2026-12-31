import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  columnsHolding,
  filesHolding,
  heldIn,
  linesOf,
  notThePage,
  placeOf,
  telling,
  whyNoLink,
} from "../proofs/sign-in-output.ts";
import { tempDir } from "../../../test/temp-dir.ts";

// `clean-runner.ts` starts the real sign-ins and runs only on GitHub's own runner. Here made-up
// output stands in for what they print.

const BACK = encodeURIComponent("http://localhost:1455/auth/callback");
const STATE = "made-up-state-0123456789";
const CODEX = `https://auth.openai.com/oauth/authorize?redirect_uri=${BACK}&state=${STATE}`;
const CLAUDE = `https://claude.com/cai/oauth/authorize?code=true&state=${STATE}`;

describe("what the sign-in proof looks for in what a program printed", () => {
  it("#8994: every line of both outputs counts, without its colors, and so does the link's own state alone", () => {
    const lines = linesOf([`Opening\r\n\u001b[94m${CODEX}\u001b[0m\n\n`, "A line of errors"]);
    expect(lines).toEqual(["Opening", CODEX, "A line of errors"]);
    const hidden = telling(lines);
    for (const one of ["A line of errors", CODEX, STATE])
      expect(heldIn(`before ${one} after`, hidden), one).toBeGreaterThan(0);
    expect(heldIn("the engine said something else", hidden)).toBe(0);
  });

  it("#8994: a line is found as it is, inside JSON and inside an address", () => {
    const line = 'Go to "C:\\made up" now';
    for (const form of [
      line,
      JSON.stringify({ line }),
      `https://x.test/?a=${encodeURIComponent(line)}`,
    ])
      expect(heldIn(form, [line]), form).toBe(1);
  });

  it("#8994: a file at any depth and a column of the record that hold a line are named, others not", () => {
    const home = tempDir("home-");
    mkdirSync(join(home, "bots", "one"), { recursive: true });
    writeFileSync(join(home, "bots", "one", "notes.md"), `x ${STATE} x`);
    writeFileSync(join(home, "other"), "nothing of it");
    const record = join(home, "record.sqlite");
    const db = new DatabaseSync(record);
    db.exec("CREATE TABLE events (id INTEGER, body TEXT, raw BLOB)");
    const add = db.prepare("INSERT INTO events VALUES (?, ?, ?)");
    // Longer than a page of the file, so it lies there in pieces.
    const long = `${"y".repeat(9000)}${STATE}`;
    add.run(1, long, Buffer.from("nothing"));
    add.run(2, "nothing", Buffer.from(`z${STATE}`));
    db.close();
    expect(filesHolding(home, [STATE])).toContain(join("bots", "one", "notes.md"));
    expect(filesHolding(home, [STATE])).not.toContain("other");
    expect(columnsHolding(record, [long])).toEqual(["events.body"]);
    expect(columnsHolding(record, [STATE]).sort()).toEqual(["events.body", "events.raw"]);
    expect(columnsHolding(record, ["not there at all"])).toEqual([]);
  });

  it("#8994: only the maker's own sign-in page passes, and Codex's only when it leads back here", () => {
    expect(notThePage("codex", new URL(CODEX))).toBeUndefined();
    expect(notThePage("claude", new URL(CLAUDE))).toBeUndefined();
    const refused = [
      ["codex", CODEX.replace("https:", "http:")],
      ["codex", CODEX.replace("auth.openai.com", "auth.openai.com.x.test")],
      ["codex", CODEX.replace("/authorize", "/other")],
      ["codex", CODEX.replace("localhost", "x.test")],
      ["codex", CODEX.replace(BACK, "")],
      ["claude", CLAUDE.replace("claude.com", "notclaude.com")],
      ["claude", CLAUDE.replace("claude.com", "claude.com:8443")],
      ["claude", CLAUDE.replace("claude.com", "someone@claude.com")],
      ["claude", CLAUDE.replace("/authorize", "/other")],
    ] as const;
    for (const [agent, url] of refused)
      expect(notThePage(agent, new URL(url)), url).toBeTypeOf("string");
  });

  it("#8994: with no link, it says which host and path were printed and why none counted, never what follows", () => {
    const said = [
      whyNoLink("codex", [`Go to ${CODEX}`]),
      whyNoLink("codex", [CODEX.replace("/authorize", `/${"c".repeat(30)}`)]),
      whyNoLink("claude", ["Opening your browser"]),
      placeOf(new URL(CLAUDE)),
    ];
    expect(said).toEqual([
      "it printed 1 lines, with auth.openai.com/oauth/authorize is the page, but wasn't taken, with other words on its line",
      "it printed 1 lines, with auth.openai.com/oauth/(long) is another page there",
      "it printed 1 lines, none with an address",
      "claude.com/cai/oauth/authorize",
    ]);
    for (const one of said) expect(one).not.toContain(STATE);
  });
});
