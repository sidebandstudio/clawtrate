// A step that takes an administrator's password, on a made-up computer: what `sudo` and the engine's
// program there would say, and all that is said to them. No `ssh` and no `sudo` runs, and the
// engine's key is made here.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { proveMark, provenMark } from "../../engine/src/devices/mark-proof.ts";
import { pinOf } from "../../engine/src/lan/key.ts";
import {
  administratorLine,
  asAdministrator,
  MARK_CODE_QUESTION,
  markStep,
  QUESTION_MS,
  whoIsThere,
  type Answer,
  type KnownThere,
  type MarkAsked,
  type Talks,
} from "../src/index.ts";
import { answer, fakeTransport } from "./fake.ts";

const WORD = "clawtrate-0f8f7f0e-1c1f-4a3b-9b0c-0000000000aa";
const PASSWORD = "open 'sesame' $HOME";
const ASKED: MarkAsked = {
  program: "/opt/sam/bin/clawtrate-engine",
  code: "ABCD2345",
  deviceId: "device-mac",
  deviceName: "MacBook",
  toldSends: false,
};
const newKey = () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  return { key, pin: pinOf(privateKey) };
};
const ENGINE = newKey();
const OTHER = newKey();
/** Studio's SSH keys as it shows them, and the lines `ssh` here knows it by. */
const HOST_KEYS = ["ssh-ed25519 AAAAC3Nzastudio", "ssh-rsa AAAAB3Nzastudio"];
const LINES = HOST_KEYS.map((key) => `studio ${key}`);
const BETWEEN = "studio ssh-ed25519 AAAAC3Nzabetween";
const KNOWN: KnownThere = {
  engineId: "0f8f7f0e-1c1f-4a3b-9b0c-000000000001",
  key: ENGINE.pin,
  account: "maria",
  deviceId: "device-mac",
  keys: LINES,
};
interface Who {
  account?: string;
  engineId?: string;
  /** The pin it says is its key's. */
  key?: string;
  running?: boolean;
  program?: string;
  /** What its engine signed, with whose key; null for none. */
  signed?: { by?: string; word?: string; deviceId?: string; hostKeys?: string[] } | null;
}
/** What the computer says of itself before `sudo` runs. */
const who = ({
  account = KNOWN.account,
  engineId = KNOWN.engineId,
  key = KNOWN.key,
  running = true,
  program = "ours",
  signed = {},
}: Who = {}) => {
  const { by = ENGINE.key, ...said } = signed ?? {};
  const text = { engineId, deviceId: KNOWN.deviceId, word: WORD, hostKeys: HOST_KEYS, ...said };
  const proof = signed === null ? {} : { proof: proveMark(by, text) };
  const status = running ? { running, engineId, key, ...proof } : { running };
  return `account=${account}\nprogram=${program}\nengine=${JSON.stringify(status)}\n`;
};
const DEVICE = { id: "device-mac", name: "MacBook", joinedAt: 1, sends: false };
const GO = { stdin: `${WORD}\n` };
const GIVEN = [
  GO,
  { password: `${PASSWORD}\n` },
  { stdin: '{"code":"ABCD2345","device":"device-mac"}\n' },
];
const YES = { stdin: '{"yes":true}\n' };

interface There {
  /** What it says of who is there; else that it is the known one. */
  says?: string;
  /** Printed to its errors before anything else. */
  before?: string;
  /** `sudo` asks for nothing at all, or its first sign-in module asks or says this. */
  sudo?: "asks-nothing" | string;
  /** What is asked or said once `sudo` has a password; else it takes the right one. */
  then?: string;
  /** An administrator set `passprompt_override` there. */
  override?: true;
  /** What `sudo` says there after a wrong password. */
  badpass?: string;
  /** What the program says for the code: the device it names. */
  device?: object;
  /** What the program says for the yes; undefined when the connection is cut there. */
  done?: string | undefined;
  ended?: Partial<Answer>;
}

/**
 * A module's question as `sudo` shows it (`use_pam_prompt` of its `auth/pam.c`), given a prompt that
 * is itself "Password: ": the module's own words, and the prompt given only where an administrator
 * set `passprompt_override`. `proofs/mark-on-mac.ts` tries it with a Mac's own `sudo`. What ends its
 * line is no question.
 */
const shows = (text: string, override = false): string =>
  text.endsWith("\n") || !override ? text : "Password: ";

