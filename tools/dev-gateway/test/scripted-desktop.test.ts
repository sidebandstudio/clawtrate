// The scripted desktop the development gateway's Host Desktop attaches to: an Apple account
// sign-in as a Mac's Screen Sharing gives it, a picture, and a record of the input it received.
import { createCipheriv, createHash, getDiffieHellman } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { devConfig, sandboxProblems } from "../src/cli.ts";
import { padded, startScriptedDesktop } from "../src/scripted-desktop-server.ts";
import { SCREEN_HEIGHT, SCREEN_WIDTH } from "../src/scripted-desktop.ts";

const ACCOUNT = { username: "scripted", password: ["not", "real"].join("-") };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const each of cleanups.splice(0).reverse()) await each();
});

function bytes(socket: Socket) {
  let queue = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => (queue = Buffer.concat([queue, chunk])));
  return async (n: number) => {
    for (let i = 0; queue.length < n; i++) {
      if (i > 200) throw new Error(`waited for ${n} bytes, have ${queue.length}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const out = queue.subarray(0, n);
    queue = queue.subarray(n);
    return out;
  };
}

/** The viewer's side of the sign-in, as the gateway does it. */
async function signIn(socket: Socket, take: (n: number) => Promise<Buffer>, password: string) {
  expect((await take(12)).toString()).toBe("RFB 003.008\n");
  socket.write("RFB 003.008\n");
  expect([...(await take(2))]).toEqual([1, 30]);
  socket.write(Buffer.from([30]));
  const header = await take(4);
  const length = header.readUInt16BE(2);
  const prime = await take(length);
  const serverPublic = await take(length);
  const dh = getDiffieHellman("modp2");
  expect(dh.getPrime().equals(prime)).toBe(true);
  dh.generateKeys();
  const key = createHash("md5")
    .update(padded(dh.computeSecret(serverPublic), length))
    .digest();
  const block = Buffer.alloc(128);
  Buffer.from(ACCOUNT.username).copy(block, 0);
  Buffer.from(password).copy(block, 64);
  const cipher = createCipheriv("aes-128-ecb", key, null).setAutoPadding(false);
  socket.write(
    Buffer.concat([cipher.update(block), cipher.final(), padded(dh.getPublicKey(), length)]),
  );
  return (await take(4)).readUInt32BE(0);
}

describe("the scripted desktop", () => {
  it("signs in with the account, draws its picture and records the input", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scripted-desktop-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const record = join(dir, "input.jsonl");
    const desktop = await startScriptedDesktop({ port: 0, account: ACCOUNT, record });
    cleanups.push(() => desktop.close());
    const socket = connect(desktop.port, "127.0.0.1");
    cleanups.push(() => void socket.destroy());
    const take = bytes(socket);
    expect(await signIn(socket, take, ACCOUNT.password)).toBe(0);
    socket.write(Buffer.from([1]));
    const init = await take(24);
    expect([init.readUInt16BE(0), init.readUInt16BE(2)]).toEqual([SCREEN_WIDTH, SCREEN_HEIGHT]);
    await take(init.readUInt32BE(20));
    socket.write(Buffer.from([3, 0, 0, 0, 0, 0, 0, 10, 0, 10]));
    const update = await take(16);
    expect(update.readUInt16BE(2)).toBe(1);
    await take(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
    socket.write(Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61, 5, 1, 0, 10, 0, 20]));
    await expect
      .poll(() =>
        readFileSync(record, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      )
      .toEqual([
        { kind: "key", down: true, keysym: 0x61 },
        { kind: "pointer", buttons: 1, x: 10, y: 20 },
      ]);
  });

  it("refuses a wrong password, and never takes Screen Sharing's port", async () => {
    const desktop = await startScriptedDesktop({ port: 0, account: ACCOUNT, record: "/dev/null" });
    cleanups.push(() => desktop.close());
    const socket = connect(desktop.port, "127.0.0.1");
    cleanups.push(() => void socket.destroy());
    expect(await signIn(socket, bytes(socket), "wrong")).toBe(1);
    await expect(
      startScriptedDesktop({ port: 5900, account: ACCOUNT, record: "/dev/null" }),
    ).rejects.toThrow(/never takes it/);
  });

  it("is the only screen a development gateway's Host Desktop can attach to", () => {
    const config = devConfig("token", { gatewayPort: 19220, providerPort: 19230 }, "/state");
    expect(config.desktop).toEqual({ host: { enabled: false, port: 19229 } });
    expect(devConfig("token").desktop.host.port).not.toBe(5900);
  });

  it("lets the app switch Host Desktop on, and never its port", () => {
    const ports = { gatewayPort: 19220, providerPort: 19230 };
    const config = devConfig("token", ports, "/state");
    const on = { ...config, desktop: { host: { enabled: true, port: 19229 } } };
    expect(sandboxProblems(on, ports, "/state")).toEqual([]);
    const screenSharing = { ...config, desktop: { host: { enabled: true, port: 5900 } } };
    expect(sandboxProblems(screenSharing, ports, "/state")).toEqual([
      "desktop.host.port must be 19229, found 5900",
    ]);
  });
});
