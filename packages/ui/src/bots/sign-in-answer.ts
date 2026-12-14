// A sign-in's answer brought back from the provider's page: when a paste of it sends it by
// itself, and how a sent one is known again without keeping it.
import { sha256Hex, utf8Bytes } from "@clawtrate/core";

// The characters a code or a callback's parts are made of (unreserved in a URL).
const CODE = /^[A-Za-z0-9._~-]+$/;
/** A plain code long enough, and mixed enough, that no word or path reads as one. */
const plainCode = (text: string) =>
  text.length >= 20 && CODE.test(text) && /[A-Za-z]/.test(text) && /\d/.test(text);
const codeOf = (params: URLSearchParams) => {
  const code = params.get("code");
  return code !== null && plainCodePart(code);
};
// A code inside a callback or after `code=`: the provider's, so shorter ones are still whole.
const plainCodePart = (code: string) => code.length >= 8 && CODE.test(code);

/**
 * Whether pasted text is recognisably a complete answer for the code step the gateway asks for
 * (OpenClaw reads it as a callback address, a raw query, `code#state`, or a plain code), so the
 * paste may send it at once. Anything else stays in the field for Enter or Continue:
 * - a callback address: an http or https address with a `code` in its query;
 * - a raw query: `code=…`, with or without `state=…`;
 * - `code#state`: two parts of code characters, eight or more each;
 * - a plain code: twenty or more code characters, with a letter and a digit.
 * Text with a space or a line break inside it is never one.
 */
export function isPastedAnswer(pasted: string): boolean {
  const text = pasted.trim();
  if (!text || /\s/.test(text)) return false;
  if (/^https?:\/\//i.test(text)) {
    try {
      return codeOf(new URL(text).searchParams);
    } catch {
      return false;
    }
  }
  if (text.includes("code=")) return codeOf(new URLSearchParams(text.replace(/^\?/, "")));
  if (text.includes("#")) {
    const parts = text.split("#");
    return parts.length === 2 && parts.every(plainCodePart);
  }
  return plainCode(text);
}

/** A sent answer, known again by its SHA-256 and never kept itself: the same answer trimmed. */
export const answerDigest = (answer: string): string => sha256Hex(utf8Bytes(answer.trim()));
