// `pair` run by the computer's administrator: a code that never waits for a yes. Only root can own
// the proof for real, which a hosted runner shows; here the engine is told to take this user's own.
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { administratorProofs, writeProof } from "../src/administrator.ts";
import { controlPath, launcherFile } from "../src/control-client.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { Refusal } from "../src/refusal.ts";
import { runPair, SERVE_FILE, servedCommand } from "../src/serve.ts";
import { startEngine } from "../src/start.ts";
import { connect, manualClock, SECRET } from "./socket.ts";

const me = process.getuid!();
const TYPED = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";

/** An engine whose devices wait for a yes, taking `owner`'s proof in `folder`. */
async function engine(folder: string, owner: number) {
  const home = join(tempDir("adm-"), "h");
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    control: { platform: process.platform, proof: { folder, owner } },
    waitForYes: "always",
    administratorCommand: TYPED,
  });
  onTestFinished(() => started.close());
  return { home, port: started.port };
}

/** `pair --json`, `--here` unless told, as root (`euid` 0) or not, with its proof in `folder`. */
async function pair(home: string, folder: string, euid: number, flags = ["--here"]) {
  let text = "";
  const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
  const argv = ["--home", home, ...flags, "--json"];
  const platform = process.platform;
  await runPair({ argv, personHome: home, platform, stdout, euid, proofFolder: folder });
  return JSON.parse(text) as { code: string; host?: string };
}

