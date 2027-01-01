import { CHAT_PROTOCOL, chatFilePath, chatFileText } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINES } from "../src/words.ts";
import { engineKey, type EngineKey } from "./stand-ins.ts";
import { ANA, createWorld, TEAM, type World } from "./world.ts";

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
  const file = { id: "F0IN", name: "plan.pdf", mimetype: "application/pdf", size: 5 };
  const files = [
    { ...file, user: ANA },
    { ...file, id: "F0THEIRS", name: "theirs.pdf", user: "U0OTHER" },
  ];
  await world.post(world.event(world.direct("read this", { subtype: "file_share", files })));
  const delivery = await engine.seen("event");
  await world.host.settled();
  return { engine, linkId, delivery };
};
const MIB = 1024 * 1024;
/** `size` bytes, made as they are read. */
const bytes = (size: number, made?: (piece: number) => void) => {
  let left = size;
  return new ReadableStream<Uint8Array>({
    pull(out) {
      const piece = Math.min(left, 64 * 1024);
      if (piece === 0) return out.close();
      left -= piece;
      made?.(piece);
      out.enqueue(new Uint8Array(piece));
    },
  });
};

describe("a file for the engine", () => {
  it("#4187: is read by the id a delivery named, for ten minutes, by that engine alone", async () => {
    const { linkId, delivery } = await withFile();
    expect(delivery).toMatchObject({
      files: [
        { id: "F0IN", name: "plan.pdf", type: "application/pdf", size: 5 },
        { id: "F0THEIRS", name: "theirs.pdf", others: true },
      ],
    });
    expect(delivery).not.toHaveProperty("files.0.others");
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

  it("#6381: is read and taken only by the version its request says, which the service has to take", async () => {
    const { linkId } = await withFile();
    const reads = async (...version: [number, (string | null)?]) =>
      (
        await world.file(
          own,
          "GET",
          chatFilePath(linkId, "F0IN"),
          {},
          undefined,
          undefined,
          version,
        )
      ).status;
    const gives = async (...version: [number, (string | null)?]) => {
      const given = { name: "plan.txt", size: "5" };
      const path = chatFilePath(linkId);
      return (await world.file(own, "POST", path, given, "hello", undefined, version)).status;
    };
    const NEXT = CHAT_PROTOCOL + 1;
    const wrong: [number, (string | null)?][] = [
      [CHAT_PROTOCOL, null],
      [CHAT_PROTOCOL, `0${CHAT_PROTOCOL}`],
      [CHAT_PROTOCOL, `${CHAT_PROTOCOL}.0`],
      [CHAT_PROTOCOL, String(NEXT)],
      [CHAT_PROTOCOL - 1, String(CHAT_PROTOCOL)],
      [CHAT_PROTOCOL - 1],
      [NEXT],
    ];
    for (const version of wrong) {
      expect(await reads(...version), String(version)).toBe(401);
      expect(await gives(...version), String(version)).toBe(401);
    }
    expect(world.slack.carried).toEqual([]);
    expect(await reads(CHAT_PROTOCOL)).toBe(200);
    expect(await gives(CHAT_PROTOCOL)).toBe(200);
    // A service of the next version goes by what each request was signed for.
    world.protocol = NEXT;
    expect(await reads(CHAT_PROTOCOL)).toBe(401);
    expect(await reads(NEXT)).toBe(200);
    expect(await gives(NEXT)).toBe(200);
  });

  it("#6381: a request is signed with its version, its place, its time and what it brings", () => {
    const given = {
      origin: "https://chat.example.com",
      method: "POST",
      path: "/file/link-1",
      at: 1_800_000_000_000,
      name: "plan%20b.txt",
      size: "5",
      send: "{}",
    } as const;
    expect(chatFileText(given, 7)).toBe(
      "clawtrate chat file 7\nhttps://chat.example.com\nPOST /file/link-1\n1800000000000\nplan%20b.txt\n5\n{}",
    );
  });

  it("#4187: one of someone else's is never given, whether they wrote the message or it only links to it", async () => {
    const { engine, linkId } = await withFile();
    const theirs = { id: "F0ASKED", name: "a.pdf", mimetype: "application/pdf", size: 5 };
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: "https://hooks.slack.com/actions/T0/1/abc",
        channel: { id: "C0ELSE" },
        message: {
          user: "U0OTHER",
          text: "see this",
          ts: world.stamp(),
          files: [{ ...theirs, user: "U0OTHER" }],
        },
      }),
    );
    expect(await engine.seen("event", (one) => one.kind === "ask")).toMatchObject({
      own: false,
      files: [{ name: "a.pdf", others: true }],
    });
    for (const id of ["F0THEIRS", "F0ASKED"])
      expect((await world.file(own, "GET", chatFilePath(linkId, id))).status).toBe(404);
    expect(world.slack.carried).toEqual([]);
    expect((await world.file(own, "GET", chatFilePath(linkId, "F0IN"))).status).toBe(200);
  });

  it("#4187: one that Slack gives no details of, or that is on a message they quote, is only named", async () => {
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    const file = { mimetype: "application/pdf", size: 5 };
    const files = [
      { id: "F0BARE", file_access: "check_file_info" },
      { id: "F0MINE", name: "mine.pdf", user: ANA },
      { id: "F0ODD", name: "odd.pdf", user: ANA, size: -1 },
    ];
    const attachments = [
      { text: "no file here" },
      {
        author_id: "U0OTHER",
        files: [{ ...file, id: "F0THEIRS", name: "theirs.pdf", user: "U0OTHER" }],
      },
      { author_id: ANA, files: [{ ...file, id: "F0OLD", name: "old.pdf", user: ANA }] },
      { author_id: "U0BOT", files: [{ ...file, id: "F0BOT", name: "bot.pdf", user: "U0BOT" }] },
    ];
    const more = { subtype: "file_share", files, attachments };
    await world.post(world.event(world.direct("read this", more)));
    const only = { size: 0, unreadable: true };
    const named = [
      { id: "F0BARE", name: "", type: "", ...only },
      { id: "F0MINE", name: "mine.pdf", type: "", ...only },
      { id: "F0ODD", name: "odd.pdf", type: "", ...only },
      { id: "F0THEIRS", name: "theirs.pdf", type: "application/pdf", others: true, ...only },
      { id: "F0OLD", name: "old.pdf", type: "application/pdf", ...only },
    ];
    const delivery = await engine.seen("event");
    expect(delivery.kind === "message" && delivery.files).toEqual(named);
    await world.host.settled();
    for (const { id } of named)
      expect((await world.file(own, "GET", chatFilePath(linkId, id))).status, id).toBe(404);
    expect(world.slack.of("files.info")).toEqual([]);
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
    // Slack stops reading at the start and after some MiB, until nothing more leaves the engine.
    // What the service took by then and Slack hasn't read, the service holds. The rest of what left
    // the engine is in the buffers of the connection between the two.
    const held = async (size: number) => {
      const stops = [0, 8 * MIB];
      const before = world.host.taken();
      const most = { service: 0, connection: 0 };
      let made = 0;
      world.slack.reading.each = async (read) => {
        if (stops[0] === undefined || read <= stops[0]) return;
        stops.shift();
        for (let last = -1; last !== made;) {
          last = made;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const taken = world.host.taken() - before;
        most.service = Math.max(most.service, taken - read);
        most.connection = Math.max(most.connection, made - taken);
      };
      const body = bytes(size, (piece) => (made += piece));
      const handed = await world.file(own, "POST", chatFilePath(linkId), given(size), body);
      expect(handed.status).toBe(200);
      expect(world.slack.carried.at(-1)).toMatchObject({ method: "POST", size });
      expect(stops).toEqual([]);
      return most;
    };
    const size = 32 * MIB;
    const [half, whole] = [await held(size / 2), await held(size)];
    expect(half.service).toBeLessThan(MIB);
    expect(whole.service).toBeLessThan(MIB);
    const larger = await world.file(own, "POST", chatFilePath(linkId), given(size + 1), "x");
    expect(larger.status).toBe(413);
  });

  it("#4187: isn't posted after its link ended while Slack took it in", async () => {
    const { engine, linkId, delivery } = await withFile();
    const other = await world.engine();
    await world.link(other, { user: "U0BEN", linkId: "link-2" });
    const handed = await world.file(own, "POST", chatFilePath(linkId), given(5), "hello");
    const { id } = (await handed.json()) as { id: string };
    const sendId = world.sendId();
    const sent = engine.call({
      kind: "send",
      sendId,
      linkId,
      threadId: delivery.threadId,
      at: world.now(),
      what: { as: "files", files: [id] },
    });
    await vi.waitFor(() => expect(world.host.everything()).toContain(sendId), { timeout: 5_000 });
    expect(await engine.call({ kind: "end", linkId })).toMatchObject({ ok: true });
    expect(await sent).toMatchObject({ value: { outcome: "failed", why: "not-linked" } });
    expect(world.slack.of("files.info")).toEqual([]);
    // The one post is the line about the unlink.
    expect(world.slack.of("chat.postMessage").map(({ body }) => body.text)).toEqual([
      LINES.unlinked(),
    ]);
  });

  it("#4187: the name of a file is in no store, log, error or address, whichever way the file goes and fails", async () => {
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    const file = { id: "F0IN", name: "canary.pdf", mimetype: "application/pdf", size: 5 };
    const more = { subtype: "file_share", files: [file] };
    await world.post(world.event(world.direct("read this", more)));
    const { threadId } = await engine.seen("event");
    const answers: string[] = [];
    const clean = () => {
      for (const each of [world.host.everything(), world.lines.join(), answers.join()])
        expect(each).not.toContain("canary");
      expect(world.slack.carried.map(({ path }) => path).join()).not.toContain("canary");
    };
    const read = async () =>
      answers.push(await (await world.file(own, "GET", chatFilePath(linkId, "F0IN"))).text());
    const hand = async () => {
      const path = chatFilePath(linkId);
      const answer = await (
        await world.file(own, "POST", path, given(5, "canary.pdf"), "hello")
      ).text();
      answers.push(answer);
      clean();
      return answer;
    };
    await read();
    world.slack.served.set("GET", () => new Response("canary-error", { status: 500 }));
    await read();
    clean();
    const { id } = JSON.parse(await hand()) as { id: string };
    const error = { ok: false, error: "canary-error" };
    for (const method of ["files.getUploadURLExternal", "files.completeUploadExternal"])
      for (const turn of [{ answer: error }, { drop: true } as const]) {
        world.slack.next(method, turn);
        await hand();
      }
    world.slack.served.set("POST", () => new Response("canary-error", { status: 500 }));
    await hand();
    for (const turn of [{ answer: error }, { drop: true } as const, undefined]) {
      if (turn) world.slack.next("chat.postMessage", turn);
      const what = { as: "files", files: [id] };
      const given = { kind: "send", sendId: world.sendId(), linkId, threadId, at: world.now() };
      answers.push(JSON.stringify(await engine.call({ ...given, what })));
      clean();
    }
    expect(world.slack.of("chat.postMessage")).toHaveLength(3);
  });

  it("#4187: cut short is handed over to nobody", async () => {
    const { linkId } = await withFile();
    const handed = await world.file(own, "POST", chatFilePath(linkId), given(50), "hello");
    expect(handed.status).not.toBe(200);
    expect(world.slack.of("files.completeUploadExternal")).toEqual([]);
  });
});
