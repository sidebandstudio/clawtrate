// A picture over what the host hands a viewer whole, drawn from a copy this device makes: its
// pieces are collected only in turn and whole, and the copy is no longer than 2048 on its long side.
import {
  MAX_REDUCED_PICTURE_CACHE_CHARS,
  initialState,
  MAX_REDUCED_PICTURE_MS,
  toBase64,
  type PicturePiece,
} from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectPieces,
  displaySize,
  forgetKept,
  keepPicture,
  keptPicture,
  keptSize,
  pictureSource,
  reducedPicture,
  type ReduceWorker,
} from "../src/reduced-picture.ts";

const bytes = Uint8Array.from({ length: 10 }, (_, at) => at);
const piece = (offset: number, length: number, more: Partial<PicturePiece> = {}): PicturePiece => ({
  status: "piece",
  mimeType: "image/png",
  bytes: bytes.length,
  offset,
  data: toBase64(bytes.subarray(offset, offset + length)),
  done: offset + length >= bytes.length,
  ...more,
});

describe("a picture read a piece at a time", () => {
  it("#3358: collects each piece from where the last ended, until the last", async () => {
    const asked: number[] = [];
    const whole = await collectPieces(piece(0, 4), async (offset) => {
      asked.push(offset);
      return piece(offset, 3);
    });
    expect(asked).toEqual([4, 7]);
    expect(whole).toEqual(bytes);
  });

  it("#3358: ends, failed, on a piece out of turn, of another size or type, or a read that isn't a piece", async () => {
    const failed = { status: "failed", message: "The picture arrived incomplete." };
    expect(await collectPieces(piece(0, 4), async () => piece(5, 5))).toEqual(failed);
    expect(await collectPieces(piece(0, 4), async () => piece(4, 6, { bytes: 11 }))).toEqual(
      failed,
    );
    expect(
      await collectPieces(piece(0, 4), async () => piece(4, 6, { mimeType: "image/gif" })),
    ).toEqual(failed);
    expect(await collectPieces(piece(0, 4), async () => ({ status: "failed" }))).toEqual(failed);
    expect(await collectPieces(piece(0, 4, { done: true }), async () => piece(4, 6))).toEqual(
      failed,
    );
    expect(
      await collectPieces(piece(0, 4), async () => {
        throw new Error("The engine is gone.");
      }),
    ).toEqual({ status: "failed", message: "The engine is gone." });
  });

  it("#3358: is drawn no longer than 2048 on its long side, and a small one at its own size", () => {
    expect(displaySize(2600, 819)).toEqual({ width: 2048, height: 645 });
    expect(displaySize(800, 2400)).toEqual({ width: 683, height: 2048 });
    expect(displaySize(1200, 900)).toEqual({ width: 1200, height: 900 });
    expect(displaySize(40_000, 1)).toEqual({ width: 2048, height: 1 });
  });

  it("#3358: is never decoded when its header says no size, or more than 100 megapixels", async () => {
    const make = vi.fn<() => ReduceWorker>();
    expect(await reducedPicture(png(10_000, 10_001), "image/png", () => true, make)).toEqual({
      status: "not-a-picture",
    });
    expect(
      await reducedPicture(png(10_000, 10_000).subarray(0, 10), "image/png", () => true, make),
    ).toEqual({ status: "not-a-picture" });
    expect(make).not.toHaveBeenCalled();
  });
});

/** A PNG's signature and header, saying `width` × `height`: all a size check reads. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

/** A worker stood in: what it was sent, and an answer the test gives. */
function standIn() {
  const sent: { message: unknown; transfer: Transferable[] }[] = [];
  const worker: ReduceWorker & { ended: boolean } = {
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    ended: false,
    postMessage: (message, transfer) => sent.push({ message, transfer }),
    terminate() {
      worker.ended = true;
    },
  };
  const answer = (data: { ok: boolean; doc?: string }) =>
    worker.onmessage?.({ data } as MessageEvent<{ ok: boolean; doc?: string }>);
  return { worker, sent, answer };
}

