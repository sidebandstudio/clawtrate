// A file a bot attaches that isn't a picture (F-115). When a bot's answer ends
// with `MEDIA:` lines, the gateway stages each file and its history gives the
// row an `attachment` block per document, an `audio` or `video` block per
// recording, or an `attachment_error` block for a file it couldn't hand over.
// The live events carry none of them. The rows below are as a development
// gateway recorded them (OpenClaw 2026.10.6, the `#attach` scenario), with the
// ids kept.

import { describe, expect, it } from "vitest";
import { toBase64 } from "../src/bytes.ts";
import { utf8Length } from "../src/encoding.ts";
import { isTooLargeToSave, MAX_CHAT_FILE_BYTES } from "../src/chat-files.ts";
import { ClawtrateClient, FILE_FROM_ANOTHER_GATEWAY } from "../src/client.ts";
import { CONNECTION_CHANGED } from "../src/failure-words.ts";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import type { HttpFetch, HttpResponseLike } from "../src/host.ts";
import { mapHistory } from "../src/mapping.ts";
import { cleanFileName, MAX_FILE_NAME_BYTES, MAX_RAW_FILE_NAME_CHARS } from "../src/file-names.ts";
import { READ_SCOPES } from "../src/scopes.ts";
import { enforceState } from "../src/state-bounds.ts";
import type { Transcript } from "../src/types.ts";
import { FAST, grantingGateway, KEY, URL_A } from "./client-harness.ts";
import { deferred, memoryStorage, sleep, testHost, tokenKey, until } from "./fake-gateway.ts";

const PDF = "artifact_managed_media_470797d5-f45d-444a-901d-21a6bd2c2f96";
const NOTES = "artifact_managed_media_dcdee85c-5f62-4293-9cc5-68c53084eba3";
const outgoing = (artifactId: string) =>
  `/api/chat/media/outgoing/${encodeURIComponent(KEY)}/${artifactId.slice(-36)}/full`;
const attachment = (artifactId: string, label: string, mimeType: string, sizeBytes: number) => ({
  type: "attachment",
  attachment: {
    artifactId,
    url: outgoing(artifactId),
    kind: "document",
    label,
    mimeType,
    sizeBytes,
  },
});
const ROW = "d2659f35-1bb5-4140-bdd5-53d9ea49d1da";
const TEXT = "Both reviews are in this two-page draft.";

/** The person's ask, the bot's write, and its answer with `content` as the gateway gives it. */
function run(content: unknown[], ask = "#attach") {
  const meta = (id: string, seq: number) => ({ runId: "probe-attach", id, seq });
  return [
    { role: "user", content: ask, __openclaw: { id: "u1", seq: 1 } },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call_351abac4c7bdd8be",
          name: "write",
          arguments: { path: "reports/reviews-draft.pdf", content: "%PDF-1.4\n" },
        },
      ],
      model: "dev-1",
      __openclaw: meta("6ccca801-364d-4203-991b-a4c93fcf9346", 2),
    },
    {
      role: "toolResult",
      toolCallId: "call_351abac4c7bdd8be",
      toolName: "write",
      content: [{ type: "text", text: "Successfully wrote 861 bytes" }],
      isError: false,
      __openclaw: meta("4b3c1a2e-0000-4000-8000-000000000003", 3),
    },
    {
      role: "assistant",
      content,
      model: "dev-1",
      stopReason: "stop",
      __openclaw: meta(ROW, 4),
    },
  ];
}

const ATTACHED = [
  { type: "text", text: TEXT },
  attachment(PDF, "reviews-draft.pdf", "application/pdf", 861),
  attachment(NOTES, "reviews.txt", "text/plain", 55),
];