/** A made-up computer: what it was told, by who heard it, and the command it ran. */
function computer({
  says = who(),
  before = "",
  sudo = "Password:",
  then,
  override,
  badpass = "Sorry, try again.",
  device = DEVICE,
  ended = {},
  ...there
}: There = {}) {
  const heard: object[] = [];
  const commands: string[] = [];
  const keys: unknown[] = [];
  let [closed, sudoRan] = [false, false];
  const ssh: Talks = {
    async talk(_name, command, { hears, keys: only }) {
      commands.push(command);
      keys.push(only);
      let [stdout, stderr] = ["", ""];
      const told = (quiet?: true): string | null => {
        const { send, end, quietMs } = hears({ stdout, stderr, ...(quiet && { quiet }) });
        closed ||= end === true;
        if (send !== undefined) {
          const text = typeof send === "string" ? send : new TextDecoder().decode(send);
          heard.push(typeof send === "string" ? { stdin: text } : { password: text });
          if (typeof send !== "string") send.fill(0);
          return text;
        }
        // Nothing more comes: it is asked again once that is sure.
        return quietMs !== undefined && !quiet ? told(true) : null;
      };
      /** More is printed; answers what it is told for it, the bytes cleared as the transport does. */
      const prints = (more: { out?: string; err?: string }): string | null => {
        stdout += more.out ?? "";
        stderr += more.err ?? "";
        return told();
      };
      const over = () => answer({ stdout, stderr, ...ended });
      if (before) prints({ err: before });
      // `sudo` runs only once the app has said so.
      if (prints({ out: says }) !== `${WORD}\n`) return over();
      sudoRan = true;
      prints({ err: "\n" });
      if (sudo !== "asks-nothing") {
        const given = prints({ err: shows(sudo, override) });
        if (given === null || closed) return over();
        if (then !== undefined) {
          prints({ err: shows(then, override) });
          // Told nothing more, it ends in the middle of its first try.
          if (closed) prints({ err: "\nsudo: a password is required\n" });
          return over();
        }
        if (given !== `${PASSWORD}\n`) {
          prints({ err: `\n${badpass}\n` });
          prints({ err: shows("Password:", override) });
          if (closed) prints({ err: "\nsudo: 1 incorrect password attempt\n" });
          return over();
        }
      }
      prints({ out: MARK_CODE_QUESTION });
      if (closed) return over();
      if (prints({ out: `\n${JSON.stringify({ device })}\n` }) === null) return over();
      const done = "done" in there ? there.done : '{"marked":true}\n';
      if (done !== undefined) prints({ out: done });
      return over();
    },
  };
  return { ssh, heard, commands, keys, closed: () => closed, sudoRan: () => sudoRan };
}

async function tries(
  there: ReturnType<typeof computer>,
  {
    password = PASSWORD,
    allowed = () => true,
    asked = ASKED,
    known = KNOWN,
    on,
  }: {
    password?: string;
    allowed?: () => boolean;
    asked?: MarkAsked;
    known?: KnownThere;
    on?: (what: "given" | "accepted") => void;
  } = {},
) {
  const bytes = new TextEncoder().encode(`${password}\n`);
  const step = markStep(asked)!;
  const given = {
    known,
    password: bytes,
    word: WORD,
    signed: provenMark,
    allowed,
    ...(on && { on }),
  };
  return asAdministrator(there.ssh, "studio", step, given);
}

