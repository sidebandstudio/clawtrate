// The host survives anything a viewer sends: every bound is a named constant,
// tested at the bound and one past it; task commands act only on tasks the
// viewer has open; and work a viewer started but the gateway never saw goes
// away with the viewer.

import { describe, expect, it } from "vitest";
import {
  AttachmentStore,
  MAX_PENDING_ATTACHMENTS,
  MAX_PENDING_ATTACHMENT_BYTES,
} from "../src/attachments.ts";
import {
  encodeBridgeFrame,
  MAX_BRIDGE_FRAME_BYTES,
  BridgeFrameTooLargeError,
} from "../src/remote-bridge.ts";
import { MAX_PAGE_VALUE_BYTES } from "../src/apps.ts";
import { KEY } from "./client-harness.ts";

describe("bridge frames", () => {
  const frame = (text: string) => ({
    type: "command" as const,
    id: "1",
    command: {
      type: "sendMessage" as const,
      key: KEY,
      text,
      mode: "auto" as const,
      attachmentIds: [],
    },
  });

  it("refuses a command too large in UTF-8 before it reaches the socket", () => {
    // 24,000 CJK characters are within the message character limit but 72,000 bytes.
    expect(() => encodeBridgeFrame(frame("字".repeat(24_000)))).toThrow(BridgeFrameTooLargeError);
    const overhead = encodeBridgeFrame(frame("")).length;
    expect(encodeBridgeFrame(frame("a".repeat(MAX_BRIDGE_FRAME_BYTES - overhead))).length).toBe(
      MAX_BRIDGE_FRAME_BYTES,
    );
    expect(() =>
      encodeBridgeFrame(frame("a".repeat(MAX_BRIDGE_FRAME_BYTES - overhead + 1))),
    ).toThrow(BridgeFrameTooLargeError);
  });

  it("F-040: refuses an oversized writeBotInstruction frame in words about instructions with no byte count", () => {
    let thrown: unknown;
    try {
      encodeBridgeFrame({
        type: "command",
        id: "1",
        command: {
          type: "writeBotInstruction",
          botId: "otto",
          name: "AGENTS.md",
          content: "a".repeat(360_000),
          expectedHash: null,
          stamp: { gatewayId: "engine-a", target: 1 },
        },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BridgeFrameTooLargeError);
    expect((thrown as Error).message).toBe(
      "These instructions are too long to save. Shorten them by more than half.",
    );
    expect((thrown as Error).message).not.toMatch(/\d|bytes|Shorten the message/i);
  });
});

describe("files arriving at the same time", () => {
  it(`hold room before their bytes, within MAX_PENDING_ATTACHMENT_BYTES and MAX_PENDING_ATTACHMENTS (${MAX_PENDING_ATTACHMENTS})`, () => {
    let n = 0;
    const store = new AttachmentStore({ newId: () => `a-${(n += 1)}` });
    const half = MAX_PENDING_ATTACHMENT_BYTES / 2;
    const meta = { fileName: "a.bin", mimeType: "application/octet-stream" };
    // Each file is checked against the gateway's per-file ceiling; use many smaller files to reach the total.
    const chunk = 16 * 1024 * 1024;
    const reservations = Array.from({ length: (half / chunk) * 2 }, () =>
      store.reserve(meta, chunk),
    );
    expect(store.available()).toBe(0);
    expect(() => store.reserve(meta, 1)).toThrow(/waiting/);
    reservations[0]!.release();
    const info = store.reserve(meta, chunk).commit(() => "");
    expect(info.sizeBytes).toBe(chunk);
    for (const each of reservations.slice(1)) each.release();

    const counted = new AttachmentStore({ newId: () => `b-${(n += 1)}` });
    for (let i = 0; i < MAX_PENDING_ATTACHMENTS; i += 1)
      counted.reserve({ fileName: "x.txt", mimeType: "text/plain" }, 1);
    expect(() => counted.reserve({ fileName: "x.txt", mimeType: "text/plain" }, 1)).toThrow(
      /waiting/,
    );
  });
});

it("allows only the preview bytes above the ordinary web command limit", () => {
  const command = {
    type: "askAgent",
    subscription: "work",
    model: "amber",
    prompt: "Colors",
    images: ["a".repeat(300_000)],
  } as const;
  const frame = (prompt: string) =>
    encodeBridgeFrame({
      type: "command",
      id: "1",
      command: { ...command, prompt, images: [...command.images] },
    });
  expect(frame("Colors").length).toBeGreaterThan(300_000);
  expect(() => frame("x".repeat(MAX_BRIDGE_FRAME_BYTES))).toThrow(BridgeFrameTooLargeError);
});

it("#7032: a saved page edit can send both the original and replacement at the storage limit", () => {
  const text = "x".repeat(MAX_PAGE_VALUE_BYTES - 1);
  const frame = encodeBridgeFrame({
    type: "command",
    id: "1",
    command: {
      type: "setAppValues",
      appId: "pack",
      writeId: "change",
      stamp: { gatewayId: "eng", target: 1 },
      was: [["k", text]],
      set: [["k", text.toUpperCase()]],
    },
  });
  expect(frame.length).toBeGreaterThan(MAX_BRIDGE_FRAME_BYTES);
});

it("#7032: Save as app can send a full page of quotation marks on the web", () => {
  const frame = encodeBridgeFrame({
    type: "command",
    id: "1",
    command: {
      type: "savePageAsApp",
      key: KEY,
      artifactId: "v1",
      stamp: { gatewayId: "eng", target: 1 },
      values: [["k", '"'.repeat(MAX_PAGE_VALUE_BYTES - 1)]],
    },
  });
  expect(frame.length).toBeGreaterThan(MAX_BRIDGE_FRAME_BYTES);
});
