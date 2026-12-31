// A recording's one request to a speech service, against a server of the test's own. The addresses
// are the services' real ones: `send` is handed them and goes to this server instead. No key here is
// a real one, and no service is asked anything.
import type { SpeechServiceId } from "@clawtrate/core";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BYTES_A_SECOND,
  type Carry,
  languageCode,
  MAX_RECORDING_BYTES,
  problemSentence,
  REQUEST_PROBLEMS,
  transcribe,
  wav,
} from "../src/main/speech-request.ts";

/** Made up. No service gave it out. */
// No six characters of it in a row are ones an id or a time can have.
const KEY = "made-up-KEY-qrstuvwxyz-klmnop";
const SOUND = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
const recording = (service: SpeechServiceId, language: string | null = null) => ({
  service,
  language,
  samples: [SOUND.subarray(0, 4), SOUND.subarray(4)],
});

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** What was asked, and at which address the app meant to ask it. */
type Asked = { url: string; path: string; headers: IncomingMessage["headers"]; body: Buffer };
async function service(answer: (response: ServerResponse) => void) {
  const asked: Asked[] = [];
  let url = "";
  const server = createServer(async (request, response) => {
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    asked.push({ url, path: request.url!, headers: request.headers, body: Buffer.concat(pieces) });
    answer(response);
  });
  servers.push(server);
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  const { port } = server.address() as AddressInfo;
  const send: Carry = (to, init) => {
    url = to;
    return fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init);
  };
  return { asked, send };
}
const json = (status: number, body: unknown) => (response: ServerResponse) =>
  void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const never = new AbortController().signal;

/** The form's fields, as text, without the sound. */
async function fieldsOf({ body, headers }: Asked) {
  const form = await new Response(new Uint8Array(body), {
    headers: { "content-type": headers["content-type"]! },
  }).formData();
  const file = form.get("file") as File;
  const fields = [...form].filter(([name]) => name !== "file");
  return { fields: Object.fromEntries(fields), file, sound: Buffer.from(await file.arrayBuffer()) };
}

