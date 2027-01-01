import { gfm as github } from "micromark-extension-gfm";

type Extension = ReturnType<typeof github>;
type Code = number | null;

/** Scripts that write their words, or the ending after one, without a space; their own marks too. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\u3000-\u30ff\uff01-\uff9f]/u;

const isUnspaced = (code: Code) =>
  code !== null && code > 0 && UNSPACED.test(String.fromCharCode(code));
const isSpace = (code: Code) => code === null || code < 0 || /\s/.test(String.fromCharCode(code));

/**
 * Bold where words have no spaces, as in Chinese, Japanese and Korean. Markdown closes
 * bold after a punctuation mark only at a space or another mark, so "**「重要」**です" stayed open and
 * took the words after it. Beside such a character, two asterisks or more with no space on either
 * side may open and close. All other text, one asterisk as in "*.ts" too, is read as GitHub reads it.
 */
export const UNSPACED_MARKS: Extension = {
  text: {
    42: {
      tokenize(effects, ok, nok) {
        const { previous, parser } = this;
        const attention = parser.constructs.text[42];
        const own = [attention].flat().find((construct) => construct?.name === "attention")!;
        return own.tokenize.call(
          this,
          effects,
          (code) => {
            const marks = this.events.at(-1)![1];
            if (
              marks.end.offset - marks.start.offset > 1 &&
              (isUnspaced(previous) || isUnspaced(code)) &&
              !isSpace(previous) &&
              !isSpace(code)
            ) {
              marks._open = true;
              marks._close = true;
            }
            return ok(code);
          },
          nok,
        );
      },
      resolveAll: (events, context) =>
        context.parser.constructs.insideSpan.null!.find(
          (construct) => "name" in construct && construct.name === "attention",
        )!.resolveAll!(events, context),
    },
  },
};

/** GitHub's Markdown as every reader of a message reads it: the app, the engine and a quote agree. */
export function gfm(): Extension {
  const extension = github();
  return { ...extension, text: { ...extension.text, ...UNSPACED_MARKS.text } };
}
