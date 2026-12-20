import type { BridgeSession } from "../packages/core/src/index.ts";
import type { Engine } from "../packages/engine/src/index.ts";
import {
  createEngineClient,
  createEngineSession,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";

/** Until the caller has the close handle, a setup failure must release the machine here. */
export async function startMachine(
  engine: Engine,
  secret: string,
  waitForConnection: (owner: EngineClient) => Promise<void>,
  seed: (owner: EngineClient, session: BridgeSession) => Promise<void>,
) {
  let owner: EngineClient | undefined;
  let session: BridgeSession | undefined;
  async function close() {
    try {
      session?.dispose();
    } finally {
      try {
        owner?.stop();
      } finally {
        await engine.close();
      }
    }
  }

  try {
    owner = createEngineClient({
      credential: secret,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await waitForConnection(owner);
    session = createEngineSession(owner);
    await seed(owner, session);
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    return { port: engine.port, code, close };
  } catch (error) {
    // A second failure while closing must not hide the step that failed.
    await close().catch(() => {});
    throw error;
  }
}