describe("#3358: a picture reduced off the page's thread", () => {
  afterEach(() => vi.useRealTimers());

  it("#3358: goes to a worker of its own with the size to draw it at, its bytes moved there, and the worker ends with its answer", async () => {
    const { worker, sent, answer } = standIn();
    const bytes = png(2600, 819);
    const drawn = reducedPicture(
      bytes,
      "image/png",
      () => true,
      () => worker,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toMatchObject({ type: "image/png", width: 2048, height: 645 });
    expect(sent[0]!.transfer).toEqual([(sent[0]!.message as { bytes: ArrayBuffer }).bytes]);
    answer({ ok: true, doc: "data:image/webp;base64,AAAA" });
    expect(await drawn).toEqual({ status: "shown", url: "data:image/webp;base64,AAAA" });
    expect(worker.ended).toBe(true);
  });

  it("#3358: fails, its worker ended, on no answer in time, an unreadable one, or when no longer wanted", async () => {
    vi.useFakeTimers();
    const late = standIn();
    const waiting = reducedPicture(
      png(10, 10),
      "image/png",
      () => true,
      () => late.worker,
    );
    vi.advanceTimersByTime(MAX_REDUCED_PICTURE_MS);
    expect(await waiting).toMatchObject({ status: "failed" });
    expect(late.worker.ended).toBe(true);
    const odd = standIn();
    const unreadable = reducedPicture(
      png(10, 10),
      "image/png",
      () => true,
      () => odd.worker,
    );
    odd.answer({ ok: false });
    expect(await unreadable).toMatchObject({ status: "failed" });
    let wanted = true;
    const left = standIn();
    const gone = reducedPicture(
      png(10, 10),
      "image/png",
      () => wanted,
      () => left.worker,
    );
    wanted = false;
    vi.advanceTimersByTime(1000);
    expect(await gone).toMatchObject({ status: "failed" });
    expect(left.worker.ended).toBe(true);
  });
});

describe("#3358: the copies kept on this device", () => {
  afterEach(forgetKept);

  it("#3721: sent and received copies stay on the machine and engine that drew them", () => {
    const source = (botHomeId: string, gatewayId: string) =>
      pictureSource({ botHomeId, connection: { ...initialState.connection, gatewayId } });
    const here = source("here", "one");
    keepPicture(here.key("main", "same"), "received");
    keepPicture(here.key("main", "same", 0), "sent");
    for (const other of [source("here", "two"), source("studio", "one")]) {
      expect(keptPicture(other.key("main", "same"))).toBeUndefined();
      expect(keptPicture(other.key("main", "same", 0))).toBeUndefined();
    }
    expect(keptPicture(here.key("main", "same"))).toBe("received");
    expect(keptPicture(here.key("main", "same", 0))).toBe("sent");
  });

  it("#3358: give back a copy kept, and the oldest drawn leave first once they pass the bound", () => {
    const third = "x".repeat(Math.floor(MAX_REDUCED_PICTURE_CACHE_CHARS / 3));
    keepPicture("a", third);
    keepPicture("b", third);
    keepPicture("c", third);
    expect(keptSize().copies).toBe(3);
    // Drawn again: newest now.
    expect(keptPicture("a")).toBe(third);
    keepPicture("d", third);
    expect(keptPicture("b")).toBeUndefined();
    expect([keptPicture("c"), keptPicture("a"), keptPicture("d")]).toEqual([third, third, third]);
    expect(keptSize().chars).toBeLessThanOrEqual(MAX_REDUCED_PICTURE_CACHE_CHARS);
  });

  it("#3358: keep none larger than the bound alone", () => {
    keepPicture("big", "x".repeat(MAX_REDUCED_PICTURE_CACHE_CHARS + 1));
    expect(keptPicture("big")).toBeUndefined();
    expect(keptSize()).toEqual({ chars: 0, copies: 0 });
  });
});
