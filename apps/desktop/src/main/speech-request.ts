// One recording to one speech service, and its words back. Each service has one fixed address, and a
// redirect is a failure: the key and the sound go nowhere else. What a service says of a failure is
// only looked at for a known code, never shown or kept, because it can repeat part of a key.
import { MAX_RECORDING_MS, SPEECH_SERVICES, type SpeechServiceId } from "@clawtrate/core";

/** A recording's samples a second: 16-bit, one channel (`packaging/mac/speech-sound.h`). */
const RATE = 16_000;
export const BYTES_A_SECOND = RATE * 2;
/** The most a person can say at once: ten minutes, about 19 MB. OpenAI takes at most 25 MB. */
export const MAX_RECORDING_BYTES = (MAX_RECORDING_MS / 1000) * BYTES_A_SECOND;
const MAX_WORDS = 32_000;
/** The most that is read of an answer. ElevenLabs can list each word apart, beside the text. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BYTES = 256 * 1024;

type Service = {
  url: string;
  model: string;
  headers(key: string): Record<string, string>;
  /** What goes with the sound. `language`: a short code, or null for the service to find out. */
  fields(language: string | null): Record<string, string>;
};
const SERVICES: Record<SpeechServiceId, Service> = {
  // https://developers.openai.com/api/docs/guides/speech-to-text
  openai: {
    url: "https://api.openai.com/v1/audio/transcriptions",
    model: "gpt-transcribe",
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    fields: (language) => ({
      model: SERVICES.openai.model,
      ...(language ? { "languages[]": language } : {}),
    }),
  },
  // https://elevenlabs.io/docs/api-reference/speech-to-text/convert
  elevenlabs: {
    url: "https://api.elevenlabs.io/v1/speech-to-text",
    model: "scribe_v3",
    headers: (key) => ({ "xi-api-key": key }),
    fields: (language) => ({
      model_id: SERVICES.elevenlabs.model,
      // Words alone: no "(laughter)", and no time for each word.
      tag_audio_events: "false",
      timestamps_granularity: "none",
      ...(language ? { language_code: language } : {}),
    }),
  },
};

/**
 * The code both services document for a language's tag, or null, and the service finds out itself.
 * OpenAI refuses a whole request over a code it doesn't know.
 */
export function languageCode(tag: string | null): string | null {
  const base = tag?.split("-")[0]?.toLowerCase() ?? "";
  if (base === "nb") return "no";
  return /^[a-z]{2}$/.test(base) || base === "yue" ? base : null;
}

/** The samples as a WAV file. */
export function wav(samples: readonly Uint8Array[]): Buffer<ArrayBuffer> {
  const size = samples.reduce((sum, piece) => sum + piece.length, 0);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + size, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(BYTES_A_SECOND, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(size, 40);
  return Buffer.concat([head, ...samples]);
}

/** Why a service gave no words, in a sentence of the app's own. */
export const REQUEST_PROBLEMS = {
  key: (name: string) => `${name} refused the key. Check it in Settings › Voice.`,
  credit: (name: string) =>
    `Your ${name} account is out of credit or over its limit. Check it with ${name}.`,
  notAllowed: (name: string) => `${name} didn’t allow this request.`,
  busy: (name: string) => `${name} is getting too many requests. Try again in a moment.`,
  unreachable: (name: string) => `Couldn’t reach ${name}.`,
  slow: (name: string) => `${name} took too long to answer.`,
  failed: (name: string) => `${name} couldn’t transcribe this recording.`,
  unread: (name: string) => `Couldn’t read your ${name} API key on this Mac.`,
} as const;
type Problem = keyof typeof REQUEST_PROBLEMS;

/**
 * The codes for a pace that is too fast. Any other 429 is the account's credit or limit: both services
 * give one for that too, and only the code tells them apart.
 */
const TOO_FAST = [
  "rate_limit_exceeded",
  "slow_down",
  "concurrent_limit_exceeded",
  "too_many_concurrent_requests",
  "system_busy",
];

/** An answer's JSON, or null for one longer than `most`. `signal` ends it part-way too. */
async function answerOf(response: Response, most: number, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const reader = response.body!.getReader();
  const ended = Promise.withResolvers<never>();
  ended.promise.catch(() => {});
  const end = () => ended.reject(signal.reason);
  signal.addEventListener("abort", end, { once: true });
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), ended.promise]);
      if (done) return JSON.parse(Buffer.concat(pieces).toString()) as unknown;
      size += value.length;
      if (size > most) return null;
      pieces.push(value);
    }
  } finally {
    signal.removeEventListener("abort", end);
    void reader.cancel().catch(() => {});
  }
}

