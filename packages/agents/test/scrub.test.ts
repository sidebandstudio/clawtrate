import { describe, expect, it } from "vitest";
import { Secrets } from "../src/codex/scrub.ts";

describe("Secrets.streamedFor", () => {
  const list = ["sk-ant-api03-secret-token-12345", "secret-token", "ghp_abcdef123456", "tok"];

  it("matches Secrets.streamed byte-for-byte across arbitrary chunk sizes", () => {
    const samples = [
      "Ordinary output with no credentials at all, just plain words and numbers 12345.",
      "Prefix false alarm: sk-ant-not-a-secret and ghp_other and to-be-continued.",
      "Contains a full secret sk-ant-api03-secret-token-12345 right in the middle of text.",
      "Contains nested secret-token and then sk-ant-api03-secret-token-12345 and ghp_abcdef123456.",
      "Ends right on a secret prefix: sk-ant-api03-sec",
      "Short secret tok inside token and standalone tok at end tok",
    ];
    for (const chunkSize of [1, 2, 5, 13]) {
      for (const sample of samples) {
        const secrets = new Secrets(list);
        let raw = "";
        for (let i = 0; i < sample.length; i += chunkSize) {
          raw += sample.slice(i, i + chunkSize);
          expect(secrets.streamedFor("stream-1", raw)).toBe(secrets.streamed(raw));
        }
        secrets.endStream("stream-1");
      }
    }
  });

  it("handles concurrent streams, resets, and eviction without leaking state", () => {
    const secrets = new Secrets(list);
    expect(secrets.streamedFor("a", "hello sk-ant")).toBe(secrets.streamed("hello sk-ant"));
    expect(secrets.streamedFor("b", "clean output.")).toBe("clean output.");
    expect(secrets.streamedFor("a", "hello sk-ant-api03-secret-token-12345!")).toBe(
      "hello [hidden]!",
    );
    // Reset with shorter text on the same key works cleanly.
    expect(secrets.streamedFor("a", "fresh")).toBe("fresh");
    // Eviction beyond MAX_TRACKED_STREAMS keeps matching streamed().
    for (let i = 0; i < 80; i += 1) {
      const text = `msg ${i} ghp_abc`;
      expect(secrets.streamedFor(`k-${i}`, text)).toBe(secrets.streamed(text));
    }
  });
});
