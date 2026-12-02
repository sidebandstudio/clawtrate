// A flowchart's edge with a circle or a cross at both ends (F-639, #1582), as the reader draws it
// in the Work pane: `o--o` and `x--x` with the mark at each box the edge joins, and `--o` and
// `--x` still with one, at the box they point to. The marks are read back from the picture the
// page shows. The scene is `artifact-diagram` with its flowchart report's read answered by a report
// of this spec's own, so the charts go through the real reader and worker; the charts are made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const REPORT = "disk-flowcharts.md";

/** Each chart, and the mark at each end of its edges, by the label of the box it touches. */
const CHARTS = [
  {
    title: "Circles at both ends",
    source: ["flowchart LR", "    A[Sensor] o--o B[Hub]"],
    boxes: ["Sensor", "Hub"],
    ends: ["circle at Hub", "circle at Sensor"],
  },
  {
    title: "Crosses at both ends",
    source: ["flowchart LR", "    A[Sensor] x--x B[Hub]"],
    boxes: ["Sensor", "Hub"],
    ends: ["cross at Hub", "cross at Sensor"],
  },
  {
    title: "One end each",
    source: ["flowchart LR", "    A[Sensor] --o B[Hub]", "    B --x C[Store]"],
    boxes: ["Sensor", "Hub", "Store"],
    ends: ["circle at Hub", "cross at Store"],
  },
  {
    // Names that start with o or x stay names, beside the links that start with them.
    title: "Names that start with o or x",
    source: ["flowchart TD", "    ops[Ops] o--o xray[X-ray]", "    xray --x oven[Oven]"],
    boxes: ["Ops", "X-ray", "Oven"],
    ends: ["circle at Ops", "circle at X-ray", "cross at Oven"],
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
 * What the picture the page shows draws at its edges' ends: each box's label, each circle and
 * cross with the box it touches, where it lies along its line from that end and how far off it,
 * and how many arrowheads. Every box here is a rectangle with its label inside.
 */
const endsOf = (picture: ReturnType<Page["locator"]>) =>
  picture.evaluate((img: HTMLImageElement) => {
    type Point = [number, number];
    const base64 = img.src.slice(img.src.indexOf(",") + 1);
    const svg = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    const drawn = new DOMParser().parseFromString(svg, "image/svg+xml");
    const num = (element: Element, name: string) => Number(element.getAttribute(name));
    const pointsOf = (element: Element) =>
      element
        .getAttribute("points")!
        .split(" ")
        .map((pair) => pair.split(",").map(Number) as Point);
    const spans = [...drawn.querySelectorAll("text tspan")].map((span) => ({
      x: num(span, "x"),
      y: num(span, "y"),
      text: span.textContent ?? "",
    }));
    const boxes = [...drawn.querySelectorAll('rect[stroke-width="1.2"]')].map((rect) => {
      const [x, y, w, h] = ["x", "y", "width", "height"].map((name) => num(rect, name));
      const label = spans.find(
        (span) => span.x > x! && span.x < x! + w! && span.y > y! && span.y < y! + h!,
      );
      return { x: x!, y: y!, w: w!, h: h!, label: label?.text ?? "" };
    });
    /** The box nearest a point, and how far outside its outline the point lies. */
    const nearest = ([px, py]: Point) =>
      boxes
        .map((box) => ({
          label: box.label,
          apart: Math.hypot(
            Math.max(box.x - px, 0, px - box.x - box.w),
            Math.max(box.y - py, 0, py - box.y - box.h),
          ),
        }))
        .sort((a, b) => a.apart - b.apart)[0]!;
    // Each line's two ends, each with the point after it.
    const lineEnds = [...drawn.querySelectorAll("polyline")].flatMap(
      (line): Array<[Point, Point]> => {
        const all = pointsOf(line);
        return [
          [all[0]!, all[1]!],
          [all.at(-1)!, all.at(-2)!],
        ];
      },
    );
    /** A mark by the line end nearest it: the box that end is on, and its place along and off. */
    const mark = (kind: string, [x, y]: Point, size: number[]) => {
      const away = ([ex, ey]: Point) => Math.hypot(ex - x, ey - y);
      const [[ex, ey], [nx, ny]] = [...lineEnds].sort((a, b) => away(a[0]) - away(b[0]))[0]!;
      const box = nearest([ex, ey]);
      const length = Math.hypot(nx - ex, ny - ey);
      return {
        kind,
        box: box.label,
        endOff: box.apart,
        along: ((x - ex) * (nx - ex) + (y - ey) * (ny - ey)) / length,
        off: Math.abs((x - ex) * (ny - ey) - (y - ey) * (nx - ex)) / length,
        size,
      };
    };
    const strokes = [...drawn.querySelectorAll("line")].map((line) =>
      ["x1", "y1", "x2", "y2"].map((name) => num(line, name)),
    );
    const crosses = strokes.flatMap((stroke, at) => {
      if (at % 2 === 1) return [];
      // A cross: two strokes through one middle.
      const [[ax1, ay1, ax2, ay2], [bx1, by1, bx2, by2]] = [stroke, strokes[at + 1] ?? []];
      const middle: Point = [(ax1! + ax2!) / 2, (ay1! + ay2!) / 2];
      const size = [ax2! - ax1!, ay2! - ay1!, bx2! - bx1!, by2! - by1!].map(Math.round);
      return [
        { ...mark("cross", middle, size), middle, through: [(bx1! + bx2!) / 2, (by1! + by2!) / 2] },
      ];
    });
    return {
      boxes: boxes.map((box) => box.label),
      circles: [...drawn.querySelectorAll("circle")].map((circle) =>
        mark("circle", [num(circle, "cx"), num(circle, "cy")], [num(circle, "r")]),
      ),
      crosses,
      arrowheads: drawn.querySelectorAll("polygon").length,
    };
  });

for (const size of [WIDE, PHONE])
  test.describe(`flowchart edge ends ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-639: o--o and x--x draw a circle or a cross at each box the edge joins, and --o and --x one, at the box they point to", async ({
      page,
    }) => {
      await open(page);
      const md = reader(page).locator(".md");
      // Every chart drawn, none shown as its source.
      await expect(md.locator(".md-diagram img")).toHaveCount(CHARTS.length);
      await expect(md.locator(".md-diagram-why")).toHaveCount(0);
      for (const { title, boxes, ends } of CHARTS) {
        const picture = reader(page).getByRole("img", { name: `Flowchart: ${title}`, exact: true });
        await picture.evaluate((img) => img.scrollIntoView({ block: "center", inline: "nearest" }));
        await expect(picture).toBeInViewport({ ratio: 1 });
        await expect
          .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
          .toBeGreaterThan(0);
        const drawn = await endsOf(picture);
        expect(drawn.boxes, title).toEqual(boxes);
        const marks = [...drawn.circles, ...drawn.crosses];
        expect(marks.map((each) => `${each.kind} at ${each.box}`).sort(), title).toEqual(ends);
        expect(drawn.arrowheads, title).toBe(0);
        for (const each of marks) {
          const where = `${title}: ${each.kind} at ${each.box}`;
          // Its line ends on the box's outline; the mark is on that line, just outside the box.
          expect(each.endOff, where).toBeLessThan(0.2);
          expect(Math.abs(each.along - (each.kind === "circle" ? 4 : 5)), where).toBeLessThan(0.2);
          expect(each.off, where).toBeLessThan(0.2);
          expect(each.size, where).toEqual(each.kind === "circle" ? [4] : [8, 8, 8, -8]);
        }
        // A cross's second stroke runs through its first's middle.
        for (const each of drawn.crosses) expect(each.through, title).toEqual(each.middle);
      }
    });
  });
