// Only these checks launch a separate system browser. Keep them together so
// other work on the shard can run while a freshly booted runner settles.
import { test, expect } from "@playwright/test";
import { pageRuntime } from "../packages/engine/pages/build.ts";
import { browserPath, previewInChrome } from "../packages/engine/src/tools/page-preview.ts";
import { compilePage } from "../packages/engine/src/tools/page.ts";

// On a developer's machine the browser is optional. The Linux CI job must
// actually take the pictures and catch the delayed script error.
test.skip(!process.env.CI && !browserPath(), "No Chrome, Chromium or Edge for the preview.");

async function previewPage(html: string) {
  const { frame, worker, preview } = await pageRuntime();
  const page = await compilePage({ html }, { botId: "example", botsRoot: "" });
  return (offset = 0) =>
    previewInChrome(
      preview,
      { frame, worker, page, width: 728, offset, dark: true, check: "" },
      new AbortController().signal,
    );
}

test("F-065 a private preview pictures a canvas at its real scale and a tall page to its end", async ({
  page,
}) => {
  // A canvas twice its drawn size and redrawn every frame, then enough page to pass the
  // preview's own viewport, ending in a green bar.
  const capture =
    await previewPage(`<style>body{margin:0;background:#fff}canvas{display:block;width:100%;height:auto}</style>
      <canvas width="1440" height="720"></canvas>
      <div style="height:1100px"></div><div style="height:40px;background:#0a0"></div>
      <script>
        const context = document.querySelector("canvas").getContext("2d");
        (function draw() {
          context.fillStyle = "#c00"; context.fillRect(0, 0, 720, 720);
          context.fillStyle = "#06c"; context.fillRect(720, 0, 720, 720);
          requestAnimationFrame(draw);
        })();
      </script>`);
  // Read the PNG back in this test's own browser. A negative y counts from the bottom.
  const read = (png: string, points: [number, number][]) =>
    page.evaluate(
      async ({ png, points }) => {
        const image = await createImageBitmap(
          await (await fetch("data:image/png;base64," + png)).blob(),
        );
        const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
        context.drawImage(image, 0, 0);
        return {
          height: image.height,
          colors: points.map(([x, y]) =>
            Array.from(
              context.getImageData(x, y < 0 ? image.height + y : y, 1, 1).data.slice(0, 3),
            ),
          ),
        };
      },
      { png, points },
    );
  const whole = await capture(0);
  if (!whole || typeof whole === "string" || !whole.png) throw new Error("No picture.");
  const [red, blue, green, white] = [
    [204, 0, 0],
    [0, 102, 204],
    [0, 170, 0],
    [255, 255, 255],
  ];
  expect(
    await read(whole.png, [
      [100, 100],
      [620, 100],
      [364, -10],
    ]),
  ).toEqual({ height: 1504, colors: [red, blue, green] });
  const end = await capture(1200);
  if (!end || typeof end === "string" || !end.png) throw new Error("No picture.");
  // The right edge is the page itself, with no scrollbar drawn over it.
  expect(
    await read(end.png, [
      [724, 100],
      [364, -10],
    ]),
  ).toEqual({ height: 304, colors: [white, green] });
});

test("F-065 a preview with no check waits for a held-back start to fail", async () => {
  const capture = await previewPage(
    `<p>Loading</p><script>setTimeout(() => { throw new Error("late start broke"); }, 600);</script>`,
  );
  expect(JSON.stringify(await capture())).toMatch(/late start broke/);
});
