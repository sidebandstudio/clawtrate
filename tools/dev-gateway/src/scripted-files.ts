// The files the `#attach` scenario writes into a bot's workspace and hands over
// with `MEDIA:` lines at the end of its answer: a small two-page PDF and a text
// note; and those of `#attach-page`: a page with a script and an outside link,
// and a short Python script. Everything is made here; nothing is copied from anywhere.

/** Where the scenario writes them, relative to the bot's workspace. */
export const ATTACH_PDF_PATH = "reports/reviews-draft.pdf";
export const ATTACH_TEXT_PATH = "reports/reviews.txt";
/** What the bot says above its `MEDIA:` lines. */
export const ATTACH_TEXT = "Both reviews are in this two-page draft.";
export const ATTACH_NOTE = "Lake loop: easy, 6 km.\nRidge path: steep start, 11 km.\n";

/**
 * A two-page PDF with one line of text on each page, written out with its
 * cross-reference offsets, so a reader opens it. ASCII only, so the bot's
 * `write` tool can write it as text.
 */
export function reviewsDraftPdf(): string {
  const page = (content: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents ${content} 0 R >>`;
  const stream = (text: string) => {
    const body = `BT /F1 14 Tf 24 120 Td (${text}) Tj ET`;
    return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page(5),
    page(6),
    stream("Lake loop review"),
    stream("Ridge path review"),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** Where `#attach-page` writes its page and its script, relative to the bot's workspace. */
export const ATTACH_PAGE_PATH = "pages/ridge-loop.html";
export const ATTACH_CODE_PATH = "pages/legs.py";
/** What the bot says above its `MEDIA:` lines. */
export const ATTACH_PAGE_TEXT = "Here's the page, and the script that splits the loop.";

/**
 * A made-up page: styles of its own, a table, a link to an outside address, and a script that
 * marks the page if it runs. A client that draws it should run the script and follow the link
 * never.
 */
export const ATTACH_PAGE = `<!doctype html>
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

/** A made-up Python script that splits the loop into legs. */
export const ATTACH_CODE = `# Split the ridge loop into legs of about equal effort.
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
