// Replies and questions in other languages, as the Mac draws them. The direction and the side of
// each marker are held in a browser by visual/other-languages.visual.spec.ts. Every text is invented.
import { readsRightToLeft } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { messageQuotes } from "../../engine/src/turns/quotes.ts";
import type { StateView, Task } from "../../engine/src/types.ts";
import { Markdown, QuestionText } from "../src/Markdown.tsx";

const draw = (text: string, reply = true) =>
  renderToStaticMarkup(createElement(Markdown, { text, reply }));

describe("#9009: text read from right to left", () => {
  it("#9009: a paragraph is by its first letter, or by most of its letters", () => {
    for (const text of ["مرحبًا Ada", "שלום", "۱۲ کتاب", "Claude هو المساعد، وليس العكس."])
      expect(readsRightToLeft(text), text).toBe(true);
    for (const text of ["", "12:30!", "Hello", "The word سلام means peace.", "重要です"])
      expect(readsRightToLeft(text), text).toBe(false);
  });

  it("#9009: each block of a reply has its own direction, and code never has one", () => {
    const html = draw(
      [
        "مرحبًا Ada.",
        "In English.",
        "- واحد\n- two",
        "> اقتباس",
        "| المدينة | السعر |\n|---|---|\n| Berlin | 95 |",
        "```\nمرحبا\n```",
      ].join("\n\n"),
    );
    expect(html).toContain('<p dir="rtl">مرحبًا Ada.</p>');
    expect(html).toContain("<p>In English.</p>");
    expect(html).toContain('<ul dir="rtl">');
    expect(html).toContain('<blockquote dir="rtl">');
    expect(html).toMatch(/<div class="table-wrap[^>]* dir="rtl"/);
    expect(html.match(/dir="rtl"/g)).toHaveLength(4);
    // A path that a sentence names isn't its words.
    expect(draw("`/srv/ada/a-long-folder/a-long-name.md` تم")).toContain('<p dir="rtl">');
  });

  it("#9009: a sentence and its translation are each read their own way", () => {
    for (const text of ["مرحبا!\nIn English.", "In English.\nمرحبا!"])
      expect(draw(text), text).toMatch(/<p[^>]* data-each-line=""/);
    expect(draw("مرحبا!  \nشكرًا.\n120")).not.toContain("data-each-line");
    const quote = draw("> هذا اقتباس طويل بالعربية.\n>\n> In English.\n>\n> شكرًا.");
    expect(quote).toContain('<blockquote dir="rtl">');
    expect(quote).toContain("<p>هذا اقتباس طويل بالعربية.</p>");
    expect(quote).toContain('<p dir="ltr">In English.</p>');
  });

  it("#9009: a question's words have their direction, and an English one has none", () => {
    const asked = (text: string) => renderToStaticMarkup(createElement(QuestionText, { text }));
    expect(asked("أي مدينة أولًا؟")).toContain('dir="rtl"');
    expect(asked("Which city first?")).not.toContain("dir=");
  });
});

describe("#9011: bold in text without spaces", () => {
  it("#9011: bold ends beside Chinese and Japanese marks, and takes no words after it", () => {
    for (const reply of [true, false]) {
      expect(draw("**「重要」**です。これは**大事**です。", reply)).toContain(
        "<p><strong>「重要」</strong>です。これは<strong>大事</strong>です。</p>",
      );
      expect(draw("請看**重點：**然後繼續", reply)).toContain(
        "<p>請看<strong>重點：</strong>然後繼續</p>",
      );
    }
    expect(draw("增長**20%**的")).toContain("<p>增長<strong>20%</strong>的</p>");
    expect(draw('**"중요"**입니다')).toContain("<strong>&quot;중요&quot;</strong>입니다");
    expect(draw("**중요(필독)**은")).toContain("<strong>중요(필독)</strong>은");
    // Other text is read as GitHub reads it.
    for (const text of [
      "50%*2 + 20%*3",
      "a*%TEMP%*b",
      "**“Hi”**there",
      "これは * 印 * です",
      "全部*.ts、src/*.ts",
    ])
      expect(draw(text), text).toContain(`<p>${text}</p>`);
    // Asterisks with a space inside, or in file names, are still asterisks.
    expect(draw("src/a*.ts, src/b*.ts")).toContain("<p>src/a*.ts, src/b*.ts</p>");
    expect(draw("2 ** 3 ** 4")).toContain("<p>2 ** 3 ** 4</p>");
  });

  it("#9011: a quote from such a reply is at the place the engine counts", () => {
    const text = "**「重要」**です。次は**重點：**然後繼續。";
    const words = "「重要」です。次は重點：然後繼續。";
    const quoted = "然後繼續";
    const task = { id: "t1", botId: "otto" } as Task;
    const state = {
      bot: () => ({ name: "Otto" }),
      message: (id: string) => (id === "m1" ? { id, role: "bot", taskId: "t1", text } : undefined),
    } as unknown as StateView;
    const quote = { messageId: "m1", at: words.indexOf(quoted), text: quoted, comment: "" };
    expect(messageQuotes(state, task, [quote])).toMatchObject([{ text: quoted }]);
    // An app from before shows the marks it couldn't read, and counts them.
    const old = { ...quote, at: "**「重要」です。次は重點：**".length };
    expect(messageQuotes(state, task, [old])).toMatchObject([{ at: old.at, text: quoted }]);
    expect(messageQuotes(state, task, [{ ...quote, at: 3 }])).toBeTypeOf("string");
  });
});
