// F-506: Connect a phone against a development gateway of this file's own (docs/design/setup.md
// §12). The desktop is the desktop app's runtime with secure storage (the test's own box, never
// the Keychain), paired with full control through a TLS proxy of the test's own, and the host's
// part is the real SetupController with its dialog answered here. Nothing here drives the
// interface: the screens are the visual checks'.
//
// A development gateway listens only on loopback, so first it makes no code. Then the instance
// is given a made-up plain local address with its own CLI (`gateway.remote.url`, which a gateway in
// local mode only names in its codes), and no code is shown: Clawtrate's phone refuses one. Then
// that address is removed and a made-up encrypted public origin set, and the gateway makes limited
// codes; once the desktop's connection drops and it reconnects to the same gateway, a stamp read
// on the earlier connection makes no code and reads no use. The
// phone is Clawtrate's core client in this process, redeeming the code; every development
// instance keeps local auto-approval off, so its request waits as one from a phone does, and the
// desktop approves it by the phone's own code. A device that says it is OpenClaw's own phone app
// is let in by a code alone; the screen's own steps, driven here against the desktop's client in
// the order the gateway's news comes, end on the code used, and Remove it removes that device.
//
// No code is printed or written anywhere: the test reads it in memory only, and compares it only
// as a boolean it computes, never as a matcher's argument. Across cases only a setup id is kept.
import { expect, test } from "@playwright/test";
import {
  randomBytes,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { ClawtrateClient } from "../packages/core/src/client.ts";
import { createNodeHost, type SecretBox } from "../packages/core/src/node/index.ts";
import type { PhoneCode, PhoneCodeRead } from "../packages/core/src/phone-code.ts";
import { gatewayStamp, type PhoneStamp } from "../packages/core/src/types.ts";
import { startHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { SetupController, type Confirmation } from "../apps/desktop/src/setup/controller.ts";
import {
  followedOf,
  followPhoneCode,
  phoneScreenAfter,
  stillLive,
  type PhoneEvent,
  type PhoneScreen,
} from "../packages/ui/src/phone-screen.ts";
import { instancePorts, openInstance, readDevConnection } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { newRunId, ownIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { devGateway, FORBIDDEN_PORTS, listInstances, resetInstance } from "./global-setup.ts";
import { protectedGateway } from "./protected-gateway.ts";
import "./protected-gateway-preload.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");
const record: RunRecord = {
  run: randomBytes(4).toString("hex"),
  runner: { pid: process.pid, identity: "" },
  instances: [],
  host: null,
  dirs: [],
};
const PHONE = `e2e-${record.run}-phone`;
/** Made up: the address the instance says it has, which nothing here dials. */
const ORIGIN = "https://phone.clawtrate.test";
/** Made up: a plain local-network address, which Clawtrate's phone refuses. Nothing dials it. */
const PLAIN_ADDRESS = "ws://phone-lan.local:18888";

const flip = (bytes: Uint8Array) => Uint8Array.from(bytes, (byte) => byte ^ 0x5a);
const box: SecretBox = {
  available: async () => true,
  encrypt: async (text) => flip(new TextEncoder().encode(text)),
  decrypt: async (data) => new TextDecoder().decode(flip(data)),
};

type Device = { deviceId: string; requestId?: string; displayName?: string };
async function devices(): Promise<{ pending: Device[]; paired: Device[] }> {
  const result = await openInstance(PHONE).runner.run(["devices", "list", "--json"]);
  if (result.status !== 0) throw new Error(`devices list exited ${result.status}`);
  const listed = parseJsonOutput<{ pending?: Device[]; paired?: Device[] }>(result.stdout);
  return { pending: listed.pending ?? [], paired: listed.paired ?? [] };
}

let desktop: ClawtrateClient;
let setup: SetupController;
let proxy: Awaited<ReturnType<typeof protectedGateway>>;
const asked: Confirmation[] = [];
const clients: ClawtrateClient[] = [];

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dir);
  saveRecord(RECORDS, record);
  return dir;
}

/** The code's bootstrap token and expiry, read in memory from the code, never kept. */
const payloadOf = (code: PhoneCode) =>
  JSON.parse(Buffer.from(code.text, "base64url").toString("utf8")) as {
    url: string;
    bootstrapToken: string;
    expiresAtMs: number;
  };

