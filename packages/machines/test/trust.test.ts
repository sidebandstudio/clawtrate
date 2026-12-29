// A computer this one has never signed in to: the key shown, the key kept and the key ssh then
// accepts are one. Everything here is made up: no `ssh` runs and no known hosts are read or written.
import { describe, expect, it } from "vitest";
import { reach, TRUE_COMMAND } from "../src/reach.ts";
import { type NewKey, keepKey } from "../src/trust.ts";
import { fakeTransport, stopped, type Table } from "./fake.ts";

const KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIMadeUpKeyOfTheBoxOne";
const OTHER = "AAAAC3NzaC1lZDI1NTE5AAAAIMadeUpKeyOfTheBoxTwo";
const PRINT = `SHA256:${"p1".repeat(21)}q`;
const said = `256 ${PRINT} box.example (ED25519)\n`;
const SETTINGS =
  "user sam\nhostname box.example\nport 22\nuserknownhostsfile ~/.ssh/known_hosts ~/.ssh/known_hosts2\n";
const refused = (why: string) => ({
  [TRUE_COMMAND]: { code: 255, stderr: `${why}\r\nHost key verification failed.\r\n` },
});
const UNKNOWN = refused(
  "No ED25519 host key is known for box.example and you have requested strict checking.",
);
const lineFor = (host: string, key = KEY) => `${host} ssh-ed25519 ${key}`;
const showing = (host = "box.example", settings = SETTINGS): Table => ({
  resolve: { stdout: settings },
  run: UNKNOWN,
  known: { code: 1 },
  newKey: { line: lineFor(host), print: said },
});
/** What `reach` gives, and the key it hands on. */
async function reached(table: Table, name = "box", localHome = "/srv/sam") {
  const transport = { ...fakeTransport(table), localHome };
  const keys: NewKey[] = [];
  const result = await reach(transport, name, { onNewKey: (key) => void keys.push(key) });
  const { calls } = transport;
  return { result, keys, calls, methods: calls.map((call) => call.method) };
}
const SHOWN = { type: "ssh-ed25519", fingerprint: PRINT };

