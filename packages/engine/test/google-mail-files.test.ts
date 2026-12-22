// An email with files: the message the engine makes, read back as a mail program reads it, and
// Gmail's upload address, which a stand-in on this computer answers for.
import { createHash, randomFillSync } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  googleApi,
  GoogleRefused,
  mailMessage,
  mailMessageWithFiles,
  SendUnconfirmed,
  type MailFile,
} from "../src/connections/google-api.ts";
import { googleServer, MAX_UPLOAD_BYTES } from "./google-server.ts";

const EMAIL = {
  from: "desk@example.com",
  to: ["ferry@example.com"],
  cc: ["dock@example.com"],
  bcc: [],
  subject: "Harbour supper at the café",
  body: "Hello.\nSee you at six.\n",
};
const MB = 1024 * 1024;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const file = (name: string, bytes: Uint8Array | string, type = "application/pdf"): MailFile => ({
  name,
  type,
  bytes: Buffer.from(bytes),
});
const made = async (files: readonly MailFile[], email = EMAIL) =>
  (await mailMessageWithFiles(email, files))!;

/** A block of header fields (RFC 5322 section 2.2), unfolded, each at most once. */
function fieldsOf(head: string) {
  const fields = new Map<string, string>();
  for (const field of head.replace(/\r\n(?=[ \t])/g, "").split("\r\n")) {
    const colon = field.indexOf(":");
    expect(fields.has(field.slice(0, colon))).toBe(false);
    fields.set(field.slice(0, colon), field.slice(colon + 1).trim());
  }
  return fields;
}

/** The name in a Content-Disposition, plain or as RFC 2231 writes it. */
function nameOf(disposition: string): string {
  const plain = /filename="([^"]*)"/.exec(disposition)?.[1];
  if (plain !== undefined) return plain;
  const written = [...disposition.matchAll(/filename\*(?:\d+\*)?=(?:UTF-8'')?([^;]*)/g)];
  return decodeURIComponent(written.map((each) => each[1]).join(""));
}

/** The message as a mail program reads it: its fields, and each part of it (RFC 2046 section 5.1). */
function read(message: Buffer) {
  const text = message.toString("latin1");
  for (const line of text.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
  const end = text.indexOf("\r\n\r\n");
  const fields = fieldsOf(text.slice(0, end));
  const boundary = /^multipart\/mixed; boundary="([^"]+)"$/.exec(fields.get("Content-Type")!)![1]!;
  const parts = text.slice(end + 2).split(`\r\n--${boundary}`);
  expect(parts.shift()).toBe("");
  expect(parts.pop()).toBe("--\r\n");
  return {
    fields,
    parts: parts.map((part) => {
      const at = part.indexOf("\r\n\r\n");
      const head = fieldsOf(part.slice(2, at));
      expect(head.get("Content-Transfer-Encoding")).toBe("base64");
      return {
        type: head.get("Content-Type"),
        name: nameOf(head.get("Content-Disposition") ?? 'filename=""'),
        bytes: Buffer.from(part.slice(at + 4), "base64"),
      };
    }),
  };
}

it("#4176: each file of an email reads back with the same bytes, name and type, after the email's own words", async () => {
  // Sizes around a base64 line (57 bytes) and around the piece of a file one step takes.
  const piece = 57 * 8192;
  const files = [
    ...[0, 1, 56, 57, 58, piece - 1, piece, piece + 1, 2 * piece + 5].map((size) =>
      file(`${size} bytes (final).bin`, randomFillSync(Buffer.alloc(size)), "image/png"),
    ),
    file("Menü – café.pdf", "a"),
    file("👩‍👩‍👧 ".repeat(40) + ".tar.gz", "b", "application/gzip"),
    file("x".repeat(255), "c"),
    file("50%=?UTF-8?B?eA==?=; name*=x.txt", "--=_part--\r\n", "text/plain"),
  ];
  const { message, digest } = await made(files);
  expect(digest).toBe(sha256(message));
  const { fields, parts } = read(message);
  expect(fields.get("To")).toBe("ferry@example.com");
  expect(fields.get("Cc")).toBe("dock@example.com");
  const [words, ...rest] = parts;
  expect(words!.type).toBe('text/plain; charset="UTF-8"');
  expect(words!.bytes.toString()).toBe("Hello.\r\nSee you at six.\r\n");
  expect(rest.map(({ name, type }) => ({ name, type }))).toEqual(
    files.map(({ name, type }) => ({ name, type })),
  );
  rest.forEach((each, n) => expect(each.bytes.equals(files[n]!.bytes)).toBe(true));
});

it("#4176: a file's name or type can't add a line to an email, and a saved email goes as plain bytes", async () => {
  const { message } = await made([
    file('a"\r\nBcc: other@example.com\r\n\r\n.txt', "a", "text/plain\r\nBcc: other@example.com"),
    file("saved.eml", "From: x", "message/rfc822"),
    file("half \ud83d.txt", "b", "Multipart/Mixed"),
  ]);
  expect(message.includes("\r\nBcc:")).toBe(false);
  const plain = "application/octet-stream";
  expect(read(message).parts.slice(1)).toMatchObject([
    { name: 'a"\r\nBcc: other@example.com\r\n\r\n.txt', type: plain },
    { name: "saved.eml", type: plain },
    { name: "half \ufffd.txt", type: plain },
  ]);
});