/** A phone: Clawtrate's own client, as what it is, redeeming the code at the gateway's port. */
async function phoneWith(code: PhoneCode, name: string): Promise<ClawtrateClient> {
  const client = new ClawtrateClient(
    createNodeHost({
      dataDir: dataDir(),
      client: { displayName: name, version: "0.0.0", platform: "ios" },
    }),
  );
  clients.push(client);
  await client.start({ resume: false });
  const { bootstrapToken, expiresAtMs } = payloadOf(code);
  const port = instancePorts(openInstance(PHONE)).gatewayPort;
  void client.connectWithSetupCode({ url: `ws://127.0.0.1:${port}`, bootstrapToken, expiresAtMs });
  return client;
}

/**
 * Admin on a connection that has named its gateway, as the screen offers a code (`phoneOffered`):
 * each hello reads the gateway's identity anew, and a code asked for before it is refused (#1746).
 */
const offered = () =>
  desktop.state.connection.canAdmin && desktop.state.connection.gatewayId !== null;

/** The desktop's connection as a screen reads it: gateway, target and hello. */
const stampNow = (): PhoneStamp => ({
  ...gatewayStamp(desktop.state.connection),
  hello: desktop.state.connection.hello,
});

/** Whether a read says the code was used (the use itself is only named fields, never compared whole). */
const usedIn = (read: PhoneCodeRead) => read.kind === "read" && read.use.used;

/**
 * Connect a phone's screen as the desktop's view runs it, showing `code`: its own steps, told at
 * each change of the client's state whether the connection is still the one it was opened on and
 * how many approvals the client knows of, and following the code's use on that connection.
 * `kinds` keeps each screen it passed through, in order.
 */
function screenWith(code: PhoneCode) {
  const stamp = stampNow();
  let screen: PhoneScreen = phoneScreenAfter(
    { kind: "asking" },
    {
      kind: "answer",
      answer: { kind: "made", code },
      approvals: desktop.state.deviceRequests?.approvals ?? 0,
    },
  );
  const kinds: string[] = [screen.kind];
  let following: string | null = null;
  let stop: (() => void) | null = null;
  const sync = () => {
    const followed = followedOf(screen);
    if ((followed?.setupId ?? null) === following) return;
    stop?.();
    stop = null;
    following = followed?.setupId ?? null;
    if (followed)
      stop = followPhoneCode(
        (setupId, on) => desktop.readPhoneCodeUse(setupId, on),
        followed,
        stamp,
        tell,
      );
  };
  const tell = (event: PhoneEvent) => {
    screen = phoneScreenAfter(screen, event);
    if (kinds.at(-1) !== screen.kind) kinds.push(screen.kind);
    sync();
  };
  sync();
  const unsubscribe = desktop.store.subscribe(() => {
    const { connection, deviceRequests } = desktop.state;
    if (followedOf(screen) === null) return;
    tell(
      stillLive(stamp, connection)
        ? { kind: "approvals", count: deviceRequests?.approvals ?? 0 }
        : { kind: "gone" },
    );
  });
  return {
    stamp,
    kinds,
    get screen() {
      return screen;
    },
    end() {
      unsubscribe();
      stop?.();
    },
  };
}

async function makeCode() {
  const answer = await setup.phoneCode(stampNow());
  if (answer.kind !== "made") throw new Error(`no code: ${answer.kind}`);
  return answer.code;
}

/** Drop the desktop's connection at the test's own proxy, and wait for its next hello. */
async function dropAndReconnect() {
  const before = desktop.state.connection.hello;
  proxy.drop();
  await expect
    .poll(() => offered() && desktop.state.connection.hello > before, {
      timeout: 60_000,
    })
    .toBe(true);
}

/** Change the instance's settings with its own CLI; the gateway restarts if it must. */
async function config(...args: string[]) {
  const changed = await openInstance(PHONE).runner.run(["config", ...args]);
  expect(changed.status).toBe(0);
}

type Answer = Awaited<ReturnType<SetupController["phoneCode"]>>;

/**
 * Ask for a code until the gateway, having taken its new setting, gives an answer of `kind`, on a
 * live connection; the answer's kind alone is compared, never the answer.
 */
