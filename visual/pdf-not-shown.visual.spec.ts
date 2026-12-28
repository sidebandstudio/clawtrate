// A PDF this device can't show, beside one it can and a kind of file with no preview at all, all
// handed over in one conversation: the PDF's own words say what to do next, and never blame its
// kind. The cut-off PDF is the fixture's own, its first 84 bytes.
import { test, type Page } from "@playwright/test";
import type { ChatFile } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settleRow,
  SIZES,
  THEMES,
} from "./fixture.ts";
import { TASK, type Fixture } from "./link-chips-helpers.ts";

const PDF_WORDS =
  "This PDF can't be shown here. Save it to try in another app, or ask for another copy.";
const KIND_WORDS = "There's no preview for this kind of file.";

type Read = { status: string; bytes: number; transfer: { data: string } };
type Host = Fixture & {
  invoke(command: { type: string; artifactId?: string }): Promise<unknown>;
  savedFiles: Array<{ name: string; data: string }>;
};

const reader = (page: Page) => page.getByTestId("artifact-reader");
const cannot = (page: Page) => reader(page).getByTestId("artifact-cannot");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** The guide's conversation, its sketch cut off and its archive small; `away` fails one read. */
async function open(page: Page, theme: "light" | "dark", away = false) {
  await openFixture(page, `scene=artifact-guide&${OTTO_DISK}&panel=closed`, theme);
  await page.evaluate(
    ({ task, away }) => {
      const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Host };
      const bytes: Record<string, number> = { "loop-sketch.pdf": 84, "trail-photos.zip": 10 };
      const ids = new Map<string, string>();
      const sized = (file: ChatFile): ChatFile => {
        if (!Object.hasOwn(bytes, file.name)) return file;
        ids.set(file.artifactId!, file.name);
        return { ...file, sizeBytes: bytes[file.name]! };
      };
      host.setState((state) => {
        const chat = state.transcripts[task]!;
        const items = chat.items.map((item) =>
          "files" in item && item.files ? { ...item, files: item.files.map(sized) } : item,
        );
        return { ...state, transcripts: { ...state.transcripts, [task]: { ...chat, items } } };
      });
      let failing = away;
      const invoke = host.invoke.bind(host);
      host.invoke = async (command) => {
        const answer = await invoke(command);
        const name = command.type === "readChatFile" ? ids.get(command.artifactId!) : undefined;
        if (name === "trail-photos.zip") {
          const data = btoa("PK\u0003\u0004\u0000\u0001\u00fe\u00ff\u0000*");
          const transfer = { id: null, chunks: 1, data };
          return { status: "content", mimeType: "application/zip", bytes: 10, transfer };
        }
        if (name !== "loop-sketch.pdf") return answer;
        if (failing) {
          failing = false;
          return { status: "failed", message: "This Mac couldn't be reached." };
        }
        const read = answer as Read;
        const data = btoa(atob(read.transfer.data).slice(0, 84));
        return { ...read, bytes: 84, transfer: { ...read.transfer, data } };
      };
    },
    { task: TASK, away },
  );
}

/** Opened from the keyboard, as its row in the conversation. */
async function press(page: Page, name: string) {
  await settleRow(opener(page, name));
  await opener(page, name).press("Enter");
  await expect(reader(page).getByRole("heading", { name })).toBeVisible();
}

/** Back to the conversation: beside it the pane stays open, over it the pane closes. */
async function leave(page: Page, phone: boolean) {
  if (!phone) return;
  const work = page.getByRole("dialog", { name: "Work" });
  await work.getByRole("button", { name: "Close work panel" }).press("Enter");
  await expect(work).toBeHidden();
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const theme of THEMES)
    test.describe(`a PDF that can't be shown, ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const phone = size.phone === true;

      test("#6483: a PDF that can't be shown says so and what to do next, and a kind with no preview keeps its own words", async ({
        page,
      }) => {
        await open(page, theme);
        await press(page, "reviews-draft.pdf");
        await expect(reader(page).locator(".pdf-page[data-drawn]")).toHaveCount(2, {
          timeout: 20_000,
        });
        await expect(cannot(page)).toHaveCount(0);
        await leave(page, phone);

        await press(page, "loop-sketch.pdf");
        await expect(cannot(page)).toContainText("TypePDF");
        await expect(cannot(page)).toContainText(PDF_WORDS);
        await expect(cannot(page)).not.toContainText(KIND_WORDS);
        await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
        // The pages' place went with them: focus is still in the reader, not lost to the page.
        await expect(reader(page).locator(":focus")).toHaveCount(1);
        await picture(page, `pdf-not-shown-${theme}-${size.name}.png`);
        await cannot(page).getByRole("button", { name: "Save", exact: true }).press("Enter");
        const saved = () =>
          page.evaluate(() =>
            (window as unknown as { clawtrateFixture: Host }).clawtrateFixture.savedFiles.map(
              ({ name, data }) => ({
                name,
                bytes: atob(data).length,
                start: atob(data).slice(0, 5),
              }),
            ),
          );
        await expect.poll(saved).toEqual([{ name: "loop-sketch.pdf", bytes: 84, start: "%PDF-" }]);
        await leave(page, phone);

        await press(page, "trail-photos.zip");
        await expect(cannot(page)).toContainText("TypeZIP archive");
        await expect(cannot(page)).toContainText(KIND_WORDS);
        await expect(cannot(page)).not.toContainText(PDF_WORDS);
        await expect(cannot(page).getByRole("button", { name: "Save", exact: true })).toBeVisible();
      });
    });

test.describe("a PDF that couldn't be read at first", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#6483: a PDF that couldn't be read keeps Try again, and says it can't be shown only once it is read", async ({
    page,
  }) => {
    await open(page, "dark", true);
    await press(page, "loop-sketch.pdf");
    const failed = reader(page).getByTestId("artifact-failed");
    await expect(failed).toContainText(
      "Couldn't open loop-sketch.pdf. This Mac couldn't be reached.",
    );
    await expect(reader(page)).not.toContainText(PDF_WORDS);
    await failed.getByRole("button", { name: "Try again" }).press("Enter");
    await expect(cannot(page)).toContainText(PDF_WORDS);
  });
});
