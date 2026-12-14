// A person's own picture on iPhone (F-557): read back for their message in the chat over the
// engine's socket, through its client and session as the app runs them; why a picture didn't
// load, as the app's log keeps it; and the chat's words, which are the desktop's. The engine's
// own reads are in packages/engine-client's tests (files.test.ts, send-shows-at-once.test.ts).

import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  initialState,
  MAX_PICTURE_BYTES,
  toBase64,
  validateAttachmentMeta,
  type BridgeCommand,
  type SentAttachment,
} from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { shownStamp } from "../../../packages/ui/src/stamp.ts";
import {
  drawsAsPicture,
  fileSize,
  PICTURE_REASONS,
  pictureLogLine,
  pictureRatio,
  rowsOnScreen,
  SENT_PICTURE_LINES,
  sentPictureAlt,
  type SentPictureShown,
} from "../src/presentation/sent-files.ts";
import { loadSentPicture } from "../src/sent-pictures.ts";
import { chatRows } from "../src/transcript.ts";
import { creaturePng } from "./fixtures/creature-png.ts";
import { task } from "./fixtures/run-model.ts";

const KEY = "agent:otto:disk-space";
/** A ticket in the gateway's form: `v1`, a payload and a signature, each base64url. Made up. */
const TICKET = ["v1", "c2NvcGU", "c2lnbmF0dXJl"].join(".");
/** A small PNG, as base64. */
const PNG = creaturePng;

/** The phone's store of the files a person picks. */
class PhoneFiles extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