describe("F-115: a file a bot attaches, in history", () => {
  it("F-115: each attachment block is a file of the message that carried it, in its order, with the gateway's name, type and size, and its address is never kept", () => {
    const rows = run(ATTACHED);
    const sentAt = 1_784_000_000_000;
    const turn = mapHistory([...rows.slice(0, -1), { ...rows.at(-1), timestamp: sentAt }]).at(-1)!;
    expect(turn.files).toEqual([
      {
        artifactId: PDF,
        name: "reviews-draft.pdf",
        mimeType: "application/pdf",
        sizeBytes: 861,
        sentAt,
        messageId: ROW,
      },
      {
        artifactId: NOTES,
        name: "reviews.txt",
        mimeType: "text/plain",
        sizeBytes: 55,
        sentAt,
        messageId: ROW,
      },
    ]);
    expect(turn.pictures).toBeUndefined();
    const said = turn.blocks.find((block) => block.kind === "text");
    expect(said?.kind === "text" && said.text).toBe(TEXT);
    expect(JSON.stringify(turn.files)).not.toContain("/api/chat/media");
  });

  it("F-115: audio, video, another block that names an artifact and an attachment of another kind are files too; a picture is not", () => {
    const files = mapHistory(
      run([
        { type: "text", text: TEXT },
        {
          type: "audio",
          artifactId: "artifact_managed_media_918577ee-2ad0-4853-a314-7e97363a6b6d",
          url: "/x",
          openUrl: "/x",
          fileName: "tone.wav",
          mimeType: "audio/wav",
          playback: "native",
          sizeBytes: 44,
        },
        {
          type: "video",
          artifactId: "artifact_managed_media_v",
          fileName: "clip.mp4",
          mimeType: "video/mp4",
          sizeBytes: 9_000,
        },
        { type: "file", artifactId: "artifact_other", title: "plan.key", sizeBytes: 12 },
        // A known kind without an id is still a row, with nothing to read; an unknown one isn't.
        { type: "audio", fileName: "memo.m4a", mimeType: "audio/mp4" },
        { type: "file", title: "no-id.key" },
        {
          type: "attachment",
          attachment: { artifactId: "artifact_k", kind: "sheet", label: "costs.xlsx" },
        },
        {
          type: "image",
          artifactId: "artifact_managed_image_1",
          alt: "sun.png",
          mimeType: "image/png",
        },
      ]),
    ).at(-1)!.files!;
    expect(files.find((file) => file.name === "memo.m4a")?.artifactId).toBeNull();
    expect(files.map((file) => [file.name, file.mimeType, file.sizeBytes])).toEqual([
      ["tone.wav", "audio/wav", 44],
      ["clip.mp4", "video/mp4", 9_000],
      ["plan.key", null, 12],
      ["memo.m4a", "audio/mp4", null],
      ["costs.xlsx", null, null],
    ]);
  });

  it("F-115: a file the gateway couldn't hand over keeps its row, with nothing to read", () => {
    const files = mapHistory(
      run([
        { type: "text", text: "Bin." },
        {
          type: "attachment_error",
          attachment: {
            code: "delivery-failed",
            kind: "document",
            label: "blob.bin",
            mimeType: "application/octet-stream",
          },
        },
      ]),
    ).at(-1)!.files;
    expect(files).toEqual([
      {
        artifactId: null,
        name: "blob.bin",
        mimeType: "application/octet-stream",
        sizeBytes: null,
        messageId: ROW,
      },
    ]);
  });

  it("F-115: a message that is only a file is a turn with that file", () => {
    const items = mapHistory(run([attachment(NOTES, "reviews.txt", "text/plain", 55)]));
    const turn = items.at(-1)!;
    expect(turn.role).toBe("assistant");
    expect(turn.files?.map((file) => file.name)).toEqual(["reviews.txt"]);
    expect(turn.blocks.some((block) => block.kind === "text")).toBe(false);
  });

  it("F-115: missing or malformed fields still give the file, from what it has", () => {
    const files = mapHistory(
      run([
        { type: "attachment" },
        { type: "attachment", attachment: "nonsense" },
        {
          type: "attachment",
          attachment: {
            artifactId: 42,
            label: ["x"],
            mimeType: "not a type",
            sizeBytes: -3,
          },
        },
        {
          type: "attachment",
          attachment: {
            artifactId: PDF,
            label: "draft.pdf",
            mimeType: "APPLICATION/PDF",
            sizeBytes: 1.5,
          },
        },
        { type: "attachment_error" },
      ]),
    ).at(-1)!.files!;
    expect(
      files.map((file) => [file.artifactId, file.name, file.mimeType, file.sizeBytes]),
    ).toEqual([
      [null, "File", null, null],
      [null, "File", null, null],
      [null, "File", null, null],
      [PDF, "draft.pdf", "application/pdf", null],
      [null, "File", null, null],
    ]);
  });

  it("F-115: the same file twice in one turn shows once, where it first came", () => {
    const files = mapHistory(
      run([...ATTACHED, attachment(PDF, "reviews-draft.pdf", "application/pdf", 861)]),
    ).at(-1)!.files!;
    expect(files.map((file) => file.artifactId)).toEqual([PDF, NOTES]);
  });

  it("F-115: the files a turn keeps are bounded, per turn and across the history page", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      attachment(`artifact_managed_media_${i}`, `file-${i}.txt`, "text/plain", i),
    );
    const items = mapHistory(run(many));
    const transcript = { items } as unknown as Transcript;
    const kept = enforceState({ transcripts: { [KEY]: transcript } } as never) as unknown as {
      transcripts: Record<string, Transcript>;
    };
    expect(kept.transcripts[KEY]!.items.at(-1)!.files).toHaveLength(20);
  });
});

