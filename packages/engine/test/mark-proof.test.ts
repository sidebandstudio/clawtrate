// The engine's signature that an app asks for over SSH before a password goes there (#4146): made on
// the engine's own computer alone, for one word, one device and that computer's own SSH keys. Every
// key here is made in the test, and no SSH folder of this computer is read.
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { answerControl } from "../src/control.ts";
import { hostKeysIn, isMarkWord, proveMark, provenMark } from "../src/devices/mark-proof.ts";
import { pinOf } from "../src/lan/key.ts";
import type { ServerOwner } from "../src/server.ts";
import { manualClock } from "./socket.ts";

const made = () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    pin: pinOf(privateKey),
  };
};
const ENGINE = made();
const OTHER = made();
const ID = "0f8f7f0e-1c1f-4a3b-9b0c-000000000001";
const WORD = "clawtrate-0f8f7f0e-1c1f-4a3b-9b0c-0000000000aa";
const KEYS = ["ssh-ed25519 AAAAC3Nzastudio", "ssh-rsa AAAAB3Nzastudio"];
const said = { engineId: ID, deviceId: "device-mac", word: WORD };
const proof = () => proveMark(ENGINE.key, { ...said, hostKeys: KEYS });
const known = { engineId: ID, key: ENGINE.pin };

describe("#4146: the engine's proof that this is its computer", () => {
  it("#4146: it holds for that engine, word and device, and names the computer's SSH keys", () => {
    expect(provenMark(proof(), { ...said, key: ENGINE.pin })).toEqual(KEYS);
    // As it comes over the wire.
    const heard: unknown = JSON.parse(JSON.stringify(proof()));
    expect(provenMark(heard, { ...said, ...known })).toEqual(KEYS);
  });

  it.each([
    ["another word", { word: WORD.replace("aa", "ab") }],
    ["another device", { deviceId: "device-other" }],
    ["another engine's id", { engineId: ID.replace("1", "2") }],
    ["another engine's key", { key: OTHER.pin }],
  ])("#4146: it is none for %s", (_what, other) => {
    expect(provenMark(proof(), { ...said, key: ENGINE.pin, ...other })).toBeNull();
  });

  it("#4146: SSH keys changed on the way, a key put in its place or a part left out make it none", () => {
    const { signature, hostKeys, key } = proof();
    const theirs = proveMark(OTHER.key, { ...said, hostKeys: KEYS });
    for (const changed of [
      { signature, key, hostKeys: [...hostKeys, "ssh-ed25519 AAAAC3Nzabetween"] },
      { signature, key, hostKeys: hostKeys.slice(1) },
      { signature: theirs.signature, key, hostKeys },
      { ...theirs, key },
      { signature, key: theirs.key, hostKeys },
      { signature, hostKeys },
      { signature: "", key, hostKeys },
      { signature, key, hostKeys: "ssh-ed25519" },
      null,
      "proof",
    ])
      expect(provenMark(changed, { ...said, key: ENGINE.pin })).toBeNull();
  });

  it("#4146: the keys are those of the computer's own SSH, each without its comment", () => {
    const folder = tempDir("ssh-");
    for (const [name, text] of [
      ["ssh_host_ed25519_key.pub", "ssh-ed25519 AAAAC3Nzastudio root@studio\n"],
      ["ssh_host_rsa_key.pub", "ssh-rsa AAAAB3Nzastudio\n"],
      ["ssh_host_rsa_key", "PRIVATE"],
      ["ssh_host_bad_key.pub", "not a key"],
      ["sshd_config", "HostKey /etc/ssh/ssh_host_rsa_key\n"],
      ["authorized.pub", "ssh-ed25519 AAAAC3Nzaother\n"],
    ])
      writeFileSync(join(folder, name!), text!);
    mkdirSync(join(folder, "ssh_host_dir_key.pub"));
    expect(hostKeysIn(folder)).toEqual(KEYS);
    expect(hostKeysIn(join(folder, "gone"))).toEqual([]);
  });

  it("#4146: a word is long, plain and nothing else", () => {
    expect(isMarkWord(WORD)).toBe(true);
    for (const word of ["", "short", "x".repeat(200), `${WORD} `, `${WORD}\n`, 'a"b'.repeat(10), 1])
      expect(isMarkWord(word)).toBe(false);
  });
});

describe("#4146: asked for on the engine's own socket", () => {
  const asks = async (line: object, given: object | null = proof()) => {
    const asked: unknown[] = [];
    const owner = {
      proveMark: (word: string, deviceId: string) => {
        asked.push([word, deviceId]);
        return given ?? undefined;
      },
    } as unknown as ServerOwner;
    const engine = { port: 1, engineId: ID, owner };
    const signal = new AbortController().signal;
    const answer = await answerControl(engine, JSON.stringify(line), signal, manualClock());
    return { answer, asked };
  };
  const request = { request: "mark-proof", word: WORD, device: "device-mac" };

  it("#4146: it signs the word given, for the device named", async () => {
    const { answer, asked } = await asks(request);
    expect(answer).toMatchObject({ ok: true, proof: { hostKeys: KEYS } });
    expect(asked).toEqual([[WORD, "device-mac"]]);
  });

  it("#4146: it signs nothing else: no other text, and nothing for a device that can't be marked", async () => {
    for (const other of [
      { ...request, word: "short" },
      { ...request, word: undefined },
      { ...request, device: 1 },
      { ...request, text: "anything" },
    ]) {
      const { answer, asked } = await asks(other);
      expect(answer.ok).toBe(false);
      expect(asked).toEqual([]);
    }
    expect((await asks(request, null)).answer).toEqual({ ok: false, reason: "no-proof" });
  });
});