async function answerOf(kind: Answer["kind"]): Promise<Answer> {
  let last: Answer | null = null;
  await expect
    .poll(
      async () => {
        if (!offered()) return "waiting";
        const answer = await setup.phoneCode(stampNow()).catch(() => null);
        if (answer?.kind === kind) last = answer;
        return last ? kind : (answer?.kind ?? "waiting");
      },
      { timeout: 120_000, intervals: [2000] },
    )
    .toBe(kind);
  return last!;
}

/** The setup id of the first code a phone redeemed by request: its use is never reported. */
let requestedSetupId: string | null = null;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(480_000);
  record.runner.identity = ownIdentity();
  const runId = newRunId();
  record.instances.push({ name: PHONE, runId });
  saveRecord(RECORDS, record);
  process.stdout.write(devGateway(PHONE, "start", "--run-id", runId, "--no-seed"));
  const mine = listInstances().find((row) => row.name === PHONE);
  if (!mine?.gatewayRunning) throw new Error(`instance ${PHONE} is not running`);
  for (const port of [mine.gatewayPort, mine.providerPort])
    if (port === null || FORBIDDEN_PORTS.includes(port))
      throw new Error(`instance ${PHONE} is on port ${port}, which e2e never uses`);
  // The desktop, with full control through a protected address, approved once by the owner.
  const { token } = readDevConnection(openInstance(PHONE).connectionFile)!;
  proxy = await protectedGateway(instancePorts(openInstance(PHONE)).gatewayPort);
  setDefaultCACertificates([
    ...getCACertificates("default"),
    readFileSync(proxy.env.NODE_EXTRA_CA_CERTS, "utf8"),
  ]);
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate phone check",
    version: "0.2.0",
    dataDir: dataDir(),
    secretBox: box,
    devGateway: null,
    resume: false,
  });
  desktop = runtime.client;
  await desktop.connect({ url: proxy.url, token });
  await expect
    .poll(
      async () => {
        const id = desktop.state.connection.deviceId;
        for (const row of (await devices()).pending)
          if (row.deviceId === id && row.requestId)
            await openInstance(PHONE).runner.run(["devices", "approve", row.requestId]);
        return offered();
      },
      { timeout: 90_000, intervals: [1000] },
    )
    .toBe(true);
  setup = new SetupController({
    client: desktop,
    open: () => Promise.reject(new Error("no look in this check")),
    stopPrograms: () => {},
    confirm: async (confirmation) => (asked.push(confirmation), true),
  });
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  for (const client of clients) client.stop();
  desktop?.stop();
  setDefaultCACertificates(getCACertificates("default"));
  await proxy?.close();
  const problems = cleanUp(RECORDS, record, resetInstance);
  expect(problems).toEqual([]);
});

test("F-506: a gateway that listens only on loopback makes no code; the host asked first", async () => {
  // The answer's kind alone: a whole answer is never a matcher's argument.
  expect((await setup.phoneCode(stampNow())).kind).toBe("loopback");
  expect(asked.map((each) => each.message)).toEqual([
    `Make a code to connect a phone to ${new URL(proxy.url).host}?`,
  ]);
});

test("F-506: a plain local address gives no code that Clawtrate's phone would refuse", async () => {
  test.setTimeout(240_000);
  await config("set", "gateway.remote.url", PLAIN_ADDRESS);
  // The gateway takes its new setting, restarting if it must; the desktop reconnects by itself.
  await answerOf("unusable-address");
});

