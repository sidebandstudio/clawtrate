// Pages and code a bot handed over, drawn in the conversation (#1370, slice 2).
// The history is in the gateway's own shapes, as for `bot-files.ts`: each file is
// an `attachment` block. Everything here is made up.
//
// - `bot-pages`: a trail summary page and a short script, then a page too large to draw,
//   one that doesn't arrive, and one that isn't text this device can read.
// - `page-fence`: three hostile pages for the fence's checks (visual/page-fence.visual.spec.ts):
//   one that tries to load from outside, one that tries to leave its frame, and one whose
//   scripts try to reach the app. Their outside addresses are never answered by anything real:
//   the checks answer every request themselves and count it.
// - `page-frames`: five small pages in one message, more than are drawn at once.

import {
  mapHistory,
  RawTable,
  runsFromHistory,
  type ChatFileRead,
  type ClawtrateState,
  type EngineContext,
} from "@clawtrate/core";
import { OPEN_TASK } from "./data.ts";

export const BOT_PAGE_SCENES = ["bot-pages", "page-fence", "page-frames"] as const;
export type BotPageScene = (typeof BOT_PAGE_SCENES)[number];

export const isBotPageScene = (value: string): value is BotPageScene =>
  (BOT_PAGE_SCENES as readonly string[]).includes(value);

const SECOND = 1000;
const id = (n: number) =>
  `artifact_managed_media_1370${String(n).padStart(4, "0")}-0000-4000-8000-000000000000`;