/** What the service calls its error: OpenAI in `error`, ElevenLabs in `detail`, once as its `status`. */
async function codeOf(response: Response, signal: AbortSignal): Promise<string> {
  const { error, detail } = ((await answerOf(response, MAX_ERROR_BYTES, signal).catch(
    () => null,
  )) ?? {}) as {
    error?: { code?: unknown };
    detail?: { code?: unknown; status?: unknown };
  };
  return String(error?.code ?? detail?.code ?? detail?.status);
}

async function problemOf(response: Response, signal: AbortSignal): Promise<Problem> {
  // Only these say more in their body than in their status.
  const code = [400, 401, 429].includes(response.status) ? await codeOf(response, signal) : null;
  if (code === null) void response.body?.cancel().catch(() => {});
  // ElevenLabs has given this one with 400 and 401 too.
  if (code === "quota_exceeded") return "credit";
  // A key that is right and may not do this: both services have said so with a 401.
  if (code === "missing_permissions" || code === "missing_scope") return "notAllowed";
  switch (response.status) {
    case 401:
      return "key";
    case 402:
      return "credit";
    case 403:
      return "notAllowed";
    case 429:
      return TOO_FAST.includes(code!) ? "busy" : "credit";
    default:
      return "failed";
  }
}

export type Recording = {
  /** The only service it goes to: the one it was made for. */
  service: SpeechServiceId;
  /** The language's tag the person chose, or null. */
  language: string | null;
  samples: Buffer[];
};
export type Answer = { text: string } | { problem: Problem };
/** What carries a request: the app's own network session (`index.ts`), which follows no redirect. */
export type Carry = (url: string, init: RequestInit) => Promise<Response>;

/** Send each recording with the key kept for its service. */
export const requestsWith =
  (keyOf: (service: SpeechServiceId) => Promise<string | null>, send: Carry) =>
  async (recording: Recording, signal: AbortSignal): Promise<Answer> => {
    const key = await keyOf(recording.service);
    return key === null ? { problem: "unread" } : transcribe(recording, key, signal, { send });
  };

/**
 * One request, never repeated by itself: a slow one may already have been paid for. It may take a
 * minute, and three tenths of the recording's own length more, for a slow connection. `signal` ends it.
 */
export async function transcribe(
  { service, language, samples }: Recording,
  key: string,
  signal: AbortSignal,
  { send, waitMs = 60_000 }: { send: Carry; waitMs?: number },
): Promise<Answer> {
  const { url, headers, fields } = SERVICES[service];
  const sound = wav(samples);
  const late = AbortSignal.timeout(waitMs + Math.ceil((sound.length / BYTES_A_SECOND) * 300));
  const body = new FormData();
  for (const [name, value] of Object.entries(fields(languageCode(language))))
    body.append(name, value);
  body.append("file", new Blob([sound], { type: "audio/wav" }), "dictation.wav");
  const either = AbortSignal.any([signal, late]);
  try {
    const response = await send(url, {
      method: "POST",
      headers: headers(key),
      body,
      redirect: "error",
      credentials: "omit",
      signal: either,
    });
    if (!response.ok) return { problem: await problemOf(response, either) };
    const { text } = ((await answerOf(response, MAX_ANSWER_BYTES, either)) ?? {}) as {
      text?: unknown;
    };
    return typeof text === "string" &&
      text.length <= MAX_WORDS &&
      text.isWellFormed() &&
      !text.includes("\0")
      ? { text: text.trim() }
      : { problem: "failed" };
  } catch (error) {
    if (late.aborted) return { problem: "slow" };
    // An answer that isn't JSON came from the service; anything else never got through.
    return { problem: error instanceof SyntaxError ? "failed" : "unreachable" };
  }
}

/** How long a new key's try may take: the person waits for it in the sheet. */
const TRY_MS = 20_000;

/**
 * A new key, tried once by the request a dictation makes, with a second of silence: what a dictation
 * would meet, or null for a key that works. That a service hears no words in it is no problem.
 */
export async function keyProblem(
  service: SpeechServiceId,
  key: string,
  signal: AbortSignal,
  send: Carry,
): Promise<Problem | null> {
  const silence = { service, language: null, samples: [Buffer.alloc(BYTES_A_SECOND)] };
  const answer = await transcribe(silence, key, signal, { send, waitMs: TRY_MS });
  return "problem" in answer ? answer.problem : null;
}

export const problemSentence = (service: SpeechServiceId, problem: Problem) =>
  REQUEST_PROBLEMS[problem](SPEECH_SERVICES[service].name);
