// `pair` run by the computer's administrator: a code that never waits for a yes. Only root can own
// the proof for real, which a hosted runner shows; here the engine is told to take this user's own.
import { chmodSync, existsSync, linkSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { administratorCommand, administratorProofs, writeProof } from "../src/administrator.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { Refusal } from "../src/refusal.ts";
import { runPair, SERVE_FILE } from "../src/serve.ts";
import { startEngine } from "../src/start.ts";
import { connect, manualClock, SECRET } from "./socket.ts";

const me = process.getuid!();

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
    administratorCommand: administratorCommand("/opt/clawtrate-engine", home),
  });
  onTestFinished(() => started.close());
  return { home, port: started.port };
}

/** `pair --here --json`, as root (`euid` 0) or not, with its proof in `folder`. */
async function pair(home: string, folder: string, euid: number) {
  let text = "";
  const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
  const argv = ["--home", home, "--here", "--json"];
  await runPair({
    argv,
    personHome: home,
    platform: process.platform,
    stdout,
    euid,
    proofFolder: folder,
  });
  return JSON.parse(text) as { code: string };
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
      command: `sudo /opt/clawtrate-engine pair --home ${home}`,
    });
    // The proof is gone, and nothing was written in the home by it.
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4124: a proof root doesn't own is refused, and no code is made", async () => {
    const folder = tempDir("proof-");
    const { home } = await hadOne(folder, 0);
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

  it("#4124: root writes nothing in the person's home", async () => {
    const folder = tempDir("proof-");
    const { home } = await hadOne(folder, me);
    let text = "";
    const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
    const argv = ["--home", home, "--host", "box.example.com", "--json"];
    await runPair({
      argv,
      personHome: home,
      platform: process.platform,
      stdout,
      euid: 0,
      proofFolder: folder,
    });
    expect(JSON.parse(text)).toMatchObject({ host: "box.example.com" });
    expect(existsSync(join(home, SERVE_FILE))).toBe(false);
  });

  it("#4124: the command names the program and the engine's home, quoted for a shell", () => {
    expect(administratorCommand("/opt/clawtrate-engine", "/srv/engine")).toBe(
      "sudo /opt/clawtrate-engine pair --home /srv/engine",
    );
    expect(administratorCommand("/opt/a b/clawtrate-engine", "/srv/o'neil")).toBe(
      `sudo '/opt/a b/clawtrate-engine' pair --home '/srv/o'\\''neil'`,
    );
  });
});
