// F-508: a pasted setup code is read, held and used only by the desktop's own host: the web
// host refuses its three commands outright, before its session sees them.

import { createStore, initialState } from "@clawtrate/core";
import { createEngineSession, type EngineClient } from "@clawtrate/engine-client";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { until } from "../../../packages/core/test/fake-gateway.ts";
import {
  ACCESS_COOKIE,
  NO_SETUP_CODES_HERE,
  startWebHost,
  type WebHostOptions,
} from "../src/web-host/server.ts";

describe("F-508: the web host refuses all three", () => {
  it("in a browser, no setup code is read, connected with or cancelled", async () => {
    const asked: string[] = [];
    const staticDir = tempDir("clawtrate-static-");
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Clawtrate</title>");
    const store = createStore(initialState);
    const runtime: WebHostOptions["runtime"] = {
      client: {
        store,
        get state() {
          return store.get();
        },
      } as unknown as WebHostOptions["runtime"]["client"],
      info: { kind: "web", version: "test", devGateway: null },
      policy: {},
      // Whatever reaches the session is recorded: none of the three may.
      session: (policy) => {
        const session = createEngineSession(runtime.client as unknown as EngineClient, policy);
        return {
          ...session,
          apply: (command) => (asked.push(command.type), session.apply(command)),
        };
      },
    };
    const token = "test-access-token";
    const host = startWebHost({
      runtime,
      staticDir,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((resolve) => host.server.once("listening", resolve));
    const base = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
    const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
      headers: { cookie: `${ACCESS_COOKIE}=${token}`, origin: base },
    });
    const results = new Map<string, { ok: boolean; error?: string }>();
    socket.on("message", (data) => {
      const message = JSON.parse(String(data)) as { type: string; id?: string; ok?: boolean };
      if (message.type === "result" && message.id)
        results.set(message.id, message as { ok: boolean; error?: string });
    });
    await new Promise((resolve) => socket.once("open", resolve));
    const commands = [
      { type: "setupReadCode", text: "a pasted code" },
      { type: "setupConnectCode", readId: "read-1" },
      { type: "setupCancelCode" },
    ];
    commands.forEach((command, index) =>
      socket.send(JSON.stringify({ type: "command", id: `c${index}`, command })),
    );
    await until(() => results.size === commands.length);
    for (const [, result] of results)
      expect(result).toEqual({
        type: "result",
        id: expect.any(String),
        ok: false,
        error: NO_SETUP_CODES_HERE,
      });
    expect(asked).toEqual([]);
    socket.close();
    host.close();
  });
});
