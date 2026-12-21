// A picture a bot made, in the conversation (F-535): what history gives it, how
// its bytes are read, and what is never fetched. The rows and the download's
// answer are as a development gateway with the stand-in image provider
// recorded them (OpenClaw 2026.10.6).

import { describe, expect, it } from "vitest";
import { mapHistory } from "../src/mapping.ts";
import { KEY } from "./client-harness.ts";

const TASK = "tool:image_generate:9b21401e-321f-48bb-a101-c2db7c0d78e9";
const ARTIFACT = "artifact_managed_image_2de197ca-510c-4299-bd7a-ded7fe92de0c";
const PROMPT = "A sun over a green hill, in flat solid colours";

const imageBlock = {
  type: "image",
  artifactId: ARTIFACT,
  url: `/api/chat/media/outgoing/${encodeURIComponent(KEY)}/2de197ca/full`,
  openUrl: `/api/chat/media/outgoing/${encodeURIComponent(KEY)}/2de197ca/full`,
  alt: "image-1.png",
  mimeType: "image/png",
  width: 256,
  height: 256,
  sizeBytes: 887,
};

/** The task's history: the call that starts the picture, then the gateway's turn that delivers it. */
const rows = (image: Record<string, unknown> = imageBlock) => [
  { role: "user", content: "#image", __openclaw: { id: "u1", seq: 1 } },
  {
    role: "assistant",
    content: [
      { type: "toolCall", id: "call_1", name: "image_generate", arguments: { prompt: PROMPT } },
    ],
    __openclaw: { id: "a1", seq: 2, runId: "run-1" },
  },
  {
    role: "toolResult",
    toolCallId: "call_1",
    content: [{ type: "text", text: `Background task started for image generation (${TASK}).` }],
    __openclaw: { id: "t1", seq: 3, runId: "run-1" },
  },
  {
    role: "assistant",
    content: [{ type: "text", text: "Here is the picture you asked for." }, image],
    __openclaw: { id: "a2", seq: 6, runId: `image_generate:${TASK}:ok:agent-loop` },
  },
];

describe("F-535: a picture in history", () => {
  it("F-535: the gateway's image block is the turn's picture, with the description of the call whose task it completes, and no address", () => {
    const items = mapHistory(rows());
    const turn = items.at(-1)!;
    expect(turn.pictures).toEqual([
      {
        artifactId: ARTIFACT,
        alt: "image-1.png",
        prompt: PROMPT,
        mimeType: "image/png",
        width: 256,
        height: 256,
        sizeBytes: 887,
        messageId: "a2",
      },
    ]);
    expect(JSON.stringify(items)).not.toContain("/api/chat/media");
    // The turn that asked for it holds the call and no picture.
    expect(items[1]!.pictures).toBeUndefined();
  });

  it("F-535: a turn whose message is only the picture still shows it", () => {
    const only = rows();
    only[3]!.content = [imageBlock];
    expect(
      mapHistory(only)
        .at(-1)!
        .pictures?.map((each) => each.artifactId),
    ).toEqual([ARTIFACT]);
  });

  it("F-535: a picture stays on its own run's turn when that run began with an empty row", () => {
    const items = mapHistory([
      { role: "user", content: "hi", __openclaw: { id: "u1", seq: 1 } },
      {
        role: "assistant",
        content: [{ type: "text", text: "First." }],
        __openclaw: { id: "a1", seq: 2, runId: "run-a" },
      },
      { role: "assistant", content: [], __openclaw: { id: "b0", seq: 3, runId: "run-b" } },
      {
        role: "assistant",
        content: [imageBlock],
        __openclaw: { id: "b1", seq: 4, runId: "run-b" },
      },
    ]);
    const turns = items.filter((item) => item.role === "assistant");
    expect(turns).toHaveLength(2);
    expect(turns[0]!.pictures).toBeUndefined();
    expect(turns[1]!.pictures?.map((each) => each.artifactId)).toEqual([ARTIFACT]);
  });

  it("F-535: an image block the gateway holds no artifact for is not a picture, and a turn of another run names no description", () => {
    const { artifactId: _, ...bare } = imageBlock;
    expect(mapHistory(rows(bare)).at(-1)!.pictures).toBeUndefined();
    const other = rows();
    other[3]!.__openclaw = { id: "a2", seq: 6, runId: "run-2" };
    expect(mapHistory(other).at(-1)!.pictures![0]!.prompt).toBeNull();
  });
});

describe("F-535: a picture the gateway writes into the task as a row of its own (OpenClaw 2026.11.10)", () => {
  const DELIVERY = `image_generate:${TASK}:ok:agent-loop`;
  /** 2026.11.10's row: no run, the gateway's mirror fields, and the delivery's key on it and under `__openclaw`. */
  const row = (
    key: unknown = `${DELIVERY}:generated-media-host-transcript`,
    extra: Record<string, unknown> = {},
  ) => ({
    role: "assistant",
    content: [imageBlock],
    api: "openclaw-transcript",
    provider: "openclaw",
    model: "delivery-mirror",
    stopReason: "stop",
    idempotencyKey: key,
    __openclaw: { id: "a3", seq: 7, idempotencyKey: key },
    ...extra,
  });
  /** The bot's run, its answer, then the picture's row. */
  const history = (picture: Record<string, unknown>) => [
    ...rows().slice(0, 3),
    {
      role: "assistant",
      content: [{ type: "text", text: "I asked for the picture." }],
      __openclaw: { id: "a2", seq: 4, runId: "run-1" },
    },
    picture,
  ];
  const promptOf = (picture: Record<string, unknown>) =>
    mapHistory(history(picture)).at(-1)!.pictures?.[0]?.prompt;

  it("F-535: the row's key names the delivery, so the picture keeps the description of the call whose task it completes", () => {
    const items = mapHistory(history(row()));
    expect(items.at(-1)!.pictures).toEqual([
      expect.objectContaining({ artifactId: ARTIFACT, prompt: PROMPT, messageId: "a3" }),
    ]);
    // The same delivery tried again: the gateway puts the attempt before the suffix.
    expect(promptOf(row(`${DELIVERY}:attempt:2:generated-media-host-transcript`))).toBe(PROMPT);
  });

  it("F-535: a bot's message tool copy under that key names the bot's run, and gets no description", () => {
    const copy = row(undefined, {
      __openclaw: {
        id: "a3",
        seq: 7,
        runId: "run-2",
        idempotencyKey: `${DELIVERY}:generated-media-host-transcript`,
      },
    });
    expect(promptOf(copy)).toBeNull();
  });

  it("F-535: a row of another writer, another key, or a key of another shape gets no description", () => {
    expect(promptOf(row(undefined, { model: "dev-1" }))).toBeNull();
    expect(promptOf(row(undefined, { model: undefined }))).toBeNull();
    for (const key of [
      DELIVERY,
      `${DELIVERY}:generated-media-host-transcript:x`,
      `x:${DELIVERY}:generated-media-host-transcript`,
      `${DELIVERY}:attempt:two:generated-media-host-transcript`,
      `image_generate:tool:image_generate:other-task:ok:agent-loop:generated-media-host-transcript`,
      `video_generate:${TASK}:ok:agent-loop:generated-media-host-transcript`,
      "send-picture-1",
      42,
      null,
    ])
      expect(promptOf(row(key)), String(key)).toBeNull();
  });

  it("F-535: with the call outside the history read, the picture shows without a description", () => {
    expect(mapHistory([row()]).at(-1)!.pictures?.[0]?.prompt).toBeNull();
  });
});
