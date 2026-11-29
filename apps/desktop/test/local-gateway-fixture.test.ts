// The local connect checks' own fixture (fixtures/local-gateway.ts): a
// stand-in that never gets ready leaves no process behind, and one whose
// upstream resets still counts what its client sent. No OpenClaw.

import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { freePort, standIn } from "./fixtures/local-gateway.ts";

it("stops a stand-in that never got ready, and waits for it to exit, before it fails", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "clawtrate-stand-in-"));
  const pidFile = join(scratch, "pid");
  try {
    // A program that writes its PID and then waits, never saying it is ready.
    const wrap = ["/bin/sh", "-c", `echo $$ > '${pidFile}'; exec sleep 60`, "sh"];
    await expect(standIn(await freePort(), null, { wrap, startMs: 500 })).rejects.toThrow(
      "the stand-in didn't start",
    );
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("counts a byte its client sent while its upstream reset, before it had read the byte", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "clawtrate-stand-in-"));
  const pidFile = join(scratch, "pid");
  const upstream = createServer();
  let proxy: Awaited<ReturnType<typeof standIn>> | null = null;
  let peer: Socket | null = null;
  let held: Socket | null = null;
  let stopped = 0;
  try {
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
    const arrived = once(upstream, "connection") as Promise<[Socket]>;
    const port = await freePort();
    // The stand-in itself, under a shell that writes its PID and then becomes it.
    const wrap = ["/bin/sh", "-c", `echo $$ > '${pidFile}'; exec "$@"`, "sh"];
    proxy = await standIn(port, (upstream.address() as AddressInfo).port, { wrap });
    const pid = Number(readFileSync(pidFile, "utf8"));
    peer = connect({ host: "127.0.0.1", port });
    peer.on("error", () => {});
    [held] = await arrived;
    held.on("error", () => {});
    // A byte from the upstream that reaches the client: the stand-in has its upstream connected
    // and is reading it, so the reset is seen in the same turn of its loop as the client's byte.
    const relayed = once(peer, "data");
    held.write("u");
    await relayed;
    // While the stand-in can't run, its upstream resets and then its client sends a byte and
    // closes its side. Its kernel takes both, in that order, and its loop sees them in that order
    // when it runs again: the reset first, with the byte already acknowledged and not yet read.
    process.kill(pid, "SIGSTOP");
    stopped = pid;
    held.resetAndDestroy();
    await once(held, "close");
    await new Promise<void>((done) => peer!.end("x", done));
    process.kill(pid, "SIGCONT");
    stopped = 0;
    expect(await proxy.finish()).toEqual({ accepted: 1, bytes: 1 });
  } finally {
    if (stopped) process.kill(stopped, "SIGCONT");
    await proxy?.stop();
    peer?.destroy();
    held?.destroy();
    upstream.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("reports no totals when a connection is reset before its end", async () => {
  const port = await freePort();
  const proxy = await standIn(port, null);
  const peer = connect({ host: "127.0.0.1", port });
  peer.on("error", () => {});
  try {
    await once(peer, "connect");
    // A reset can drop bytes the stand-in had not read, so it can't vouch for its count.
    await new Promise<void>((done) => peer.write("x", () => done()));
    peer.resetAndDestroy();
    await once(peer, "close");
    await expect(proxy.finish()).rejects.toThrow(
      "the stand-in couldn't read 1 of its connections to their end",
    );
  } finally {
    await proxy.stop();
  }
});
