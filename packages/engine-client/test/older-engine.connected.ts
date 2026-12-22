// This app's own engine client against a released engine, run from that release's own sources as
// `older-clients-prepare.sh` makes them ready: a device joins with a code on its second hello,
// said the old way with the same code, and connects again with its session refused nowhere.
// Run with the released clients' check (`vitest.older-clients.config.ts`), which says how.
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ENGINE_PROTOCOL } from "@clawtrate/engine/wire";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  createEngineClient,
  type EngineClientOptions,
  type EngineSocket,
  type PairedDevice,
} from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SECRET = "owner-secret-3b7e-40c1-9a5d-62f8-1e0c";
/** The newest release pinned for the released clients' check. */
const [NEWEST] = JSON.parse(
  readFileSync(join(ROOT, "packages/engine/test/older-releases.json"), "utf8"),
) as { commit: string }[];
/** What the engine runs on, of the release's own packages. */
const PACKAGES = ["agents", "engine", "import"];

/** Starts the engine of `commit`, from its prepared sources, with the scripted agent; its port. */
async function olderEngine(commit: string): Promise<number> {
  const prepared = process.env.CLAWTRATE_OLDER_CLIENTS;
  if (prepared === undefined) {
    throw new Error("Set CLAWTRATE_OLDER_CLIENTS to the folder older-clients-prepare.sh made.");
  }
  const from = join(prepared, commit);
  const head = existsSync(from)
    ? execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    : null;
  if (head !== commit) throw new Error(`${commit} is not prepared in ${prepared}.`);
  const dir = tempDir("older-engine-");
  for (const name of PACKAGES) {
    cpSync(join(from, "packages", name), join(dir, "packages", name), { recursive: true });
  }
  // Each package finds the release's own packages by name, and the outside ones as installed here.
  for (const name of PACKAGES) {
    const manifest = JSON.parse(
      readFileSync(join(dir, "packages", name, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      const to = dependency.startsWith("@clawtrate/")
        ? join(dir, "packages", dependency.slice("@clawtrate/".length))
        : realpathSync(join(ROOT, "packages", name, "node_modules", dependency));
      const at = join(dir, "packages", name, "node_modules", dependency);
      mkdirSync(dirname(at), { recursive: true });
      symlinkSync(to, at);
    }
  }
  writeFileSync(
    join(dir, "engine.mjs"),
    `import { ScriptedAgent } from "./packages/agents/src/index.ts";
import { startEngine } from "./packages/engine/src/start.ts";
const [home, ownerSecret] = process.argv.slice(2);
const agents = new Map([["codex", new ScriptedAgent({ turns: [] })]]);
const engine = await startEngine({ home, ownerSecret, agents, env: {} });
console.log(JSON.stringify({ port: engine.port }));
process.stdin.on("end", () => void engine.close().then(() => process.exit(0)));
process.stdin.resume();
`,
  );
  const child = spawn(process.execPath, [join(dir, "engine.mjs"), join(dir, "home"), SECRET], {
    cwd: dir,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (data) => (errors += String(data)));
  onTestFinished(() => void child.kill());
  const [line] = await Promise.race([
    new Promise<string[]>((resolve) =>
      createInterface({ input: child.stdout }).once("line", (text) => resolve([text])),
    ),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`The released engine didn't start. ${errors}`)), 60_000),
    ),
  ]);
  return (JSON.parse(line!) as { port: number }).port;
}

/** A client of this app's, and every frame each of its sockets sent and was sent. */
function app(port: number, way: object) {
  const sockets: { sent: Record<string, unknown>[]; got: Record<string, unknown>[] }[] = [];
  const client = createEngineClient({
    ...(way as EngineClientOptions),
    open(url: string) {
      const socket = new WebSocket(url);
      const seen = { sent: [] as Record<string, unknown>[], got: [] as Record<string, unknown>[] };
      sockets.push(seen);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        seen.sent.push(JSON.parse(data) as Record<string, unknown>);
        send(data);
      }) as typeof socket.send;
      socket.on("message", (data) => seen.got.push(JSON.parse(String(data)) as never));
      return socket as unknown as EngineSocket;
    },
  });
  onTestFinished(() => client.stop());
  void client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  return { client, sockets };
}

const connected = (client: ReturnType<typeof createEngineClient>) =>
  vi.waitFor(() => expect(client.state.connection.status).toBe("connected"), {
    timeout: 20_000,
  });

it("#4124: a new app joins a released engine on its second hello with the same code, and connects again with no hello refused", async () => {
  const port = await olderEngine(NEWEST!.commit);
  const owner = app(port, { credential: SECRET });
  await connected(owner.client);
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };

  let paired: PairedDevice | null = null;
  const joining = app(port, {
    pair: { code, name: "Studio" },
    onPaired: (device: PairedDevice) => (paired = device),
    waits: true,
    here: true,
  });
  await connected(joining.client);
  expect(joining.sockets).toHaveLength(2);
  expect(joining.sockets[0]!.sent[0]).toMatchObject({ waits: true, here: true });
  expect(joining.sockets[0]!.got).toEqual([{ t: "refused", reason: "malformed" }]);
  expect(joining.sockets[1]!.sent[0]).toEqual({
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    pair: { code, name: "Studio" },
  });
  expect(paired).not.toBeNull();

  const again = app(port, { device: paired!, here: true });
  await connected(again.client);
  await vi.waitFor(() =>
    expect(again.sockets[0]!.got).toContainEqual({
      t: "answer",
      id: "device-here",
      ok: false,
      reason: "unknown call",
    }),
  );
  expect(again.sockets).toHaveLength(1);
  expect(again.client.state.connection.status).toBe("connected");
  const refused = [...joining.sockets.slice(1), ...again.sockets].flatMap(({ got }) =>
    got.filter((frame) => frame.t === "refused"),
  );
  expect(refused).toEqual([]);
});