test("F-506: with an encrypted address, the gateway makes a limited code, and a phone's request is approved here by its own code", async () => {
  test.setTimeout(240_000);
  await config("unset", "gateway.remote.url");
  await config("set", "gateway.publicOrigin", ORIGIN);
  const answer = await answerOf("made");
  const made = (answer as Extract<Answer, { kind: "made" }>).code;
  // A code belongs to one connection: after a drop and a reconnect to the same gateway, the stamp
  // of the earlier connection makes none and reads nothing.
  const before = stampNow();
  await dropAndReconnect();
  expect(desktop.state.connection.hello > before.hello).toBe(true);
  const madeBefore = asked.length;
  expect((await setup.phoneCode(before)).kind).toBe("ended");
  expect(asked.length).toBe(madeBefore);
  expect((await desktop.readPhoneCodeUse(made.setupId, before)).kind).toBe("ended");
  expect(made.address).toEqual({ kind: "encrypted", host: "phone.clawtrate.test" });
  // What the screen says of the code is what the code itself says (compared as booleans).
  const inside = payloadOf(made);
  expect(new URL(inside.url).hostname === made.address.host).toBe(true);
  expect(inside.expiresAtMs === made.expiresAtMs).toBe(true);
  expect(made.qr === JSON.stringify({ setupCode: made.text, access: "limited" })).toBe(true);
  const life = made.expiresAtMs - Date.now();
  expect(life).toBeGreaterThan(500_000);
  expect(life).toBeLessThanOrEqual(600_000);
  // Kept nowhere: not in the desktop's state.
  const state = JSON.stringify(desktop.state);
  expect(state.includes(made.text)).toBe(false);
  expect(state.includes(payloadOf(made).bootstrapToken)).toBe(false);

  const phone = await phoneWith(made, "Pat's phone");
  await expect
    .poll(() => phone.state.connection.pairing?.code ?? null, { timeout: 30_000 })
    .toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  const shown = phone.state.connection.pairing!.code!;
  await expect
    .poll(
      () => desktop.state.deviceRequests?.requests.find((r) => r.name === "Pat's phone") ?? null,
      {
        timeout: 30_000,
      },
    )
    .not.toBeNull();
  const request = desktop.state.deviceRequests!.requests.find((r) => r.name === "Pat's phone")!;
  expect(request.roles).toEqual(["operator"]);
  expect(request.choices).toContain(shown);
  const decision = await desktop.approveDevice(
    request.requestId,
    shown,
    request.scopes,
    desktop.state.deviceRequests!.listedOn,
    gatewayStamp(desktop.state.connection),
  );
  expect(decision.kind).toBe("approved");
  await expect.poll(() => phone.state.connection.status, { timeout: 60_000 }).toBe("connected");
  // Approved through a request, the code is not reported used: the gateway says nothing of it, so
  // the screen takes the code off when any approval is made.
  expect(usedIn(await desktop.readPhoneCodeUse(made.setupId, stampNow()))).toBe(false);
  requestedSetupId = made.setupId;

  // The same code, a second time: refused.
  const second = await phoneWith(made, "Another phone");
  await expect
    .poll(() => second.state.connection.error?.code ?? null, { timeout: 30_000 })
    .toBe("AUTH_BOOTSTRAP_TOKEN_INVALID");
});