/** Something else on an engine's control socket, answering each request with what `answer` gives. */
async function standIn(
  answer: (request: { request: string }) => object | Promise<object>,
): Promise<{ home: string; asked: () => object[] }> {
  const home = tempDir("home-");
  const asked: object[] = [];
  const server = createServer((socket) => {
    socket.once("data", async (line) => {
      const request = JSON.parse(String(line)) as { request: string };
      asked.push(request);
      socket.end(`${JSON.stringify(await answer(request))}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(controlPath(home), resolve));
  onTestFinished(() => void server.close());
  return { home, asked: () => asked };
}

/** What a device that gives `code` is sent first. */
async function give(port: number, code: string) {
  const peer = await connect(port);
  peer.send({
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    pair: { code, name: "MacBook" },
    waits: true,
  });
  return { peer, frame: await peer.next() };
}

/** An engine that has had a device, so a code from `pair` waits. */
async function hadOne(folder: string, owner: number) {
  const set = await engine(folder, owner);
  const first = await give(set.port, (await pair(set.home, folder, 1)).code);
  expect(first.frame).toMatchObject({ t: "welcome" });
  // It uses its session: it counts.
  first.peer.send({ t: "follow", stream: "shell" });
  expect(await first.peer.next()).toMatchObject({ t: "shell" });
  return set;
}

describe("#4124: pair by the administrator", () => {
  it("#4124: a code the administrator asked for joins with no wait, and others still wait", async () => {
    const folder = tempDir("proof-");
    const { home, port } = await hadOne(folder, me);
    expect((await give(port, (await pair(home, folder, 0)).code)).frame).toMatchObject({
      t: "welcome",
    });
    expect((await give(port, (await pair(home, folder, 1)).code)).frame).toEqual({
      t: "join.waiting",
      expiresAt: expect.any(Number),
      command: TYPED,
    });
    // The proof is gone, and nothing was written in the home by it.
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4124: a proof root doesn't own is refused, and no code is made", async () => {
    const folder = tempDir("proof-");
    // Another user than the one that runs this, root included.
    const { home } = await hadOne(folder, me + 1);
    await expect(pair(home, folder, 0)).rejects.toThrow(
      new Refusal(
        "The engine couldn't confirm that the computer's administrator ran this. No code was made.",
        "not-administrator",
      ),
    );
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4124: a proof is used once, and one linked, moved in or saying something else is refused", () => {
    const folder = tempDir("proof-");
    const clock = manualClock();
    const proofs = administratorProofs(clock, { folder, owner: me });
    const at = (challenge: string) => join(folder, `clawtrate-pair-${challenge}`);
    const written = proofs.challenge();
    writeProof(written, folder);
    expect(proofs.proven(written)).toBe(true);
    expect(proofs.proven(written)).toBe(false);
    // A link to a file that says it.
    const linked = proofs.challenge();
    writeFileSync(join(folder, "elsewhere"), linked);
    symlinkSync(join(folder, "elsewhere"), at(linked));
    expect(proofs.proven(linked)).toBe(false);
    // A second name of a file that says it.
    const hard = proofs.challenge();
    writeFileSync(join(folder, "other"), hard);
    linkSync(join(folder, "other"), at(hard));
    expect(proofs.proven(hard)).toBe(false);
    // Something else.
    const wrong = proofs.challenge();
    writeFileSync(at(wrong), "x".repeat(wrong.length), { mode: 0o644 });
    expect(proofs.proven(wrong)).toBe(false);
    // Writable by others.
    const open = proofs.challenge();
    writeFileSync(at(open), open);
    chmodSync(at(open), 0o666);
    expect(proofs.proven(open)).toBe(false);
    // A challenge the engine never made, and one past its time.
    expect(proofs.proven("0".repeat(32))).toBe(false);
    const late = proofs.challenge();
    writeProof(late, folder);
    clock.advance(30_000);
    expect(proofs.proven(late)).toBe(false);
  });

  it("#4124: a proof is written only for a challenge as the engine makes one", () => {
    const folder = join(tempDir("proof-"), "tmp");
    mkdirSync(folder);
    for (const challenge of ["x/../../escaped", "/../escaped", "0".repeat(31), "0".repeat(33), 7])
      expect(writeProof(challenge, folder)).toBeUndefined();
    expect(writeProof(`${"0".repeat(32)}\n`, folder)).toBeUndefined();
    expect(readdirSync(join(folder, ".."), { recursive: true })).toEqual(["tmp"]);
    writeProof("0".repeat(32), folder)!();
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4124: something else answering on the socket gets no file written, and pair says no code was made", async () => {
    const folder = tempDir("proof-");
    const { home, asked } = await standIn(() => ({ ok: true, challenge: "x/../../escaped" }));
    await expect(pair(home, folder, 0)).rejects.toMatchObject({ reason: "not-administrator" });
    expect(readdirSync(folder)).toEqual([]);
    expect(asked()).toEqual([{ request: "challenge" }]);
  });

  it("#4124: pair stopped while it waits for its code leaves no proof", async () => {
    const folder = tempDir("proof-");
    let answer = (_: object): void => {};
    const { home, asked } = await standIn(({ request }) =>
      request === "challenge"
        ? { ok: true, challenge: "0".repeat(32) }
        : new Promise<object>((resolve) => (answer = resolve)),
    );
    const killed = vi.spyOn(process, "kill").mockReturnValue(true);
    onTestFinished(() => killed.mockRestore());
    for (const [times, signal] of (["SIGINT", "SIGTERM", "SIGHUP"] as const).entries()) {
      const others = process.listeners(signal);
      const made = pair(home, folder, 0);
      await vi.waitFor(() => expect(asked()).toHaveLength(2 * times + 2));
      expect(readdirSync(folder)).toHaveLength(1);
      const [ended] = process.listeners(signal).filter((each) => !others.includes(each));
      ended!(signal);
      expect(readdirSync(folder)).toEqual([]);
      expect(killed).toHaveBeenLastCalledWith(process.pid, signal);
      answer({ ok: true, code: "c", codeId: "i", expiresAt: 0, port: 1, engineId: "e" });
      await made;
      expect(process.listeners(signal)).toEqual(others);
    }
  });

  it("#4124: an engine from before is asked for a code as ever", async () => {
    const folder = tempDir("proof-");
    const { home, asked } = await standIn(({ request }) =>
      request === "code"
        ? { ok: true, code: "c", codeId: "i", expiresAt: 0, port: 1, engineId: "e" }
        : { ok: false, reason: "unknown request" },
    );
    expect(await pair(home, folder, 0)).toMatchObject({ code: "c" });
    expect(asked()).toEqual([{ request: "challenge" }, { request: "code", host: null }]);
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4124: root writes nothing in the person's home", async () => {
    const folder = tempDir("proof-");
    const { home } = await hadOne(folder, me);
    const made = await pair(home, folder, 0, ["--host", "box.example.com"]);
    expect(made.host).toBe("box.example.com");
    expect(existsSync(join(home, SERVE_FILE))).toBe(false);
  });

  it("#4124: the command is written from ~, quoted for a shell, and only for a packaged engine in the person's home", () => {
    const person = tempDir("person-");
    const home = join(person, ".clawtrate-engine");
    const root = join(home, "program");
    mkdirSync(join(root, "1.0.0", "bin"), { recursive: true });
    writeFileSync(join(root, "1.0.0", "bin", "clawtrate-engine"), "");
    symlinkSync("1.0.0", join(root, "current"));
    // A launcher that doesn't lead to it: the program is named.
    mkdirSync(join(person, ".local", "bin"), { recursive: true });
    writeFileSync(launcherFile(person), "");
    expect(servedCommand(root, join(person, "my engine"), person)).toBe(
      "sudo ~/.clawtrate-engine/program/current/bin/clawtrate-engine pair --home ~/'my engine'",
    );
    expect(servedCommand(root, join(person, "o'neil"), person)).toMatch(/--home ~\/'o'\\''neil'$/);
    rmSync(launcherFile(person));
    symlinkSync(join(root, "current", "bin", "clawtrate-engine"), launcherFile(person));
    expect(servedCommand(root, home, person)).toBe(TYPED);
    // Not packaged, or outside the person's home: no command.
    expect(servedCommand(undefined, home, person)).toBeUndefined();
    expect(servedCommand(root, "/srv/engine", person)).toBeUndefined();
    expect(servedCommand(root, `${person}-other/h`, person)).toBeUndefined();
    expect(servedCommand(root, person, person)).toBeUndefined();
  });
});