describe("a recording's request", () => {
  it.each([
    [
      "openai",
      "https://api.openai.com/v1/audio/transcriptions",
      { authorization: `Bearer ${KEY}` },
      { model: "gpt-transcribe", "languages[]": "de" },
    ],
    [
      "elevenlabs",
      "https://api.elevenlabs.io/v1/speech-to-text",
      { "xi-api-key": KEY },
      {
        model_id: "scribe_v3",
        tag_audio_events: "false",
        timestamps_granularity: "none",
        language_code: "de",
      },
    ],
  ] as const)(
    "#4658: %s gets the sound, the language and the key at its own address, and gives words",
    async (id, url, headers, fields) => {
      const { asked, send } = await service(json(200, { text: "  Guten Tag. " }));
      const answer = await transcribe(recording(id, "de-DE"), KEY, never, { send });
      expect(answer).toEqual({ text: "Guten Tag." });
      expect(asked).toHaveLength(1);
      expect(asked[0]!.url).toBe(url);
      expect(asked[0]!.headers).toMatchObject(headers);
      // The key is in that header and nowhere else.
      expect(asked[0]!.path).not.toContain(KEY);
      expect(asked[0]!.body.includes(KEY)).toBe(false);
      const sent = await fieldsOf(asked[0]!);
      expect(sent.fields).toEqual(fields);
      expect(sent.file.name).toBe("dictation.wav");
      expect(sent.sound.subarray(44)).toEqual(SOUND);
    },
  );

  it("#4658: with no language chosen none is sent, and the service finds out", async () => {
    const { asked, send } = await service(json(200, { text: "Hello" }));
    await transcribe(recording("openai"), KEY, never, { send });
    await transcribe(recording("elevenlabs"), KEY, never, { send });
    expect((await fieldsOf(asked[0]!)).fields).toEqual({ model: "gpt-transcribe" });
    expect((await fieldsOf(asked[1]!)).fields).not.toHaveProperty("language_code");
    for (const [tag, code] of [
      ["en-US", "en"],
      ["zh-TW", "zh"],
      ["yue-CN", "yue"],
      ["nb-NO", "no"],
      ["wuu-CN", null],
      [null, null],
    ] as const)
      expect(languageCode(tag), String(tag)).toBe(code);
  });

  it.each([
    [401, { error: { message: `Incorrect API key provided: ${KEY}` } }, "key"],
    [402, { detail: { code: "insufficient_credits" } }, "credit"],
    [403, { detail: { code: "insufficient_permissions" } }, "notAllowed"],
    [429, { error: { code: "credit_balance_exhausted", type: "insufficient_quota" } }, "credit"],
    [429, { error: { code: "project_spend_limit_exceeded" } }, "credit"],
    [429, { error: { code: "rate_limit_exceeded", type: "requests" } }, "busy"],
    [429, "no code at all", "credit"],
    [400, { error: { message: KEY } }, "failed"],
    [500, {}, "failed"],
    [200, { words: [] }, "failed"],
    [200, { text: "x".repeat(32_001) }, "failed"],
  ] as const)(
    "#4658: an answer of %s %j is said in the app's own words",
    async (status, body, why) => {
      const { send } = await service(json(status, body));
      const answer = await transcribe(recording("openai"), KEY, never, { send });
      expect(answer).toEqual({ problem: why });
      expect(problemSentence("openai", why)).toBe(REQUEST_PROBLEMS[why]("OpenAI"));
      expect(problemSentence("openai", why)).not.toContain(KEY.slice(0, 6));
    },
  );

  it.each([
    ["openai", 429, { error: { code: "credit_balance_exhausted" } }, true],
    ["openai", 429, { error: { code: "organization_usage_limit_exceeded" } }, true],
    ["openai", 429, { error: { message: "Too many." } }, true],
    ["openai", 429, { error: { code: "slow_down" } }, false],
    ["elevenlabs", 402, { detail: { code: "insufficient_credits" } }, true],
    ["elevenlabs", 429, { detail: { code: "daily_generation_limit_reached" } }, true],
    ["elevenlabs", 429, { detail: { message: "Too many." } }, true],
    ["elevenlabs", 429, { detail: { code: "concurrent_limit_exceeded" } }, false],
    ["elevenlabs", 429, { detail: { code: "system_busy" } }, false],
    ["elevenlabs", 429, { detail: { status: "too_many_concurrent_requests" } }, false],
    ["elevenlabs", 400, { detail: { status: "quota_exceeded" } }, true],
    ["elevenlabs", 401, { detail: { status: "quota_exceeded" } }, true],
    ["elevenlabs", 401, { detail: { code: "quota_exceeded" } }, true],
  ] as const)(
    "#4658: out of credit or over a limit at %s (%s %j) says to check the account there: %s",
    async (service_, status, body, credit) => {
      const { send } = await service(json(status, body));
      const answer = await transcribe(recording(service_), KEY, never, { send });
      expect(answer).toEqual({ problem: credit ? "credit" : "busy" });
      const name = service_ === "openai" ? "OpenAI" : "ElevenLabs";
      if (credit)
        expect(problemSentence(service_, "credit")).toBe(
          `Your ${name} account is out of credit or over its limit. Check it with ${name}.`,
        );
    },
  );

  it.each([{ detail: { status: "invalid_api_key" } }, {}, "no JSON object"])(
    "#4658: any other 401 of ElevenLabs is a refused key: %j",
    async (body) => {
      const { send } = await service(json(401, body));
      expect(await transcribe(recording("elevenlabs"), KEY, never, { send })).toEqual({
        problem: "key",
      });
    },
  );

  it.each([
    ["elevenlabs", { detail: { status: "missing_permissions" } }],
    ["elevenlabs", { detail: { code: "missing_permissions" } }],
    ["openai", { error: { code: "missing_scope" } }],
  ] as const)(
    "#8555: a right key that may not transcribe isn't called refused: %s %j",
    async (service_, body) => {
      const { send } = await service(json(401, body));
      expect(await transcribe(recording(service_), KEY, never, { send })).toEqual({
        problem: "notAllowed",
      });
    },
  );

  it("#4658: ten minutes of sound get four minutes to arrive and be answered", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const send: Carry = async () => Response.json({ text: "All of it." });
    const long = { ...recording("openai"), samples: [Buffer.alloc(MAX_RECORDING_BYTES)] };
    expect(await transcribe(long, KEY, never, { send })).toEqual({ text: "All of it." });
    const [waited] = timeout.mock.lastCall!;
    timeout.mockRestore();
    expect(waited).toBeGreaterThanOrEqual(240_000);
    expect(waited).toBeLessThan(240_100);
  });

  it("#4658: a redirect is not followed: neither the key nor the sound goes anywhere else", async () => {
    const elsewhere = await service(json(200, { text: "stolen" }));
    const there = new URL("http://127.0.0.1");
    await elsewhere.send("https://api.openai.com/first", { method: "POST" });
    there.port = String((servers[0]!.address() as AddressInfo).port);
    elsewhere.asked.length = 0;
    for (const status of [301, 302, 307, 308]) {
      const { send } = await service(
        (response) => void response.writeHead(status, { location: `${there.href}taken` }).end(),
      );
      const answer = await transcribe(recording("openai"), KEY, never, { send });
      expect(answer).toEqual({ problem: "unreachable" });
    }
    expect(elsewhere.asked).toEqual([]);
  });

  it("#4658: no network, no answer in time and an answer that isn't one each say so, after one request", async () => {
    const down = vi.fn<Carry>(async () => {
      throw new TypeError(`fetch failed ${KEY}`);
    });
    const ask = (send: Carry, waitMs?: number) =>
      transcribe(recording("elevenlabs"), KEY, never, { send, ...(waitMs ? { waitMs } : {}) });
    expect(await ask(down)).toEqual({ problem: "unreachable" });
    expect(down).toHaveBeenCalledTimes(1);
    const silent = await service(() => {});
    expect(await ask(silent.send, 150)).toEqual({ problem: "slow" });
    expect(silent.asked).toHaveLength(1);
    const page = await service((response) => void response.writeHead(200).end("<html>"));
    expect(await ask(page.send)).toEqual({ problem: "failed" });
  });

  it("#4658: an answer without an end is read only so far, a good one and an error alike", async () => {
    const endless = (status: number) => {
      let sent = 0;
      let stopped = false;
      const body = new ReadableStream<Uint8Array>({
        pull(to) {
          sent += 65_536;
          to.enqueue(new Uint8Array(65_536).fill(32));
        },
        cancel() {
          stopped = true;
        },
      });
      return { send: async () => new Response(body, { status }), read: () => [sent, stopped] };
    };
    for (const [status, most, problem] of [
      [200, 4_194_304, "failed"],
      [429, 262_144, "credit"],
    ] as const) {
      const { send, read } = endless(status);
      expect(await transcribe(recording("openai"), KEY, never, { send })).toEqual({ problem });
      const [sent, stopped] = read();
      expect(sent).toBeLessThanOrEqual(most + 3 * 65_536);
      expect(stopped).toBe(true);
    }
  });

  it("#4658: an answer that starts and never ends is too slow, and one with each word apart is read whole", async () => {
    const half = await service((response) => void response.writeHead(200).write('{"text":'));
    const { send } = half;
    expect(await transcribe(recording("openai"), KEY, never, { send, waitMs: 150 })).toEqual({
      problem: "slow",
    });
    const words = Array.from({ length: 4_000 }, () => ({
      text: "word",
      type: "word",
      logprob: -0.12345,
      speaker_id: "speaker_0",
      start: 100.25,
      end: 101.5,
    }));
    expect(JSON.stringify(words).length).toBeGreaterThan(262_144);
    const long = await service(json(200, { text: "All of it.", words }));
    expect(await transcribe(recording("elevenlabs"), KEY, never, { send: long.send })).toEqual({
      text: "All of it.",
    });
  });

  it("#4658: the sound is a WAV file of one 16-bit channel, and ten minutes of it fit in 25 MB", () => {
    const file = wav([SOUND]);
    expect(file.toString("latin1", 0, 4) + file.toString("latin1", 8, 16)).toBe("RIFFWAVEfmt ");
    expect(file.readUInt32LE(4)).toBe(file.length - 8);
    expect([file.readUInt16LE(22), file.readUInt32LE(24), file.readUInt16LE(34)]).toEqual([
      1, 16_000, 16,
    ]);
    expect(file.readUInt32LE(40)).toBe(SOUND.length);
    expect(MAX_RECORDING_BYTES / BYTES_A_SECOND).toBe(600);
    expect(MAX_RECORDING_BYTES).toBeLessThan(25_000_000);
  });
});
