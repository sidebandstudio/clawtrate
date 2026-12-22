import { chatFilePath } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engineKey, type EngineKey } from "./stand-ins.ts";
import { createWorld, TEAM, type World } from "./world.ts";

let world: World;
let own: EngineKey;
beforeEach(async () => {
  world = await createWorld();
  own = engineKey();
});
afterEach(() => world.close());

const withFile = async () => {
  const engine = await world.engine({}, own);
  const linkId = await world.link(engine);
  const files = [{ id: "F0IN", name: "plan.pdf", mimetype: "application/pdf", size: 5 }];
  await world.post(world.event(world.direct("read this", { subtype: "file_share", files })));
  const delivery = await engine.seen("event");
  await world.host.settled();
  return { engine, linkId, delivery };
};
const MIB = 1024 * 1024;
/** `size` bytes, made as they are read. */
const bytes = (size: number) => {
  let left = size;
  return new ReadableStream<Uint8Array>({
    pull(out) {
      const piece = Math.min(left, 64 * 1024);
      if (piece === 0) return out.close();
      left -= piece;
      out.enqueue(new Uint8Array(piece));
    },
  });
};

describe("a file for the engine", () => {
  it("#4187: is read by the id a delivery named, for ten minutes, by that engine alone", async () => {
    const { linkId, delivery } = await withFile();
    expect(delivery).toMatchObject({
      files: [{ id: "F0IN", name: "plan.pdf", type: "application/pdf", size: 5 }],
    });
    const path = chatFilePath(linkId, "F0IN");
    const read = await world.file(own, "GET", path);
    expect([read.status, await read.text()]).toEqual([200, "hello"]);
    expect(world.slack.carried).toMatchObject([
      { method: "GET", authorization: `Bearer xoxb-${TEAM}` },
    ]);
    // A file nobody named, another engine, another signature and an old one.
    expect((await world.file(own, "GET", chatFilePath(linkId, "F0ELSE"))).status).toBe(404);
    expect((await world.file(engineKey(), "GET", path)).status).toBe(404);
    const forged = { ...own, privateKey: engineKey().privateKey };
    expect((await world.file(forged, "GET", path)).status).toBe(401);
    const old = world.now() - 6 * 60_000;
    expect((await world.file(own, "GET", path, {}, undefined, old)).status).toBe(401);
    world.pass(10 * 60_000 + 1);
    expect((await world.file(own, "GET", path)).status).toBe(404);
    expect(world.slack.carried).toHaveLength(1);
  });

  it("#4187: a redirect is not followed, and Slack's sign-in goes nowhere else", async () => {
    const { linkId } = await withFile();
    world.slack.served.set("GET", () => Response.redirect("https://example.com/away"));
    expect((await world.file(own, "GET", chatFilePath(linkId, "F0IN"))).status).toBe(404);
    world.slack.next("files.info", {
      answer: { ok: true, file: { url_private_download: "https://example.com/plan.pdf" } },
    });
    expect((await world.file(own, "GET", chatFilePath(linkId, "F0IN"))).status).toBe(404);
    expect(world.slack.unknown).toEqual([]);
  });

  it("#4187: one larger than the bound is cut off", async () => {
    const { linkId } = await withFile();
    world.slack.served.set("GET", () => new Response(bytes(33 * MIB)));
    const read = await world.file(own, "GET", chatFilePath(linkId, "F0IN"));
    await expect(read.arrayBuffer()).rejects.toThrow();
  });
});

describe("a file from the engine", () => {
  const given = (size: number, name = "plan.pdf") => ({ name, size: String(size) });

  it("#4187: goes to Slack as the bot's own post, with links to the files alone", async () => {
    const { engine, linkId, delivery } = await withFile();
    const path = chatFilePath(linkId);
    const handed = await world.file(own, "POST", path, given(5), "hello");
    expect(handed.status).toBe(200);
    const { id } = (await handed.json()) as { id: string };
    expect(world.slack.of("files.completeUploadExternal")[0]!.body).toEqual({ files: [{ id }] });
    const send = (files: string[]) =>
      engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId,
        threadId: delivery.threadId,
        at: world.now(),
        what: { as: "files", files },
      });
    expect(await send([id])).toMatchObject({ value: { outcome: "posted" } });
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
    expect(world.slack.of("chat.postMessage")[0]!.body).toMatchObject({
      text: `<https://team.slack.com/files/U0BOT/${id}/${id}.pdf|${id}.pdf>`,
      username: "Otto",
      unfurl_links: true,
      unfurl_media: true,
    });
    // One this link never handed over.
    expect(await send(["F0ELSE"])).toMatchObject({ value: { outcome: "failed", why: "refused" } });
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
  });

  it("#4187: of the largest size passes through without being held", async () => {
    const { linkId } = await withFile();
    const size = 32 * MIB;
    let most = 0;
    const before = process.memoryUsage().arrayBuffers;
    const watch = setInterval(() => {
      most = Math.max(most, process.memoryUsage().arrayBuffers - before);
    }, 5);
    const handed = await world.file(own, "POST", chatFilePath(linkId), given(size), bytes(size));
    clearInterval(watch);
    expect(handed.status).toBe(200);
    expect(world.slack.carried.at(-1)).toMatchObject({ method: "POST", size });
    // Garbage waits to be collected, so this is a bound and not a measure.
    expect(most).toBeLessThan(size);
    const larger = await world.file(own, "POST", chatFilePath(linkId), given(size + 1), "x");
    expect(larger.status).toBe(413);
  });

  it("#4187: cut short is handed over to nobody", async () => {
    const { linkId } = await withFile();
    const handed = await world.file(own, "POST", chatFilePath(linkId), given(50), "hello");
    expect(handed.status).not.toBe(200);
    expect(world.slack.of("files.completeUploadExternal")).toEqual([]);
  });
});