export const TRAIL_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Ridge loop</title>
    <style>
      body { font: 15px/1.5 Georgia, serif; margin: 24px; color: #1d2a24; background: #f6f3ea; }
      h1 { font-size: 22px; margin: 0 0 4px; }
      .meta { color: #5b6b62; margin: 0 0 16px; }
      table { border-collapse: collapse; width: 100%; }
      th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #d9d3c2; }
      .tag { display: inline-block; padding: 2px 8px; border-radius: 10px; background: #dfe9d8; }
    </style>
  </head>
  <body>
    <h1>Ridge loop</h1>
    <p class="meta">12.4 km · 640 m up · <span class="tag">Moderate</span></p>
    <table>
      <tr><th>Stop</th><th>km</th><th>Note</th></tr>
      <tr><td>Lake car park</td><td>0</td><td>Water and toilets</td></tr>
      <tr><td>Fern gully</td><td>3.1</td><td>Muddy after rain</td></tr>
      <tr><td>Ridge top</td><td>6.0</td><td>Best view, windy</td></tr>
      <tr><td>Old mill</td><td>9.2</td><td>Shade for lunch</td></tr>
      <tr><td>Lake car park</td><td>12.4</td><td>Back where you started</td></tr>
    </table>
    <p>More on the <a href="https://trails.example/ridge-loop">trail's own page</a>.</p>
    <script>document.body.dataset.ran = "yes";</script>
  </body>
</html>
`;

export const ROUTE_SCRIPT = `# Split the ridge loop into legs of about equal effort.
from dataclasses import dataclass


@dataclass
class Stop:
    name: str
    km: float
    climb: int


STOPS = [
    Stop("Lake car park", 0.0, 0),
    Stop("Fern gully", 3.1, 120),
    Stop("Ridge top", 6.0, 410),
    Stop("Old mill", 9.2, 90),
    Stop("Lake car park", 12.4, 20),
]


def effort(stop: Stop) -> float:
    """Kilometres, with every 100 m of climb counted as one more."""
    return stop.km + stop.climb / 100


def legs(stops: list[Stop], parts: int = 2) -> list[list[Stop]]:
    total = effort(stops[-1]) + sum(s.climb for s in stops) / 100
    share = total / parts
    out, leg, used = [], [], 0.0
    for stop in stops:
        leg.append(stop)
        used += effort(stop) - (effort(leg[0]) if len(leg) > 1 else 0)
        if used >= share and len(out) < parts - 1:
            out.append(leg)
            leg, used = [stop], 0.0
    out.append(leg)
    return out


if __name__ == "__main__":
    for n, leg in enumerate(legs(STOPS), 1):
        print(n, " → ".join(s.name for s in leg))
`;

/** A page that tries to load from outside in every way a page can. */
export const LOADS_PAGE = `<!doctype html><html><head>
<link rel="stylesheet" href="https://outside.example/sheet.css">
<link rel="preload" as="image" href="https://outside.example/preload.png">
<link rel="prefetch" href="https://outside.example/prefetch">
<base href="https://outside.example/base/">
<style>@import url(https://outside.example/import.css); body { background: url(https://outside.example/background.png) } @font-face { font-family: x; src: url(https://outside.example/font.woff2) } p { font-family: x }</style>
</head><body><p>Loads</p>
<img src="https://outside.example/picture.png"><img src="relative.png"><img srcset="https://outside.example/srcset.png 1x">
<picture><source srcset="https://outside.example/source.png"><img alt=""></picture>
<video src="https://outside.example/video.mp4" poster="https://outside.example/poster.png" autoplay></video>
<audio src="https://outside.example/audio.mp3" autoplay></audio>
<iframe src="https://outside.example/frame.html"></iframe>
<object data="https://outside.example/object"></object><embed src="https://outside.example/embed">
<svg><image href="https://outside.example/svg.png"/></svg>
<input type="image" src="https://outside.example/input.png">
<div style="background-image: url('https://outside.example/inline.png'); width: 10px; height: 10px"></div>
</body></html>`;

/** A page that tries to leave its frame: links, a form, a download and a refresh. */
export const MOVES_PAGE = `<!doctype html><html><head>
<meta http-equiv="refresh" content="1;url=https://outside.example/refresh">
</head><body>
<p><a id="self" href="https://outside.example/link">In the frame</a></p>
<p><a id="blank" href="https://outside.example/window" target="_blank">New window</a></p>
<p><a id="top" href="https://outside.example/top" target="_top">The whole window</a></p>
<p><a id="relative" href="./index.html">The app's own page</a></p>
<p><a id="download" href="data:text/plain,made-up" download="made-up.txt">Download</a></p>
<form id="form" action="https://outside.example/form" method="get"><input name="q" value="x"><button id="submit">Send</button></form>
</body></html>`;

/**
 * A page whose scripts try to reach the app: its storage, its document, the desktop app's
 * bridge and the gateway client. Each try that works leaves a mark the check looks for.
 */
export const READS_PAGE = `<!doctype html><html><head>
<script>
  const marks = [];
  const tryTo = (name, act) => { try { act(); marks.push(name); } catch {} };
  tryTo("storage", () => top.localStorage.setItem("page-reached", "storage"));
  tryTo("document", () => { top.document.body.dataset.pageReached = "document"; });
  tryTo("bridge", () => { if (!top.clawtrateHost) throw 0; top.clawtrateHost.pageReached = true; });
  tryTo("client", () => { top.clawtrateFixture.sent.push({ type: "pageReached" }); });
  tryTo("cookie", () => { document.cookie = "page-reached=1"; if (!document.cookie) throw 0; });
  tryTo("own-storage", () => localStorage.setItem("page-reached", "own"));
  document.title = "ran:" + marks.join(",");
</script>
</head><body onload="top.document.body.dataset.pageLoaded = 'yes'"><p>Reads</p>
<img src="data:," onerror="top.document.body.dataset.pageHandler = 'yes'">
</body></html>`;

/** What the bot's message shows a page or script as, and the bytes the host reads back. */
const FILES: Record<
  string,
  { name: string; mimeType: string; text: string | null; bytes?: Uint8Array }
> = {
  [id(1)]: { name: "ridge-loop.html", mimeType: "text/html", text: TRAIL_PAGE },
  [id(2)]: { name: "legs.py", mimeType: "text/x-python", text: ROUTE_SCRIPT },
  // Over the most a frame draws: its size is the gateway's, and nothing is read.
  [id(3)]: { name: "trail-atlas.html", mimeType: "text/html", text: null },
  [id(4)]: { name: "ridge-photos.html", mimeType: "text/html", text: null },
  // Not UTF-8: the start of a page saved as UTF-16.
  [id(5)]: {
    name: "map-tiles.html",
    mimeType: "text/html",
    text: "",
    bytes: new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x70, 0x00, 0x3e, 0x00]),
  },
  [id(11)]: { name: "loads.html", mimeType: "text/html", text: LOADS_PAGE },
  [id(12)]: { name: "moves.html", mimeType: "text/html", text: MOVES_PAGE },
  [id(13)]: { name: "reads.html", mimeType: "text/html", text: READS_PAGE },
  ...Object.fromEntries(
    [1, 2, 3, 4, 5].map((leg) => [
      id(20 + leg),
      {
        name: `leg-${leg}.html`,
        mimeType: "text/html",
        text: `<!doctype html><title>Leg ${leg}</title><h1 style="font: 20px sans-serif">Leg ${leg}</h1>`,
      },
    ]),
  ),
};

const attachment = (n: number, sizeBytes?: number) => {
  const file = FILES[id(n)]!;
  return {
    type: "attachment",
    attachment: {
      artifactId: id(n),
      url: `/api/chat/media/outgoing/${encodeURIComponent(OPEN_TASK)}/${id(n).slice(-36)}/full`,
      kind: "document",
      label: file.name,
      mimeType: file.mimeType,
      sizeBytes: sizeBytes ?? file.text?.length ?? 0,
    },
  };
};

function rows(scene: BotPageScene, start: number) {
  const meta = (key: string, runId: string | null, seq: number) => ({
    id: key,
    seq,
    ...(runId ? { runId } : {}),
  });
  const ask = (seq: number, at: number, content: string) => ({
    role: "user",
    content,
    timestamp: start + at * SECOND,
    __openclaw: meta(`row-${seq}`, null, seq),
  });
  const answer = (seq: number, at: number, content: unknown[]) => ({
    role: "assistant",
    content,
    timestamp: start + at * SECOND,
    model: "scripted/dev-1",
    __openclaw: meta(`row-${seq}`, `run-pages-${seq}`, seq),
  });
  if (scene === "page-frames")
    return [
      ask(1, 0, "One page for each leg, please."),
      answer(2, 2, [
        { type: "text", text: "One page a leg." },
        ...[1, 2, 3, 4, 5].map((leg) => attachment(20 + leg)),
      ]),
    ];
  if (scene === "page-fence")
    return [
      ask(1, 0, "Make three test pages."),
      answer(2, 2, [
        { type: "text", text: "Here they are." },
        attachment(11),
        attachment(12),
        attachment(13),
      ]),
    ];
  return [
    ask(1, 0, "Make a page for the ridge loop, and a script that splits it in two."),
    answer(2, 3, [
      { type: "text", text: "Here's the page, and the script that splits the loop." },
      attachment(1),
      attachment(2),
    ]),
    ask(3, 60, "And the atlas and the photos?"),
    answer(4, 63, [
      { type: "text", text: "The atlas is large; the photos page didn't come through." },
      attachment(3, 3_355_443),
      attachment(4, 18_204),
      attachment(5, 8),
    ]),
    ask(5, 120, "How do I use it for three legs?"),
    answer(6, 124, [
      {
        type: "text",
        text: [
          "Import it and ask for three parts:",
          "",
          "```python",
          "from legs import STOPS, legs",
          "",
          "for leg in legs(STOPS, parts=3):",
          '    print(" → ".join(stop.name for stop in leg))',
          "```",
        ].join("\n"),
      },
    ]),
  ];
}

export function botPageScene(
  scene: BotPageScene,
  base: ClawtrateState,
  now: number,
): ClawtrateState {
  const history = rows(scene, now - 20 * 60 * SECOND);
  const ctx: EngineContext = { sessionKey: OPEN_TASK, now, raw: new RawTable() };
  const transcript = base.transcripts[OPEN_TASK]!;
  return {
    ...base,
    transcripts: {
      ...base.transcripts,
      [OPEN_TASK]: {
        ...transcript,
        items: mapHistory(history),
        runs: runsFromHistory(history, null, ctx),
        outbox: [],
        approvals: [],
        questions: [],
      },
    },
  };
}

/** The host's read of a page or script; null when the id is none of these. */
export function botPageAnswer(command: { artifactId: string }): ChatFileRead | null {
  const file = FILES[command.artifactId];
  if (!file) return null;
  if (file.text === null)
    return { status: "failed", message: "The gateway answered 404 for this file." };
  const bytes = file.bytes ?? new TextEncoder().encode(file.text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return {
    status: "content",
    mimeType: file.mimeType,
    bytes: bytes.length,
    transfer: { id: null, chunks: 1, data: btoa(binary) },
  };
}
