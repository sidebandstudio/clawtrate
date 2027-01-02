// The files a person sent, on their own message (#451): which is drawn as a
// picture, which is a named file, and each state of a picture: loading, shown,
// and each line for one that can't be shown (#469), in the order sent and above
// the words.

import type { ClawtrateBridge, SentAttachment } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { ownDocument, transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { FILE_TYPES } from "../../engine/src/tools/send-file.ts";
import { WorkLinksContext } from "../src/work/links.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { sentDocument } from "../src/work/file-kind.ts";
import {
  SENT_PICTURE_LINES,
  SentFiles,
  SentPictureView,
  type SentPictureShown,
} from "../src/SentFiles.tsx";

const shot: SentAttachment = { fileName: "shot.png", mimeType: "image/png", sizeBytes: 2_048 };
const notes: SentAttachment = { fileName: "notes.txt", mimeType: "text/plain", sizeBytes: 10 };
/** Over 5 MB: drawn from a copy this device makes. */
const large: SentAttachment = {
  fileName: "large.png",
  mimeType: "image/png",
  sizeBytes: 5_242_881,
};
/** Over the most a person can send: no picture drawn. */
const huge: SentAttachment = {
  fileName: "huge.png",
  mimeType: "image/png",
  sizeBytes: 33_554_433,
};
const drawing: SentAttachment = {
  fileName: "drawing.svg",
  mimeType: "image/svg+xml",
  sizeBytes: 900,
};
const clip: SentAttachment = { fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: 4_096 };
const report: SentAttachment = {
  fileName: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 3_072,
};

function render(
  files: SentAttachment[],
  messageKey: string | null,
  words?: string,
): HTMLLikeResult {
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(
        SentFiles,
        { taskKey: "agent:pip:a", messageKey, files },
        words === undefined ? null : createElement("div", { className: "bubble" }, words),
      ),
    }),
  );
  return {
    html,
    kinds: [
      ...html.matchAll(/data-testid="(sent-picture|sent-file)"(?: data-state="([a-z-]+)")?/g),
    ].map((match) => (match[2] ? `${match[1]}:${match[2]}` : match[1]!)),
  };
}
type HTMLLikeResult = { html: string; kinds: string[] };

describe("F-557: your files on your message", () => {
  const beside = (files: SentAttachment[]) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => ({ connection: {} }) } as unknown as ClawtrateBridge,
        children: createElement(WorkLinksContext.Provider, {
          value: { filesOf: () => null, openFile() {}, goBack() {}, back: null, openArtifact() {} },
          children: createElement(SentFiles, { taskKey: "task", messageKey: "message", files }),
        }),
      }),
    );

  it("#8423: only a sent document with a stored copy opens in the Work pane and offers Save", () => {
    const html = beside([{ ...report, fileId: "pdf" }, notes, clip]);
    expect(html).toContain('aria-label="report.pdf, PDF, 3 KB. Open in the Work pane."');
    expect(html).toContain('aria-label="Save report.pdf"');
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain("notes.txt");
    expect(html).toContain("clip.mp4");
  });

  it("#9549: a video, a recording, an iPhone photo and a drawing you sent open and offer Save, a picture drawn in the chat doesn't", () => {
    const voice = { fileName: "voice.m4a", mimeType: "audio/mp4", sizeBytes: 4_096 };
    const photo = { fileName: "IMG_1.heic", mimeType: "image/heic", sizeBytes: 4_096 };
    const files = [clip, voice, photo, drawing];
    const html = beside([...files, large].map((file, at) => ({ ...file, fileId: `file-${at}` })));
    for (const [at, words] of ["Video", "Recording", "Picture", "Picture"].entries()) {
      const { fileName } = files[at]!;
      expect(html).toMatch(
        new RegExp(`aria-label="${fileName}, ${words}, [^"]*Open in the Work pane\\."`),
      );
      expect(html).toContain(`aria-label="Save ${fileName}"`);
    }
    expect(html.match(/aria-label="Save /g)).toHaveLength(files.length);
    expect(html).toContain('data-testid="sent-picture"');
  });

  it("#9549: a file you sent has an open button exactly when the app may read it, whatever its type, name and size", () => {
    const names = ["a.mp4", "a.m4a", "a.heic", "a.svg", "a.png", "a.pdf", "a.html", "a.txt", "a"];
    const files = [...FILE_TYPES, "video/mp4", "audio/mp4", "image/heic", "image/svg+xml"].flatMap(
      (type) =>
        names.flatMap((name) => [10, large.sizeBytes!].map((size) => ({ type, name, size }))),
    );
    const held = applyEvents(
      fromSnapshot({
        ...{ t: "task.snapshot", taskId: "t1", task: { id: "t1" }, sequence: 0, earlier: false },
        ...{ messages: [], turns: [], items: [], requests: [] },
      } as never),
      [
        {
          ...{ sequence: 1, eventId: "e1", commandId: "c1", taskId: "t1", kind: "message.sent" },
          payload: {
            ...{ messageId: "m1", role: "person", ordinal: 1, text: "" },
            files: files.map((file, at) => ({ id: `f${at}`, ...file })),
          },
          occurredAt: 1,
        },
      ] as never,
    );
    const message = held.messages[0]!;
    const { attachments } = transcriptOf("t1", held, 1).items[0]!;
    const opens = files.filter((_, at) => sentDocument(attachments![at]!) !== null);
    expect(opens).toEqual(files.filter((_, at) => ownDocument(message, message.files[at]!)));
    expect(opens).toContainEqual({ type: "application/octet-stream", name: "a.mp4", size: 10 });
    expect(opens.filter(({ type }) => type === "image/png")).toEqual([]);
  });

  it("F-557: a picture this app may hold is asked for, one over 5 MB too; a file, one over 32 MB and a type not drawn are named with their size, in order", () => {
    const { html, kinds } = render([shot, notes, large, huge, drawing], "m1:user");
    expect(kinds).toEqual([
      "sent-picture:loading",
      "sent-file",
      "sent-picture:loading",
      "sent-file",
      "sent-file",
    ]);
    expect(html.indexOf("notes.txt")).toBeLessThan(html.indexOf("large.png"));
    expect(html.indexOf("huge.png")).toBeLessThan(html.indexOf("drawing.svg"));
    expect(html).toContain("32.0 MB");
    expect(html).not.toContain("<img");
  });

  it("#4640: every file sits above your words in the order sent, a video, a picture, a PDF and another file alike, each once", () => {
    const names = ["clip.mp4", "shot.png", "report.pdf", "notes.txt"];
    const { html, kinds } = render([clip, shot, report, notes], "m1:user", "Look at these");
    expect(kinds).toEqual(["sent-file", "sent-picture:loading", "sent-file", "sent-file"]);
    const at = [...names, "Look at these"].map((text) => html.indexOf(text));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    for (const name of names) expect(html.split(name)).toHaveLength(2);
    expect(html.match(/data-testid="sent-files"/g)).toHaveLength(1);
  });

  it("#4640: words with no files are drawn as they are", () => {
    expect(render([], "m1:user", "Just words").html).toBe('<div class="bubble">Just words</div>');
  });

  it("F-557: with no message to ask for, a picture says plainly that this connection can't load it", () => {
    const { html, kinds } = render([shot], null);
    expect(kinds).toEqual(["sent-picture:cannot-load"]);
    expect(html).toContain("shot.png");
    expect(html).toContain("This connection can&#x27;t load the picture back from the gateway.");
  });

  it("F-557: a message without files draws nothing for them", () => {
    expect(render([], "m1:user").html).toBe("");
  });
});