describe("F-115: a file a bot attaches, live", () => {
  it("F-115: the live events name no file; the row's files come when the gateway says the message changed and history is read again", async () => {
    const gateway = grantingGateway();
    let history: unknown[] = run([{ type: "text", text: "Earlier." }]).slice(0, 1);
    gateway.handlers["chat.history"] = () => ({ messages: history });
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: READ_SCOPES,
        heldScopes: READ_SCOPES,
      }),
    });
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await until(() => client.state.discovery.status === "ready");
    client.openSession(KEY);
    await until(() => client.state.transcripts[KEY]?.status === "ready");
    // As the gateway sent them: the final row's message and the run's end carry only the text.
    gateway.emit("session.message", {
      sessionKey: KEY,
      messageId: ROW,
      message: {
        role: "assistant",
        content: [{ type: "text", text: TEXT }],
        __openclaw: { runId: "probe-attach", id: ROW, seq: 4 },
      },
    });
    // At the run's end the row holds only its text: the history read then shows no file.
    history = run([{ type: "text", text: TEXT }]);
    const reads = gateway.calls("chat.history").length;
    gateway.emit("chat", {
      runId: "probe-attach",
      sessionKey: KEY,
      seq: 24,
      state: "final",
      stopReason: "stop",
      message: {
        role: "assistant",
        content: [{ type: "text", text: TEXT }],
        openclawDisplayContent: [],
      },
    });
    await until(() => gateway.calls("chat.history").length > reads);
    await until(() =>
      client.state.transcripts[KEY]!.items.some((item) =>
        item.blocks.some((block) => block.kind === "text" && block.text === TEXT),
      ),
    );
    expect(client.state.transcripts[KEY]!.items.some((item) => item.files)).toBe(false);
    // Just after, the gateway writes the files into the row and says the message changed.
    history = run(ATTACHED);
    gateway.emit("sessions.changed", { sessionKey: KEY, phase: "message" });
    await until(() => client.state.transcripts[KEY]!.items.some((item) => item.files?.length));
    const turn = client.state.transcripts[KEY]!.items.find((item) => item.files)!;
    expect(turn.files!.map((file) => file.name)).toEqual(["reviews-draft.pdf", "reviews.txt"]);
    client.stop();
  });
});

