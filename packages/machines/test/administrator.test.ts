// A step that takes an administrator's password, on a made-up computer: what `sudo` and the engine's
// program there would say, and all that is said to them. No `ssh` and no `sudo` runs.
import { describe, expect, it } from "vitest";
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

const QUESTION = "clawtrate-0123456789abcdef";
const PASSWORD = "open 'sesame' $HOME";
const ASKED: MarkAsked = {
  program: "/opt/sam/bin/clawtrate-engine",
  code: "ABCD2345",
  deviceId: "device-mac",
  deviceName: "MacBook",
  toldSends: false,
};
const KNOWN: KnownThere = {
  engineId: "0f8f7f0e-1c1f-4a3b-9b0c-000000000001",
  key: `${"k".repeat(42)}A`,
  account: "maria",
};
/** What the computer says of itself before `sudo` runs. */
const who = ({ account, engineId, key }: KnownThere = KNOWN, running = true, program = "ours") =>
  `account=${account}\nprogram=${program}\nengine=${JSON.stringify(running ? { running, engineId, key } : { running })}\n`;
const DEVICE = { id: "device-mac", name: "MacBook", joinedAt: 1, sends: false };
const GIVEN = [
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
 * A module's question as `sudo` shows it (`use_pam_prompt` of its `auth/pam.c`). Its own text takes the
 * place of every question with `-p`, which sets `passprompt_override`, and where an administrator set
 * that. From `SUDO_PROMPT` it takes the place of a plain password question alone. What ends its line
 * is no question.
 */
const shows = (command: string, text: string, override = false): string => {
  if (text.endsWith("\n")) return text;
  if (override || command.includes('sudo -k -S -p "$question"')) return QUESTION;
  const plain = /^(maria's )?Password: ?$/.test(text);
  return plain && command.includes('SUDO_PROMPT="$question"') ? QUESTION : text;
};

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
  let closed = false;
  const ssh: Talks = {
    async talk(_name, command, { hears }) {
      commands.push(command);
      let [stdout, stderr] = ["", ""];
      /** It is to be asked again once nothing more came. */
      let quietMs: number | undefined;
      /** More is printed; answers what it is told for it, the bytes cleared as the transport does. */
      const prints = (more: { out?: string; err?: string }): string | null => {
        stdout += more.out ?? "";
        stderr += more.err ?? "";
        const said = hears({ stdout, stderr });
        const { send, end } = said;
        quietMs = said.quietMs;
        closed ||= end === true;
        if (send === undefined) return null;
        const text = typeof send === "string" ? send : new TextDecoder().decode(send);
        heard.push(typeof send === "string" ? { stdin: text } : { password: text });
        if (typeof send !== "string") send.fill(0);
        return text;
      };
      const over = () => {
        if (quietMs !== undefined) closed ||= hears({ stdout, stderr, quiet: true }).end === true;
        return answer({ stdout, stderr, ...ended });
      };
      if (before) prints({ err: before });
      if (says) prints({ out: says });
      if (sudo !== "asks-nothing") {
        const given = prints({ err: shows(command, sudo, override) });
        if (given === null || closed) return over();
        if (then !== undefined) {
          prints({ err: shows(command, then, override) });
          // Told nothing more, it ends in the middle of its first try.
          if (closed) prints({ err: "\nsudo: a password is required\n" });
          return over();
        }
        if (given !== `${PASSWORD}\n`) {
          prints({ err: `\n${badpass}\n` });
          prints({ err: shows(command, "Password:", override) });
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
  return { ssh, heard, commands, closed: () => closed };
}

async function tries(
  there: ReturnType<typeof computer>,
  {
    password = PASSWORD,
    allowed = () => true,
    asked = ASKED,
  }: { password?: string; allowed?: () => boolean; asked?: MarkAsked } = {},
) {
  const bytes = new TextEncoder().encode(`${password}\n`);
  const step = markStep(asked)!;
  const given = { known: KNOWN, password: bytes, question: QUESTION, allowed };
  return asAdministrator(there.ssh, "studio", step, given);
}

describe("#4146: a computer's password, given for one step", () => {
  it("#4146: the password goes to sudo alone, then the code, and the yes for exactly this device", async () => {
    const there = computer();
    expect(await tries(there)).toEqual({ kind: "answered", answer: "marked" });
    expect(there.heard).toEqual([...GIVEN, YES]);
    expect(there.commands).toEqual([
      expect.stringMatching(
        /^sh -c '.*; exec \/usr\/bin\/env LC_ALL=C SUDO_PROMPT="\$question" \/usr\/bin\/sudo -k -S "\$@"' sh /,
      ),
    ]);
    expect(there.commands[0]).toMatch(
      new RegExp(` sh '${QUESTION}' '/opt/sam/bin/clawtrate-engine' 'pair' '--mine'$`),
    );
    expect(there.commands.join()).not.toContain("sesame");
  });

  it("#4146: sudo is heard through a server's banner, a lecture and a shell that prints its commands", async () => {
    const there = computer({
      before: `Welcome to studio.\n+ SUDO_PROMPT=${QUESTION} sudo -k -S pair\nWe trust you have received the usual lecture.\n`,
    });
    expect(await tries(there)).toEqual({ kind: "answered", answer: "marked" });
    expect(there.heard).toEqual([...GIVEN, YES]);
  });

  it("#4146: a wrong password is one try: sudo's next question is told nothing", async () => {
    const there = computer();
    expect(await tries(there, { password: "not it" })).toEqual({ kind: "wrong" });
    expect(there.heard).toEqual([{ password: "not it\n" }]);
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
    expect(there.heard).toEqual([]);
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
      expect(made.heard).toEqual(GIVEN.slice(0, passwords));
      // A question that can be read is not waited on until the time is up.
      expect(made.closed()).toBe(!("ended" in there) || "then" in there);
    },
  );

  it("#4146: a question that comes in two parts is answered, and only one that stays is another", async () => {
    const said: unknown[] = [];
    const parts: Talks = {
      async talk(_name, _command, { hears }) {
        // A banner with no end to its line, before who is there was said, is no question.
        said.push(hears({ stdout: "", stderr: "Welcome" }));
        const stdout = who();
        said.push(hears({ stdout, stderr: "Welcome\n" }));
        said.push(hears({ stdout, stderr: `Welcome\n${QUESTION.slice(0, 9)}` }));
        const { send, ...more } = hears({ stdout, stderr: `Welcome\n${QUESTION}` });
        said.push(new TextDecoder().decode(send as Uint8Array), more);
        // The same for what comes after the password.
        said.push(hears({ stdout, stderr: `Welcome\n${QUESTION}\nSorry, try ` }));
        said.push(hears({ stdout, stderr: `Welcome\n${QUESTION}\nSorry, try again.\n` }));
        return answer({ code: 1, stderr: "sudo: 1 incorrect password attempt\n" });
      },
    };
    const given = { known: KNOWN, password: new TextEncoder().encode("x\n"), question: QUESTION };
    expect(
      await asAdministrator(parts, "studio", markStep(ASKED)!, { ...given, allowed: () => true }),
    ).toEqual({ kind: "wrong" });
    const waits = { quietMs: QUESTION_MS };
    expect(said).toEqual([{}, {}, waits, "x\n", {}, waits, {}]);
    expect(QUESTION_MS).toBeGreaterThan(1_000);
  });

  it("#4146: sudo's question for the password is known as its sign-in modules word it", async () => {
    for (const sudo of ["Password:", "Password: ", "maria's Password:"])
      expect(await tries(computer({ sudo }))).toEqual({ kind: "answered", answer: "marked" });
    const override = computer({ override: true });
    expect(await tries(override, { password: "not it" })).toEqual({ kind: "wrong" });
  });

  it("#4146: an account that is no administrator is said so, once", async () => {
    const there = computer({
      then: "\nsam is not in the sudoers file.\nThis incident has been reported to the administrator.\n",
      ended: { code: 1 },
    });
    expect(await tries(there)).toEqual({ kind: "not-administrator" });
    expect(there.heard).toEqual([{ password: `${PASSWORD}\n` }]);
  });

  it("#4146: a computer with another key, or none that answers, is sent nothing", async () => {
    const changed = computer({
      sudo: "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.\n",
      ended: { code: 255 },
    });
    expect(await tries(changed)).toEqual({ kind: "key-changed" });
    const away = computer({
      sudo: "ssh: connect to host studio port 22: Connection refused\n",
      ended: { code: 255 },
    });
    expect(await tries(away)).toEqual({ kind: "failed" });
    expect([...changed.heard, ...away.heard]).toEqual([]);
  });

  it.each([
    ["another engine", who({ ...KNOWN, engineId: "0f8f7f0e-1c1f-4a3b-9b0c-000000000002" })],
    ["another key", who({ ...KNOWN, key: `${"z".repeat(42)}A` })],
    ["another account", who({ ...KNOWN, account: "sam" })],
    ["an engine that doesn't run", who(KNOWN, false)],
    ["an engine that says no key", "account=maria\nprogram=ours\nengine={}\n"],
    ["no engine's answer", "account=maria\nprogram=ours\nengine=\n"],
  ])("#4146: with %s on the password's own connection, it is not sent", async (_what, says) => {
    const there = computer({ says });
    expect(await tries(there)).toEqual({ kind: "key-changed" });
    expect(there.heard).toEqual([]);
    expect(there.closed()).toBe(true);
  });

  it("#4146: a program that isn't the one the app installs there is not run with the password", async () => {
    const there = computer({ says: who(KNOWN, true, "other") });
    expect(await tries(there)).toEqual({ kind: "other-program" });
    expect(there.heard).toEqual([]);
    expect(there.closed()).toBe(true);
  });

  it("#4146: sudo's question waits for who is there to be said, and is told nothing without it", async () => {
    const there = computer({ says: "", ended: { timedOut: true } });
    expect(await tries(there)).toEqual({ kind: "asks-more", given: false });
    expect(there.heard).toEqual([]);
    const half = computer({ says: "account=maria\n", ended: { timedOut: true } });
    await tries(half);
    expect(half.heard).toEqual([]);
    // Printed after the question, as two outputs may come.
    const heard: unknown[] = [];
    const late: Talks = {
      async talk(_name, _command, { hears }) {
        heard.push(hears({ stdout: "Welcome.\n", stderr: QUESTION }).send);
        const { send } = hears({ stdout: `Welcome.\n${who()}`, stderr: QUESTION });
        heard.push(new TextDecoder().decode(send as Uint8Array));
        return answer({ code: 1 });
      },
    };
    const given = { known: KNOWN, password: new TextEncoder().encode("x\n"), question: QUESTION };
    await asAdministrator(late, "studio", markStep(ASKED)!, { ...given, allowed: () => true });
    expect(heard).toEqual([undefined, "x\n"]);
  });

  it.each([
    ["the engine known", {}, { kind: "there", account: "maria" }],
    ["another engine", { stdout: who({ ...KNOWN, key: `${"z".repeat(42)}A` }) }, "key-changed"],
    [
      "another host key",
      { code: 255, stdout: "", stderr: "Host key verification failed.\n" },
      "key-changed",
    ],
    ["no computer", { code: 255, stdout: "", stderr: "Connection refused\n" }, "failed"],
    ["another program", { stdout: who(KNOWN, true, "other") }, "other-program"],
    ["no engine running", { stdout: who(KNOWN, false) }, "failed"],
    ["an account that is no name", { stdout: who({ ...KNOWN, account: "maria. Or:" }) }, "failed"],
    ["an answer that came too late", { timedOut: true, code: null }, "failed"],
  ])("#4146: before a password is asked for, the computer says who is there: %s", async (...of) => {
    const [, said, how] = of;
    const command = expect.stringMatching(
      /^sh -c 'printf "account=.*status --json.*' sh '\/opt\/sam\/bin\/clawtrate-engine'$/,
    );
    const calls: string[] = [];
    const transport = {
      ...fakeTransport({}),
      run: async (_name: string, line: string) => {
        calls.push(line);
        return answer({ stdout: `Welcome.\n${who()}`, ...said });
      },
    };
    expect(await whoIsThere(transport, "studio", KNOWN, ASKED.program)).toEqual(
      typeof how === "string" ? { kind: how } : how,
    );
    expect(calls).toEqual([command]);
    const option = await whoIsThere(transport, "-oProxyCommand=x", KNOWN, ASKED.program);
    expect(option).toEqual({ kind: "failed" });
    expect(calls).toHaveLength(1);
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
    // Asked before each answer: who is there, at the password, at the code, and for the device.
    for (const answers of [0, 1, 2]) {
      const there = computer();
      let left = answers + 1;
      expect(await tries(there, { allowed: () => left-- > 0 })).toEqual({ kind: "stopped" });
      expect(there.heard).toEqual(GIVEN.slice(0, answers));
      expect(there.closed()).toBe(true);
    }
    const there = computer();
    let left = 4;
    expect(await tries(there, { allowed: () => left-- > 0 })).toMatchObject({ kind: "answered" });
  });

  it("#4146: only the engine's own program is run, at a name ssh takes", async () => {
    for (const program of ["/bin/sh", "/opt/x;reboot/clawtrate-engine", "clawtrate-engine"])
      expect(markStep({ ...ASKED, program })).toBeNull();
    const there = computer();
    const password = new Uint8Array(1);
    const given = { known: KNOWN, password, question: QUESTION, allowed: () => true };
    expect(await asAdministrator(there.ssh, "-oProxyCommand=x", markStep(ASKED)!, given)).toEqual({
      kind: "failed",
    });
    expect(
      await asAdministrator(there.ssh, "studio", markStep(ASKED)!, { ...given, question: "$(x)" }),
    ).toEqual({ kind: "failed" });
    expect(there.commands).toEqual([]);
    expect(administratorLine(["/opt/a b/clawtrate-engine"], QUESTION)).toContain(
      "'/opt/a b/clawtrate-engine'",
    );
  });
});