describe("F-557: your picture in the iPhone chat", () => {
  it("F-557: on the engine, your message carries the picture, read back over the engine's socket for the screen's engine", async () => {
    const { address } = await engine([[]]);
    const me = await peer(address);
    const botId = await bot(me, "Otto");
    const files = new PhoneFiles();
    const session = createEngineSession(me.client, { attachments: files });
    const { key } = await session.apply({ type: "newTask", botId, label: "Disk space" });
    await session.apply({ type: "openSession", key });
    const bytes = Buffer.from(PNG, "base64").byteLength;
    const shot = files.add({ fileName: "shot.png", mimeType: "image/png" }, bytes, () => PNG).id;
    await session.apply({
      type: "sendMessage",
      key,
      text: "look",
      mode: "auto",
      attachmentIds: [shot],
    });
    const rows = () =>
      chatRows(
        task({ key, botId, title: "Disk space" }),
        me.client.state.transcripts[key]!,
        "Otto",
        Date.now(),
        { connected: true, closed: false },
      ).filter((each) => each.kind === "user");
    await until(me.client, () => rows()[0]?.kind === "user" && rows()[0]!.messageKey);
    const [row] = rows();
    expect(row).toMatchObject({
      kind: "user",
      text: "look",
      files: [{ fileName: "shot.png", mimeType: "image/png", sizeBytes: bytes }],
    });
    const source = { getState: me.client.store.get, subscribe: me.client.store.subscribe };
    const shown = await loadSentPicture(
      (command) => session.apply(command),
      source,
      shownStamp(me.client.store.get().connection),
      { key, messageKey: row?.kind === "user" ? row.messageKey! : "", index: 0 },
    );
    expect(shown).toEqual({ status: "shown", uri: `data:image/png;base64,${PNG}` });
  });

  it("F-557: a picture whose parts didn't all arrive, or whose read threw, says so for the app's log", async () => {
    const connection = {
      ...initialState.connection,
      status: "connected" as const,
      gatewayId: "gateway-1",
    };
    const source = { getState: () => ({ connection }), subscribe: () => () => {} };
    const drawnOn = shownStamp(connection);
    const picture = { key: KEY, messageKey: "m1:user", index: 0 };
    const cut = (async (command: BridgeCommand) => {
      if (command.type === "readSentPicture")
        return {
          status: "content",
          kind: "image",
          mimeType: "image/png",
          bytes: 48,
          transfer: { id: "t1", chunks: 2, data: toBase64(new Uint8Array(10)) },
        };
      if (command.type === "readFileChunk") throw new Error("The transfer was released.");
      return undefined;
    }) as Parameters<typeof loadSentPicture>[0];
    expect(await loadSentPicture(cut, source, drawnOn, picture)).toEqual({
      status: "failed",
      reason: "parts-missing",
    });
    const offline = (async () => {
      throw new Error("Not connected to the gateway.");
    }) as Parameters<typeof loadSentPicture>[0];
    expect(await loadSentPicture(offline, source, drawnOn, picture)).toEqual({
      status: "failed",
      reason: "not-connected",
    });
  });

  it("F-557: the app's log says why by a fixed reason, never by an error's own words", async () => {
    const connection = {
      ...initialState.connection,
      status: "connected" as const,
      gatewayId: "gateway-1",
    };
    const source = { getState: () => ({ connection }), subscribe: () => () => {} };
    const drawnOn = shownStamp(connection);
    const picture = { key: KEY, messageKey: "m1:user", index: 0 };
    // Words a failure could carry: a message, an address with a ticket, a token, a session key,
    // a cookie and a path in the app's container. Each is made up.
    const secrets = [
      "The keychain said no",
      `https://gateway.example/api/chat/media/outgoing/agent%3Apip%3Acheck/a1/full?mediaTicket=${TICKET}`,
      "Bearer tok-4f1c9a",
      "agent:pip:check",
      "session=c00k1e",
      "/private/var/mobile/Containers/Data/Application/0A1B/Library/clawtrate.json",
    ];
    const words = secrets.join(" ");
    const RECORD = /^\[picture\] reason=[a-z-]+( status=\d{3})?$/;
    const failures = [
      // Thrown, as an Error or as anything else.
      (async () => {
        throw new Error(words);
      }) as Parameters<typeof loadSentPicture>[0],
      (async () => {
        throw words;
      }) as Parameters<typeof loadSentPicture>[0],
      // Core's failure, with words that aren't its fixed ones, and its fixed words with more.
      (async () => ({ status: "failed", message: words })) as Parameters<typeof loadSentPicture>[0],
      (async () => ({
        status: "failed",
        message: `The gateway answered 503 for this picture. ${words}`,
      })) as Parameters<typeof loadSentPicture>[0],
    ];
    const lines: string[] = [];
    for (const send of failures) {
      const shown = await loadSentPicture(send, source, drawnOn, picture);
      expect(shown.status).toBe("failed");
      lines.push(pictureLogLine(shown as Extract<SentPictureShown, { status: "failed" }>));
    }
    expect(lines).toEqual([
      "[picture] reason=threw",
      "[picture] reason=threw",
      "[picture] reason=other",
      "[picture] reason=other",
    ]);
    for (const line of lines) {
      expect(line).toMatch(RECORD);
      for (const secret of [...secrets, TICKET, "https://", "/private/"])
        expect(line).not.toContain(secret);
    }
    // Core's own fixed words, by their reasons, and the status it answered with.
    expect(pictureLogLine({ status: "failed", reason: "gateway-answered", answered: 503 })).toBe(
      "[picture] reason=gateway-answered status=503",
    );
    expect(PICTURE_REASONS.every((reason) => /^[a-z]+(-[a-z]+)*$/.test(reason))).toBe(true);
  });

  it("F-557: the app's log gives a status only when core read one from the gateway's answer, never from words that read like one", async () => {
    const connection = {
      ...initialState.connection,
      status: "connected" as const,
      gatewayId: "gateway-1",
    };
    const source = { getState: () => ({ connection }), subscribe: () => () => {} };
    const drawnOn = shownStamp(connection);
    const picture = { key: KEY, messageKey: "m1:user", index: 0 };
    // Core's own words for a gateway's answer, with no request made: no status was answered.
    const LIKE_AN_ANSWER = "The gateway answered 503 for this picture.";
    const sends = [
      // A local exception, and core's failure carrying the words alone.
      (async () => {
        throw new Error(LIKE_AN_ANSWER);
      }) as Parameters<typeof loadSentPicture>[0],
      (async () => ({ status: "failed", message: LIKE_AN_ANSWER })) as Parameters<
        typeof loadSentPicture
      >[0],
      // The status core read from the answer, whatever the words say.
      (async () => ({
        status: "failed",
        message: "The gateway sent no picture.",
        answered: 502,
      })) as Parameters<typeof loadSentPicture>[0],
      // Answers whose status isn't three digits from 100 to 599: answered, with no status the log
      // can hold.
      (async () => ({
        status: "failed",
        message: "The gateway answered 600 for this picture.",
        answered: 600,
      })) as Parameters<typeof loadSentPicture>[0],
      (async () => ({
        status: "failed",
        message: "The gateway answered 99 for this picture.",
        answered: 99,
      })) as Parameters<typeof loadSentPicture>[0],
    ];
    const lines: string[] = [];
    for (const send of sends) {
      const shown = await loadSentPicture(send, source, drawnOn, picture);
      lines.push(pictureLogLine(shown as Extract<SentPictureShown, { status: "failed" }>));
    }
    expect(lines).toEqual([
      "[picture] reason=threw",
      "[picture] reason=other",
      "[picture] reason=gateway-answered status=502",
      "[picture] reason=gateway-answered",
      "[picture] reason=gateway-answered",
    ]);
  });
});

