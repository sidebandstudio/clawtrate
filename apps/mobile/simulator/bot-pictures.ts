// Read the picture the gateway actually put on the assistant row, then check its issued
// download against the stand-in's bytes. No address from the transcript is requested.
import { issuedPath } from "../../../packages/core/src/pictures.ts";
import { expect } from "vitest";
import { decodePng } from "../../../tools/brand/src/png.ts";
import {
  env,
  layout,
  lit,
  near,
  operator,
  screen,
  shoot,
  steps,
  until,
  waitFor,
} from "./harness.ts";

type Block = { type?: string; artifactId?: string; text?: string };
type Message = { role?: string; model?: string; content?: Block[] };

export async function pictureInHistory(key: string, mirrored: boolean, bytes: Buffer) {
  const peer = await operator("Picture readback", ["operator.read"]);
  try {
    const { picture, caption } = await until(
      "the picture on its assistant message",
      async () => {
        const { messages } = await peer.request<{ messages: Message[] }>("chat.history", {
          sessionKey: key,
          limit: 50,
        });
        for (const row of messages) {
          if (row.role !== "assistant" || (mirrored && row.model !== "delivery-mirror")) continue;
          if (!Array.isArray(row.content)) continue;
          const picture = row.content.find((p) => p.type === "image" && p.artifactId)?.artifactId;
          if (picture)
            return { picture, caption: row.content.find((p) => p.type === "text")?.text?.trim() };
        }
        return null;
      },
      120_000,
    );
    const grant = await peer.request<{ url: string }>("artifacts.download", {
      sessionKey: key,
      artifactId: picture,
    });
    const path = issuedPath(key, picture, grant.url);
    if (!path) throw new Error("The gateway gave no download for its picture.");
    const origin = new URL(env.gateway);
    origin.protocol = "http:";
    const response = await fetch(new URL(path, origin), { redirect: "error" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")?.split(";")[0]).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    return { id: picture, caption };
  } finally {
    await peer.close();
  }
}

export async function checkPicture(
  name: string,
  alt: string,
  caption: string | undefined,
  bytes: Buffer,
  after?: string,
) {
  // This id appears on native Image.onLoad, after the dimensions are known.
  await steps(name, [waitFor({ id: "bot-picture", text: lit(alt) })]);
  const at = await layout(caption);
  const images = at.get("bot-picture") ?? [];
  expect(images).toHaveLength(1);
  const box = images[0]!;
  expect(box.text).toBe(alt);
  const transcript = at.get("transcript")![0]!;
  expect(box.x2 - box.x1).toBeGreaterThan(150);
  expect(box.x1).toBeGreaterThanOrEqual(transcript.x1);
  expect(box.x2).toBeLessThanOrEqual(transcript.x2);
  if (caption) expect(at.get(caption)![0]!.y2).toBeLessThanOrEqual(box.y1);
  if (after) expect((await layout(after)).get(after)![0]!.y1).toBeGreaterThanOrEqual(box.y2);
  const expected = decodePng(bytes);
  const pixel = screen(transcript.x2);
  // Samples inside distinct solid shapes, clear of their antialiased edges.
  for (const [x, y] of [
    [0.2, 0.3],
    [0.7, 0.3],
    [0.3, 0.85],
  ] as const) {
    const offset =
      4 * (Math.floor(y * expected.height) * expected.width + Math.floor(x * expected.width));
    const color = expected.data.slice(offset, offset + 3);
    expect(
      near(
        pixel(box.x1 + x * (box.x2 - box.x1), box.y1 + y * (box.y2 - box.y1)),
        [color[0]!, color[1]!, color[2]!],
        10,
      ),
    ).toBe(true);
  }
  await shoot(name);
}
