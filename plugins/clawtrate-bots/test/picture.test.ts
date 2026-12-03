// clawtrate-bots.picture.set (#864, #1646): a bot's picture in the gateway's settings only. The
// stand-in config writer works as the gateway's `mutateConfigFile` does: the mutation runs on a
// copy of one snapshot, `writeOptions.assertCurrent` runs just before publication, and a change
// to the settings since the snapshot refuses it (`ConfigMutationConflictError`).

import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isPng, PICTURE_MAX_CHARS, SAID } from "../lib/picture.js";
import { load } from "./harness.ts";

type Json = Record<string, unknown>;
/** The part of the gateway's settings the method reads and writes. */
type Settings = {
  agents: { entries: Record<string, { name: string; identity?: Json; model?: string }> };
  gateway?: { uploads: { enabled: boolean } };
};

const crc = (bytes: Buffer) => {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typed.copy(out, 4);
  out.writeUInt32BE(crc(typed), 8 + data.length);
  return out;
};
const pngBytes = (shade: number) =>
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])),
    chunk("IDAT", deflateSync(Buffer.from([0, shade]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
const png = (shade: number) => `data:image/png;base64,${pngBytes(shade).toString("base64")}`;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const SHOWN = png(10);
const CHOSEN = png(200);
const OTHER = png(99);

/** The gateway's settings and the `mutateConfigFile` that writes them. */
function settings(initial: Settings) {
  const host = {
    value: structuredClone(initial),
    version: 0,
    /** Mutations begun, and published. */
    mutations: 0,
    published: 0,
    /** Runs before the snapshot is taken, and between the mutation and publication. */
    beforeSnapshot: async () => {},
    beforePublication: async () => {},
    current: () => host.value,
    async mutateConfigFile(params: {
      mutate: (draft: Settings) => unknown;
      writeOptions?: { assertCurrent?: () => void };
      afterWrite?: unknown;
    }) {
      host.mutations += 1;
      await host.beforeSnapshot();
      const snapshot = host.version;
      const draft = structuredClone(host.value);
      await params.mutate(draft);
      await host.beforePublication();
      params.writeOptions?.assertCurrent?.();
      if (host.version !== snapshot)
        throw Object.assign(new Error("config changed since last load"), {
          name: "ConfigMutationConflictError",
        });
      host.value = draft;
      host.version += 1;
      host.published += 1;
      return { afterWrite: params.afterWrite };
    },
    /** Another writer: another admin's picture, or a setting. */
    elsewhere(change: (value: Settings) => void) {
      change(host.value);
      host.version += 1;
    },
  };
  return host;
}

const CONFIG = {
  agents: {
    entries: {
      main: { name: "Main" },
      pip: {
        name: "Pip",
        identity: { name: "Pip", theme: "settings theme", emoji: "🐦", avatar: SHOWN },
        model: "acme/dev-1",
      },
    },
  },
};

function plugin(initial: Settings = CONFIG) {
  const config = settings(initial);
  const host = load({ runtimeConfig: config });
  const set = (params: Json, extra: Json = {}) => host.call("picture.set", params, { extra });
  return { config, host, set };
}

describe("clawtrate-bots.picture.set", () => {
  it("writes the picture in the bot's settings only, with every sibling field kept", async () => {
    const { config, host, set } = plugin();
    const answer = await set({ bot: "pip", expected: sha(SHOWN), avatar: CHOSEN });
    expect(answer).toEqual({ ok: true, payload: { bot: "pip", avatar: sha(CHOSEN) } });
    const expected = structuredClone(CONFIG);
    expected.agents.entries.pip.identity.avatar = CHOSEN;
    expect(config.value).toEqual(expected);
    // It never asks the gateway for agents.update, the call that rewrites IDENTITY.md.
    expect(host.dispatched).not.toContain("agents.update");
    expect(host.dispatched.filter((m) => m !== "agents.list")).toEqual([]);
  });

  it("takes a bot with no picture yet when the person saw none", async () => {
    const { config, set } = plugin({ agents: { entries: { pip: { name: "Pip" } } } });
    expect((await set({ bot: "pip", expected: null, avatar: CHOSEN })).ok).toBe(true);
    expect(config.value.agents.entries.pip).toEqual({ name: "Pip", identity: { avatar: CHOSEN } });
  });

  it("refuses when another admin changed the picture before the snapshot", async () => {
    const { config, set } = plugin();
    config.beforeSnapshot = async () =>
      config.elsewhere((value) => (value.agents.entries.pip!.identity!.avatar = OTHER));
    const answer = await set({ bot: "pip", expected: sha(SHOWN), avatar: CHOSEN });
    expect(answer.ok).toBe(false);
    expect(answer.error).toMatchObject({
      message: SAID.changed,
      details: { reason: "picture-changed" },
    });
    expect(config.published).toBe(0);
    expect(config.value.agents.entries.pip!.identity!.avatar).toBe(OTHER);
  });

  it("refuses when the settings changed between the snapshot and publication", async () => {
    const { config, set } = plugin();
    config.beforePublication = async () =>
      config.elsewhere((value) => (value.agents.entries.pip!.identity!.avatar = OTHER));
    const answer = await set({ bot: "pip", expected: sha(SHOWN), avatar: CHOSEN });
    expect(answer.error).toMatchObject({
      message: SAID.conflict,
      details: { reason: "config-changed" },
    });
    expect(config.published).toBe(0);
    expect(config.value.agents.entries.pip!.identity!.avatar).toBe(OTHER);
  });

  it("refuses when uploads are off, at admission or just before publication", async () => {
    const off = plugin({ ...CONFIG, gateway: { uploads: { enabled: false } } });
    const refused = await off.set({ bot: "pip", expected: sha(SHOWN), avatar: CHOSEN });
    expect(refused.error).toMatchObject({ details: { reason: "uploads-disabled" } });
    // Refused at admission: no mutation is begun.
    expect(off.config.mutations).toBe(0);
    // Turned off after admission, before the write is published: nothing is written.
    const late = plugin();
    late.config.beforePublication = async () => {
      late.config.value = { ...late.config.value, gateway: { uploads: { enabled: false } } };
    };
    const lateAnswer = await late.set({ bot: "pip", expected: sha(SHOWN), avatar: CHOSEN });
    expect(lateAnswer.error).toMatchObject({
      message: SAID.uploads,
      details: { reason: "uploads-disabled" },
    });
    expect(late.config.published).toBe(0);
  });

  it("refuses when the caller's authority ended before publication", async () => {
    const { config, set } = plugin();
    let current = true;
    config.beforePublication = async () => {
      current = false;
    };
    const answer = await set(
      { bot: "pip", expected: sha(SHOWN), avatar: CHOSEN },
      { hasCurrentClientAuthority: () => current },
    );
    expect(answer.error).toMatchObject({ details: { reason: "authority" } });
    expect(config.published).toBe(0);
  });

  it("refuses a bot that isn't listed, or that the settings don't name, and makes no entry", async () => {
    const { config, set } = plugin();
    expect((await set({ bot: "wren", expected: null, avatar: CHOSEN })).error).toMatchObject({
      details: { reason: "bot" },
    });
    // A bot the gateway doesn't list is refused at admission.
    expect(config.mutations).toBe(0);
    // Listed by the gateway (main), but with no entry of its own named in the settings: none made.
    const bare = plugin({ agents: { entries: { pip: { name: "Pip" } } } });
    expect((await bare.set({ bot: "main", expected: null, avatar: CHOSEN })).error).toMatchObject({
      details: { reason: "bot" },
    });
    expect(bare.config.value).toEqual({ agents: { entries: { pip: { name: "Pip" } } } });
    expect(config.published).toBe(0);
  });

  it("refuses a picture set in a way the app can't show, rather than replace it unseen", async () => {
    const path = structuredClone(CONFIG);
    path.agents.entries.pip.identity.avatar = "avatars/pip.png";
    const { config, set } = plugin(path);
    const answer = await set({ bot: "pip", expected: null, avatar: CHOSEN });
    expect(answer.error).toMatchObject({ details: { reason: "picture-elsewhere" } });
    expect(config.published).toBe(0);
  });

  it("takes only bot, expected and a bounded PNG, and refuses a direct call that isn't a person's", async () => {
    const { config, host, set } = plugin();
    const cases: Json[] = [
      { bot: "pip", expected: sha(SHOWN), avatar: CHOSEN, name: "Wren" },
      { bot: "pip", avatar: CHOSEN },
      { bot: "pip", expected: "abc", avatar: CHOSEN },
      { bot: "../pip", expected: null, avatar: CHOSEN },
      { bot: "pip", expected: sha(SHOWN), avatar: "data:image/svg+xml;base64,PHN2Zz4=" },
      { bot: "pip", expected: sha(SHOWN), avatar: png(1).replace("base64,", "base64,AAAA") },
    ];
    for (const params of cases)
      expect((await set(params)).error, JSON.stringify(Object.keys(params))).toMatchObject({
        details: { reason: "invalid" },
      });
    const inProcess = await host.call(
      "picture.set",
      { bot: "pip", expected: sha(SHOWN), avatar: CHOSEN },
      { inProcess: true },
    );
    expect(inProcess.error).toMatchObject({ details: { reason: "operator-required" } });
    expect(host.handlers.get("clawtrate-bots.picture.set")?.scope).toBe("operator.admin");
    expect(config.published).toBe(0);
  });

  it("knows a PNG by its signature and whole chunks, at most the app's picture size", () => {
    expect(isPng(CHOSEN)).toBe(true);
    const bytes = pngBytes(5);
    expect(
      isPng(`data:image/png;base64,${bytes.subarray(0, bytes.length - 4).toString("base64")}`),
    ).toBe(false);
    expect(
      isPng(`data:image/png;base64,${Buffer.concat([bytes, Buffer.from([0])]).toString("base64")}`),
    ).toBe(false);
    expect(isPng(`data:image/jpeg;base64,${bytes.toString("base64")}`)).toBe(false);
    // Well formed, with a text chunk that takes it just past the limit.
    const sized = (filler: number) => {
      const whole = pngBytes(5);
      const end = whole.length - 12;
      const text = chunk("tEXt", Buffer.alloc(filler, 0x61));
      return `data:image/png;base64,${Buffer.concat([whole.subarray(0, end), text, whole.subarray(end)]).toString("base64")}`;
    };
    const longest = Math.floor((PICTURE_MAX_CHARS - 22) / 4) * 3 - pngBytes(5).length - 12;
    expect(sized(longest).length).toBeLessThanOrEqual(PICTURE_MAX_CHARS);
    expect(isPng(sized(longest))).toBe(true);
    expect(sized(longest + 3).length).toBeGreaterThan(PICTURE_MAX_CHARS);
    expect(isPng(sized(longest + 3))).toBe(false);
  });
});
