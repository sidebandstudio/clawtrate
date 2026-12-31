import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  columnsHolding,
  filesHolding,
  heldAcross,
  heldIn,
  holdBack,
  linesOf,
  notThePage,
  telling,
  whyNoLink,
  withoutLink,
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
    const { hidden } = telling(lines, "");
    for (const one of ["A line of errors", CODEX, STATE])
      expect(heldIn(`before ${one} after`, hidden), one).toBeGreaterThan(0);
    expect(heldIn("the engine said something else", hidden)).toBe(0);
  });

  it("#8994: a short line counts too, such as a code of six digits, unless the engine had said that word before or it stands in any text", () => {
    const before = JSON.stringify({ t: "shell", agent: "codex", at: 1481516234 });
    const { hidden, untold } = telling(["481516", "codex", "ok", "A line of its own"], before);
    expect(hidden).toEqual(["481516", "A line of its own"]);
    expect(untold).toBe(2);
    expect(heldAcross(["the engine wrote 481", "516\n"], hidden)).toBe(true);
  });

  it("#8994: a link cut in two is found in what was written, and never printed", () => {
    const { hidden } = telling([CLAUDE], "");
    // As far from its end as its state can be cut with neither half long enough to tell.
    const at = CLAUDE.length - 13;
    expect(heldAcross([CLAUDE.slice(0, at), CLAUDE.slice(at)], hidden)).toBe(true);
    expect(heldAcross(["nothing", "of it"], hidden)).toBe(false);
    const printed: string[] = [];
    let called = 0;
    const real = (chunk: unknown) => printed.push(String(chunk)) > 0;
    const stream = { write: real } as unknown as NodeJS.WriteStream;
    const held = holdBack(stream);
    // Cut also within a character, as bytes are.
    const bytes = Buffer.from(`…${CLAUDE}`);
    stream.write(bytes.subarray(0, 1));
    stream.write(bytes.subarray(1, at + 3), () => (called += 1));
    stream.write(CLAUDE.slice(at), "utf8", () => (called += 1));
    expect(held.text()).toBe(`…${CLAUDE}`);
    held.print("proved: something");
    held.release();
    expect(printed).toEqual(["proved: something\n"]);
    expect(stream.write).toBe(real);
    return Promise.resolve().then(() => expect(called).toBe(2));
  });

  it("#8994: the link counts as given once only in one answer to that call, and all else sent is looked through", () => {
    const answer = (value: object, id = "proof-2") =>
      JSON.stringify({ t: "answer", id, ok: true, value });
    const given = answer({ result: "started", id: "a", link: CODEX });
    const shell = JSON.stringify({ t: "shell", agents: [] });
    const { hidden } = telling([CODEX], "");
    const rest = withoutLink([shell, given], "proof-2", CODEX)!;
    expect(rest).toHaveLength(2);
    expect(heldAcross(rest, hidden)).toBe(false);
    for (const more of [
      [answer({ result: "started", link: CODEX, line: `Go to ${CODEX}` })],
      [given, answer({ link: CODEX }, "proof-1")],
      [given, JSON.stringify({ t: "shell", link: CODEX })],
    ])
      expect(heldAcross(withoutLink(more, "proof-2", CODEX)!, hidden)).toBe(true);
    // Twice, not at all, another link, or in a frame that is no answer.
    for (const frames of [
      [given, given],
      [given, JSON.stringify({ t: "event", id: "proof-2" })],
      [shell],
      [answer({ result: "started", link: CLAUDE })],
      [answer({ result: "started" })],
      [given.replace('"answer"', '"event"')],
    ])
      expect(withoutLink(frames, "proof-2", CODEX)).toBeUndefined();
    // With no link, the answer is looked through as it is.
    const bare = answer({ result: "started", id: "a" });
    expect(withoutLink([bare], "proof-2", undefined)).toEqual([bare]);
    expect(withoutLink([given], "proof-2", undefined)).toBeUndefined();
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
    writeFileSync(join(home, `of ${STATE}`), "");
    expect(filesHolding(home, [STATE])).toContain(`of ${STATE}`);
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
      ["codex", `${CODEX}&redirect_uri=${encodeURIComponent("https://x.test/auth/callback")}`],
      ["claude", CLAUDE.replace("claude.com", "notclaude.com")],
      ["claude", CLAUDE.replace("claude.com", "claude.com:8443")],
      ["claude", CLAUDE.replace("claude.com", "someone@claude.com")],
      ["claude", CLAUDE.replace("/authorize", "/other")],
    ] as const;
    for (const [agent, url] of refused)
      expect(notThePage(agent, new URL(url)), url).toBeTypeOf("string");
  });

  it("#8994: no reason it gives holds a host, a path or a code of what was printed, only fixed words and counts", () => {
    const CODE = "k7f3-91d2";
    const said = [
      whyNoLink("codex", [`Go to ${CODEX}`, "Opening"]),
      whyNoLink("codex", [CODEX.replace("/oauth/authorize", `/verify/${CODE}`)]),
      whyNoLink("claude", [CLAUDE.replace("claude.com", `${CODE}.x.test`), "https://["]),
      whyNoLink("claude", ["Opening your browser"]),
    ];
    expect(said).toEqual([
      "it printed 2 lines and 1 addresses: one is its maker's page, but wasn't taken, with other words on its line",
      "it printed 1 lines and 1 addresses: one is another page there",
      "it printed 2 lines and 2 addresses: one isn't on its maker's site; one can't be read",
      "it printed 1 lines and 0 addresses",
    ]);
    // A page that counts can hold a code before its end: nothing gives it back either.
    const within = new URL(CLAUDE.replace("/cai/", `/${CODE}/`));
    expect(notThePage("claude", within)).toBeUndefined();
  });
});
