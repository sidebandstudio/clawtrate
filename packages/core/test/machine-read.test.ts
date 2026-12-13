// The Computer tab's machine read (`client.readMachine`) stays on the gateway it started on: once
// another gateway is chosen, nothing more is asked and nothing read is returned for the task.

import { describe, expect, it } from "vitest";
import { grantingGateway, KEY, openTask, URL_B } from "./client-harness.ts";
import { deferred, helloOk } from "./fake-gateway.ts";

describe("a machine read across a change of gateway (F-147)", () => {
  it("F-147: a read whose probe was still out when another gateway was chosen asks nothing more and is refused", async () => {
    const { client, gateway } = await openTask();
    const probe = deferred<unknown>();
    gateway.handlers["computer.status"] = (params) =>
      (params as { probe?: boolean }).probe ? probe.promise : { configured: false };
    gateway.handlers["config.get"] = () => ({ config: {} });
    gateway.handlers["node.list"] = () => ({ nodes: [] });
    const reading = client.readMachine(KEY, [], true);
    await client.connect({ url: URL_B, token: "t" });
    probe.reject(new Error("gone"));
    await expect(reading).rejects.toThrow("Switched to another gateway.");
    expect(gateway.calls("config.get")).toEqual([]);
    expect(gateway.calls("node.list")).toEqual([]);
    client.stop();
  });
});

describe("Prepare it again keeps what the prepare answered (F-150, #1243)", () => {
  it("F-150: a failed prepare's reason is what the read returns, from the one status request that prepared", async () => {
    const { client, gateway } = await openTask();
    // As the gateway does: a failed prepare retires the desktop, so a plain read after it says
    // only that it isn't available, without the reason.
    gateway.handlers["computer.status"] = (params) =>
      (params as { probe?: boolean }).probe
        ? { configured: true, available: false, error: "The display didn't start." }
        : { configured: true, available: false };
    gateway.handlers["config.get"] = () => ({ config: {} });
    gateway.handlers["node.list"] = () => ({ nodes: [] });
    const facts = await client.readMachine(KEY, [], true);
    expect(facts.desktop).toEqual({ available: false, error: "The display didn't start." });
    expect(gateway.calls("computer.status")).toEqual([{ probe: true }]);
    client.stop();
  });
});

describe("a desktop's reason holds no credential (F-150, #1243)", () => {
  it("F-150: the desktop's reason has every credential this client holds taken out", async () => {
    const { client, gateway } = await openTask();
    // The harness's made-up device token, repeated by the gateway in its reason.
    gateway.handlers["computer.status"] = () => ({
      configured: true,
      available: false,
      error: "The desktop refused device-token for this device.",
    });
    gateway.handlers["config.get"] = () => ({ config: {} });
    gateway.handlers["node.list"] = () => ({ nodes: [] });
    const facts = await client.readMachine(KEY, [], false);
    expect(facts.desktop).toEqual({
      available: false,
      error: "The desktop refused [credential] for this device.",
    });
    client.stop();
  });

  it("F-150: a credential that straddles the reason's 512-character cut shows none of itself", async () => {
    const { client, gateway } = await openTask();
    // The harness's made-up device token, starting before the cut and ending after it.
    gateway.handlers["computer.status"] = () => ({
      configured: true,
      available: false,
      error: `${"a".repeat(506)}device-token was refused.`,
    });
    gateway.handlers["config.get"] = () => ({ config: {} });
    gateway.handlers["node.list"] = () => ({ nodes: [] });
    const facts = await client.readMachine(KEY, [], false);
    expect(facts.desktop?.error).toHaveLength(512);
    expect(facts.desktop?.error).not.toContain("device");
    client.stop();
  });

  it("F-150: a prepare whose status request is rejected is a failed prepare, through the client", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["computer.status"] = () => {
      throw new Error("Request timed out.");
    };
    gateway.handlers["config.get"] = () => ({ config: {} });
    gateway.handlers["node.list"] = () => ({ nodes: [] });
    const facts = await client.readMachine(KEY, [], true);
    expect(facts.desktop?.available).toBe(false);
    expect(facts.desktop?.error).toMatch(/Request timed out\.$/);
    client.stop();
  });
});

describe("no plugin only when the gateway says so (F-141, #1243)", () => {
  const withMethods = (methods: string[] | null) => {
    const gateway = grantingGateway();
    gateway.connectReply = (params) => {
      const hello = helloOk((params as { scopes: string[] }).scopes, "device-token");
      const features = methods === null ? { events: [] } : { methods, events: [] };
      return { ok: true, payload: { ...hello, features } };
    };
    return gateway;
  };

  it("F-141: a hello without a method list leaves the plugin unknown, never absent", async () => {
    const { client } = await openTask({ gateway: withMethods(null) });
    expect(client.state.computer?.plugin ?? null).toBeNull();
    client.stop();
  });

  it("F-141: a hello whose method list lacks the plugin's says it is absent; one that has it, present", async () => {
    const without = await openTask({ gateway: withMethods(["chat.send"]) });
    expect(without.client.state.computer?.plugin).toBe(false);
    without.client.stop();
    const withIt = await openTask({ gateway: withMethods(["clawtrate-computer.tabs"]) });
    expect(withIt.client.state.computer?.plugin).toBe(true);
    withIt.client.stop();
  });
});
