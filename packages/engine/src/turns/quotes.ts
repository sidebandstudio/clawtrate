import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm as github } from "micromark-extension-gfm";
import { gfm } from "../gfm.ts";
import { APPS_OFF } from "../apps/on.ts";
import { keptFromBot } from "../connections/google-models.ts";
import { readReplyTags } from "../reply-tags.ts";
import type { Message, Payload, StateView, Task } from "../types.ts";
import {
  MAX_MESSAGE_QUOTES,
  MAX_QUOTE_CHARS,
  type MessageQuote,
  QUOTE_COMMENT_TOO_LONG,
  QUOTE_TOO_MANY,
} from "../wire/frames.ts";

// Offsets count the displayed words, with one break between blocks. A link's
// destination and Markdown delimiters cannot be quoted as the bot's words. A single
// line break in a paragraph is a space in `words`, and a line in `lines` (#6474). `tags`: with the
// tags a reply shows as text, as an app says it counted (`MessageQuote.tags`). The iPhone, and an app
// from before #6971, count without them.
function replyWords(
  markdown: string,
  tags: boolean,
  syntax = gfm(),
): { words: string; lines: string } {
  const root: Root = fromMarkdown(markdown, {
    extensions: [syntax],
    mdastExtensions: [gfmFromMarkdown()],
  });
  if (tags) readReplyTags(root, markdown);
  const stack: Nodes[] = [root];
  let words = "";
  let lines = "";
  const add = (text: string, drawn = text) => {
    words += text;
    lines += drawn;
  };
  while (stack.length) {
    const node = stack.pop()!;
    switch (node.type) {
      case "footnoteDefinition":
        continue;
      case "paragraph":
      case "heading":
      case "tableCell":
      case "code":
        if (words && !words.endsWith("\n")) add("\n");
        if (node.type === "code") add(node.value);
        break;
      case "break":
        add("\n");
        break;
      case "html":
        if (/^<br\s*\/?>$/i.test(node.value)) add("\n");
        break;
      case "text":
      case "inlineCode": {
        const text =
          !words || /[ \n]$/.test(words) ? node.value.replace(/^[ \t\r\n]+/, "") : node.value;
        const flat = text.replace(/[ \t\r\n]+/g, " ");
        add(
          flat,
          node.type === "text"
            ? text.replace(/[ \t\r\n]+/g, (space) => (/[\r\n]/.test(space) ? "\n" : " "))
            : flat,
        );
        break;
      }
    }
    if ("children" in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return { words, lines };
}

/**
 * The reply's own words at `at`, where `passage` is them; null where it isn't. An app that draws a
 * single line break in a paragraph as a line may send it so. It is recorded as the space every app
 * looks for, or one from before would not find the passage again.
 */
function wordsAt({ words, lines }: ReturnType<typeof replyWords>, at: number, passage: string) {
  for (let i = 0; i < passage.length; i++)
    if (passage[i] !== words[at + i] && passage[i] !== lines[at + i]) return null;
  return words.slice(at, at + passage.length);
}

export function messageQuotes(
  state: StateView,
  task: Task,
  value: unknown,
): MessageQuote[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MESSAGE_QUOTES) return QUOTE_TOO_MANY;
  const from = state.bot(task.botId)?.name ?? "Bot";
  const quotes: MessageQuote[] = [];
  const replies = new Map<string, ReturnType<typeof replyWords>>();
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object") return "That quote is incomplete.";
    const { messageId, at, text, comment, cut, tags } = entry as Payload;
    const source = typeof messageId === "string" ? state.message(messageId) : undefined;
    if (source?.role !== "bot" || source.taskId !== task.id)
      return "Quote a bot's reply in this task.";
    if (
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      at < 0 ||
      typeof text !== "string" ||
      !text.trim() ||
      typeof comment !== "string"
    )
      return "That quote is incomplete.";
    if (comment.length > MAX_QUOTE_CHARS) return QUOTE_COMMENT_TOO_LONG;
    const passage = text.slice(0, MAX_QUOTE_CHARS).replace(/[\ud800-\udbff]$/, "");
    const counted = `${tags === true}:${source.id}`;
    let shown = replies.get(counted);
    if (shown === undefined) {
      shown = replyWords(source.text, tags === true);
      replies.set(counted, shown);
    }
    // An app from before #9011 shows, and counts, the marks around some bold words.
    const words = passage.trim()
      ? (wordsAt(shown, at, passage) ??
        wordsAt(replyWords(source.text, tags === true, github()), at, passage))
      : null;
    if (words === null) return "That passage doesn't match the reply.";
    quotes.push({
      messageId: source.id,
      at,
      text: words,
      comment,
      from,
      cut: cut === true || passage.length < text.length,
      ...(tags === true && { tags: true as const }),
    });
  }
  return quotes;
}

export function withQuotes(
  text: string,
  quotes: Message["quotes"],
  omitPassage?: (messageId: string) => boolean,
): string {
  if (!quotes) return text;
  const parts = quotes.flatMap(({ from, text, comment, messageId }) => [
    omitPassage?.(messageId) ? "" : "> Quoting " + from + ":\n> " + text.replaceAll("\n", "\n> "),
    comment,
  ]);
  return [...parts, text].filter(Boolean).join("\n\n");
}

/**
 * What a person wrote from an app of the bot's begins by naming it, by its id for the app tools. With
 * apps off (`apps/on.ts`) the bot has none of those, and gets the words alone.
 */
export function withApp(state: StateView, message: Message, text: string): string {
  const app = state.app(message.app);
  const { taskId } = message;
  const botId = state.task(taskId)?.botId;
  if (
    APPS_OFF !== undefined ||
    !app ||
    !botId ||
    state.appLevel(app, botId) === "none" ||
    keptFromBot(state, app.id, botId, { taskId, turnId: state.runningTurn(taskId)?.id })
  )
    return text;
  const line = `> About the app "${app.name.replace(/"/g, "'")}" (id ${app.id})`;
  return text ? `${line}\n\n${text}` : line;
}

/**
 * A person's message that replies to a page this task's bot published begins, as its bot is given
 * it, by naming that page and its id (#3866): the person's edits to a page travel as a reply to it,
 * and the bot gives the id as `render_page`'s `revises`.
 */
export function withRepliedPage(state: StateView, message: Message, text: string): string {
  if (message.app !== undefined) text = withApp(state, message, text);
  const id = message.replyTo?.messageId;
  const replied = id === undefined ? undefined : state.message(id);
  const page = replied?.role === "bot" ? replied.file : null;
  if (!page || page.type !== "application/vnd.clawtrate.page" || replied!.taskId !== message.taskId)
    return text;
  const name = page.name
    .replace(/\.html?$/i, "")
    .replace(/[\s"]+/g, " ")
    .trim();
  const line = `> Replying to your page "${name}" (id ${page.id})`;
  return text ? `${line}\n\n${text}` : line;
}