const view = (shown: SentPictureShown) =>
  renderToStaticMarkup(
    createElement(SentPictureView, {
      file: shot,
      shown,
      onRetry: () => {},
      onDrawError: () => {},
    }),
  );
const decode = (html: string) => html.replaceAll("&#x27;", "'");

describe("F-557: each state of a picture you sent", () => {
  it("F-557 #1903: a sent picture shows its loading state and names the file for screen readers", () => {
    const html = view({ status: "loading" });
    expect(html).toContain('data-state="loading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading your picture: shot.png"');
    expect(html).toContain(">Loading the picture…</figcaption>");
    for (const line of Object.values(SENT_PICTURE_LINES)) expect(decode(html)).not.toContain(line);
    expect(html).not.toContain("shot.png</span><span");
    expect(html).not.toContain("<button");
  });

  it("F-557: shown is the picture, a button that opens it larger, with its text", () => {
    const html = view({ status: "shown", url: "data:image/png;base64,iVBORw0KGgo=" });
    expect(html).toContain('data-state="shown"');
    expect(html).toContain('alt="Your picture: shot.png"');
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  it("F-557: each picture that can't be shown has its name, its size and one plain line; only a failed read offers Try again", () => {
    expect(SENT_PICTURE_LINES).toEqual({
      "cannot-load": "This connection can't load the picture back from the gateway.",
      gone: "The gateway no longer keeps this picture.",
      failed: "The picture didn't load.",
    });
    for (const status of ["cannot-load", "gone", "failed"] as const) {
      const html = decode(view({ status }));
      expect(html).toContain(`data-state="${status}"`);
      expect(html).toContain("shot.png");
      expect(html).toContain(">2 KB<");
      expect(html).toContain(SENT_PICTURE_LINES[status]);
      expect(html).not.toContain("<img");
      expect(html).not.toContain('role="alert"');
      expect(html.includes(">Try again</button>"), status).toBe(status === "failed");
    }
  });

  it("F-557: a picture whose bytes aren't one is a named file, with no line", () => {
    const html = view({ status: "not-a-picture" });
    expect(html).toContain('data-testid="sent-file"');
    expect(html).toContain("shot.png");
    for (const line of Object.values(SENT_PICTURE_LINES)) expect(decode(html)).not.toContain(line);
  });
});

it("#6484: outgoing and recorded files keep their draft sizes and number only names repeated in this message", () => {
  const map = { ...notes, fileName: "map.txt", sizeBytes: 15 };
  const files = [
    { ...notes, fileName: "empty.txt", sizeBytes: 0 },
    map,
    { ...notes, fileName: "one.txt", sizeBytes: 1 },
    { ...notes, fileName: "edge.txt", sizeBytes: 1023 },
    map,
    { ...notes, fileName: "full.txt", sizeBytes: 1024 },
    { ...notes, sizeBytes: null },
  ];
  const details = (items: SentAttachment[], key: string) =>
    [...render(items, key).html.matchAll(/class="sent-file-size">([^<]*)</g)].map((m) => m[1]);
  for (const key of ["outgoing", "m1:user"]) {
    expect(details(files, key)).toEqual([
      "0 B",
      "1 of 2 · 15 B",
      "1 B",
      "1023 B",
      "2 of 2 · 15 B",
      "1 KB",
      "",
    ]);
    expect(details([map], key)).toEqual(["15 B"]);
  }
});

it("#6484: a picture that cannot load keeps its place without inventing a missing size", () => {
  const { html, kinds } = render(
    [
      { ...shot, sizeBytes: null },
      { ...shot, sizeBytes: 42 },
    ],
    null,
  );
  expect(kinds).toEqual(["sent-picture:cannot-load", "sent-picture:cannot-load"]);
  expect(html).toContain(">1 of 2<");
  expect(html).toContain(">2 of 2 · 42 B<");
  expect(html).not.toContain("0 B");
});
