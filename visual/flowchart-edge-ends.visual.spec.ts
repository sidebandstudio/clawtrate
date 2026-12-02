// A flowchart's edge with a circle or a cross at both ends (F-639, #1582), as the reader draws it
// in the Work pane: `o--o` and `x--x` with a mark at each of the edge's two ends, a loop's too,
// `--o`, `--x` and `-->` with one, at the end they point to, and nothing at a bare end. The marks
// are read back from the picture the page shows, each matched to the one line end it sits on. The
// scene is `artifact-diagram` with its flowchart report's read answered by a report of this spec's
// own, so the charts go through the real reader and worker; the charts are made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const REPORT = "disk-flowcharts.md";

/**
 * Each chart, its boxes' labels, and each line it draws by the boxes it joins and what each of its
 * ends holds, worked out from the source.
 */
const CHARTS = [
  {
    title: "Circles at both ends",
    source: ["flowchart LR", "    A[Sensor] o--o B[Hub]"],
    boxes: ["Hub", "Sensor"],
    lines: ["Hub circle, Sensor circle"],
  },
  {
    title: "Crosses at both ends",
    source: ["flowchart LR", "    A[Sensor] x--x B[Hub]"],
    boxes: ["Hub", "Sensor"],
    lines: ["Hub cross, Sensor cross"],
  },
  {
    title: "One end each",
    source: ["flowchart LR", "    A[Sensor] --o B[Hub]", "    B --x C[Store]"],
    boxes: ["Hub", "Sensor", "Store"],
    lines: ["Hub circle, Sensor none", "Hub none, Store cross"],
  },
  {
    // Names that start with o or x stay names, beside the links that start with them.
    title: "Names that start with o or x",
    source: ["flowchart TD", "    ops[Ops] o--o xray[X-ray]", "    xray --x oven[Oven]"],
    boxes: ["Ops", "Oven", "X-ray"],
    lines: ["Ops circle, X-ray circle", "Oven cross, X-ray none"],
  },
  {
    // A loop to itself, and B --o A against the layout's direction, beside A --> B.
    title: "A loop and an edge back",
    source: ["flowchart TD", "    A[Poll] o--o A", "    A --> B[Check]", "    B --o A"],
    boxes: ["Check", "Poll"],
    lines: ["Check arrow, Poll none", "Check none, Poll circle", "Poll circle, Poll circle"],
  },
];

const FLOWCHARTS = CHARTS.flatMap(({ title, source }) => [
  "```mermaid",
  "---",
  `title: ${title}`,
  "---",
  ...source,
  "```",
  "",
]).join("\n");

const reader = (page: Page) => page.getByTestId("artifact-reader");

/** The diagram scene, its flowchart report's read answered with this spec's report, the report open. */
async function open(page: Page) {
  await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(REPORT, { exact: true }) })
    .locator(".bot-file-open");
  await expect(opener).toBeVisible();
  await page.evaluate(
    ({ name, text }) => {
      type Read = { type: string; artifactId?: string };
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            getState(): {
              transcripts: Record<
                string,
                { items: Array<{ files?: Array<{ artifactId: string | null; name: string }> }> }
              >;
            };
            invoke(command: Read): Promise<unknown>;
          };
        }
      ).clawtrateFixture;
      const ids = Object.values(fixture.getState().transcripts).flatMap((transcript) =>
        transcript.items.flatMap((item) =>
          (item.files ?? []).filter((file) => file.name === name).map((file) => file.artifactId),
        ),
      );
      if (ids.length !== 1 || ids[0] === null) throw new Error(`${name}: ${ids.length} files`);
      const bytes = new TextEncoder().encode(text);
      const data = btoa(String.fromCharCode(...bytes));
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) =>
        command.type === "readChatFile" && command.artifactId === ids[0]
          ? Promise.resolve({
              status: "content",
              mimeType: "text/markdown",
              bytes: bytes.length,
              transfer: { id: null, chunks: 1, data },
            })
          : invoke(command);
    },
    { name: REPORT, text: FLOWCHARTS },
  );
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
}

