// A presentation with two slide masters, opened in the Work pane (F-652, #1556): each slide is
// drawn in its own master's colours, in the deck's order. The second master's slides take its own
// theme (dk2 #641b36) through its own colour map; the first master's keep the briefing's (dk2
// #16324f). Dark, at 1440 and phone width. The deck is the made-up briefing deck of
// packages/ui/test/pptx-fixtures.ts with a second master, theme and layout added here in plain
// code, handed over as the bytes of the `artifact-deck` scene's rota-briefing.pptx.
import { test, type Page } from "@playwright/test";
import { zip } from "../packages/ui/test/docx-fixtures.ts";
import { deckFiles, p, ph, r, xfrm } from "../packages/ui/test/pptx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const NS =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (list: Array<[string, string, string]>) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;
const tree = (shapes: string) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree>`;

/** The second master: its own theme, mapped dark (bg2 onto dk2, tx1 onto lt1, tx2 onto lt2). */
const SECOND_MASTER = [
  {
    name: "ppt/theme/theme2.xml",
    data: `<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Ember"><a:themeElements><a:clrScheme name="Ember"><a:dk1><a:srgbClr val="2A1A22"/></a:dk1><a:lt1><a:srgbClr val="FFF8F0"/></a:lt1><a:dk2><a:srgbClr val="641B36"/></a:dk2><a:lt2><a:srgbClr val="F6E7EC"/></a:lt2><a:accent1><a:srgbClr val="F2C14E"/></a:accent1><a:accent2><a:srgbClr val="D9A441"/></a:accent2></a:clrScheme></a:themeElements></a:theme>`,
  },
  {
    name: "ppt/slideMasters/slideMaster2.xml",
    data: `<?xml version="1.0" encoding="UTF-8"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill></p:bgPr></p:bg>${tree(
      ph("title", null, "", xfrm(838200, 365125, 10515600, 1325563)) +
        ph("body", 1, "", xfrm(838200, 1825625, 10515600, 4351338)),
    )}</p:cSld><p:clrMap bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent1" accent4="accent2" accent5="accent1" accent6="accent2" hlink="accent1" folHlink="accent2"/><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2600"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`,
  },
  {
    name: "ppt/slideMasters/_rels/slideMaster2.xml.rels",
    data: rels([
      ["rL1", "slideLayout", "../slideLayouts/slideLayout4.xml"],
      ["rT", "theme", "../theme/theme2.xml"],
    ]),
  },
  {
    name: "ppt/slideLayouts/slideLayout4.xml",
    data: `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content">${tree(ph("title", null, "") + ph(null, 1, ""))}</p:cSld></p:sldLayout>`,
  },
  {
    name: "ppt/slideLayouts/_rels/slideLayout4.xml.rels",
    data: rels([["rM", "slideMaster", "../slideMasters/slideMaster2.xml"]]),
  },
];

