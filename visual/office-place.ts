import type { Locator } from "@playwright/test";
import {
  docxFiles,
  para,
  run,
  sectPr,
  stylesWith,
  table,
  zip,
} from "../packages/ui/test/docx-fixtures.ts";
import { expect, settle, SIZES, type Size } from "./fixture.ts";

export const WINDOWS: Size[] = [
  SIZES.find((size) => size.phone)!,
  { name: "900", width: 900, height: 560 },
  SIZES.find((size) => size.name === "1440")!,
];

export const NAME = "Manifest.docx";
const TICKET = "Collect ticket RAVEN-604 from Dock 9.";

// Two Letter sheets. Enlarging the first sheet puts the second well below the top of the file.
export const MANIFEST = zip(
  docxFiles({
    styles: stylesWith(
      '<w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault>',
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
        '<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>',
    ),
    section: sectPr(12240, 15840, 1440),
    body:
      para(run("Depot manifest"), "Heading1") +
      para(
        run(
          "Before the last truck leaves the depot, check the route on every crate against the dispatch list, close the side gate and return the spare key to locker 72.",
        ),
      ) +
      table([
        ["Bay", "Crates", "Route"],
        ["Aster", "17", "Green 4"],
        ["Clover", "26", "Orange 8"],
      ]) +
      para('<w:r><w:br w:type="page"/></w:r>') +
      para(run("Night transfer"), "Heading1") +
      para(run(TICKET)),
  }),
);

/** Both lines must clear the held bar and the floating composer, even when the sheet itself
 * intersects the viewport. None of these checks scrolls the reader. */
async function passage(heading: Locator, ticket: Locator) {
  await settle(heading.page());
  for (const line of [heading, ticket]) {
    await expect(line).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        line.evaluate((element) => {
          const reader = element.closest(".reader")!;
          const bar = reader.querySelector(".files-head, .reading-bar")!;
          const composer = reader.querySelector(".reading-composer .composer-box");
          const rect = element.getBoundingClientRect();
          return (
            rect.top >= bar.getBoundingClientRect().bottom &&
            rect.bottom <= (composer?.getBoundingClientRect().top ?? innerHeight)
          );
        }),
      )
      .toBe(true);
  }
}

export async function readNightTransfer(reader: Locator, size: Size) {
  const page = reader.page();
  const file = reader.getByRole("region", { name: NAME, exact: true });
  const second = file.getByRole("group", { name: "Page 2 of 2" });
  const heading = second.getByRole("heading", { name: "Night transfer", exact: true });
  const ticket = second.getByText(TICKET, { exact: true });
  const expand = reader.getByRole("button", { name: "Show in the whole window" });
  await expect(heading).toBeVisible();
  const outline = reader.getByRole("button", { name: "Outline" });
  const more = reader.getByTestId("reader-more");
  await expect(outline.or(more).first()).toBeVisible();
  if (await outline.isVisible()) await outline.click();
  else {
    await more.click();
    await reader.getByRole("menuitem", { name: "Outline", exact: true }).click();
  }
  await page.getByRole("menuitem", { name: "Night transfer, level 1", exact: true }).click();
  await expect(heading).toBeFocused();
  await passage(heading, ticket);

  const width = () => second.evaluate((sheet) => sheet.getBoundingClientRect().width);
  const before = await width();
  await expand.click();
  await expect(reader.getByTestId("reading-pill")).toHaveAttribute("title", NAME);
  await expect(file).toBeFocused();
  // The drawer can already fill a phone's width.
  if (!size.phone) await expect.poll(width).toBeGreaterThan(before);
  await passage(heading, ticket);

  await page.keyboard.press("Escape");
  await expect(reader.getByTestId("reading-bar")).toHaveCount(0);
  await expect(expand).toBeFocused();
  await expect.poll(width).toBeCloseTo(before, 0);
  await passage(heading, ticket);
}
