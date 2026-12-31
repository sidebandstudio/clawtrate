// A message taken back with Edit keeps its files with its words (#4791), also once the window was
// closed and opened. One the engine no longer has is named, and Send waits for the person.
import { expect as baseExpect, test, type Page } from "@playwright/test";
import type { AttachmentInfo, BridgeCommand } from "../packages/core/src/index.ts";
import { DEFAULT_LIMITS } from "../packages/ui/src/file-limits.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import { TASK, type Fixture } from "./link-chips-helpers.ts";

const QUERY = `scene=run-queued&${OTTO_DISK}&panel=closed`;
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.locator(".composer .attachments .chip");
const sends = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
      (command): command is Extract<BridgeCommand, { type: "sendMessage" }> =>
        command.type === "sendMessage",
    ),
  );

/** The waiting message, `names` on it, taken back with Edit. */
async function takeBack(page: Page, names = ["seeds.txt", "beds.txt"]): Promise<void> {
  await page.evaluate(
    ({ task, names }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const outbox = transcript.outbox.map((message) =>
          message.status === "queued"
            ? {
                ...message,
                attachments: names.map((fileName, at) => ({
                  fileName,
                  mimeType: "text/plain",
                  sizeBytes: at === 0 ? 2048 : 512,
                })),
              }
            : message,
        );
        return {
          ...state,
          transcripts: { ...state.transcripts, [task]: { ...transcript, outbox } },
        };
      });
    },
    { task: TASK, names },
  );
  await page.getByTestId("shelf-row").getByRole("button", { name: "Edit" }).click();
  await expect(chips(page)).toHaveText(names.map((name) => new RegExp(name.replace(".", "\\."))));
}

const add = (page: Page, name: string) =>
  page.locator('.composer input[type="file"]').setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("Beans"),
  });

/** The page opened anew, with the message that was taken back no longer waiting. */
async function openAgain(page: Page): Promise<void> {
  await page.reload();
  await expect(field(page)).toBeVisible();
  await page.evaluate((task) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const transcript = state.transcripts[task]!;
      const outbox = transcript.outbox.filter((message) => message.status !== "queued");
      const runs = transcript.runs.filter((run) => run.state !== "queued");
      const next = { ...transcript, outbox, runs };
      return { ...state, transcripts: { ...state.transcripts, [task]: next } };
    });
  }, TASK);
  await expect(page.getByTestId("shelf-row")).toHaveCount(0);
}

