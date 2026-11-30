import { ClawtrateClient, validateGatewayUrl, type Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  helloOk,
  memoryStorage,
  testHost,
  sleep,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import { QuietGateway, URL_A, URL_B } from "../../../packages/core/test/quiet-gateway.ts";
import { createArrangements } from "../src/arrangements.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { createDrafts, MAX_DRAFTS } from "../src/drafts.ts";
import { manageGateways } from "../src/gateways.ts";
import {
  createGatewayStore,
  GATEWAYS_KEY,
  MAX_GATEWAYS,
  savedConnectAddress,
} from "../src/host/gateways.ts";
import { createReadsForget, loadReads, readTask, saveReads } from "../src/reads.ts";

const connection = (url: string, token: string | null = null) => JSON.stringify({ url, token });
const saved = (gatewayUrl: string, gatewayId = gatewayUrl) => ({
  gatewayUrl,
  gatewayId,
  gatewayName: null,
});
const KEY = "agent:pip:main";

async function paired(store: ReturnType<typeof createGatewayStore>, url: string, id?: string) {
  await store.storage.set("connection", connection(url));
  await store.confirm(saved(url, id));
}

describe("iPhone gateways", () => {
  it("F-230: migrates the single saved record and starts on the last paired choice", async () => {
    const keychain = memoryStorage({ connection: connection(URL_A, "original") });
    const store = createGatewayStore(keychain);
    await store.load();
    expect(store.entries()).toEqual([{ url: URL_A, name: null }]);
    expect(keychain.data.has("connection")).toBe(false);
    expect(keychain.data.has(GATEWAYS_KEY)).toBe(true);

    await store.storage.set("connection", connection(URL_B, "new"));
    expect(store.entries().map((entry) => entry.url)).toEqual([URL_A]);
    const interrupted = createGatewayStore(keychain);
    await interrupted.load();
    expect(await interrupted.storage.get("connection")).toBe(connection(URL_A, "original"));

    await store.confirm(saved(URL_B));
    const relaunched = createGatewayStore(keychain);
    await relaunched.load();
    expect(relaunched.entries().map((entry) => entry.url)).toEqual([URL_A, URL_B]);
    expect(await relaunched.storage.get("connection")).toBe(connection(URL_B, "new"));
  });

  it("F-230: refuses a ninth gateway before replacing the current record", async () => {
    const store = createGatewayStore(memoryStorage());
    await store.load();
    const address = (i: number) => `wss://gateway-${i}.example.test`;
    for (let i = 0; i < MAX_GATEWAYS; i++) await paired(store, address(i));
    await expect(
      store.storage.set("connection", connection(address(MAX_GATEWAYS))),
    ).rejects.toThrow("up to 8");
    expect(store.entries()).toHaveLength(8);
    expect(await store.storage.get("connection")).toBe(connection(address(7)));
  });

  it("F-230: retries an unreadable catalog and preserves the legacy record until migration lands", async () => {
    const keychain = memoryStorage({ connection: connection(URL_A) });
    const store = createGatewayStore(keychain);
    const set = keychain.set.bind(keychain);
    keychain.set = async () => {
      throw new Error("Locked");
    };
    await expect(store.load()).rejects.toThrow("Locked");
    expect(keychain.data.get("connection")).toBe(connection(URL_A));
    keychain.set = set;
    await store.load();
    expect(store.entries().map((entry) => entry.url)).toEqual([URL_A]);
  });

  it("F-389: a saved address reopens at the same path or query, including a trailing slash", () => {
    for (const typed of [
      "wss://gateway.example.test/",
      "wss://gateway.example.test/path//",
      "wss://gateway.example.test/path?access=//",
    ]) {
      const stored = validateGatewayUrl(typed);
      expect(validateGatewayUrl(savedConnectAddress(stored))).toBe(stored);
    }
  });

  it("F-389: closes the old socket before dialing and only uses the selected address's pairing", async () => {
    const a = new QuietGateway("gw-a");
    const b = new QuietGateway("gw-b");
    a.fake.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "a-device-token"),
    });
    b.fake.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "b-device-token"),
    });
    a.fake.handlers["agents.list"] = () => ({ agents: [{ id: "one" }] });
    b.fake.handlers["agents.list"] = () => ({ agents: [{ id: "two" }] });
    const keychain = memoryStorage({
      connection: connection(URL_A),
      [tokenKey(URL_A)]: JSON.stringify({ token: "a-device-token", scopes: ["operator.read"] }),
    });
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      {
        ...testHost(a.fake, keychain),
        storage: store.storage,
        createWebSocket(url) {
          expect([...a.fake.sockets, ...b.fake.sockets].every((s) => s.readyState === 3)).toBe(
            true,
          );
          return (url === URL_A ? a : b).fake.createWebSocket(url);
        },
      },
      PHONE_CLIENT,
    );
    const erased: string[] = [];
    const gateways = manageGateways(
      store,
      client,
      true,
      () => {},
      async (id) => {
        erased.push(id);
      },
    );
    const mixed: string[] = [];
    client.store.subscribe(() => {
      gateways.observe();
      const { connection, bots } = client.state;
      if (connection.gatewayUrl === URL_B && bots.some((bot) => bot.id === "one"))
        mixed.push("A's bot on B");
    });
    try {
      await gateways.start();
      await until(
        () =>
          client.state.connection.gatewayId === "gw-a" &&
          client.state.bots.some((bot) => bot.id === "one"),
      );
      await client.connect({ url: URL_B, token: "b-bootstrap" });
      await until(
        () =>
          client.state.connection.gatewayId === "gw-b" &&
          client.state.bots.some((bot) => bot.id === "two"),
      );
      expect(client.state.bots.map((bot) => bot.id)).toEqual(["two"]);
      expect(mixed).toEqual([]);
      await until(() => store.entries().length === 2);
      await gateways.choose(URL_A);
      await until(() => client.state.connection.gatewayId === "gw-a");
      expect(a.fake.connects.at(-1)).toMatchObject({ auth: { deviceToken: "a-device-token" } });
      await gateways.choose(URL_B);
      await until(() => client.state.connection.gatewayId === "gw-b");
      expect(b.fake.connects.at(-1)).toMatchObject({ auth: { deviceToken: "b-device-token" } });
      const deviceId = client.state.connection.deviceId;
      expect(await gateways.remove(URL_B)).toBe(true);
      await until(() => client.state.connection.gatewayId === "gw-a");
      expect(erased).toEqual(["gw-b"]);
      expect(keychain.data.has(tokenKey(URL_B))).toBe(false);
      expect(keychain.data.has(tokenKey(URL_A))).toBe(true);
      expect(client.state.connection.deviceId).toBe(deviceId);
      expect(store.entries().map((entry) => entry.url)).toEqual([URL_A]);
    } finally {
      client.stop();
    }
  });

  it("F-390: preserves the other address's data when both reach the same gateway", async () => {
    const store = createGatewayStore(memoryStorage());
    await store.load();
    await paired(store, URL_A, "same");
    await paired(store, URL_B, "same");
    expect(store.identitiesToErase(URL_A)).toEqual([]);
    await store.remove(URL_A);
    expect(store.identitiesToErase(URL_B)).toEqual(["same"]);
  });

  it("F-390: a failed erase keeps the entry for Try again, which removes it", async () => {
    const keychain = memoryStorage({ connection: connection(URL_A) });
    const store = createGatewayStore(keychain);
    const a = new QuietGateway("gw-a");
    const client = new ClawtrateClient(
      { ...testHost(a.fake, keychain), storage: store.storage },
      PHONE_CLIENT,
    );
    let locked = true;
    const gateways = manageGateways(
      store,
      client,
      true,
      () => {},
      async () => {
        if (locked) throw new Error("Locked");
      },
    );
    client.store.subscribe(gateways.observe);
    try {
      await gateways.start();
      await until(() => client.state.connection.gatewayId === "gw-a");
      expect(await gateways.remove(URL_A)).toBe(false);
      expect(gateways.status().problem).toBe("remove");
      expect(store.entries()).toHaveLength(1);
      locked = false;
      expect(await gateways.retry()).toBe(true);
      expect(gateways.status().removed).toBe(true);
      expect(store.entries()).toEqual([]);
      expect(client.state.connection.gatewayUrl).toBeNull();
    } finally {
      client.stop();
    }
  });

  it("F-389 F-390: keeps other gateways' reads, pins and drafts through writes and erasure", async () => {
    const data = new Map<string, string>();
    const defaults = {
      get: (key: string) => data.get(key) ?? null,
      set: (key: string, value: string) => void data.set(key, value),
    };
    const task = { key: KEY, updatedAt: 42 } as Task;
    saveReads(defaults, readTask(readTask({}, "gw-a", task, 1), "gw-b", task, 2));
    const arrangement = createArrangements(defaults);
    arrangement.change("gw-a", { op: "pin", botId: "one", pinned: true });
    arrangement.change("gw-b", { op: "pin", botId: "two", pinned: true });
    const keychain = memoryStorage();
    const drafts = createDrafts(keychain);
    await drafts.ready;
    const a = `gw-a|${KEY}`;
    const otherA = "gw-a|another-task";
    const b = `gw-b|${KEY}`;
    drafts.set(a, "First draft");
    drafts.set(otherA, "Another draft on A");
    const generation = drafts.hold(a, "Still sending");
    drafts.set(b, "Second draft");
    for (let i = 1; i < MAX_DRAFTS; i++) drafts.set(`gw-b|task-${i}`, "Another draft");
    await sleep(0);
    const disk = createDrafts(memoryStorage(Object.fromEntries(keychain.data)));
    await disk.ready;
    expect(disk.get(a)).toBe("Still sending");
    expect(disk.get(otherA)).toBe("Another draft on A");
    expect(drafts.get(b)).toBe("Second draft");
    createReadsForget(defaults).forget("gw-a");
    arrangement.forget("gw-a");
    await drafts.forgetGateway("gw-a");
    generation.back();
    expect(loadReads(defaults)).toEqual({ "gw-b": { usedAt: 2, seen: { [KEY]: 42 } } });
    expect(arrangement.get("gw-a")).toBeNull();
    expect(arrangement.get("gw-b")?.pins).toEqual(["two"]);
    const reopened = createDrafts(keychain);
    await reopened.ready;
    expect(reopened.get(a)).toBe("");
    expect(reopened.get(b)).toBe("Second draft");
  });
});
