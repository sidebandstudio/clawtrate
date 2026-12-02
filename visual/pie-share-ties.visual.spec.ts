// A pie chart's shares when slices' exact remainders tie or nearly tie (F-639, #1596), as the
// reader draws them in its legend, gives them to a screen reader in its table and says them by
// keyboard. The scene is `artifact-diagram` with its deploy report's read answered by a report of
// this spec's own, so the pies go through the real reader and worker; the pies are made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const REPORT = "deploy-report.md";

/**
 * Each pie with its legend as worked out by hand. Equal remainders take the tenths left in the
 * source's order; a larger one comes first wherever it is, however little larger.
 */
const PIES = [
  {
    // 1 + 4 + 1 = 6: 166.7, 666.7 and 166.7 tenths, every remainder two thirds; 998 whole tenths,
    // so the two left go to the first two.
    title: "Thirds of six",
    slices: [
      ["Alpha", "1", "16.7%"],
      ["Beta", "4", "66.7%"],
      ["Gamma", "1", "16.6%"],
    ],
  },
  {
    // The same shares written with a fraction.
    title: "Thirds written with tenths",
    slices: [
      ["Alpha", "0.3", "16.7%"],
      ["Beta", "1.2", "66.7%"],
      ["Gamma", "0.3", "16.6%"],
    ],
  },
  {
    // 3 + 30 + 3 millionths: 83.3, 833.3 and 83.3 tenths, every remainder a third; 999 whole
    // tenths, so the one left goes to the first.
    title: "Millionths",
    slices: [
      ["Alpha", "0.000003", "8.4%"],
      ["Beta", "0.00003", "83.3%"],
      ["Gamma", "0.000003", "8.3%"],
    ],
  },
  {
    // Beta is a millionth more than the others, so its remainder is the largest: 999 whole
    // tenths, and the one left goes to Beta, the second.
    title: "Nearly even",
    slices: [
      ["Alpha", "999999999999999", "33.3%"],
      ["Beta", "999999999999999.000001", "33.4%"],
      ["Gamma", "999999999999999", "33.3%"],
    ],
  },
];

const TIES = PIES.flatMap(({ title, slices }) => [
  "```mermaid",
  `pie title ${title}`,
  ...slices.map(([label, value]) => `    "${label}" : ${value}`),
  "```",
  "",
]).join("\n");

const reader = (page: Page) => page.getByTestId("artifact-reader");

/** The diagram scene, its deploy report's read answered with this spec's report, the report open. */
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
    { name: REPORT, text: TIES },
  );
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
}

/** A pie's figure in the report, once its picture has decoded. */
async function pie(page: Page, title: string) {
  const name = `Pie chart: ${title}`;
  const picture = reader(page).getByRole("img", { name, exact: true });
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);
  const figure = reader(page)
    .locator(".md-diagram")
    .filter({ has: page.getByRole("img", { name, exact: true }) });
  return { name, picture, figure };
}

/** The value and share lines the picture's legend draws, read from the picture the page shows. */
const legendOf = (picture: ReturnType<Page["locator"]>) =>
  picture.evaluate((img: HTMLImageElement) => {
    const base64 = img.src.slice(img.src.indexOf(",") + 1);
    const svg = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    const drawn = new DOMParser().parseFromString(svg, "image/svg+xml");
    return [...drawn.querySelectorAll("text")]
      .map((each) => each.textContent ?? "")
      .filter((each) => each.includes(" · "));
  });

const tenths = (shares: string[]) =>
  shares.reduce((sum, each) => sum + Math.round(Number(each.replace("%", "")) * 10), 0);

for (const size of [WIDE, PHONE])
  test.describe(`pie shares that tie ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-639: equal remainders give their tenths in the source's order, a larger one first however late, in the legend and the table, adding up to 100.0%", async ({
      page,
    }) => {
      await open(page);
      for (const { title, slices } of PIES) {
        const { picture, figure } = await pie(page, title);
        expect(await legendOf(picture), title).toEqual(
          slices.map(([, value, share]) => `${value} · ${share}`),
        );
        const rows = figure.locator("table tbody tr");
        await expect(rows).toHaveCount(slices.length);
        expect(
          await rows.evaluateAll((each) =>
            each.map((row) => [...(row as HTMLTableRowElement).cells].map((c) => c.textContent)),
          ),
          title,
        ).toEqual(slices);
        expect(tenths(slices.map(([, , share]) => share!)), title).toBe(1000);
      }
    });
  });

test.describe("pie shares that tie by keyboard", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-639: each slice of a pie whose remainders tie is said with the share its legend shows", async ({
    page,
  }) => {
    await open(page);
    for (const { title, slices } of PIES) {
      const { name, figure } = await pie(page, title);
      const button = figure.getByRole("button", { name, exact: true });
      const said = figure.getByRole("status");
      await button.focus();
      await page.keyboard.press("Home");
      for (const [at, [label, value, share]] of slices.entries()) {
        if (at > 0) await page.keyboard.press("ArrowRight");
        await expect(said).toHaveText(
          `Slice ${at + 1} of ${slices.length}: ${label}, ${value}, ${share}`,
        );
      }
      await page.keyboard.press("Escape");
      await expect(said).toHaveText("");
    }
  });
});