/** The next send is refused as the engine's client refuses one with a file that is gone. */
const refuseNext = (page: Page, gone: string) =>
  page.evaluate((gone) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: BridgeCommand): Promise<unknown> };
    };
    const invoke = clawtrateFixture.invoke;
    clawtrateFixture.invoke = async (command) => {
      if (command.type !== "sendMessage") return invoke(command);
      clawtrateFixture.invoke = invoke;
      const files = (command as { engineFiles?: AttachmentInfo[] }).engineFiles ?? [];
      throw Object.assign(new Error("A file is no longer available; add it again."), {
        files: {
          kept: files
            .filter((file) => file.fileName !== gone)
            .map((file) => ({ id: file.id, file })),
          missing: files
            .filter((file) => file.fileName === gone)
            .map((file) => ({ id: file.id, why: "gone" })),
        },
      });
    };
  }, gone);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    test.describe(`files of a message taken back at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4791: they are in the box again once the page was closed and opened, and Send carries them", async ({
        page,
      }) => {
        await openFixture(page, QUERY, theme);
        await takeBack(page);
        const words = await field(page).inputValue();
        await openAgain(page);
        await expect(field(page)).toHaveValue(words);
        await expect(chips(page)).toHaveText([/seeds\.txt/, /beds\.txt/]);
        await expect(page.getByTestId("send")).toBeEnabled();
        await settle(page);
        await expect(page).toHaveScreenshot(`taken-back-files-kept-${theme}-${size.name}.png`);

        await page.getByTestId("send").click();
        await expect(chips(page)).toHaveCount(0);
        await expect(field(page)).toHaveValue("");
        const sent = await sends(page);
        baseExpect(sent).toHaveLength(1);
        baseExpect(sent[0]!.text).toBe(words);
        baseExpect(sent[0]!.engineFiles?.map((file) => file.fileName)).toEqual([
          "seeds.txt",
          "beds.txt",
        ]);
        baseExpect(sent[0]!.attachmentIds).toEqual(sent[0]!.engineFiles?.map((file) => file.id));
        // Sent, they are not in the box again.
        await openAgain(page);
        await expect(chips(page)).toHaveCount(0);
      });

      test("#4791: one that is gone is named, the words and the other file stay, and Send waits for it", async ({
        page,
      }) => {
        await openFixture(page, QUERY, theme);
        await takeBack(page);
        const words = await field(page).inputValue();
        await openAgain(page);
        await refuseNext(page, "seeds.txt");
        await page.getByTestId("send").click();
        await expect(chips(page)).toHaveText([/seeds\.txt.*Wasn't kept\. Add it again\./, /beds/]);
        await expect(field(page)).toHaveValue(words);
        const reason = page.getByText(
          "seeds.txt wasn't kept. Add it again, or remove it to send without it.",
        );
        await expect(reason).toBeVisible();
        // Whole, at phone width too: nothing of the line is cut off.
        baseExpect(
          await reason.evaluate((words) => {
            const line = words.closest(".shelf-text")!;
            return line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight;
          }),
        ).toBe(true);
        await expect(page.getByTestId("send")).toBeDisabled();
        await settle(page);
        await expect(page).toHaveScreenshot(`taken-back-files-gone-${theme}-${size.name}.png`);

        // Added again it takes that one's place, and the message goes with both.
        await page.locator('.composer input[type="file"]').setInputFiles({
          name: "seeds.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Beans"),
        });
        await expect(chips(page)).toHaveText([/seeds\.txt5 B/, /beds\.txt/]);
        await expect(page.getByTestId("send")).toBeEnabled();
        await page.getByTestId("send").click();
        await expect(chips(page)).toHaveCount(0);
        const last = (await sends(page)).at(-1)!;
        baseExpect(last.text).toBe(words);
        baseExpect(last.attachmentIds).toHaveLength(2);
        baseExpect(last.engineFiles?.map((file) => file.fileName)).toEqual(["beds.txt"]);
        baseExpect(last.attachmentIds?.[1]).toBe(last.engineFiles![0]!.id);
      });

      test("#8608: after a removal that couldn't be saved it asks about the files, and asks for none again", async ({
        page,
      }) => {
        await openFixture(page, QUERY, theme);
        await takeBack(page);
        // As a start finds it: both are named still, one has no copy left, and no order was taken.
        await page.evaluate(() => {
          const ENGINE = "clawtrate.draft-engine-files.";
          const list = Object.keys(localStorage).find((name) => name.startsWith(ENGINE))!;
          const draft = list.slice(ENGINE.length);
          const [seeds, beds] = JSON.parse(localStorage.getItem(list)!) as AttachmentInfo[];
          localStorage.setItem(list, JSON.stringify([beds]));
          localStorage.setItem(`clawtrate.draft-held-files.${draft}`, JSON.stringify([seeds]));
          localStorage.setItem(`clawtrate.draft-file-order.${draft}`, "[]");
        });
        await openAgain(page);
        const seeds = chips(page).filter({ hasText: "seeds.txt" });
        await expect(chips(page)).toHaveCount(2);
        await expect(seeds).toHaveText(/Wasn't kept\. You may have removed it\./);
        const question = page.getByText(
          "These files may include one you removed. Check them before you send.",
        );
        await expect(question).toBeVisible();
        await expect(page.getByTestId("send")).toBeDisabled();
        await field(page).press("Enter");
        await settle(page);
        baseExpect(await sends(page)).toHaveLength(0);
        await expect(page).toHaveScreenshot(`taken-back-files-unsure-${theme}-${size.name}.png`);

        // Kept, the one that is gone is asked for as ever.
        await page.getByRole("button", { name: "Keep these files" }).click();
        await expect(question).toHaveCount(0);
        await expect(seeds).toHaveText(/Wasn't kept\. Add it again\./);
        await seeds.getByRole("button", { name: "Remove seeds.txt" }).click();
        await page.getByTestId("send").click();
        await expect(chips(page)).toHaveCount(0);
        const sent = await sends(page);
        baseExpect(sent).toHaveLength(1);
        baseExpect(sent[0]!.engineFiles?.map((file) => file.fileName)).toEqual(["beds.txt"]);
      });
    });
  }
}

test("#4791: of two files with one name that are gone, one added again leaves the other to wait for", async ({
  page,
}) => {
  await openFixture(page, QUERY, "dark");
  await takeBack(page, ["notes.txt", "notes.txt"]);
  await refuseNext(page, "notes.txt");
  await page.getByTestId("send").click();
  await expect(chips(page)).toHaveText([/Wasn't kept/, /Wasn't kept/]);
  await add(page, "notes.txt");
  await expect(chips(page)).toHaveText([/^notes\.txt1 of 2.*5 B$/, /2 of 2.*Wasn't kept/]);
  await expect(page.getByTestId("send")).toBeDisabled();
  await add(page, "notes.txt");
  await expect(chips(page)).toHaveText([/^notes\.txt1 of 2.*5 B$/, /^notes\.txt2 of 2.*5 B$/]);
  await expect(page.getByTestId("send")).toBeEnabled();
});

test("#4791: with no words in the box, a file only picked is still named once the page was closed and opened", async ({
  page,
}) => {
  await openFixture(page, QUERY, "dark");
  await takeBack(page, ["seeds.txt"]);
  await field(page).fill("");
  await add(page, "beds.txt");
  await expect(chips(page)).toHaveText([/seeds\.txt/, /beds\.txt/]);
  await openAgain(page);
  await expect(chips(page)).toHaveText([/seeds\.txt/]);
  await expect(
    page.getByText("beds.txt wasn't kept. Add it again, or send without it."),
  ).toBeVisible();
  // Words written and taken out again leave the line there.
  await field(page).fill("Then");
  await field(page).fill("");
  await expect(page.getByText("beds.txt wasn't kept.")).toBeVisible();
});

test("#5864: files that come back all stay, more than a message carries too, and one that is gone can be added again", async ({
  page,
}) => {
  await openFixture(page, QUERY, "dark");
  await takeBack(page, ["seeds.txt", "beds.txt", "rows.txt"]);
  await refuseNext(page, "seeds.txt");
  await page.getByTestId("send").click();
  await expect(chips(page)).toHaveText([/seeds\.txt.*Wasn't kept/, /beds/, /rows/]);
  await page.evaluate(
    (sendLimits) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, sendLimits },
      }));
    },
    { ...DEFAULT_LIMITS, files: 2 },
  );
  const box = page.locator(".composer");
  await add(page, "seeds.txt");
  await expect(chips(page)).toHaveText([/seeds\.txt5 B/, /beds/, /rows/]);
  await expect(box.getByText("No files added")).toHaveCount(0);
  await expect(
    box.getByText("3 files attached. A message can carry up to 2 files."),
  ).not.toHaveCount(0);
  await expect(page.getByTestId("send")).toBeDisabled();
  // One more of its own is refused, and takes nothing away.
  await add(page, "more.txt");
  await expect(box.getByText("No files added. This message is full.")).toBeVisible();
  await expect(chips(page)).toHaveText([/seeds\.txt5 B/, /beds/, /rows/]);
});
