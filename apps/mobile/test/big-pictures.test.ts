// A picture over 5 MB on the iPhone, which doesn't draw one: the person's and the bot's alike
// keep the file row they had, which saves it, until the iPhone draws a reduced copy too.
import { initialState, type BridgeCommand, type ChatPicture } from "@clawtrate/core";
import { expect, it } from "vitest";
import { shownStamp } from "../../../packages/ui/src/stamp.ts";
import { drawsAsPicture } from "../src/presentation/sent-files.ts";
import { loadSentPicture } from "../src/sent-pictures.ts";
import { handedOverFiles, splitBotFiles } from "../src/transcript.ts";
import { said } from "./fixtures/run-model.ts";

const MB = 1024 * 1024;
const picture = (artifactId: string, sizeBytes: number | null): ChatPicture => ({
  artifactId,
  alt: `${artifactId}.png`,
  prompt: null,
  mimeType: "image/png",
  width: null,
  height: null,
  sizeBytes,
});

it("#3358: a bot's picture over 5 MB is its file row on the iPhone; one up to 5 MB, or of no known size, is drawn", () => {
  const reply = said("assistant", "row-0:0", [], {
    pictures: [
      picture("small", 5 * MB),
      picture("big", Math.round(5.5 * MB)),
      picture("unknown", null),
    ],
  });
  const { shown } = splitBotFiles(handedOverFiles(reply));
  expect(shown.map((file) => [file.artifactId, file.picture !== undefined])).toEqual([
    ["small", true],
    ["big", false],
    ["unknown", true],
  ]);
  // The row is the file it is, with its name, type and size, as any file the bot handed over.
  expect(shown[1]).toMatchObject({
    artifactId: "big",
    name: "big.png",
    mimeType: "image/png",
    sizeBytes: Math.round(5.5 * MB),
  });
});

it("#3358: your picture over 5 MB is its file row on the iPhone, and a picture read a piece at a time is never drawn there", async () => {
  expect(
    drawsAsPicture({
      fileName: "hike.png",
      mimeType: "image/png",
      sizeBytes: Math.round(6.1 * MB),
    }),
  ).toBe(false);
  const connection = { ...initialState.connection, status: "connected" as const, gatewayId: "e-1" };
  const source = { getState: () => ({ connection }), subscribe: () => () => {} };
  const piece = (async (command: BridgeCommand) =>
    command.type === "readSentPicture"
      ? {
          status: "piece",
          mimeType: "image/png",
          bytes: Math.round(6.1 * MB),
          offset: 0,
          data: "",
          done: false,
        }
      : undefined) as Parameters<typeof loadSentPicture>[0];
  expect(
    await loadSentPicture(piece, source, shownStamp(connection), {
      key: "agent:pip:a",
      messageKey: "m1:user",
      index: 0,
    }),
  ).toEqual({ status: "not-a-picture" });
});