it("#4176: another byte, name, type or order of an email's files gives another digest, and the same ones the same", async () => {
  const one = file("one.pdf", "one");
  const two = file("two.pdf", "two");
  const digests = await Promise.all(
    [
      [one, two],
      [two, one],
      [one],
      [file("one.pdf", "onf"), two],
      [file("One.pdf", "one"), two],
      [file("one.pdf", "one", "text/plain"), two],
    ].map(async (files) => (await made(files)).digest),
  );
  digests.push((await made([one, two], { ...EMAIL, body: "Hello." })).digest);
  expect(new Set(digests).size).toBe(digests.length);
  expect((await made([file("one.pdf", "one"), file("two.pdf", "two")])).digest).toBe(digests[0]);
  // To nobody, or to an address that isn't plain, there is no message, as for one without files.
  expect(await mailMessageWithFiles({ ...EMAIL, to: [] }, [one])).toBeUndefined();
  expect(await mailMessageWithFiles({ ...EMAIL, to: ["A <a@example.com>"] }, [one])).toBe(
    undefined,
  );
});

it("#4176: an email with no files is byte for byte the message it was before emails could have files", () => {
  const { raw, digest } = mailMessage(EMAIL)!;
  const message = Buffer.from(raw, "base64url");
  expect(message.toString()).toBe(
    [
      "From: desk@example.com",
      "To: ferry@example.com",
      "Cc: dock@example.com",
      "Subject: =?UTF-8?B?SGFyYm91ciBzdXBwZXIgYXQgdGhlIGNhZsOp?=",
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      "SGVsbG8uDQpTZWUgeW91IGF0IHNpeC4NCg==",
    ].join("\r\n"),
  );
  expect(digest).toBe(sha256(message));
});

/** Gmail's stand-in, the engine's calls to it, and a sign-in it takes. */
async function gmail() {
  const server = await googleServer();
  onTestFinished(server.close);
  const { send } = googleApi(server.google.testOrigin);
  const access = server.token();
  const { signal } = new AbortController();
  return { fake: server.fake, send: (message: string | Buffer) => send(access, message, signal) };
}

it("#4176: other work goes on while an email with 25 MB of files is made, and Gmail gets exactly that email", async () => {
  const { fake, send } = await gmail();
  const bytes = randomFillSync(Buffer.alloc(25 * MB));
  const each = 2.5 * MB;
  const files = Array.from({ length: 10 }, (_, n) =>
    file(`${"é".repeat(200)} ${n}.zip`, bytes.subarray(n * each, (n + 1) * each)),
  );
  let done = false;
  const making = made(files, { ...EMAIL, body: "é".repeat(20_000) }).finally(() => (done = true));
  // The turns other work gets before the message is there: at least one for each megabyte.
  let turns = 0;
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve));
    turns++;
  }
  expect(turns).toBeGreaterThanOrEqual(25);
  const { message, digest } = await making;
  expect(message.length).toBeLessThan(MAX_UPLOAD_BYTES);

  // A large email gets longer than any other request, and one without files the same as before.
  const allowed = vi.spyOn(AbortSignal, "timeout");
  onTestFinished(() => allowed.mockRestore());
  expect(await send(message)).toBe("sent-1");
  expect(await send(mailMessage(EMAIL)!.raw)).toBe("sent-2");
  expect(allowed.mock.calls[0]![0]).toBeGreaterThan(4 * 60_000);
  expect(allowed.mock.calls[1]![0]).toBe(15_000);
  expect(fake.api).toEqual([
    "POST /upload/gmail/v1/users/me/messages/send",
    "POST /gmail/v1/users/me/messages/send",
  ]);
  const got = Buffer.from(fake.sent[0]!, "base64url");
  expect(got.equals(message)).toBe(true);
  expect(sha256(got)).toBe(digest);
});

it("#4176: an email with files that Gmail refuses says so, one without a receipt is not confirmed, and neither goes twice", async () => {
  const { fake, send } = await gmail();
  const { message } = await made([file("one.pdf", "one")]);
  // Too large for Gmail, then a kind of file it refuses.
  await expect(send(Buffer.alloc(MAX_UPLOAD_BYTES + 1))).rejects.toMatchObject({ status: 413 });
  fake.apiStatus = 400;
  await expect(send(message)).rejects.toBeInstanceOf(GoogleRefused);
  expect(fake.sent).toEqual([]);
  fake.apiStatus = 200;
  fake.sendAnswer = {};
  await expect(send(message)).rejects.toBeInstanceOf(SendUnconfirmed);
  fake.sendAnswer = undefined;
  fake.dropSend = true;
  await expect(send(message)).rejects.not.toBeInstanceOf(GoogleRefused);
  expect(fake.sent).toHaveLength(2);
  expect(fake.api).toHaveLength(4);
});
