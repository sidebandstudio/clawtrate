// The stream goes only to the device that opened the view (#1737, 2). The ticket carries no
// proof: once the socket is open the plugin sends a fresh challenge and nothing else, and only an
// answer signed, over the view's id and that challenge, with the key the gateway verified for the
// caller's connection starts the stream. A wrong, replayed, late or missing answer closes the
// socket; the ticket is used up either way.

import { describe, expect, it } from "vitest";
import { PROOF_LATE, PROOF_REFUSED, deviceKeyOf, proofPayload } from "../index.js";
import {
  ATLAS_TAB,
  DEVICE,
  load,
  maskedText,
  newDevice,
  proofOf,
  sleep,
  until,
} from "./harness.ts";

const tab = { targetId: ATLAS_TAB };
type Harness = ReturnType<typeof load>;
const open = async (h: Harness) => {
  const view = await h.call("view.open", tab);
  expect(view.ok, JSON.stringify(view.error)).toBe(true);
  return { wsPath: String(view.payload!.wsPath), streamId: String(view.payload!.streamId) };
};
/** Nothing of the page went out, and the plugin never connected to the tab. */
const nothingOfThePage = (h: Harness, socket: Awaited<ReturnType<Harness["upgrade"]>>) => {
  expect(socket.frames().filter((f) => f.opcode === 0x1 || f.opcode === 0x2)).toEqual([]);
  expect(h.browser.attached.size).toBe(0);
  expect(h.state.streams.size).toBe(0);
};

describe("the stream's receiver proves it is the device that opened the view (#1737, 2)", () => {
  it("the right device's answer starts the stream: the challenge first, then ready and frames", async () => {
    const h = load();
    const { wsPath } = await open(h);
    const socket = await h.upgrade(wsPath);
    expect(socket.challenge()?.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await until(() => h.browser.sent("Page.startScreencast").length === 1);
    expect(
      socket
        .frames()
        .find((f) => f.opcode === 0x1)
        ?.payload.toString(),
    ).toContain('"ready"');
  });

  it("a ticket alone opens nothing: with no answer the socket closes when the bound passes", async () => {
    const h = load({ proofTimeoutMs: 60 });
    const { wsPath } = await open(h);
    const socket = await h.upgrade(wsPath, { none: true });
    expect(socket.challenge()).not.toBeNull();
    await until(() => socket.closeCode() !== null);
    expect(socket.closeCode()).toEqual({ code: PROOF_LATE, reason: "proof_late" });
    nothingOfThePage(h, socket);
    // Used up: the same ticket opens nothing again.
    expect((await h.upgrade(wsPath)).status).toBe("HTTP/1.1 401 Unauthorized");
  });

  it("another device holding the ticket is refused", async () => {
    const h = load();
    const { wsPath } = await open(h);
    const socket = await h.upgrade(wsPath, { device: newDevice() });
    expect(socket.closeCode()).toEqual({ code: PROOF_REFUSED, reason: "proof_refused" });
    nothingOfThePage(h, socket);
  });

  it("a replayed answer to an earlier challenge is refused", async () => {
    const h = load();
    const first = await open(h);
    const firstSocket = await h.upgrade(first.wsPath, { none: true });
    const earlier = JSON.stringify({
      type: "proof",
      signature: proofOf(DEVICE, first.streamId, String(firstSocket.challenge()!.nonce)),
    });
    firstSocket.emit("data", maskedText(earlier));
    await until(() => h.browser.sent("Page.startScreencast").length === 1);
    // The right device's own answer, from that earlier challenge, sent to a new view's.
    const second = await open(h);
    const socket = await h.upgrade(second.wsPath, { text: earlier });
    expect(socket.closeCode()).toEqual({ code: PROOF_REFUSED, reason: "proof_refused" });
  });

  it("an answer signed for another view's id is refused", async () => {
    const h = load();
    const { wsPath } = await open(h);
    const socket = await h.upgrade(wsPath, { none: true });
    const forOther = proofOf(DEVICE, "another-view", String(socket.challenge()!.nonce));
    socket.emit("data", maskedText(JSON.stringify({ type: "proof", signature: forOther })));
    expect(socket.closeCode()).toEqual({ code: PROOF_REFUSED, reason: "proof_refused" });
    nothingOfThePage(h, socket);
  });

  it("a late answer is refused", async () => {
    const h = load({ proofTimeoutMs: 40 });
    const { wsPath, streamId } = await open(h);
    const socket = await h.upgrade(wsPath, { none: true });
    await sleep(80);
    const right = proofOf(DEVICE, streamId, String(socket.challenge()!.nonce));
    socket.emit("data", maskedText(JSON.stringify({ type: "proof", signature: right })));
    await sleep(40);
    expect(socket.closeCode()).toEqual({ code: PROOF_LATE, reason: "proof_late" });
    nothingOfThePage(h, socket);
  });

  it("an answer that isn't a signature is refused, and a second text after the proof is view-only", async () => {
    const h = load();
    const { wsPath } = await open(h);
    const garbled = await h.upgrade(wsPath, { text: "not json" });
    expect(garbled.closeCode()).toEqual({ code: PROOF_REFUSED, reason: "proof_refused" });
    const again = await open(h);
    const socket = await h.upgrade(again.wsPath);
    socket.emit("data", maskedText('{"type":"proof","signature":"x"}'));
    expect(socket.closeCode()).toEqual({ code: 1003, reason: "view_only" });
  });

  it("a connection with no device identity gets no ticket", async () => {
    const h = load();
    const view = await h.call("view.open", tab, { device: null });
    expect([view.error?.code, view.error?.details?.reason]).toEqual([
      "FORBIDDEN",
      "device_identity_required",
    ]);
    expect(h.state.streams.size).toBe(0);
  });

  it("reads the device key the gateway verified: 32 raw bytes, nothing else", () => {
    expect(deviceKeyOf({ connect: { device: { publicKey: DEVICE.publicKey } } })).not.toBeNull();
    for (const publicKey of [undefined, "", "short", DEVICE.publicKey + "A", 5])
      expect(deviceKeyOf({ connect: { device: { publicKey } } }), String(publicKey)).toBeNull();
    expect(deviceKeyOf({})).toBeNull();
    expect(proofPayload("view", "nonce")).toBe("clawtrate-computer.view.v1\nview\nnonce");
  });
});
