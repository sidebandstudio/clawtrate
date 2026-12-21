// A bot's label, the line under its name (F-039; bots.md section 25): the bot's `identity.theme`
// in the gateway's config, which `agents.list` returns and `agents.update` doesn't take. Written
// with one `config.patch` of that one path, held to the config's hash (`baseHash`), and only while
// the label that config holds is the one the person's field started from: a label changed
// elsewhere meanwhile is said, not overwritten. A config changed meanwhile for another reason is
// read again, and the patch sent again while the label is still that one. Nothing is kept here.

/** A label is one short line: at most this many characters. */
export const MAX_BOT_LABEL_CHARS = 40;

/** The label was changed elsewhere while the person typed: `now` is what the gateway holds. */
export class LabelChangedError extends Error {
  readonly now: string | null;
  constructor(now: string | null) {
    super(labelChangedElsewhere(now));
    this.name = "LabelChangedError";
    this.now = now;
  }
}

/** What the label's field says when the label changed elsewhere. */
export const labelChangedElsewhere = (now: string | null) =>
  now === null
    ? "The label was taken away elsewhere. Press Enter to use yours."
    : `The label was changed elsewhere to ${now}. Press Enter to use yours.`;
