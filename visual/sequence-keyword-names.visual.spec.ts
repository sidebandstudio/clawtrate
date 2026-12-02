// Sequence diagrams whose participants' names start with a block or section keyword (F-639,
// #1580): `loop.job` and `else.job` send messages drawn between their own lifelines, read neither
// as a `loop` nor as an `else`, at the top and inside an `alt`. Beside them an ordinary loop and
// alternative are still blocks, and a line that isn't a message is refused at its own line. A
// keyword is read in ASCII letters only: `else` spelled with a long s sends messages, at the top
// and inside a loop, and `ALT` with `ELSE` beside it is a real alternative. The scene is
// `artifact-diagram` with its deploy report's read answered by a report of this spec's own, so the
// diagrams go through the real reader and worker; the diagrams are made up.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const REPORT = "deploy-report.md";
/** `el`, U+017F LATIN SMALL LETTER LONG S, `e`: a participant's name, not `else`. */
const LONG_S = `el${String.fromCodePoint(0x17f)}e`;

const diagram = (...lines: string[]) => ["```mermaid", "sequenceDiagram", ...lines, "```", ""];
const JOBS = [
  "# Job runner checks",
  "",
  "The nightly jobs, as the runner names them.",
  "",
  ...diagram(
    "    participant loop.job",
    "    participant else.job",
    "    participant B as Backup server",
    "    loop.job->>B: check",
    "    else.job->>B: check",
    "    B-->>loop.job: ok",
  ),
  "The backup window, with its fallback job.",
  "",
  ...diagram(
    "    participant S as Scheduler",
    "    participant else.job",
    "    participant B as Backup server",
    "    alt Backup due",
    "        S->>else.job: start",
    "        else.job->>B: check",
    "    else Not due",
    "        S-->>S: wait",
    "    end",
  ),
  "An ordinary loop and alternative.",
  "",
  ...diagram(
    "    participant worker.job",
    "    participant B as Backup server",
    "    loop Every hour",
    "        worker.job->>B: check",
    "        alt Space left",
    "            B-->>worker.job: ok",
    "        else",
    "            B--xworker.job: full",
    "        end",
    "    end",
  ),
  "A line that isn't a message.",
  "",
  ...diagram("    participant B as Backup server", "    loop.job check B", "    B->>B: wait"),
  "A job whose name only looks like else.",
  "",
  ...diagram(
    "    participant B as Backup server",
    `    ${LONG_S}->>B: ping`,
    `    B-->>${LONG_S}: pong`,
  ),
  "The same job retried, beside a real alternative in capitals.",
  "",
  ...diagram(
    "    participant A as Runner",
    "    participant B as Backup server",
    "    loop retry",
    "        A->>B: ready",
    `        ${LONG_S}->>B: ping`,
    "        ALT Space left",
    "            B-->>A: ok",
    "        ELSE",
    "            B--xA: full",
    "        END",
    "    end",
  ),
].join("\n");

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
    { name: REPORT, text: JOBS },
  );
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  // Each of the six is drawn or refused, in the report's order.
  const blocks = reader(page).locator(".md").locator(".md-diagram, .md-diagram-refused");
  await expect(blocks).toHaveCount(6);
  await expect(reader(page).locator(".md-diagram-drawing")).toHaveCount(0);
  return blocks;
}

/**
 * What a drawn diagram's picture shows, read from the SVG the page shows: its participants left to
 * right, each message as the participants whose lifelines its arrow runs between and its words,
 * each block's tag and each bracketed block or section label.
 */
async function drawnOf(block: Locator) {
  await expect(block).toHaveClass("md-diagram");
  const picture = block.locator("img");
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);
  const read = await picture.evaluate((img: HTMLImageElement) => {
    const base64 = img.src.slice(img.src.indexOf(",") + 1);
    const svg = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    const all = [...new DOMParser().parseFromString(svg, "image/svg+xml").documentElement.children];
    const at = (each: Element, name: string) => Number(each.getAttribute(name));
    const lifelines = all
      .filter((each) => each.tagName === "line" && each.getAttribute("stroke-dasharray") === "3 3")
      .map((each) => at(each, "x1"));
    // A participant's name is the last text drawn at its lifeline: the boxes are drawn last. A
    // text's place is on its lines.
    const texts = all.filter((each) => each.tagName === "text");
    const textX = (each: Element) => at(each.querySelector("tspan")!, "x");
    const names = lifelines.map(
      (x) => texts.findLast((each) => Math.abs(textX(each) - x) <= 0.5)?.textContent ?? "?",
    );
    const nameAt = (x: number) => {
      const near = lifelines.findIndex((each) => Math.abs(each - x) <= 1);
      return near < 0 ? `? at ${x}` : names[near]!;
    };
    const messages: string[][] = [];
    let arrow: string[] | null = null;
    for (const each of all) {
      // An arrow between two lifelines, or the four-point loop of a message to itself; its words
      // are the next text drawn.
      if (
        each.tagName === "line" &&
        each.getAttribute("stroke-width") === "1.5" &&
        at(each, "y1") === at(each, "y2")
      )
        arrow = [nameAt(at(each, "x1")), nameAt(at(each, "x2"))];
      else if (
        each.tagName === "polyline" &&
        each.getAttribute("points")!.split(" ").length === 4
      ) {
        const x = Number(each.getAttribute("points")!.split(",")[0]);
        arrow = [nameAt(x), nameAt(x)];
      } else if (each.tagName === "text" && arrow) {
        messages.push([...arrow, each.textContent ?? ""]);
        arrow = null;
      }
    }
    return {
      label: img.alt,
      participants: names,
      messages,
      tags: texts
        .filter((each) => each.getAttribute("font-weight") === "bold")
        .map((each) => each.textContent),
      brackets: texts.map((each) => each.textContent ?? "").filter((each) => each.startsWith("[")),
    };
  });
  return read;
}

