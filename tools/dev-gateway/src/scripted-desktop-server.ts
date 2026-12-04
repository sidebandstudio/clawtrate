// The scripted desktop (`scripted-desktop.ts`) on a loopback TCP port, for a development
// gateway's Host Desktop (`desktop.host.port`, set to the instance's own `DESKTOP_PORT_OFFSET`
// port in every config the tool writes). It signs viewers in as real servers do: with an Apple
// account name and password (RFB security type 30, as a Mac's Screen Sharing offers), which the
// gateway does, or with a VNC password alone (type 2), which the app does. The keys and pointer events it receives
// are appended to `record`, one JSON line each. Development and tests only; never shipped.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  getDiffieHellman,
  randomBytes,
} from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { desktopSession, type DesktopInput, type DesktopSession } from "./scripted-desktop.ts";

/** The port this tool never serves on: a Mac's own Screen Sharing. */
const SCREEN_SHARING_PORT = 5900;
const ARD = 30;

export type ScriptedDesktop = { port: number; close(): Promise<void> };

const refuse = (socket: Socket) => {
  const reason = Buffer.from("Authentication failed");
  const failed = Buffer.alloc(8);
  failed.writeUInt32BE(1, 0);
  failed.writeUInt32BE(reason.length, 4);
  socket.end(Buffer.concat([failed, reason]));
};

/** The VNC password's answer to `challenge`: the password, bits reversed, as its DES key. */
function passwordAnswer(password: string, challenge: Buffer): Buffer {
  const key = Buffer.alloc(8);
  Buffer.from(password, "utf8").copy(key, 0, 0, 8);
  for (let i = 0; i < 8; i++) {
    let byte = key[i]!;
    let reversed = 0;
    for (let b = 0; b < 8; b++) {
      reversed = (reversed << 1) | (byte & 1);
      byte >>= 1;
    }
    key[i] = reversed;
  }
  const cipher = createCipheriv("des-ede", Buffer.concat([key, key]), null).setAutoPadding(false);
  return Buffer.concat([cipher.update(challenge), cipher.final()]);
}

/** A byte queue read in exact amounts, for the sign-in before the session takes over. */
function reader(socket: Socket) {
  let queue = Buffer.alloc(0);
  let wake: (() => void) | null = null;
  let ended = false;
  const onData = (chunk: Buffer) => {
    queue = Buffer.concat([queue, chunk]);
    wake?.();
  };
  socket.on("data", onData);
  socket.once("close", () => {
    ended = true;
    wake?.();
  });
  return {
    async take(n: number): Promise<Buffer> {
      while (queue.length < n) {
        if (ended) throw new Error("closed");
        await new Promise<void>((resolve) => (wake = resolve));
        wake = null;
      }
      const out = queue.subarray(0, n);
      queue = queue.subarray(n);
      return out;
    },
    /** The session reads from here on: what is left, and no more through this queue. */
    detach(): Buffer {
      socket.off("data", onData);
      const rest = queue;
      queue = Buffer.alloc(0);
      return rest;
    },
  };
}

export const padded = (value: Buffer, length: number) =>
  value.length >= length
    ? value.subarray(value.length - length)
    : Buffer.concat([Buffer.alloc(length - value.length), value]);
const cString = (bytes: Buffer) => {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end < 0 ? bytes.length : end).toString("utf8");
};

/** Apple's account sign-in, server side: Diffie-Hellman, then the AES-128 block of name and password. */
async function signIn(socket: Socket, read: ReturnType<typeof reader>, account: Account) {
  socket.write("RFB 003.008\n");
  await read.take(12);
  socket.write(Buffer.from([1, ARD]));
  if ((await read.take(1))[0] !== ARD) throw new Error("no sign-in chosen");
  const dh = getDiffieHellman("modp2");
  dh.generateKeys();
  const prime = dh.getPrime();
  const length = prime.length;
  socket.write(
    Buffer.concat([
      Buffer.from([0, 2, length >> 8, length & 0xff]),
      prime,
      padded(dh.getPublicKey(), length),
    ]),
  );
  const answer = await read.take(128 + length);
  const shared = padded(dh.computeSecret(answer.subarray(128)), length);
  const key = createHash("md5").update(shared).digest();
  const decipher = createDecipheriv("aes-128-ecb", key, null).setAutoPadding(false);
  const block = Buffer.concat([decipher.update(answer.subarray(0, 128)), decipher.final()]);
  const ok =
    cString(block.subarray(0, 64)) === account.username &&
    cString(block.subarray(64, 128)) === account.password;
  if (ok) socket.write(Buffer.alloc(4));
  else refuse(socket);
  return ok;
}

type Account = { username: string; password: string };

export async function startScriptedDesktop(options: {
  port: number;
  account: Account;
  /**
   * How it signs viewers in: an Apple account's name and password (as a Mac's Screen Sharing),
   * or a VNC password alone (as most VNC servers), which is `account.password`.
   */
  kind?: "account" | "password";
  /** A file the received keys and pointer events are appended to. */
  record: string;
  /** How often the picture changes. */
  everyMs?: number;
}): Promise<ScriptedDesktop> {
  // 0 is any free port, for a test.
  if (options.port === SCREEN_SHARING_PORT || (options.port !== 0 && options.port < 1024))
    throw new Error(`refusing port ${options.port}: the scripted desktop never takes it`);
  const sessions = new Set<DesktopSession>();
  const sockets = new Set<Socket>();
  let tick = 0;
  const timer = setInterval(() => {
    tick += 1;
    for (const session of sessions) session.changed(tick);
  }, options.everyMs ?? 500);
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    const read = reader(socket);
    const record = (input: DesktopInput) =>
      appendFileSync(options.record, `${JSON.stringify(input)}\n`);
    const run = (session: DesktopSession, rest: Buffer) => {
      sessions.add(session);
      socket.once("close", () => sessions.delete(session));
      socket.on("data", (chunk: Buffer) => session.receive(chunk));
      if (rest.length > 0) session.receive(rest);
    };
    if (options.kind === "password") {
      // The VNC password sign-in is the session's own; `read` has nothing yet.
      const challenge = randomBytes(16);
      read.detach();
      run(
        desktopSession({
          start: "version",
          tick,
          send: (bytes) => socket.write(bytes),
          onInput: record,
          password: {
            challenge,
            check: (answer) =>
              passwordAnswer(options.account.password, challenge).equals(Buffer.from(answer)),
            close: () => socket.end(),
          },
        }),
        Buffer.alloc(0),
      );
      return;
    }
    void signIn(socket, read, options.account).then(
      (ok) => {
        if (!ok) return;
        run(
          desktopSession({
            start: "clientInit",
            tick,
            send: (bytes) => socket.write(bytes),
            onInput: record,
          }),
          read.detach(),
        );
      },
      () => socket.destroy(),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : options.port,
    close: async () => {
      clearInterval(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
