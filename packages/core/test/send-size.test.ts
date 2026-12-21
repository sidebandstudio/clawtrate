// What one message may carry is computed once (parity F-074, F-285): the composer's check is
// the engine's, over the request as sent, against the gateway's current policy; the count holds
// at the engine's own entry; and a file removed from a draft frees what the host held for it.
import { describe, expect, it } from "vitest";
import { sendFrameBytes, sendRefusal } from "../src/send-size.ts";
import { KEY } from "./client-harness.ts";
const LIMITS = {
  imageBytes: 6_291_456,
  fileBytes: 20_971_520,
  payloadBytes: 26_214_400,
  files: 20,
};

describe("one size for a message (F-074, F-285)", () => {
  it("F-074 F-285: the last byte of the frame decides: a message exactly at the ceiling goes, one byte more does not", () => {
    const shape = (bytes: number) => ({
      sessionKey: KEY,
      text: "here",
      idempotencyKey: "x".repeat(36),
      queueMode: "followup" as const,
      files: [{ fileName: "a.bin", mimeType: "application/octet-stream", bytes }],
    });
    const at = sendFrameBytes(shape(3_000));
    expect(sendRefusal(shape(3_000), { ...LIMITS, payloadBytes: at })).toBeNull();
    expect(sendRefusal(shape(3_000), { ...LIMITS, payloadBytes: at - 1 })).toEqual({
      kind: "frame",
      bytes: at,
      limit: at - 1,
    });
    // A file exactly at its ceiling goes, one byte past it does not.
    expect(sendRefusal(shape(5), { ...LIMITS, fileBytes: 5 })).toBeNull();
    expect(sendRefusal(shape(6), { ...LIMITS, fileBytes: 5 })).toMatchObject({ kind: "file" });
  });
});
