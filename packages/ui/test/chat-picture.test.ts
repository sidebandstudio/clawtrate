import { initialState, type ClawtrateBridge } from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import { readChatPicture } from "../src/chat-picture.ts";
import * as pictures from "../src/reduced-picture.ts";

const source = (connectedAt = 1, gatewayId = "one", botHomeId = "here") =>
  pictures.pictureSource({
    botHomeId,
    connection: { ...initialState.connection, gatewayId, connectedAt },
  });
const host = (invoke: ReturnType<typeof vi.fn>) => ({ invoke }) as unknown as ClawtrateBridge;
const read = (bridge: ClawtrateBridge) => readChatPicture(bridge, source(), "task", "picture");

afterEach(() => vi.restoreAllMocks());

it("#4007: a chat moving a picture into the reply shares one transfer through its last chunk", async () => {
  const chunk = Promise.withResolvers<{ data: string }>();
  const asked = Promise.withResolvers<void>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      status: "content",
      mimeType: "image/png",
      bytes: 3,
      transfer: { id: "transfer", chunks: 2, data: "AQI=" },
    })
    .mockImplementationOnce(() => {
      asked.resolve();
      return chunk.promise;
    });
  const bridge = host(invoke);
  const first = read(bridge);
  await asked.promise;
  first.release();
  const second = read(bridge);
  expect(second.result).toBe(first.result);
  chunk.resolve({ data: "Aw==" });
  expect(await second.result).toEqual({ status: "shown", url: "data:image/png;base64,AQID" });
  expect(invoke.mock.calls.map(([command]) => command.type)).toEqual([
    "readChatPicture",
    "readFileChunk",
  ]);
  second.release();
  invoke.mockResolvedValueOnce({ status: "failed", message: "gone" });
  expect(await read(bridge).result).toEqual({ status: "failed", message: "gone" });
});

it("#4007: a pending picture belongs to one viewer, machine, connection, task and file", async () => {
  const invoke = vi.fn().mockResolvedValue({ status: "failed", message: "gone" });
  const bridge = host(invoke);
  const requests = [
    read(bridge),
    read(host(invoke)),
    readChatPicture(bridge, source(2), "task", "picture"),
    readChatPicture(bridge, source(1, "two"), "task", "picture"),
    readChatPicture(bridge, source(1, "one", "studio"), "task", "picture"),
    readChatPicture(bridge, source(), "other", "picture"),
    readChatPicture(bridge, source(), "task", "other"),
  ];
  await Promise.all(requests.map((request) => request.result));
  expect(invoke).toHaveBeenCalledTimes(requests.length);
  invoke.mockRejectedValueOnce(new Error("disconnected"));
  await expect(read(bridge).result).rejects.toThrow("disconnected");
  expect(await read(bridge).result).toEqual({ status: "failed", message: "gone" });
});

it("#4007: a large picture keeps reducing until its last reader leaves", async () => {
  const draw = vi.spyOn(pictures, "drawPieces").mockResolvedValue({ status: "not-a-picture" });
  const invoke = vi.fn().mockResolvedValue({ status: "piece" });
  const bridge = host(invoke);
  const first = read(bridge);
  const second = read(bridge);
  first.release();
  await second.result;
  expect(draw).toHaveBeenCalledTimes(1);
  const wanted = draw.mock.calls[0]![3]!;
  expect(wanted()).toBe(true);
  second.release();
  expect(wanted()).toBe(false);
});