/** A box filled with the theme's accent1, its text in bg1, as the slide's master maps it. */
const accentBox = (text: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="20" name="box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(7620000, 4572000, 3733800, 1143000)}<a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB" sz="2000"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

/** The masters the deck's slides are drawn through, in order. */
const ORDER = [2, 1, 2] as const;

/** Slides on the second master, then the first, then the second again. */
function twoMasterDeck(): Uint8Array {
  return zip(
    deckFiles({
      dark: true,
      slides: ORDER.map((master, n) => ({
        layout: 1 as const,
        shapes:
          ph("title", null, p(r(`Slide ${n + 1}, master ${master}`))) +
          ph(null, 1, p(r("Crews meet at the north gate"))) +
          accentBox("Bring water"),
      })),
      presentationRels: [["rM2", "slideMaster", "slideMasters/slideMaster2.xml"]],
      extra: SECOND_MASTER,
    }).map((file) => {
      if (typeof file.data !== "string") return file;
      if (file.name === "ppt/presentation.xml")
        return {
          ...file,
          data: file.data.replace(
            "</p:sldMasterIdLst>",
            '<p:sldMasterId id="2147483660" r:id="rM2"/></p:sldMasterIdLst>',
          ),
        };
      // The second master's slides are drawn by its layout.
      const n = /^ppt\/slides\/_rels\/slide(\d+)\.xml\.rels$/.exec(file.name)?.[1];
      return n && ORDER[Number(n) - 1] === 2
        ? { ...file, data: file.data.replace("slideLayout2.xml", "slideLayout4.xml") }
        : file;
    }),
  );
}

/** The scene's briefing reads as `bytes` from now on: the host's own answer, other bytes. */
async function handOver(page: Page, bytes: Uint8Array) {
  await page.evaluate((data) => {
    type Bridge = {
      invoke: (command: { type: string; artifactId?: string }) => Promise<unknown>;
      getState: () => {
        transcripts: Record<
          string,
          { items: Array<{ files?: Array<{ name: string; artifactId: string | null }> }> }
        >;
      };
    };
    const bridge = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
    const id = Object.values(bridge.getState().transcripts)
      .flatMap((transcript) => transcript.items)
      .flatMap((item) => item.files ?? [])
      .find((file) => file.name === "rota-briefing.pptx")?.artifactId;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = (command) =>
      command.type === "readChatFile" && command.artifactId === id
        ? Promise.resolve({
            status: "content",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            bytes: atob(data).length,
            transfer: { id: null, chunks: 1, data },
          })
        : invoke(command);
  }, Buffer.from(bytes).toString("base64"));
}

const reader = (page: Page) => page.getByTestId("artifact-reader");

/**
 * Each slide's colours as the pane draws them, as `#rrggbb`: its background, its title's text,
 * its body's, and its box's fill and text.
 */
const drawn = (page: Page) =>
  reader(page)
    .locator(".pptx-slide .pptx-card")
    .evaluateAll((cards) => {
      const hex = (css: string) =>
        `#${css
          .match(/\d+/g)!
          .slice(0, 3)
          .map((n) => Number(n).toString(16).padStart(2, "0"))
          .join("")}`;
      const run = (shape: Element) =>
        hex(getComputedStyle(shape.querySelector(".pptx-p > span:not(.pptx-bullet)")!).color);
      return cards.map((card) => {
        const [title, body, box] = [...card.querySelectorAll(".pptx-text")];
        return {
          background: hex(getComputedStyle(card).backgroundColor),
          title: run(title!),
          body: run(body!),
          fill: hex(getComputedStyle(box!).backgroundColor),
          box: run(box!),
        };
      });
    });

/** The first master's slides: the briefing's dark master. */
const FIRST = {
  background: "#16324f",
  title: "#ffffff",
  body: "#ffffff",
  fill: "#2f6fb0",
  box: "#ffffff",
};
/** The second master's, in its own theme through its own map. */
const SECOND = {
  background: "#641b36",
  title: "#f6e7ec",
  body: "#fff8f0",
  fill: "#f2c14e",
  box: "#2a1a22",
};

for (const size of [WIDE, PHONE]) {
  test.describe(`presentation with two masters ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-652: a deck with two slide masters draws each slide in its own master's colours", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-deck&${OTTO_DISK}&panel=closed`, "dark");
      await handOver(page, twoMasterDeck());
      const opener = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText("rota-briefing.pptx", { exact: true }) })
        .locator(".bot-file-open");
      await opener.scrollIntoViewIfNeeded();
      await opener.click();
      await expect(reader(page)).toHaveAttribute("data-state", "content");
      await expect(reader(page)).toHaveAttribute("data-body", "pptx");
      await expect(reader(page).locator(".pptx-slide")).toHaveCount(ORDER.length);
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(reader(page).locator(".pptx-slide").first()).toContainText("Slide 1, master 2");
      expect(await drawn(page)).toEqual([SECOND, FIRST, SECOND]);
    });
  });
}