describe("F-557: what the iPhone chat shows for the files you sent", () => {
  const shot: SentAttachment = { fileName: "shot.png", mimeType: "image/png", sizeBytes: 2_048 };

  it("F-557: says what the desktop says, in its words, and writes a size as it does", () => {
    const UI = join(import.meta.dirname, "../../../packages/ui/src");
    const desktop = readFileSync(join(UI, "SentFiles.tsx"), "utf8");
    for (const [why, line] of Object.entries(SENT_PICTURE_LINES))
      expect(desktop, why).toContain(
        `${why.includes("-") ? `"${why}"` : why}: ${JSON.stringify(line)},`,
      );
    expect(desktop).toContain("`Your picture: ${file.fileName}`");
    expect(sentPictureAlt(shot)).toBe("Your picture: shot.png");
    // The desktop's `size`, line for line, with the same mebibyte.
    const body = (source: string, head: string) =>
      source
        .slice(source.indexOf(head), source.indexOf("\n}\n", source.indexOf(head)))
        .split("\n")
        .slice(1);
    const composer = readFileSync(join(UI, "file-limits.ts"), "utf8");
    const mobile = readFileSync(
      join(import.meta.dirname, "../src/presentation/sent-files.ts"),
      "utf8",
    );
    expect(body(mobile, "export function fileSize(")).toEqual(
      body(composer, "export function size("),
    );
    expect(composer).toContain("const MIB = 1024 * 1024;");
    expect([1, 2_048, 1_048_576, 5_242_880].map(fileSize)).toEqual([
      "1 KB",
      "2 KB",
      "1.0 MB",
      "5.0 MB",
    ]);
  });

  it("F-557: draws PNG, JPEG, GIF and WebP up to 5 MB as pictures, and anything else as its name and size", () => {
    expect(drawsAsPicture(shot)).toBe(true);
    expect(drawsAsPicture({ ...shot, mimeType: "image/webp", sizeBytes: null })).toBe(true);
    expect(drawsAsPicture({ ...shot, sizeBytes: MAX_PICTURE_BYTES + 1 })).toBe(false);
    expect(drawsAsPicture({ ...shot, mimeType: "image/svg+xml" })).toBe(false);
    expect(drawsAsPicture({ ...shot, mimeType: "text/plain" })).toBe(false);
  });

  it("reads a message's pictures once any part of it is on screen", () => {
    const boxes = [
      { key: "a", y: 0, height: 100 },
      { key: "b", y: 600, height: 100 },
      { key: "c", y: 900, height: 100 },
      { key: "d", y: 1_500, height: 100 },
    ];
    expect(rowsOnScreen(boxes, 650, 800)).toEqual(["b", "c"]);
    expect(rowsOnScreen(boxes, 100, 500)).toEqual([]);
  });

  it("keeps a picture in its own proportions, a very tall one at 3:4", () => {
    expect(pictureRatio(480, 320)).toBe(1.5);
    expect(pictureRatio(100, 1_000)).toBe(0.75);
    expect(pictureRatio(0, 0)).toBe(4 / 3);
  });
});