describe("a new computer's key", () => {
  it("#5442: is shown as its kind and fingerprint, once both ssh and the lookup know none", async () => {
    const { result, keys, methods } = await reached(showing());
    expect(result).toEqual({ state: "host-unknown", key: SHOWN });
    expect(keys).toEqual([
      {
        ...SHOWN,
        line: lineFor("box.example"),
        file: "~/.ssh/known_hosts",
        host: "box.example",
        port: 22,
      },
    ]);
    // Nothing is kept by the asking.
    expect(methods).toEqual(["resolve", "run", "known", "newKey"]);
  });

  it("#5442: is read as ssh looks the computer up: its port, its alias, or its name hashed", async () => {
    const at = (more: string) => SETTINGS.replace("port 22\n", more);
    for (const [name, settings, host, port] of [
      ["[box.example]:2222", at("port 2222\n"), "box.example", 2222],
      ["lab-key", at("port 2222\nhostkeyalias lab-key\n"), "lab-key", 22],
      ["|1|c2FsdA==|aGFzaA==", SETTINGS, "box.example", 22],
      ["box.example", SETTINGS.replace("box.example", "Box.Example"), "Box.Example", 22],
    ] as const) {
      const { result, keys, calls } = await reached(showing(name, settings));
      expect(result, name).toEqual({ state: "host-unknown", key: SHOWN });
      expect(keys[0], name).toMatchObject({ line: lineFor(name), host, port });
      // The transport looks it up by the name `ssh` writes: a hash doesn't show whose it is.
      const written = port === 22 ? host.toLowerCase() : `[${host}]:${port}`;
      expect(calls.at(-1)).toMatchObject({ method: "newKey", args: ["box", written, {}] });
    }
  });

  it("#5442: is asked about for no computer that either of them knows", async () => {
    const changed = refused("Host key for box.example has changed.");
    const revoked = refused("Host key for box.example is revoked.");
    const known = {
      stdout: `# Host box.example found: line 1\n${lineFor("box.example", OTHER)}\n`,
    };
    for (const [case_, table] of Object.entries({
      "known, with another key": { ...showing(), run: changed, known },
      "changed by ssh's word alone": { ...showing(), run: changed },
      "taken back": { ...showing(), run: revoked },
      "another kind of key, for a known one": { ...showing(), known },
    })) {
      const { result, keys, methods } = await reached(table);
      expect(result, case_).toMatchObject({ state: "ssh-failed", hostKey: true });
      expect("revoked" in result, case_).toBe(case_ === "taken back");
      expect(keys, case_).toEqual([]);
      expect(methods, case_).not.toContain("newKey");
    }
  });

  it("#5442: isn't read when a file that may hold its old key couldn't be read, and that hides no other failure", async () => {
    const known = { code: 255, stderr: "do_known_hosts: hostkeys_foreach: Permission denied\n" };
    const { result, methods } = await reached({ ...showing(), known });
    expect(result).toEqual({ state: "host-unknown", why: "settings" });
    expect(methods).not.toContain("newKey");
    const run = { [TRUE_COMMAND]: { code: 255, stderr: "Connection refused\r\n" } };
    expect((await reached({ ...showing(), known, run })).result).toEqual({ state: "unreachable" });
  });

  it("#5442: isn't read where the settings keep keys in a way that can't be looked up or added to", async () => {
    for (const settings of [
      `${SETTINGS}knownhostscommand /usr/local/bin/keys %H\n`,
      SETTINGS.replace("~/.ssh/known_hosts2", "~/.ssh/%h"),
    ]) {
      const { result, methods } = await reached(showing("box.example", settings));
      expect(result).toEqual({ state: "host-unknown", why: "settings" });
      expect(methods).not.toContain("newKey");
    }
  });

  // Its own backslashes and slashes, as Windows' `ssh -G` prints them, and its line ends.
  const onWindows = (files: string) =>
    `user sam\r\nhostname box.example\r\nport 22\r\nuserknownhostsfile ${files}\r\nglobalknownhostsfile __PROGRAMDATA__\\ssh/ssh_known_hosts __PROGRAMDATA__\\ssh/ssh_known_hosts2\r\n`;
  const OWN = "/.ssh/known_hosts";
  const twoIn = (home: string) => `${home}${OWN} ${home}${OWN}2`;

  it("#2195: is shown and kept on Windows, by the paths and line ends its ssh prints", async () => {
    for (const home of [
      "~",
      "C:\\Users\\sam",
      // An account's name may hold a space, which `ssh -G` prints as it is.
      "C:\\Users\\Sam Doe",
      "D:/profiles/sam",
    ]) {
      const table = showing("box.example", onWindows(twoIn(home)));
      const line = `${lineFor("box.example")}\r\n`;
      const newKey = { line, print: said.replace("\n", "\r\n") };
      const { result, keys } = await reached({ ...table, newKey }, "box", home);
      expect(result, home).toEqual({ state: "host-unknown", key: SHOWN });
      expect(keys[0]?.file, home).toBe(`${home}${OWN}`);
      const found = { stdout: `# Host box.example found: line 1 \r\n${line}` };
      const transport = {
        ...fakeTransport({
          ...table,
          keepKey: true,
          known: (asked) => (asked === 0 ? { code: 1 } : found),
        }),
        localHome: home,
      };
      expect(await keepKey(transport, "box", keys[0]!), home).toBe("kept");
      expect(transport.calls.find(({ method }) => method === "keepKey")?.args).toEqual([
        `${home}${OWN}`,
        lineFor("box.example"),
      ]);
    }
  });

  it("#2195: isn't read on Windows where a file's path can't be told whole", async () => {
    for (const files of [
      "C:\\Users\\Sam Doe\\keys",
      "C:\\Users\\%u\\keys",
      "keys\\known",
      // Two files in quotes, or four without them: `ssh -G` prints both so.
      twoIn("D:/people/Sam Doe"),
      twoIn("D:/other people"),
    ]) {
      const table = showing("box.example", onWindows(files));
      const { result, methods } = await reached(table, "box", "D:\\people\\Sam Doe");
      expect(result, files).toEqual({ state: "host-unknown", why: "settings" });
      expect(methods, files).not.toContain("newKey");
    }
  });

  it("#2195: comes with the line that forgets a changed one on Windows, with no path in it", async () => {
    const run = refused(
      "Host key for box.example has changed and you have requested strict checking.",
    );
    const forget = async (files: string, home = "C:\\Users\\sam") => {
      const table = { ...showing("", onWindows(files)), known: {}, run };
      return ((await reached(table, "box", home)).result as { forget?: string }).forget;
    };
    for (const home of ["~", "C:\\Users\\sam", "C:\\Users\\Sam Doe"])
      expect(await forget(twoIn(home), home), home).toBe("ssh-keygen -R box.example");
    // Another file of theirs, whose path would have to be quoted. That line would look in ssh's own.
    for (const files of ["C:\\keys\\known", twoIn("D:/keys")])
      expect(await forget(files), files).toBeUndefined();
  });

  it("#5442: comes with the line that forgets it when a known computer shows another, for its name alone", async () => {
    const forget = async (settings: string, known: Table["known"] = {}, why = "has changed") => {
      const host = /port 22$/m.test(settings) ? "box.example" : "[box.example]:2222";
      const run = refused(`Host key for ${host} ${why} and you have requested strict checking.`);
      const { result, methods } = await reached({ ...showing("", settings), known, run });
      expect(result).toMatchObject({ state: "ssh-failed", hostKey: true });
      expect(methods).not.toContain("newKey");
      return (result as { forget?: string }).forget;
    };
    const own = SETTINGS.replaceAll("~/", "/srv/sam/");
    expect(await forget(SETTINGS)).toBe("ssh-keygen -R box.example");
    expect(await forget(own)).toBe("ssh-keygen -R box.example");
    // Brackets are typed in quotes: a shell would read them as its own.
    expect(await forget(own.replace("port 22", "port 2222"))).toBe(
      "ssh-keygen -R '[box.example]:2222'",
    );
    expect(await forget(SETTINGS.replace("~/.ssh/known_hosts ", "~/keys/work "))).toBe(
      "ssh-keygen -R box.example -f ~/keys/work",
    );
    // Named as ssh's own are, somewhere else.
    expect(await forget(SETTINGS.replaceAll("~/", "/keys/"))).toBe(
      "ssh-keygen -R box.example -f /keys/.ssh/known_hosts",
    );
    // None where that line couldn't do it: a key taken back, one kept elsewhere, a file with no
    // plain path.
    expect(await forget(SETTINGS, {}, "was revoked")).toBeUndefined();
    expect(await forget(SETTINGS, (asked) => ({ code: asked === 0 ? 0 : 1 }))).toBeUndefined();
    expect(await forget(SETTINGS.replace("~/.ssh/known_hosts ", "~/a;b "))).toBeUndefined();
  });

  it("#5442: is never the box's for a computer on the way, whichever words ssh refused that one's with", async () => {
    const words = (host: string) => [
      ["", "host-unknown"],
      [
        `No ED25519 host key is known for ${host} and you have requested strict checking.`,
        "host-unknown",
      ],
      [`Host key for ${host} has changed and you have requested strict checking.`, "ssh-failed"],
    ];
    for (const [jump, via] of [
      ["gate", "gate"],
      ["me@gate:2200", "gate"],
      ["me@gate,yard", undefined],
    ] as const) {
      const settings = `${SETTINGS}proxyjump ${jump}\n`;
      for (const [why, state] of words("gate")) {
        const table = { ...showing("box.example", settings), run: refused(why!), known: {} };
        for (const known of [{}, { code: 1 }]) {
          const { result, methods } = await reached({ ...table, known });
          expect(result, `${jump} ${why}`).toEqual({
            state,
            why: "jump",
            ...(state === "ssh-failed" && { hostKey: true }),
            ...(via !== undefined && { via }),
          });
          expect(methods).toEqual(["resolve", "run", "known"]);
        }
      }
      // The box itself, reached through it.
      const own = words("box.example")[2]![0]!;
      const box = { ...showing("", settings), run: refused(own), known: {} };
      expect((await reached(box)).result).toEqual({
        state: "ssh-failed",
        hostKey: true,
        forget: "ssh-keygen -R box.example",
      });
    }
  });

  it("#5442: isn't asked about for a computer on the way, which ssh only says it refused", async () => {
    for (const proxy of ["proxyjump gate\n", "proxycommand ssh gate -W %h:%p\n"]) {
      const settings = SETTINGS + proxy;
      const jump = { ...showing("box.example", settings), run: refused("") };
      expect((await reached(jump)).result).toMatchObject({ state: "host-unknown", why: "jump" });
      // The one on the way is known: this is the computer itself.
      const { result } = await reached(showing("box.example", settings));
      expect(result).toEqual({ state: "host-unknown", key: SHOWN });
    }
  });

  it("#5442: is no key when none came in time, or what came isn't one for that computer", async () => {
    for (const newKey of [
      null,
      { line: lineFor("other.example"), print: said },
      { line: `@cert-authority ${lineFor("box.example")}`, print: said },
      { line: `${lineFor("box.example")}\n${lineFor("box.example", OTHER)}`, print: said },
      { line: lineFor("box.example"), print: "" },
      { line: lineFor("box.example"), print: said.replace("SHA256", "MD5") },
      { line: lineFor("box.example"), print: said + said },
    ]) {
      const { result, keys } = await reached({ ...showing(), newKey });
      expect(result, JSON.stringify(newKey)).toEqual({ state: "host-unknown", why: "unread" });
      expect(keys).toEqual([]);
    }
  });

  it("#5442: isn't read for a caller that can ask nobody", async () => {
    const transport = fakeTransport(showing());
    expect(await reach(transport, "box")).toEqual({ state: "host-unknown" });
    expect(transport.calls.map((call) => call.method)).not.toContain("newKey");
  });

  it("#5442: isn't read for a computer that doesn't answer, or refuses the sign-in", async () => {
    for (const [words, state] of [
      ["ssh: connect to host box.example port 22: Connection refused", "unreachable"],
      ["sam@box: Permission denied (publickey).", "sign-in-failed"],
    ] as const) {
      const run = { [TRUE_COMMAND]: { code: 255, stderr: `${words}\r\n` } };
      const { result, methods } = await reached({ ...showing(), run });
      expect(result).toEqual({ state });
      expect(methods).not.toContain("newKey");
    }
  });
});

