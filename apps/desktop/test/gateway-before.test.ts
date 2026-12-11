// An install that connected to an OpenClaw gateway, as its first launch on the engine reads it from
// a made-up data folder: only the saved connection, never the credentials beside it, and shown once.
import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";

const touched: string[] = [];
vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  const watched =
    <F extends (path: fs.PathLike, ...rest: never[]) => unknown>(call: F) =>
    (path: fs.PathLike, ...rest: never[]) => {
      touched.push(String(path));
      return call(path, ...rest);
    };
  return {
    ...real,
    existsSync: watched(real.existsSync),
    readFileSync: watched(real.readFileSync as never),
    writeFileSync: watched(real.writeFileSync as never),
  };
});

const { markGatewayWelcomeSeen, readGatewayBefore } = await import("../src/host/gateway-before.ts");

/** A data folder as the gateway build left it, with `connection` saved as it saves it. */
function dataFolder(connection?: Record<string, unknown>, files: string[] = []): string {
  const dir = tempDir("gateway-before-");
  fs.mkdirSync(join(dir, "gateway"));
  const settings = connection === undefined ? {} : { connection: JSON.stringify(connection) };
  fs.writeFileSync(join(dir, "gateway", "state.json"), JSON.stringify(settings));
  fs.writeFileSync(join(dir, "gateway", "credentials.bin"), "sealed");
  for (const file of files) fs.writeFileSync(join(dir, file), "{}");
  return dir;
}

afterEach(() => {
  touched.length = 0;
});

describe("the first launch of an install that connected to a gateway", () => {
  it("is the ordinary first run without a saved connection", () => {
    expect(readGatewayBefore(tempDir("gateway-before-"))).toBeNull();
    expect(readGatewayBefore(dataFolder())).toBeNull();
  });

  it("is on this Mac for a loopback address", () => {
    for (const url of ["ws://127.0.0.1:18789", "ws://localhost:18789", "ws://[::1]:18789"])
      expect(readGatewayBefore(dataFolder({ url, token: null }))).toEqual({ at: "here" });
  });

  it("is on this Mac for a local-connect route, or an OpenClaw Clawtrate installed here", () => {
    const url = "wss://studio.tailnet.example";
    expect(readGatewayBefore(dataFolder({ url, token: null, route: "profile" }))).toEqual({
      at: "here",
    });
    expect(readGatewayBefore(dataFolder({ url, token: null }, ["openclaw-install.json"]))).toEqual({
      at: "here",
    });
  });

  it("is the address's host otherwise: a Tailscale name, or an address", () => {
    expect(
      readGatewayBefore(dataFolder({ url: "wss://studio.tailnet.example", token: null })),
    ).toEqual({ at: "host", host: "studio.tailnet.example" });
    expect(
      readGatewayBefore(dataFolder({ url: "ws://[fd7a:115c:a1e0::7]:18789", token: null })),
    ).toEqual({
      at: "host",
      host: "fd7a:115c:a1e0::7",
    });
  });

  it("is the same for a connection disconnected on purpose", () => {
    expect(
      readGatewayBefore(dataFolder({ url: "ws://127.0.0.1:18789", token: null, suspended: true })),
    ).toEqual({ at: "here" });
  });

  it("never opens the credentials, and writes nothing in the gateway's folder", () => {
    const dir = dataFolder({ url: "ws://127.0.0.1:18789", token: null });
    touched.length = 0;
    readGatewayBefore(dir);
    markGatewayWelcomeSeen(dir);
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.filter((path) => path.includes("credentials"))).toEqual([]);
    expect(touched.filter((path) => path.startsWith(join(dir, "gateway", "/")))).toEqual([
      join(dir, "gateway", "state.json"),
    ]);
  });

  it("is shown once", () => {
    const dir = dataFolder({ url: "ws://127.0.0.1:18789", token: null });
    expect(readGatewayBefore(dir)).toEqual({ at: "here" });
    markGatewayWelcomeSeen(dir);
    expect(readGatewayBefore(dir)).toBeNull();
    expect(fs.readdirSync(join(dir, "gateway")).sort()).toEqual(["credentials.bin", "state.json"]);
  });
});