describe("#4146: a computer's password, given for one step", () => {
  it("#4146: the password goes to sudo alone, then the code, and the yes for exactly this device", async () => {
    const there = computer();
    expect(await tries(there)).toEqual({ kind: "answered", answer: "marked" });
    expect(there.heard).toEqual([...GIVEN, YES]);
    expect(there.commands).toEqual([
      expect.stringMatching(
        /^sh -c '.*; exec \/usr\/bin\/env LC_ALL=C SUDO_PROMPT="Password: " \/usr\/bin\/sudo -k -S "\$HOME\/\S+clawtrate-engine" "\$@"' sh /,
      ),
    ]);
    expect(there.commands[0]).toMatch(
      new RegExp(` sh '/opt/sam/bin/clawtrate-engine' '${WORD}' 'device-mac' 'pair' '--mine'$`),
    );
    expect(there.commands.join()).not.toContain("sesame");
    // `ssh` takes no other computer's key on this connection.
    expect(there.keys).toEqual([LINES]);
  });

  it("#4146: sudo is heard through a server's banner, a lecture and a shell that prints its commands", async () => {
    const there = computer({
      before: "Welcome to studio.\n+ SUDO_PROMPT=Password: sudo -k -S pair\nPassword:",
    });
    expect(await tries(there)).toEqual({ kind: "answered", answer: "marked" });
    expect(there.heard).toEqual([...GIVEN, YES]);
  });

  it("#4146: a wrong password is one try: sudo's next question is told nothing", async () => {
    const there = computer();
    expect(await tries(there, { password: "not it" })).toEqual({ kind: "wrong" });
    expect(there.heard).toEqual([GO, { password: "not it\n" }]);
    expect(there.closed()).toBe(true);
    // Where an administrator chose other words for it, `sudo`'s count of the tries says so.
    const words = computer({ badpass: "Not that one." });
    expect(await tries(words, { password: "not it" })).toEqual({ kind: "wrong" });
    // The same where sudo asks only once.
    const once = computer({ then: "sudo: 1 incorrect password attempt\n", ended: { code: 1 } });
    expect(await tries(once, { password: "not it" })).toEqual({ kind: "wrong" });
  });

  it("#4146: where sudo asks for nothing, the password is not sent", async () => {
    const there = computer({ sudo: "asks-nothing" });
    expect(await tries(there)).toEqual({ kind: "unasked" });
    expect(there.heard).toEqual([GO]);
  });

  it.each([
    [{ sudo: "sudo: a terminal is required to read the password\n", ended: { code: 1 } }, 0],
    // It asked nothing that can be read, as for a key to touch, and the time is up.
    [{ sudo: "\n", ended: { timedOut: true } }, 0],
    // A second factor first, a smart card first, and a question nobody knows.
    [{ sudo: "Verification code: " }, 0],
    [{ sudo: "Enter PIN for 'maria': " }, 0],
    [{ sudo: "Welcome!\n1. Push\n2. Call\n\nWhich one? (1-2)" }, 0],
    [{ then: "Verification code: " }, 1],
    [{ then: "Enter PIN for 'maria': " }, 1],
    // Its second question may be in the words of the first: it isn't told the password again.
    [{ then: "Password:", ended: { code: 1 } }, 1],
    [{ then: "Verification code: ", override: true, ended: { code: 1 } }, 1],
  ] as const)(
    "#4146: a sudo that wants something else is left alone, and no password was wrong: %j",
    async (there, passwords) => {
      const made = computer(there);
      expect(await tries(made)).toEqual({ kind: "asks-more", given: passwords === 1 });
      expect(made.heard).toEqual(GIVEN.slice(0, 1 + passwords));
      // A question that can be read is not waited on until the time is up.
      expect(made.closed()).toBe(!("ended" in there) || "then" in there);
    },
  );

  it("#4146: the override puts the prompt over any question, a code's or a PIN's too: it is told nothing", async () => {
    for (const sudo of ["Password:", "Verification code: ", "Enter PIN for 'maria': "]) {
      const there = computer({ sudo, override: true });
      expect(await tries(there), sudo).toEqual({ kind: "cant-tell" });
      expect(there.heard, sudo).toEqual([GO]);
      expect(there.closed()).toBe(true);
    }
  });

  it("#4146: only the module's own Password: is a password's, whole and with nothing after it", async () => {
    for (const sudo of [
      "Password: ",
      "maria's Password:",
      "Password:\t",
      "password:",
      "New Password:",
    ]) {
      const there = computer({ sudo });
      expect((await tries(there)).kind, sudo).not.toBe("answered");
      expect(there.heard, sudo).toEqual([GO]);
    }
  });

  it("#4146: a question that comes in parts is read once nothing more came, and never by its first part", async () => {
    const said: unknown[] = [];
    const parts: Talks = {
      async talk(_name, _command, { hears }) {
        // A banner with no end to its line, before who is there was said, is no question.
        said.push(hears({ stdout: "", stderr: "Password:" }));
        const stdout = who();
        said.push(hears({ stdout, stderr: "Password:" }));
        const at = (stderr: string, quiet?: true) =>
          hears({ stdout, stderr: `Password:\n${stderr}`, ...(quiet && { quiet }) });
        said.push(at(""), at("", true), at("Password:"), at("Password: for the code"));
        said.push(at("Password: for the code", true));
        return answer({ code: 1 });
      },
    };
    const password = new TextEncoder().encode("x\n");
    const given = { known: KNOWN, password, word: WORD, signed: provenMark, allowed: () => true };
    const ended = await asAdministrator(parts, "studio", markStep(ASKED)!, given);
    expect(ended).toEqual({ kind: "asks-more", given: false });
    const waits = { quietMs: QUESTION_MS };
    expect(said).toEqual([{}, { send: `${WORD}\n` }, {}, {}, waits, waits, { end: true }]);
    expect(QUESTION_MS).toBeGreaterThanOrEqual(1_000);
  });

  it("#4146: sudo runs only once the computer was proven, and is told to by the app alone", async () => {
    for (const says of [
      who({ program: "other" }),
      who({ key: OTHER.pin }),
      who({ signed: null }),
      who({ account: "sam" }),
      "account=maria\n",
    ]) {
      const there = computer({ says });
      await tries(there);
      expect(there.sudoRan(), says).toBe(false);
      expect(there.heard, says).toEqual([]);
    }
    expect(administratorLine(["/opt/x/clawtrate-engine"], WORD, "device-mac")).toMatch(
      /\[ "\$1" -ef "\$HOME\/\S+" \] \|\| exit 0; IFS= read -r go; \[ "\$go" = "\$2" \] \|\| exit 0; shift 3;/,
    );
  });

  it.each([
    ["no proof, as from an engine before it", null],
    ["another engine's signature under this one's id and key", { by: OTHER.key }],
    ["the engine's proof for another connection", { word: WORD.replace("aa", "ab") }],
    ["its proof for another device", { deviceId: "device-other" }],
    ["a true proof passed on by a computer in between", { hostKeys: ["ssh-ed25519 AAAAother"] }],
  ])("#4146: with %s no password goes there", async (_what, signed) => {
    const there = computer({ says: who({ signed }) });
    expect(await tries(there)).toEqual({ kind: "unproven" });
    expect(there.heard).toEqual([]);
    expect(there.closed()).toBe(true);
  });

  it("#4146: a key of this connection that the engine didn't name is no proof, beside one it did", async () => {
    const there = computer();
    const known = { ...KNOWN, keys: [...LINES, BETWEEN] };
    expect(await tries(there, { known })).toEqual({ kind: "unproven" });
    const none = computer();
    expect(await tries(none, { known: { ...KNOWN, keys: [] } })).toEqual({ kind: "unproven" });
    expect([...there.heard, ...none.heard]).toEqual([]);
  });

  it("#4146: a password is said to be given as it goes, and to be accepted once the program runs", async () => {
    const told = async (there: There, password = PASSWORD, upTo = Infinity) => {
      const on: string[] = [];
      const made = computer(there);
      const allowed = () => made.heard.length < upTo;
      await tries(made, { on: (what) => void on.push(what), allowed, password });
      return on;
    };
    expect(await told({})).toEqual(["given", "accepted"]);
    expect(await told({}, "not it")).toEqual(["given"]);
    expect(await told({ then: "Verification code: " })).toEqual(["given"]);
    expect(await told({ sudo: "Verification code: " })).toEqual([]);
    // Called off right after it went.
    expect(await told({}, "not it", 2)).toEqual(["given"]);
  });

  it("#4146: an account that is no administrator is said so, once", async () => {
    const there = computer({
      then: "\nsam is not in the sudoers file.\nThis incident has been reported to the administrator.\n",
      ended: { code: 1 },
    });
    expect(await tries(there)).toEqual({ kind: "not-administrator" });
    expect(there.heard).toEqual([GO, { password: `${PASSWORD}\n` }]);
  });

  it("#4146: a computer with another key, or none that answers, is sent nothing", async () => {
    const away = (stderr: string) =>
      computer({ says: "", before: stderr, ended: { code: 255, stderr } });
    const changed = away("Host key verification failed.\n");
    expect(await tries(changed)).toEqual({ kind: "key-changed" });
    const unreached = away("ssh: connect to host studio port 22: Connection refused\n");
    expect(await tries(unreached)).toEqual({ kind: "failed" });
    expect([...changed.heard, ...unreached.heard]).toEqual([]);
  });

  it.each([
    ["another engine", who({ engineId: "0f8f7f0e-1c1f-4a3b-9b0c-000000000002" }), "key-changed"],
    ["another key", who({ key: OTHER.pin }), "key-changed"],
    ["another account", who({ account: "sam" }), "key-changed"],
    ["an engine that doesn't run", who({ running: false }), "failed"],
    ["an engine that says no key", "account=maria\nprogram=ours\nengine={}\n", "failed"],
    ["no engine's answer", "account=maria\nprogram=ours\nengine=\n", "failed"],
  ])(
    "#4146: with %s on the password's own connection, it is not sent",
    async (_what, says, kind) => {
      const there = computer({ says });
      expect(await tries(there)).toEqual({ kind });
      expect(there.heard).toEqual([]);
      expect(there.closed()).toBe(true);
    },
  );

  it("#4146: a program that isn't the one the app installs there is not run with the password", async () => {
    const there = computer({ says: who({ program: "other" }) });
    expect(await tries(there)).toEqual({ kind: "other-program" });
    expect(there.heard).toEqual([]);
    expect(there.closed()).toBe(true);
  });

  it("#4146: nothing is said before who is there was said whole", async () => {
    for (const says of ["", "account=maria\n", "account=maria\nprogram=ours\nengine={"]) {
      const there = computer({ says, ended: { timedOut: true } });
      expect((await tries(there)).kind).toBe("failed");
      expect(there.heard).toEqual([]);
    }
  });

  const settings = "user maria\nhostname studio\nport 22\nuserknownhostsfile ~/.ssh/known_hosts\n";
  const known = { stdout: `# Host studio found: line 1\n${LINES.join("\n")}\n` };
  /** What the look finds, where `ssh` here knows Studio by `known`. */
  const looked = async (said: Partial<Answer>, table: object = {}, name = "studio") => {
    const calls: { line: string; keys: unknown }[] = [];
    const transport = {
      ...fakeTransport({ resolve: { stdout: settings }, known, ...table }),
      run: async (_name: string, line: string, { keys }: { keys?: readonly string[] }) => {
        calls.push({ line, keys });
        return answer({ stdout: `Welcome.\n${who()}`, ...said });
      },
    };
    return {
      found: await whoIsThere(transport, name, KNOWN, ASKED.program, {
        word: WORD,
        signed: provenMark,
      }),
      calls,
    };
  };

  it.each([
    ["the engine known", {}, { kind: "there", account: "maria", keys: LINES }],
    ["another engine", { stdout: who({ key: OTHER.pin }) }, "key-changed"],
    [
      "another host key",
      { code: 255, stdout: "", stderr: "Host key verification failed.\n" },
      "key-changed",
    ],
    ["no computer", { code: 255, stdout: "", stderr: "Connection refused\n" }, "failed"],
    ["another program", { stdout: who({ program: "other" }) }, "other-program"],
    ["no engine running", { stdout: who({ running: false }) }, "failed"],
    ["an account that is no name", { stdout: who({ account: "maria. Or:" }) }, "failed"],
    ["an answer that came too late", { timedOut: true, code: null }, "failed"],
    ["copied words and no signature", { stdout: who({ signed: { by: OTHER.key } }) }, "unproven"],
    ["another computer's SSH keys", { stdout: who({ signed: { hostKeys: ["a b"] } }) }, "unproven"],
  ])("#4146: before a password is asked for, the computer says who is there: %s", async (...of) => {
    const [, said, how] = of;
    const { found, calls } = await looked(said);
    expect(found).toEqual(typeof how === "string" ? { kind: how } : how);
    const line = expect.stringMatching(
      /^sh -c 'printf "account=.*status --json --word .*' sh '\/opt\/sam\/bin\/clawtrate-engine' 'clawtrate-\S+' 'device-mac'$/,
    );
    expect(calls).toEqual([{ line, keys: LINES }]);
  });

  it("#4146: of the keys known here only those the engine named are taken for the password", async () => {
    const more = { stdout: `${LINES.join("\n")}\n${BETWEEN}\n` };
    const { found } = await looked({}, { known: more });
    expect(found).toEqual({ kind: "there", account: "maria", keys: LINES });
  });

  it.each([
    [
      "trust in an authority",
      { known: { stdout: `@cert-authority * ${HOST_KEYS[0]}\n` } },
      "unproven",
    ],
    ["a key taken back", { known: { stdout: `@revoked studio ${HOST_KEYS[0]}\n` } }, "unproven"],
    [
      "keys a program gives",
      { resolve: { stdout: `${settings}knownhostscommand /usr/bin/keys\n` } },
      "unproven",
    ],
    ["no key at all", { known: { code: 1 } }, "failed"],
  ])(
    "#4146: with %s for it nothing is dialled and no password asked for",
    async (_w, table, kind) => {
      const { found, calls } = await looked({}, table);
      expect(found).toEqual({ kind });
      expect(calls).toEqual([]);
    },
  );

  it("#4146: on another port a host noted by its name alone is known, as ssh knows it, and one with its port by that", async () => {
    const resolve = { stdout: settings.replace("port 22", "port 2222") };
    const ports: number[] = [];
    const knownAt = (noted: number) => ({
      ...fakeTransport({ resolve }),
      known: async (_host: string, port: number) => {
        ports.push(port);
        return answer(port === noted ? known : { code: 1 });
      },
      run: async () => answer({ stdout: who() }),
    });
    const how = { word: WORD, signed: provenMark };
    for (const [noted, asked] of [
      [22, [2222, 22]],
      [2222, [2222]],
    ] as const) {
      ports.length = 0;
      const found = await whoIsThere(knownAt(noted), "studio", KNOWN, ASKED.program, how);
      expect(found).toEqual({ kind: "there", account: "maria", keys: LINES });
      expect(ports).toEqual(asked);
    }
  });

  it("#4146: a name that ssh could take for an option is never looked at", async () => {
    const { found, calls } = await looked({}, {}, "-oProxyCommand=x");
    expect(found).toEqual({ kind: "failed" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["another device", { ...DEVICE, id: "device-other" }],
    ["another name", { ...DEVICE, name: "MacBook 2" }],
    ["no id, as an engine from before says it", { name: "MacBook", joinedAt: 1, sends: false }],
    ["what the person wasn't told", { ...DEVICE, sends: true }],
  ])("#4146: no yes is said for %s", async (_what, device) => {
    const there = computer({ device });
    expect(await tries(there)).toEqual({ kind: "failed" });
    expect(there.heard).toEqual(GIVEN);
    expect(there.closed()).toBe(true);
  });

  it("#4146: a yes that turns sending off is said once the person was told", async () => {
    const there = computer({ device: { ...DEVICE, sends: true } });
    expect(await tries(there, { asked: { ...ASKED, toldSends: true } })).toEqual({
      kind: "answered",
      answer: "marked",
    });
  });

  it("#4146: cut off before the yes nothing changed, and after it nobody knows", async () => {
    const early = computer({ then: "Connection to studio closed.\n", ended: { code: 255 } });
    expect(await tries(early)).toEqual({ kind: "failed" });
    const late = computer({ done: undefined, ended: { code: 255 } });
    expect(await tries(late)).toEqual({ kind: "answered", answer: "unknown" });
    const refused = computer({ done: '{"end":"gone"}\n' });
    expect(await tries(refused)).toEqual({ kind: "failed" });
  });

  it("#4146: called off, nothing more is said, until the yes went", async () => {
    // Off once it was told so much: nothing, to run `sudo`, the password, the code.
    for (const answers of [0, 1, 2, 3]) {
      const there = computer();
      const allowed = () => there.heard.length < answers;
      expect(await tries(there, { allowed })).toEqual({ kind: "stopped" });
      expect(there.heard).toEqual(GIVEN.slice(0, answers));
      expect(there.closed()).toBe(true);
    }
    const there = computer();
    const allowed = () => there.heard.length <= GIVEN.length;
    expect(await tries(there, { allowed })).toMatchObject({ kind: "answered" });
  });

  it("#4146: only the engine's own program is run, at a name ssh takes", async () => {
    for (const program of ["/bin/sh", "/opt/x;reboot/clawtrate-engine", "clawtrate-engine"])
      expect(markStep({ ...ASKED, program })).toBeNull();
    const there = computer();
    const password = new Uint8Array(1);
    const given = { known: KNOWN, password, word: WORD, signed: provenMark, allowed: () => true };
    expect(await asAdministrator(there.ssh, "-oProxyCommand=x", markStep(ASKED)!, given)).toEqual({
      kind: "failed",
    });
    expect(
      await asAdministrator(there.ssh, "studio", markStep(ASKED)!, { ...given, word: "$(x)" }),
    ).toEqual({ kind: "failed" });
    expect(there.commands).toEqual([]);
    expect(administratorLine(["/opt/a b/clawtrate-engine"], WORD, "device-mac")).toContain(
      "'/opt/a b/clawtrate-engine'",
    );
  });
});