describe("keeping it", () => {
  const key: NewKey = {
    ...SHOWN,
    line: lineFor("box.example"),
    file: "~/.ssh/known_hosts",
    host: "box.example",
    port: 22,
  };
  const found = (...lines: string[]) => ({
    stdout: `# Host box.example found: line 3\n${lines.join("\n")}\n`,
  });
  const keeping = async (table: Table, name = "box") => {
    const transport = fakeTransport({ resolve: { stdout: SETTINGS }, keepKey: true, ...table });
    const kept = await keepKey(transport, name, key);
    const wrote = transport.calls.filter((call) => call.method === "keepKey");
    return { kept, wrote: wrote.map((call) => call.args) };
  };

  it("#5442: adds the line as ssh wrote it, once, where ssh itself adds one", async () => {
    const known = (asked: number) => (asked === 0 ? { code: 1 } : found(key.line));
    expect(await keeping({ known })).toEqual({
      kept: "kept",
      wrote: [["~/.ssh/known_hosts", key.line]],
    });
  });

  it("#5442: writes nothing when that key is there already, by any name of the computer's", async () => {
    const known = found(`box.example,box ssh-ed25519 ${KEY} a comment`);
    expect(await keeping({ known })).toEqual({ kept: "kept", wrote: [] });
  });

  it("#5442: adds nothing beside another key, one more kind or a marked line of that computer", async () => {
    for (const lines of [
      [lineFor("box.example", OTHER)],
      [key.line, lineFor("box.example", OTHER)],
      [`@revoked ${key.line}`],
      [`@cert-authority ${key.line}`],
    ])
      expect(await keeping({ known: found(...lines) }), lines[0]).toEqual({
        kept: "other",
        wrote: [],
      });
  });

  it("#5442: says so when another key got in beside it meanwhile", async () => {
    const known = (asked: number) =>
      asked === 0 ? { code: 1 } : found(key.line, lineFor("box.example", OTHER));
    expect((await keeping({ known })).kept).toBe("other");
  });

  it("#5442: isn't kept when it can't be written, found again or looked up", async () => {
    expect((await keeping({ known: { code: 1 }, keepKey: false })).kept).toBe("not-kept");
    expect((await keeping({ known: { code: 1 } })).kept).toBe("not-kept");
    expect(await keeping({ known: { code: null, timedOut: true } })).toEqual({
      kept: "not-kept",
      wrote: [],
    });
  });

  it("#5442: isn't kept once that name leads to another computer, port or file", async () => {
    for (const settings of [
      SETTINGS.replace("box.example", "other.example"),
      SETTINGS.replace("port 22", "port 2222"),
      SETTINGS.replace("port 22", "port 22\nhostkeyalias lab-key"),
      SETTINGS.replace("~/.ssh/known_hosts ", "~/.ssh/work_hosts "),
      `${SETTINGS}knownhostscommand /usr/local/bin/keys\n`,
      "",
    ])
      expect(
        await keeping({ known: { code: 1 }, resolve: { stdout: settings } }),
        settings,
      ).toEqual({ kept: "not-kept", wrote: [] });
  });

  it("#5442: does nothing for a name that isn't one", async () => {
    const transport = fakeTransport({});
    expect(await keepKey(transport, "-box", key)).toBe("not-kept");
    expect(transport.calls).toEqual([]);
  });

  it("#5442: hands the stop on to each look", async () => {
    const signal = stopped();
    const transport = fakeTransport({ resolve: { stdout: SETTINGS }, known: found(key.line) });
    await keepKey(transport, "box", key, { signal });
    for (const { args } of transport.calls) expect(args.at(-1)).toMatchObject({ signal });
  });
});