describe("F-115: the name shown and offered for saving", () => {
  it("F-115: keeps only the last path part, takes out control, format and separator characters and lone surrogates, and is never empty", () => {
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("C:\\Users\\someone\\report.pdf")).toBe("report.pdf");
    expect(cleanFileName("a\u0007b\u0000c.txt")).toBe("abc.txt");
    expect(cleanFileName("invoice\u202Efdp.exe")).toBe("invoicefdp.exe");
    expect(cleanFileName("re\u200Bport.pdf")).toBe("report.pdf");
    expect(cleanFileName("a\u2060.pdf")).toBe("a.pdf");
    expect(cleanFileName("a\u00ADb.pdf")).toBe("ab.pdf");
    expect(cleanFileName("a\u{E0041}.pdf")).toBe("a.pdf");
    expect(cleanFileName("a\u2028b.pdf")).toBe("ab.pdf");
    expect(cleanFileName("a\u2029b.pdf")).toBe("ab.pdf");
    expect(cleanFileName("a\uD800b.pdf")).toBe("ab.pdf");
    expect(cleanFileName("\uFEFFnotes.txt")).toBe("notes.txt");
    expect(cleanFileName("  ..  ")).toBe("File");
    expect(cleanFileName("")).toBe("File");
    expect(cleanFileName(null)).toBe("File");
    expect(cleanFileName("folder/")).toBe("File");
  });

  // A user part, built here so the source holds no address: made-up words only.
  const userPart = `${["someone", "made-up-word"].join(":")}${"@"}`;

  it("F-115: a name shaped like a link gives its last path segment only: its query, fragment and user part never reach the name", () => {
    expect(cleanFileName("https://files.example/reports/report.pdf?key=made-up-word")).toBe(
      "report.pdf",
    );
    expect(cleanFileName("https://files.example/reports/report.pdf#page-two")).toBe("report.pdf");
    expect(cleanFileName(`https://${userPart}files.example/report.pdf`)).toBe("report.pdf");
    expect(cleanFileName(`https://${userPart}files.example/a/report.pdf?key=word#page`)).toBe(
      "report.pdf",
    );
    // A query that holds a path of its own is still the query.
    expect(cleanFileName("https://files.example/report.pdf?next=/a/b/c.txt")).toBe("report.pdf");
    // Any scheme, or none but the slashes; and a hidden character can't hide the start.
    expect(cleanFileName("s3://bucket/runs/notes.txt?sig=made-up-word")).toBe("notes.txt");
    expect(cleanFileName("//files.example/notes.txt?key=word")).toBe("notes.txt");
    expect(cleanFileName("\u200Bhttps://files.example/notes.txt?key=word")).toBe("notes.txt");
    // Decoded where that names no folder.
    expect(cleanFileName("https://files.example/trail%20report.pdf")).toBe("trail report.pdf");
    expect(cleanFileName("https://files.example/a%2Fb.pdf")).toBe("a%2Fb.pdf");
    expect(cleanFileName("https://files.example/bad%E0.pdf")).toBe("bad%E0.pdf");
  });

  it("F-115: an encoded ? or # in a file's own name is its name, never a query's start", () => {
    expect(cleanFileName("https://files.example/what%3F.pdf?key=word")).toBe("what?.pdf");
    expect(cleanFileName("https://files.example/item%231.txt#top")).toBe("item#1.txt");
  });

  it("F-115: a link with no path names no file: never its host or its user part", () => {
    expect(cleanFileName(`https://${userPart}files.example`)).toBe("File");
    expect(cleanFileName(`https://${userPart}files.example?key=word`)).toBe("File");
    expect(cleanFileName("https://files.example/")).toBe("File");
  });

  it("F-115: every separator form a link parser accepts is read as a link: backslashes and odd runs of slashes bring no query, fragment or user part", () => {
    expect(cleanFileName("https:\\\\files.example\\a.pdf?key=word")).toBe("a.pdf");
    expect(cleanFileName("https:\\\\files.example/a.pdf?key=word")).toBe("a.pdf");
    expect(cleanFileName("https:/files.example/a.pdf#page")).toBe("a.pdf");
    // A backslash inside the path is a folder separator too.
    expect(cleanFileName("https://files.example/folder\\report.pdf")).toBe("report.pdf");
    expect(cleanFileName(`https:///${userPart}files.example/a.pdf`)).toBe("a.pdf");
    expect(cleanFileName(`https:///${userPart}files.example`)).toBe("File");
    expect(cleanFileName("///files.example/notes.txt#top")).toBe("notes.txt");
  });

  it("F-115: a link inside a link's path never names the file with its host or its user part", () => {
    // The inner link's own file is still the last segment.
    expect(cleanFileName("https://outer.example/go/https://inner.example/plan.pdf?key=word")).toBe(
      "plan.pdf",
    );
    // An inner host, or a user part before one, as the last segment is no name.
    expect(cleanFileName(`https://outer.example/go/${userPart}inner.example`)).toBe("File");
    expect(cleanFileName("https://outer.example/go/https:")).toBe("https:");
    // The last segment an encoded link: its own file name, never its host or user part.
    const inner = encodeURIComponent(`https://${userPart}inner.example/plan.pdf`);
    expect(cleanFileName(`https://outer.example/go/${inner}`)).toBe("plan.pdf");
    expect(cleanFileName(`https://outer.example/go/${encodeURIComponent("//inner.example")}`)).toBe(
      "File",
    );
  });

  it("F-115: a Windows network path is a path: its last segment as it is, with no link reading and no decoding", () => {
    expect(cleanFileName("\\\\server\\share\\budget#final.pdf")).toBe("budget#final.pdf");
    expect(cleanFileName("\\\\server\\share\\notes%20draft.txt")).toBe("notes%20draft.txt");
    expect(cleanFileName("\\\\server\\share/what?.txt")).toBe("what?.txt");
  });

  it("F-115: punctuation in a link's encoded file name never makes it File", () => {
    const name = ["Report: drafts ", " 2x.pdf"].join("@");
    expect(cleanFileName(`https://files.example/${encodeURIComponent(name)}`)).toBe(name);
    expect(cleanFileName("https://files.example/Report%3A%20drafts.pdf")).toBe(
      "Report: drafts.pdf",
    );
  });

  it("F-115: an embedded link with no file name of its own gives File, never the inner host", () => {
    expect(cleanFileName("https://outer.example/go/https://inner.example")).toBe("File");
    expect(cleanFileName("https://outer.example/go/https:/inner.example")).toBe("File");
    expect(cleanFileName("https://outer.example/go/https%3A%2Finner.example")).toBe("File");
    expect(cleanFileName("https://outer.example/go/https%3A%2F%2Finner.example")).toBe("File");
  });

  it("F-115: a recognised scheme is read as a link whatever its slashes, in any letter case", () => {
    expect(cleanFileName("https:files.example/a.pdf?t=word")).toBe("a.pdf");
    expect(cleanFileName("HTTPS:files.example/a.pdf?t=word")).toBe("a.pdf");
    expect(cleanFileName("File:///notes/a.txt#top")).toBe("a.txt");
  });

  it("F-115: every ordinary name the rule lists reads as it did before: a plain name, a drive path and a network path keep every character", () => {
    const at = ["a", "b.pdf"].join("@");
    // What these gave before link-shaped names were read: their last segment, as it is.
    const table: Array<[string, string]> = [
      ["what? notes.txt", "what? notes.txt"],
      ["item #1.txt", "item #1.txt"],
      ["notes: draft.txt", "notes: draft.txt"],
      [at, at],
      ["trail%20report.pdf", "trail%20report.pdf"],
      ["folder/plan?v2.md", "plan?v2.md"],
      ["C:\\notes\\plan.txt", "plan.txt"],
      ["C:/notes/plan.txt", "plan.txt"],
      ["C:plan.txt", "C:plan.txt"],
      ["\\\\server\\share\\budget#final.pdf", "budget#final.pdf"],
      ["notes on https.txt", "notes on https.txt"],
      ["s3 bucket: notes.txt", "s3 bucket: notes.txt"],
    ];
    for (const [name, before] of table) expect(cleanFileName(name), name).toBe(before);
  });

  it(`F-115: a name is read from its first ${MAX_RAW_FILE_NAME_CHARS} characters, and reading a very long one takes no time`, () => {
    expect(MAX_RAW_FILE_NAME_CHARS).toBe(8_192);
    // A link longer than the bound is cut, then read: its query past the bound is never there.
    const long = `https://files.example/${"a".repeat(MAX_RAW_FILE_NAME_CHARS)}.pdf?key=word`;
    const cut = cleanFileName(long);
    expect(cut).toMatch(/^a+…$/);
    expect(cut).not.toContain("?");
    // Made to make a pattern scan the same text again and again: it returns at once.
    for (const crafted of [
      `https://files.example/${":".repeat(300_000)}`,
      `https://files.example/${"a:".repeat(150_000)}x`,
      `${":".repeat(300_000)}@`,
      `//${"/".repeat(300_000)}`,
    ]) {
      const started = Date.now();
      cleanFileName(crafted);
      expect(Date.now() - started).toBeLessThan(50);
    }
  });

  it("F-115: a drive path and a name with a colon are not links, and keep their names", () => {
    expect(cleanFileName("C:\\notes\\plan.txt")).toBe("plan.txt");
    expect(cleanFileName("C:/notes/plan.txt")).toBe("plan.txt");
    expect(cleanFileName("notes: draft.txt")).toBe("notes: draft.txt");
    // An at sign in a file's own name is its punctuation (built so the source holds no address).
    const atName = ["a", "b.pdf"].join("@");
    expect(cleanFileName(atName)).toBe(atName);
    expect(cleanFileName("https://files.example/a%40b.pdf")).toBe(atName);
  });

  it("F-115: a plain file name that holds a ? or # keeps it", () => {
    expect(cleanFileName("what? notes.txt")).toBe("what? notes.txt");
    expect(cleanFileName("item #1.txt")).toBe("item #1.txt");
    expect(cleanFileName("folder/plan?v2.md")).toBe("plan?v2.md");
    // A name that only mentions a scheme is not shaped like a link.
    expect(cleanFileName("notes on https.txt")).toBe("notes on https.txt");
  });

  it(`F-115: a long name is cut to ${MAX_FILE_NAME_BYTES} UTF-8 bytes between characters, with its extension kept`, () => {
    const bytes = utf8Length;
    const cut = cleanFileName(`${"a".repeat(400)}.pdf`);
    expect(cut.endsWith("….pdf")).toBe(true);
    expect(bytes(cut)).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
    expect(bytes(cut)).toBeGreaterThan(MAX_FILE_NAME_BYTES - 4);
    const exact = `${"b".repeat(MAX_FILE_NAME_BYTES - 4)}.txt`;
    expect(cleanFileName(exact)).toBe(exact);
    // Emoji are four bytes each: never cut inside one, never over the limit.
    const emoji = cleanFileName(`${"\u{1F4C4}".repeat(300)}.pdf`);
    expect(bytes(emoji)).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
    expect(emoji).toMatch(/^(?:\u{1F4C4})+….pdf$/u);
    expect(emoji.length).toBeLessThanOrEqual(255);
    // Fewer than 255 characters, more than 255 bytes: still cut.
    const short = cleanFileName(`${"\u{1F4C4}".repeat(100)}.pdf`);
    expect(bytes(short)).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES);
    expect(short.endsWith("….pdf")).toBe(true);
  });
});