for (const size of [WIDE, PHONE])
  test.describe(`sequence names that start with a keyword ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-639: `loop.job` and `else.job` at the top send messages between their own lifelines, with no block", async ({
      page,
    }) => {
      const blocks = await open(page);
      expect(await drawnOf(blocks.nth(0))).toEqual({
        label: "Sequence diagram between loop.job, else.job and Backup server",
        participants: ["loop.job", "else.job", "Backup server"],
        messages: [
          ["loop.job", "Backup server", "check"],
          ["else.job", "Backup server", "check"],
          ["Backup server", "loop.job", "ok"],
        ],
        tags: [],
        brackets: [],
      });
    });

    test("F-639: `else.job` inside an alternative sends a message in its first section, and the alternative has only its own two sections", async ({
      page,
    }) => {
      const blocks = await open(page);
      expect(await drawnOf(blocks.nth(1))).toEqual({
        label: "Sequence diagram between Scheduler, else.job and Backup server",
        participants: ["Scheduler", "else.job", "Backup server"],
        messages: [
          ["Scheduler", "else.job", "start"],
          ["else.job", "Backup server", "check"],
          ["Scheduler", "Scheduler", "wait"],
        ],
        tags: ["alt"],
        brackets: ["[Backup due]", "[Not due]"],
      });
    });

    test("F-639: an ordinary loop around an alternative with an unlabelled else is still drawn as two blocks", async ({
      page,
    }) => {
      const blocks = await open(page);
      expect(await drawnOf(blocks.nth(2))).toEqual({
        label: "Sequence diagram between worker.job and Backup server",
        participants: ["worker.job", "Backup server"],
        messages: [
          ["worker.job", "Backup server", "check"],
          ["Backup server", "worker.job", "ok"],
          ["Backup server", "worker.job", "full"],
        ],
        tags: ["loop", "alt"],
        brackets: ["[Every hour]", "[Space left]"],
      });
    });

    test("F-639: `loop.job check B`, neither a loop nor a message, is refused at its own line with its source shown", async ({
      page,
    }) => {
      const blocks = await open(page);
      const refused = blocks.nth(3);
      await expect(refused).toHaveClass("md-diagram-refused");
      await expect(refused.locator(".md-diagram-why")).toHaveText(
        "This diagram couldn't be read at line 3, so its source is shown.",
      );
      await expect(refused).toContainText("loop.job check B");
    });

    test("F-639: `else` spelled with a long s, a name, sends and gets its messages at the top", async ({
      page,
    }) => {
      const blocks = await open(page);
      expect(await drawnOf(blocks.nth(4))).toEqual({
        label: `Sequence diagram between Backup server and ${LONG_S}`,
        participants: ["Backup server", LONG_S],
        messages: [
          [LONG_S, "Backup server", "ping"],
          ["Backup server", LONG_S, "pong"],
        ],
        tags: [],
        brackets: [],
      });
    });

    test("F-639: inside a loop, `else` spelled with a long s sends a message in the loop's one section, and `ALT` with `ELSE` is a real alternative", async ({
      page,
    }) => {
      const blocks = await open(page);
      expect(await drawnOf(blocks.nth(5))).toEqual({
        label: `Sequence diagram between Runner, Backup server and ${LONG_S}`,
        participants: ["Runner", "Backup server", LONG_S],
        messages: [
          ["Runner", "Backup server", "ready"],
          [LONG_S, "Backup server", "ping"],
          ["Backup server", "Runner", "ok"],
          ["Backup server", "Runner", "full"],
        ],
        tags: ["loop", "alt"],
        brackets: ["[retry]", "[Space left]"],
      });
    });
  });