test("F-506: a code that let a device in by itself is reported used, with its name, and Remove it ends that device", async () => {
  test.setTimeout(180_000);
  const made = await makeCode();
  // The screen shows the code while the device comes in.
  const view = screenWith(made);
  const requireFromTool = createRequire(
    join(import.meta.dirname, "../tools/dev-gateway/package.json"),
  );
  const { GatewayClient } = (await import(
    pathToFileURL(requireFromTool.resolve("@openclaw/gateway-client")).href
  )) as {
    GatewayClient: new (options: Record<string, unknown>) => {
      start(): void;
      stopAndWait(): Promise<void>;
    };
  };
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const deviceId = createHash("sha256").update(raw).digest("hex");
  const port = instancePorts(openInstance(PHONE)).gatewayPort;
  // A device that says it is OpenClaw's own phone app: the code alone lets it in.
  const outcome = await new Promise<string>((resolve) => {
    const client = new GatewayClient({
      url: `ws://127.0.0.1:${port}`,
      bootstrapToken: payloadOf(made).bootstrapToken,
      clientName: "openclaw-ios",
      mode: "node",
      clientDisplayName: "Spare tablet",
      clientVersion: "0.0.0",
      platform: "iOS 18.0",
      deviceFamily: "iPhone",
      role: "node",
      scopes: [],
      caps: [],
      minProtocol: 4,
      maxProtocol: 4,
      deviceIdentity: {
        deviceId,
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      },
      hostDeps: {
        signDevicePayload: (pem: string, payload: string) =>
          sign(null, Buffer.from(payload), createPrivateKey(pem)).toString("base64url"),
        publicKeyRawBase64UrlFromPem: (pem: string) =>
          createPublicKey(pem)
            .export({ type: "spki", format: "der" })
            .subarray(-32)
            .toString("base64url"),
        loadDeviceAuthToken: () => undefined,
        storeDeviceAuthToken: () => {},
        clearDeviceAuthToken: () => {},
      },
      onHelloOk: () => {
        void client.stopAndWait().catch(() => {});
        resolve("hello");
      },
      onConnectError: (error: Error & { code?: unknown }) => {
        void client.stopAndWait().catch(() => {});
        // The kind alone: the gateway's words may echo what it was sent.
        resolve(`refused: ${typeof error.code === "string" ? error.code : "unknown"}`);
      },
    });
    client.start();
  });
  expect(outcome).toBe("hello");
  // Whichever comes first, the gateway's news of the approval or the read of the code's use, the
  // screen ends on the code used, naming the device, with Remove it.
  await expect.poll(() => view.screen.kind, { timeout: 30_000 }).toBe("used");
  view.end();
  process.stdout.write(`screens: ${view.kinds.join(" > ")}\n`);
  const shown = view.screen as Extract<PhoneScreen, { kind: "used" }>;
  const { stamp, use } = { stamp: view.stamp, use: shown.use };
  // Named fields that are not secret.
  expect(shown.setupId).toBe(made.setupId);
  expect(use.deviceId === deviceId).toBe(true);
  expect(use.name).toBe("Spare tablet");
  expect(use.uncertain).toBe(false);
  // The answer names this code: the earlier code, redeemed by request, is still not reported used.
  expect(usedIn(await desktop.readPhoneCodeUse(requestedSetupId!, stamp))).toBe(false);
  expect((await devices()).paired.some((row) => row.deviceId === deviceId)).toBe(true);
  // Remove it: not for another code than the one that let it in, then exactly that device, on the
  // connection the code came from.
  expect((await desktop.removePhoneCodeDevice(requestedSetupId!, deviceId, stamp)).kind).toBe(
    "failed",
  );
  expect((await devices()).paired.some((row) => row.deviceId === deviceId)).toBe(true);
  // Remove it, as the used screen's button sends it.
  expect((await desktop.removePhoneCodeDevice(shown.setupId, use.deviceId, stamp)).kind).toBe(
    "removed",
  );
  expect((await devices()).paired.some((row) => row.deviceId === deviceId)).toBe(false);
});

test("F-506: a device approved elsewhere while a code is shown is learned of by the desktop", async () => {
  test.setTimeout(180_000);
  const made = await makeCode();
  const approvals = desktop.state.deviceRequests?.approvals ?? 0;
  const phone = await phoneWith(made, "Elsewhere phone");
  await expect
    .poll(() => phone.state.connection.pairing?.code ?? null, { timeout: 30_000 })
    .not.toBeNull();
  // Approved by the gateway's own command line, not from this desktop.
  await expect
    .poll(
      async () => {
        const waiting = (await devices()).pending.find(
          (row) => row.displayName === "Elsewhere phone",
        );
        if (waiting?.requestId)
          await openInstance(PHONE).runner.run(["devices", "approve", waiting.requestId]);
        return desktop.state.deviceRequests?.approvals ?? 0;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBeGreaterThan(approvals);
  // The gateway still says nothing of the code itself: only the approval tells the screen.
  expect(usedIn(await desktop.readPhoneCodeUse(made.setupId, stampNow()))).toBe(false);
});

test("F-506: the page and the connection are checked as each request leaves", async () => {
  test.setTimeout(180_000);
  // A page that leaves while the dialog is open: nothing is asked of the gateway.
  let here = true;
  const leaving = new SetupController({
    client: desktop,
    open: () => Promise.reject(new Error("no look in this check")),
    stopPrograms: () => {},
    confirm: async () => ((here = false), true),
  });
  expect((await leaving.phoneCode(stampNow(), () => here)).kind).toBe("gone");
  // A connection replaced while the dialog is open: nothing is made on the new one.
  const replacing = new SetupController({
    client: desktop,
    open: () => Promise.reject(new Error("no look in this check")),
    stopPrograms: () => {},
    confirm: async () => (await dropAndReconnect(), true),
  });
  expect((await replacing.phoneCode(stampNow(), () => true)).kind).toBe("ended");
  // A page gone before a read is sent: nothing is read.
  expect((await desktop.readPhoneCodeUse("setup-1", stampNow(), () => false)).kind).toBe("gone");
});