describe("F-115: a file a bot attaches, read", () => {
  const BYTES = Uint8Array.from("%PDF-1.4\nthe two reviews\n%%EOF\n", (char) => char.charCodeAt(0));
  const ISSUED = `${outgoing(PDF)}?mediaTicket=v1.eyJzY29wZSI6Im1hbmFnZWQifQ.wvFYVx-PH9Ic0Rq3n8dJt2LmWbYk5sAeUoCiGzXhT1v`;

  function response(status: number, headers: Record<string, string>, body: Uint8Array) {
    let done = false;
    const reply: HttpResponseLike = {
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      body: {
        getReader: () => ({
          read: async () => (done ? { done: true } : ((done = true), { done: false, value: body })),
          cancel: async () => {},
        }),
        cancel: async () => {},
      },
    };
    return reply;
  }

  async function open(
    fetch: HttpFetch,
    download: () => unknown = () => ({
      url: ISSUED,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }),
  ) {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = () => ({ messages: run(ATTACHED) });
    gateway.handlers["artifacts.download"] = download;
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-a" });
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: READ_SCOPES,
        heldScopes: READ_SCOPES,
      }),
    });
    const client = new ClawtrateClient({ ...testHost(gateway, storage), fetch }, FAST);
    await client.start();
    await until(() => client.state.discovery.status === "ready");
    client.openSession(KEY);
    await until(() => client.state.transcripts[KEY]?.status === "ready");
    return { client, gateway };
  }

  it("F-115: on a read-only connection the file is read through the download the gateway issues for its id, whatever its type, and nothing the message names", async () => {
    const fetched: string[] = [];
    const { client, gateway } = await open(async (url) => {
      fetched.push(url);
      return response(200, { "content-type": "Application/PDF; charset=binary" }, BYTES);
    });
    expect(gateway.calls("artifacts.download")).toEqual([]);
    const read = await client.readChatFile(KEY, PDF);
    expect(read).toEqual({
      status: "content",
      mimeType: "application/pdf",
      bytes: BYTES.length,
      transfer: { id: null, chunks: 1, data: toBase64(BYTES) },
    });
    expect(gateway.calls("artifacts.download")).toEqual([{ sessionKey: KEY, artifactId: PDF }]);
    expect(fetched).toEqual([`http://${new URL(URL_A).host}${ISSUED}`]);
    client.stop();
  });

  it("F-115: a download in OpenClaw 2026.11.10's form, a grant on the connection, is read the same way, its ticket's encoded slash sent as issued", async () => {
    const newer = `${outgoing(PDF)}?mediaTicket=6f1c2a9e-3b7d-4e58-a0c4-9d2e81f7b630%2FQm9vay1yZXZpZXdzLWdyYW50LXRva2VuLWZvci10ZXM`;
    const fetched: string[] = [];
    const { client } = await open(
      async (url) => {
        fetched.push(url);
        return response(200, { "content-type": "application/pdf" }, BYTES);
      },
      () => ({ url: newer, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
    );
    expect(await client.readChatFile(KEY, PDF)).toMatchObject({
      status: "content",
      bytes: BYTES.length,
    });
    expect(fetched).toEqual([`http://${new URL(URL_A).host}${newer}`]);
    client.stop();
  });

  it(`F-115: a file over ${MAX_CHAT_FILE_BYTES} bytes, by the size the gateway gave or the bytes it sent, is too large; a refused read says why`, async () => {
    expect(isTooLargeToSave(MAX_CHAT_FILE_BYTES)).toBe(false);
    expect(isTooLargeToSave(MAX_CHAT_FILE_BYTES + 1)).toBe(true);
    expect(isTooLargeToSave(null)).toBe(false);
    const declared = await open(async () =>
      response(200, { "content-length": String(MAX_CHAT_FILE_BYTES + 1) }, BYTES),
    );
    expect(await declared.client.readChatFile(KEY, PDF)).toEqual({
      status: "too-large",
      limit: MAX_CHAT_FILE_BYTES,
    });
    declared.client.stop();
    const sent = await open(async () => response(200, {}, new Uint8Array(MAX_CHAT_FILE_BYTES + 1)));
    expect(await sent.client.readChatFile(KEY, PDF)).toEqual({
      status: "too-large",
      limit: MAX_CHAT_FILE_BYTES,
    });
    sent.client.stop();
    const gone = await open(
      async () => response(200, {}, BYTES),
      () => {
        throw new Error("artifact not found");
      },
    );
    expect(await gone.client.readChatFile(KEY, PDF)).toEqual({
      status: "failed",
      message: expect.stringMatching(/^The gateway didn't give this file: .*artifact not found$/),
    });
    gone.client.stop();
    const unissued = await open(
      async () => response(200, {}, BYTES),
      () => ({ url: outgoing(PDF), expiresAt: new Date(Date.now() + 300_000).toISOString() }),
    );
    expect(await unissued.client.readChatFile(KEY, PDF)).toEqual({
      status: "failed",
      message: "The gateway didn't give a download for this file.",
    });
    unissued.client.stop();
    const refused = await open(async () => response(401, {}, BYTES));
    expect(await refused.client.readChatFile(KEY, PDF)).toEqual({
      status: "failed",
      message: "The gateway refused this file's download ticket.",
    });
    refused.client.stop();
  });

  it("F-307: a file the gateway lists without its content, or at an address somewhere else, is never fetched and says which", async () => {
    const fetched: string[] = [];
    const fetch: HttpFetch = async (url) => {
      fetched.push(url);
      return response(200, {}, BYTES);
    };
    const unsupported = await open(fetch, () => {
      throw new Error("artifact_download_unsupported");
    });
    expect(await unsupported.client.readChatFile(KEY, PDF)).toEqual({
      status: "unsupported",
      message: "The gateway lists this file, but not its content.",
    });
    unsupported.client.stop();
    const away = "https://help.library.example/files/lending-faq.pdf?x=1";
    const elsewhere = await open(fetch, () => ({ url: away }));
    expect(await elsewhere.client.readChatFile(KEY, PDF)).toEqual({
      status: "elsewhere",
      url: away,
      host: "help.library.example",
      message: "This file is at help.library.example, outside the gateway.",
    });
    elsewhere.client.stop();
    // The gateway's own origin, or a scheme that isn't the web's, is not "somewhere else".
    for (const url of [
      `http://${new URL(URL_A).host}/files/lending-faq.pdf`,
      "file:///etc/hosts",
      "javascript:alert(1)",
    ]) {
      const own = await open(fetch, () => ({ url }));
      expect(await own.client.readChatFile(KEY, PDF)).toEqual({
        status: "failed",
        message: "The gateway didn't give a download for this file.",
      });
      own.client.stop();
    }
    expect(fetched).toEqual([]);
  });

  it("F-307: an address elsewhere that carries a user name or a password is never passed on: only its host is", async () => {
    const fetched: string[] = [];
    const fetch: HttpFetch = async (url) => {
      fetched.push(url);
      return response(200, {}, BYTES);
    };
    // The sign-in and the host joined here, so no line of this file reads as an address of mail.
    const at = (signIn: string) =>
      `https://${signIn}${"@"}help.library.example/files/lending-faq.pdf`;
    for (const away of [at("reader:s3cret"), at("reader"), at(":s3cret")]) {
      const elsewhere = await open(fetch, () => ({ url: away }));
      const read = await elsewhere.client.readChatFile(KEY, PDF);
      expect(read).toEqual({
        status: "elsewhere",
        url: null,
        host: "help.library.example",
        message: "This file is at help.library.example, outside the gateway.",
      });
      expect(JSON.stringify(read)).not.toContain("s3cret");
      expect(JSON.stringify(read)).not.toContain("reader");
      elsewhere.client.stop();
    }
    expect(fetched).toEqual([]);
  });

  it("F-115: the bridge takes a file read only with a task key, an id and the stamp of the gateway that drew it", () => {
    const stamp = { gatewayId: "gateway-a", target: 3 };
    expect(parseBridgeCommand({ type: "readChatFile", key: KEY, artifactId: PDF, stamp })).toEqual({
      type: "readChatFile",
      key: KEY,
      artifactId: PDF,
      stamp,
    });
    expect(() => parseBridgeCommand({ type: "readChatFile", key: KEY, stamp })).toThrow();
    expect(() => parseBridgeCommand({ type: "readChatFile", key: KEY, artifactId: PDF })).toThrow();
  });

  it("F-115: a viewer that leaves while the read waits for the gateway's identity asks nothing", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { client, gateway } = await open(async () => {
      await held;
      return response(200, {}, BYTES);
    });
    // Four reads hold the file reads' places, so the viewer's read waits for one.
    const busy = Array.from({ length: 4 }, () => client.readChatFile(KEY, PDF));
    await until(() => gateway.calls("artifacts.download").length === 4);
    const viewer = {};
    const stamp = { gatewayId: "gateway-a", target: client.state.connection.target };
    const reading = client.readChatFile(KEY, PDF, { owner: viewer }, stamp);
    // Meanwhile the identity the client knew is forgotten: the next check asks again, and waits.
    const identity = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => identity.promise;
    (client as unknown as { gatewayIdentity: unknown }).gatewayIdentity = null;
    const asked = gateway.calls("gateway.identity.get").length;
    // The places free up; the viewer's read takes one and waits on the identity, then the viewer goes.
    release();
    await Promise.allSettled(busy);
    await until(() => gateway.calls("gateway.identity.get").length > asked);
    client.withdraw(viewer);
    identity.resolve({ deviceId: "gateway-a" });
    await expect(reading).rejects.toThrow();
    expect(gateway.calls("artifacts.download")).toHaveLength(4);
    client.stop();
  });

  it("F-115: a read still waiting its turn is withdrawn when its viewer closes the task, and one for a task still open runs", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { client, gateway } = await open(async () => {
      await held;
      return response(200, {}, BYTES);
    });
    // Four reads hold the file reads' places, so both viewers' reads wait for one.
    const busy = Array.from({ length: 4 }, () => client.readChatFile(KEY, PDF));
    await until(() => gateway.calls("artifacts.download").length === 4);
    const stamp = { gatewayId: "gateway-a", target: client.state.connection.target };
    // The staying viewer's channel is narrow, so its file comes in parts.
    const leaving = createBridgeSession(client);
    const staying = createBridgeSession(client, { maxResultChars: 1 });
    await leaving.apply({ type: "openSession", key: KEY });
    await staying.apply({ type: "openSession", key: KEY });
    const left = leaving.apply({ type: "readChatFile", key: KEY, artifactId: PDF, stamp });
    const kept = staying.apply({ type: "readChatFile", key: KEY, artifactId: PDF, stamp });
    // The wait for a place polls every 100 ms and keeps no queue to look at: past one poll, both
    // reads have passed their gateway check and are waiting, while the four still hold the places.
    await sleep(150);
    expect(gateway.calls("artifacts.download")).toHaveLength(4);
    await leaving.apply({ type: "closeSession", key: KEY });
    release();
    await Promise.all(busy);
    await expect(left).rejects.toThrow("The request was withdrawn.");
    const read = await kept;
    expect(read).toMatchObject({ status: "content", bytes: BYTES.length });
    expect(gateway.calls("artifacts.download")).toHaveLength(5);
    // Its parts are read through its viewer, and closing the task lets go of the rest.
    const transfer = (read as { transfer: { id: string } }).transfer;
    expect(await staying.apply({ type: "readFileChunk", id: transfer.id, index: 1 })).toEqual({
      data: expect.any(String),
    });
    const transfers = (client as unknown as { fileTransfers: { size: number } }).fileTransfers;
    expect(transfers.size).toBe(1);
    await staying.apply({ type: "closeSession", key: KEY });
    expect(transfers.size).toBe(0);
    client.stop();
  });

  it("F-115: a file read that a reconnect crosses is refused and its transfer let go; on the same socket it reads", async () => {
    let release: () => void = () => {};
    let held = new Promise<void>((resolve) => (release = resolve));
    const { client, gateway } = await open(async () => {
      await held;
      return response(200, {}, BYTES);
    });
    const transfers = (client as unknown as { fileTransfers: { size: number } }).fileTransfers;
    const crossing = client.readChatFile(KEY, PDF, { maxChars: 1 });
    await until(() => gateway.calls("artifacts.download").length === 1);
    gateway.dropAll();
    await until(() => client.state.connection.status === "connected");
    release();
    expect(await crossing).toEqual({
      status: "failed",
      message: "The connection changed while this file was read.",
    });
    expect(transfers.size).toBe(0);
    // The same read on one socket from start to end gives the file.
    held = Promise.resolve();
    expect(await client.readChatFile(KEY, PDF)).toMatchObject({
      status: "content",
      bytes: BYTES.length,
    });
    client.stop();
  });

  it("F-115: a file read that waited for a place checks its gateway again before asking", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { client, gateway } = await open(async () => {
      await held;
      return response(200, {}, BYTES);
    });
    // Four reads hold the file reads' places, so the stamped one waits.
    const busy = Array.from({ length: 4 }, () => client.readChatFile(KEY, PDF));
    const stamp = { gatewayId: "gateway-a", target: client.state.connection.target };
    const waiting = client.readChatFile(KEY, PDF, {}, stamp);
    await until(() => gateway.calls("artifacts.download").length === 4);
    // The host moves to another target while it waits, on the same connection.
    (client as unknown as { target: number }).target += 1;
    release();
    await Promise.all(busy);
    expect(await waiting).toEqual({ status: "failed", message: CONNECTION_CHANGED });
    expect(gateway.calls("artifacts.download")).toHaveLength(4);
    client.stop();
  });

  it("F-115: a file is read only while the host still has the gateway whose history drew its row", async () => {
    const { client, gateway } = await open(async () => response(200, {}, BYTES));
    const target = client.state.connection.target;
    expect(await client.readChatFile(KEY, PDF, {}, { gatewayId: "gateway-b", target })).toEqual({
      status: "failed",
      message: FILE_FROM_ANOTHER_GATEWAY,
    });
    expect(
      await client.readChatFile(KEY, PDF, {}, { gatewayId: "gateway-a", target: target - 1 }),
    ).toEqual({ status: "failed", message: CONNECTION_CHANGED });
    expect(gateway.calls("artifacts.download")).toEqual([]);
    expect(
      await client.readChatFile(KEY, PDF, {}, { gatewayId: "gateway-a", target }),
    ).toMatchObject({ status: "content", bytes: BYTES.length });
    expect(gateway.calls("artifacts.download")).toHaveLength(1);
    client.stop();
  });
});
