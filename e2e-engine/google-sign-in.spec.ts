import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { googleHost } from "../apps/desktop/src/host/google.ts";
import { ScriptedAgent } from "../packages/agents/src/index.ts";
import {
  createEngineClient,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import type { Shell } from "../packages/engine/src/wire/frames.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";

test("#3633: an owner connects on another machine, allows one bot to read, then disconnects", async () => {
  const home = mkdtempSync(join(tmpdir(), "account-engine-"));
  const endpoint = await googleServer();
  const ownerSecret = randomBytes(48).toString("base64url");
  const logs: string[] = [];
  let shell: Shell | undefined;
  const open = (url: string) => {
    const socket = new WebSocket(url);
    socket.addEventListener("message", ({ data }) => {
      const frame = JSON.parse(String(data));
      if (frame.t === "shell") shell = frame as Shell;
    });
    return socket as unknown as EngineSocket;
  };
  const owner = createEngineClient({ credential: ownerSecret, open }) as EngineClient;
  let engine: Awaited<ReturnType<typeof startEngine>> | undefined;
  try {
    engine = await startEngine({
      home,
      ownerSecret,
      env: {},
      google: { ...endpoint.google, groups: ["calendar"] },
      log: (line) => logs.push(line),
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    });
    await owner.connect({ url: "ws://127.0.0.1:" + engine.port + "/ws" });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
    const created = await owner.command("bot.create", {
      name: "Merriford",
      job: "Lists requests.",
      agent: "codex",
    });
    const botId = created.made[0]!;
    await expect.poll(() => owner.bot(botId)?.status).toBe("ready");
    let asked = 0;
    const host = googleHost(owner, endpoint.browser);
    expect(endpoint.fake.paths).toEqual([]);
    const account = await host.signIn(
      { kind: "connection.connect", groups: ["calendar"] },
      { remote: true, confirmHandover: async () => ++asked === 1 },
      new AbortController().signal,
    );
    expect(asked).toBe(1);
    expect(account.kind).toBe("connected");
    if (account.kind !== "connected") throw new Error();
    const connectionId = account.connectionId;
    const row = () => shell?.connections?.find((item) => item.id === connectionId);
    await expect.poll(row).toMatchObject({ state: "connected", grants: [] });
    await expect(
      host.signIn(
        { kind: "connection.scope.add", connectionId, group: "mail" },
        { remote: true, confirmHandover: async () => ++asked === 1 },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ kind: "group-unavailable" });
    expect(asked).toBe(1);
    expect(endpoint.fake.authorizations).toHaveLength(1);
    await expect(
      owner.command("grant.set", {
        botId,
        connectionId,
        capability: "read",
        mode: "allow",
        reviewed: shell!.sequence,
      }),
    ).rejects.toMatchObject({ kind: "group-unavailable" });
    await owner.command("grant.set", {
      botId,
      connectionId,
      capability: "calendar-read",
      mode: "allow",
      reviewed: shell!.sequence,
    });
    await expect
      .poll(row)
      .toMatchObject({ grants: [{ botId, mode: "allow", capability: "calendar-read" }] });
    expect(await host.disconnect(connectionId, async () => true)).toBe(true);
    await expect.poll(row).toMatchObject({ state: "disconnected", grants: [] });
    expect(endpoint.fake.revocations).toBe(1);
    expect(await endpoint.google.keychain.get(connectionId)).toBeUndefined();
    const subject = endpoint.fake.subject;
    const key = createHash("sha256")
      .update("https://accounts.google.com\0" + subject)
      .digest("hex");
    for (const secret of [...endpoint.fake.secrets, subject, key])
      expect(logs.join("").includes(secret)).toBe(false);
  } finally {
    owner.stop();
    await engine?.close();
    await endpoint.close();
    rmSync(home, { recursive: true, force: true });
  }
});
