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
  });
});
