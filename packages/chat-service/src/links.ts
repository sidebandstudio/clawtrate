// A link in a bot's Markdown whose name looks like an address it doesn't go to. The person then
// reads the real one beside the name.

/** Many scripts write some of their letters with marks. */
const HOST = /(?:[\p{L}\p{M}\p{N}-]+\.)+([\p{L}\p{M}]{2,}|xn--[a-z0-9-]+)/giu;
/** An address in numbers, of four parts or in the longer form with colons. */
const NUMBERS = /(?<![\p{L}\p{N}.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?[\p{L}\p{N}])/gu;
const COLONS = /(?<![\p{L}\p{N}:])(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4}(?![\p{L}\p{N}:])/giu;
/** Endings of files that no address on the web has. */
const FILES = new Set(
  "bat cfg cpp css csv docx env gif go html ini java jpeg jpg js json jsx kt lock log mdx php png pptx rb sql svg swift toml ts tsx txt webp xlsx xml yaml yml".split(
    " ",
  ),
);
/** Marks of Markdown, and signs that show nothing or a space too thin to see. */
const UNSEEN =
  /[\\*_~`\p{Cf}\p{Default_Ignorable_Code_Point}\u2005-\u200a\u202f\u205f]|(?!\s)\p{Cc}/gu;
/** Signs that a browser or a person reads as a dot. Any kind of slash ends a host as it is. */
const DOTS =
  /[\u{1d16d}\u{b7}\u{660}\u{6f0}\u{701}\u{702}\u{2027}\u{2219}\u{22c5}\u{3002}\u{a4f8}\u{a60e}\u{10a50}]/gu;
const hostOf = (address: string): string | null =>
  URL.parse(address)?.hostname.replace(/^www\./, "") ?? null;

/** `url` is empty where it can't be told: then any address in the name counts as another one. */
export function namesAnother(name: string, url: string): boolean {
  const goes = hostOf(url);
  const isAnother = (named: string | null) => named !== goes && !goes?.endsWith(`.${named}`);
  // As it is read.
  const read = name.replace(UNSEEN, "").normalize("NFKC").replace(DOTS, ".");
  if (
    [...read.matchAll(HOST)].some(
      ([host, ending]) => !FILES.has(ending!.toLowerCase()) && isAnother(hostOf(`https://${host}`)),
    )
  )
    return true;
  // A time or a version isn't one.
  const numbers = [
    ...[...read.matchAll(NUMBERS)].map(([each]) => hostOf(`https://${each}`)),
    ...[...read.matchAll(COLONS)].map(([each]) => hostOf(`https://[${each}]`)),
  ];
  return numbers.some((each) => each !== null && isAnother(each));
}

/** A place in an app has no action in a channel. Leave the bot's explanation intact. */
export function withoutPlaceLinks(words: string): string {
  return words.replace(
    /\[[^[\]\n]{1,128}\]\(clawtrate-setting:place\/[a-z-]{1,64}(?:\/[\w-]{1,128}){1,3}(?: "[\w-]{1,64}")?\)/g,
    "This link is unavailable here.",
  );
}
