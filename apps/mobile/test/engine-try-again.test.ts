// Try again after the engine refused the phone, through the app's own engine client: a refused
// client keeps no address, so a plain retry would dial nothing and leave the screen as it was. The
// phone dials the same engine afresh instead, with the key it was let in with. A session the
// engine ended is never dialled again.
import { randomUUID } from "node:crypto";
import { AttachmentStore, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { EngineSocket } from "../../../packages/engine-client/src/index.ts";
import { engineClient } from "../src/engine.ts";

const URL = "wss://garden.example/ws";
const KEY = "owner-key";

/** Every socket the client opened, with the hello it sent on it; each is refused for `reason`. */
function refusing(reason: string) {
  const hellos: Record<string, unknown>[] = [];
  const open = (): EngineSocket => {
    let answered = false;
    const socket: EngineSocket = {
      readyState: 0,
      send: (data: string) => {
        if (answered) return;
        answered = true;
        hellos.push(JSON.parse(data) as Record<string, unknown>);
        queueMicrotask(() => {
          socket.onmessage?.({ data: JSON.stringify({ t: "refused", reason }) } as never);
          (socket as { readyState: number }).readyState = 3;
          socket.onclose?.({ code: 1008, reason: "" } as never);
        });
      },
      close: () => {},
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    queueMicrotask(() => {
      (socket as { readyState: number }).readyState = 1;
      socket.onopen?.({} as never);
    });
    return socket;
  };
  return { open, hellos };
}

function until(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (!pick(store.get())) return;
      stop();
      resolve();
    };
    const stop = store.subscribe(check);
    check();
  });
}

const refusedWith = (code: string) => (state: ClawtrateState) =>
  state.connection.status === "error" && state.connection.error?.code === code;

async function refusedClient(reason: string, code: string, as: Parameters<typeof engineClient>[2]) {
  const engine = refusing(reason);
  const phone = engineClient(engine.open, URL, as, new AttachmentStore({ newId: randomUUID }));
  await phone.client.connect({ url: URL });
  await until(phone.client.store, refusedWith(code));
  return { ...phone, hellos: engine.hellos };
}

describe("Try again on the engine, after it refused the phone", () => {
  it("dials the same engine again on different versions, with the same key", async () => {
    const { session, client, hellos } = await refusedClient("protocol", "PROTOCOL_MISMATCH", {
      credential: KEY,
    });
    expect(hellos).toHaveLength(1);
    const seen: string[] = [];
    const stop = client.store.subscribe(() => seen.push(client.state.connection.status));
    await session.apply({ type: "retry" });
    await until(client.store, () => hellos.length === 2);
    stop();
    expect(seen).toContain("connecting");
    expect(hellos[1]).toEqual(hellos[0]);
    expect(hellos[1]!.credential).toBe(KEY);
    await until(client.store, refusedWith("PROTOCOL_MISMATCH"));
    client.stop();
  });

  it("dials again when the engine refused this app's key", async () => {
    const { session, client, hellos } = await refusedClient("credential", "AUTH_TOKEN_MISMATCH", {
      credential: KEY,
    });
    await session.apply({ type: "retry" });
    await until(client.store, () => hellos.length === 2);
    expect(hellos[1]!.credential).toBe(KEY);
    client.stop();
  });

  it("never dials a session the engine ended", async () => {
    const { session, client, hellos } = await refusedClient("revoked", "DEVICE_SESSION_ENDED", {
      device: { id: "phone-1", token: "phone-token" },
    });
    await session.apply({ type: "retry" }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hellos).toHaveLength(1);
    expect(client.state.connection.error?.code).toBe("DEVICE_SESSION_ENDED");
    client.stop();
  });
});