/**
 * Each line the picture the page shows draws, read from its SVG alone, as the label of the box at
 * each of its ends with the marks there (`none` for a bare end); the boxes' labels; and whatever
 * doesn't read as one mark at one end. A box is an outlined rectangle with its label inside. A mark
 * belongs to the one line end it sits on: on that end's stretch of line, within 8 of the end. A
 * loop's two ends both meet its box, so for a loop this says what each end holds, not which is its
 * source.
 */
const linesOf = (picture: ReturnType<Page["locator"]>) =>
  picture.evaluate((img: HTMLImageElement) => {
    type Point = [number, number];
    const base64 = img.src.slice(img.src.indexOf(",") + 1);
    const svg = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    const drawn = new DOMParser().parseFromString(svg, "image/svg+xml");
    const all = (selector: string) => [...drawn.querySelectorAll(selector)];
    const num = (element: Element, name: string) => Number(element.getAttribute(name));
    const apart = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const pointsOf = (element: Element) =>
      element
        .getAttribute("points")!
        .split(" ")
        .map((pair) => pair.split(",").map(Number) as Point);
    const problems: string[] = [];
    const labels = all("text tspan").map((span) => ({
      x: num(span, "x"),
      y: num(span, "y"),
      text: span.textContent ?? "",
    }));
    const boxes = all("rect[stroke]:not([stroke-dasharray])").map((rect) => {
      const [x, y, w, h] = ["x", "y", "width", "height"].map((name) => num(rect, name)) as [
        number,
        number,
        number,
        number,
      ];
      const held = labels.filter((at) => at.x > x && at.x < x + w && at.y > y && at.y < y + h);
      if (held.length !== 1) problems.push(`the box at ${x},${y} holds ${held.length} labels`);
      return { x, y, w, h, label: held[0]?.text ?? "?" };
    });
    type Box = (typeof boxes)[number];
    /** How far outside a box a point lies, less than nothing inside it. */
    const outside = (box: Box, [px, py]: Point) => {
      const dx = Math.max(box.x - px, px - box.x - box.w);
      const dy = Math.max(box.y - py, py - box.y - box.h);
      return dx > 0 || dy > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) : Math.max(dx, dy);
    };
    // Each line's two ends: where it ends, which way it runs from there, the box it meets.
    const lines = all("polyline").map(pointsOf);
    const ends = lines.flatMap((points, line) =>
      [
        [points[0]!, points[1]!],
        [points.at(-1)!, points.at(-2)!],
      ].map(([point, next]) => {
        const near = boxes.filter(
          (box) => outside(box, point!) > -0.3 && outside(box, point!) <= 8,
        );
        if (near.length !== 1)
          problems.push(`the line end at ${point!.join(",")} meets ${near.length} boxes`);
        const length = apart(point!, next!);
        const way: Point = [(next![0] - point![0]) / length, (next![1] - point![1]) / length];
        return { line, point: point!, way, box: near[0], marks: [] as string[] };
      }),
    );
    const boxLabels = boxes.map((box) => box.label).sort();
    if (problems.length) return { boxes: boxLabels, lines: [], problems };
    type End = (typeof ends)[number];
    const named = (end: End) => `the ${end.box!.label} end at ${end.point.join(",")}`;
    /** The one line end a mark at `p` sits on, and how far along the line from that end it lies. */
    const owner = (kind: string, p: Point) => {
      const on = ends.flatMap((end) => {
        const [dx, dy] = [p[0] - end.point[0], p[1] - end.point[1]];
        const along = dx * end.way[0] + dy * end.way[1];
        const off = Math.abs(dx * end.way[1] - dy * end.way[0]);
        return off < 0.5 && Math.abs(along) <= 8 ? [{ end, along }] : [];
      });
      if (on.length === 1) {
        on[0]!.end.marks.push(kind);
        return on[0]!;
      }
      problems.push(
        `the ${kind} at ${p.join(",")} sits at ${on.length} line ends: ${on.map(({ end }) => named(end)).join("; ")}`,
      );
      return null;
    };
    // A circle: its rim through its line's end, which is on the box's outline.
    for (const circle of all("circle")) {
      const centre: Point = [num(circle, "cx"), num(circle, "cy")];
      const at = owner("circle", centre);
      if (
        at &&
        !(
          Math.abs(at.along - num(circle, "r")) < 0.3 &&
          Math.abs(outside(at.end.box!, at.end.point)) < 0.3
        )
      )
        problems.push(
          `the circle at ${centre.join(",")} is ${at.along} along from ${named(at.end)}`,
        );
    }
    // A cross: two strokes at right angles through one middle, on its line's side of the end,
    // which is on the box's outline, every tip clear of the box.
    const strokes = all("line").map((line): [Point, Point] => [
      [num(line, "x1"), num(line, "y1")],
      [num(line, "x2"), num(line, "y2")],
    ]);
    const middle = ([a, b]: [Point, Point]): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const paired = new Set<number>();
    strokes.forEach((stroke, i) => {
      if (paired.has(i)) return;
      const through = strokes.flatMap((other, j) =>
        j !== i && !paired.has(j) && apart(middle(other), middle(stroke)) < 0.2 ? [j] : [],
      );
      if (through.length !== 1) {
        problems.push(
          `the stroke through ${middle(stroke).join(",")} crosses ${through.length} others`,
        );
        return;
      }
      paired.add(i).add(through[0]!);
      const [[a1, a2], [b1, b2]] = [stroke, strokes[through[0]!]!];
      const square = (a2[0] - a1[0]) * (b2[0] - b1[0]) + (a2[1] - a1[1]) * (b2[1] - b1[1]);
      const at = owner("cross", middle(stroke));
      if (
        at &&
        !(
          Math.abs(square) < 0.5 &&
          at.along > 0 &&
          Math.abs(outside(at.end.box!, at.end.point)) < 0.3 &&
          [a1, a2, b1, b2].every((tip) => outside(at.end.box!, tip) > -0.3)
        )
      )
        problems.push(
          `the cross at ${middle(stroke).join(",")} is ${at.along} along from ${named(at.end)}`,
        );
    });
    // An arrowhead: its point, the corner across from its shortest side, on the box's outline
    // past the end of its line.
    for (const polygon of all("polygon")) {
      const corners = pointsOf(polygon);
      const side = (i: number) => apart(corners[(i + 1) % 3]!, corners[(i + 2) % 3]!);
      const tip = corners[[0, 1, 2].sort((a, b) => side(a) - side(b))[0]!]!;
      const at = owner("arrow", tip);
      if (at && !(at.along < 0 && Math.abs(outside(at.end.box!, tip)) < 0.3))
        problems.push(`the arrow at ${tip.join(",")} is ${at.along} along from ${named(at.end)}`);
    }
    const byLine = lines.map((_, line) =>
      ends
        .filter((end) => end.line === line)
        .map((end) => `${end.box!.label} ${end.marks.sort().join(" ") || "none"}`)
        .sort()
        .join(", "),
    );
    return { boxes: boxLabels, lines: byLine.sort(), problems };
  });

for (const size of [WIDE, PHONE])
  test.describe(`flowchart edge ends ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-639: each mark is drawn at its own edge's own end: o--o and x--x at both, a loop's at each of its ends, --o, --x and --> where they point, none at a bare end", async ({
      page,
    }) => {
      await open(page);
      const md = reader(page).locator(".md");
      // Every chart drawn, none shown as its source.
      await expect(md.locator(".md-diagram img")).toHaveCount(CHARTS.length);
      await expect(md.locator(".md-diagram-why")).toHaveCount(0);
      for (const { title, boxes, lines } of CHARTS) {
        const picture = reader(page).getByRole("img", { name: `Flowchart: ${title}`, exact: true });
        await picture.evaluate((img) => img.scrollIntoView({ block: "center", inline: "nearest" }));
        await expect(picture).toBeInViewport({ ratio: 1 });
        await expect
          .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
          .toBeGreaterThan(0);
        expect(await linesOf(picture), title).toEqual({ boxes, lines, problems: [] });
      }
    });
  });
