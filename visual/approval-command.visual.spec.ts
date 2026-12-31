// A bot asks to run a command (#4918): the card shows the command's start under its title, three
// lines at most with "…" where it is cut, under the bot's description, which is cut the same way
// (#5255) and said to be the bot's (#6585), and all of both in Details, at 1440 and at phone width,
// dark then light. The cards are the engine client's own fold of made-up requests
// (packages/engine-client/src/fold/cards.ts).
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest } from "../packages/engine/src/wire/frames.ts";
import { approvalCard } from "../packages/engine-client/src/fold/cards.ts";
import { contextFor, expect, NOW, openFixture, picture, pictureOnly, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const SHORT = "du -sh photos/spring";
const LONG = `tar --create --gzip --file=season.tar.gz ${Array.from(
  { length: 40 },
  (_, bed) => `photos/bed-${bed + 1}`,
).join(" ")} --verbose`;
const MANY = [
  "for bed in north south east; do",
  '  sort -u "$bed.csv" > "$bed.sorted"',
  "done",
  "wc -l *.sorted",
  "rm north.csv south.csv east.csv",
].join("\n");
const FOLDER = 'cd /srv/photos && rm -r "/srv/photos/old_seeds" && echo done';
/** Reads outside the bot's folder, and that folder as the request has it (#6653). */
const OUTSIDE = {
  drive: { command: String.raw`cat "D:\Public\example.txt"`, folder: "." },
  listing: { command: "cd /work/other && ls && cat /work/fern/notes.md", folder: "/work/fern" },
};
/** What each says it does to files, where it says any (#6585). */
const TITLES: Record<string, string> = {
  [MANY]: "Delete 3 items, and run more commands?",
  [FOLDER]: "Delete old_seeds, and everything inside if it's a folder?",
  [OUTSIDE.drive.command]: String.raw`Run cat “D:\Public\example.txt”?`,
  [OUTSIDE.listing.command]: "Run ls /work/other and 1 more?",
};
const REASON = "Packs the season's photos into one file.";
const LONG_REASON = `${REASON}${" It goes bed by bed, so nothing is missed.".repeat(80)}`;

/** Otto's task with one card that asks to run the command. */
async function asked(
  page: Page,
  command: string,
  theme: "dark" | "light",
  reason = REASON,
  folder?: string,
) {
  const request: AgentRequest = {
    id: "approval",
    taskId: TASK,
    turnId: "turn-1",
    kind: "approval",
    prompt: `${reason}\n${command}`,
    action: {
      kind: "command",
      command,
      reason,
      botReason: true,
      exact: true,
      ...(folder !== undefined && { folder }),
    },
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    status: "open",
    answer: null,
    createdAt: NOW.getTime() - 50_000,
  };
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, card }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: { ...state.transcripts[task]!, approvals: [card] } as Transcript,
        },
      }));
    },
    { task: TASK, card: approvalCard(request, "otto") },
  );
  const card = page.getByTestId("transcript").getByTestId("approval-card");
  await expect(card.getByRole("heading")).toHaveText(
    TITLES[command] ?? "Otto wants to run a command",
  );
  await card.evaluate((node) => Promise.all(node.getAnimations().map((each) => each.finished)));
  return { card, face: card.locator(".request-command") };
}

/** How many lines of the face show, and whether more of its text is past them. */
const lines = (face: Locator) =>
  face.evaluate((node) => ({
    shown: Math.round(
      node.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight),
    ),
    more: node.scrollHeight > node.clientHeight + 1,
  }));

/** Whether the face's box draws a mark of its own: it looks different cut at the same height without one. */
async function drawsMark(face: Locator) {
  const drawn = await face.screenshot({ animations: "disabled" });
  await face.evaluate((node: HTMLElement) => {
    node.style.maxHeight = `${node.getBoundingClientRect().height}px`;
    node.style.display = "block";
  });
  const bare = await face.screenshot({ animations: "disabled" });
  await face.evaluate((node) => node.removeAttribute("style"));
  return !drawn.equals(bare);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A request to run a command, at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const) {
      test(`#4918: a short command stands whole under the bot's description, in ${theme}`, async ({
        page,
      }) => {
        const { card, face } = await asked(page, SHORT, theme);
        await expect(face).toHaveText(SHORT);
        await expect(card.locator(".request-reason")).toHaveText(`Otto's explanation: ${REASON}`);
        expect(await lines(face)).toEqual({ shown: 1, more: false });
        expect(await drawsMark(face)).toBe(false);
        await picture(card, `approval-command-short-${theme}-${size.name}.png`);
      });

      test(`#4918: a long command shows three lines from its beginning, marked, and is whole in Details, in ${theme}`, async ({
        page,
      }) => {
        const { card, face } = await asked(page, LONG, theme);
        await expect(face).toHaveText(/^tar --create [^…]*…$/u);
        expect(await lines(face)).toEqual({ shown: 3, more: true });
        expect(await drawsMark(face)).toBe(true);
        await picture(card, `approval-command-long-${theme}-${size.name}.png`);
        const whole = card.locator(".request-inset code");
        await expect(whole).toBeHidden();
        await card.getByText("Details", { exact: true }).click();
        await expect(whole).toBeVisible();
        expect(await whole.textContent()).toBe(LONG);
      });

      test(`#4918: a command of many lines keeps its own lines, marked after the third, in ${theme}`, async ({
        page,
      }) => {
        const { card, face } = await asked(page, MANY, theme);
        expect(await face.textContent()).toBe(`${MANY.split("\n").slice(0, 3).join("\n")}…`);
        expect(await lines(face)).toEqual({ shown: 3, more: false });
        await picture(card, `approval-command-many-${theme}-${size.name}.png`);
      });
    }

    test("#5255: under a very long description the command stays in view, whole or cut, with Allow focused", async ({
      page,
    }) => {
      // The least height the desktop app's window has (`minHeight` in `window-bounds.ts`).
      await page.setViewportSize({ width: size.width, height: 560 });
      for (const command of [LONG, SHORT]) {
        const { card, face } = await asked(page, command, "dark", LONG_REASON);
        await page.getByTestId("needs-you").getByRole("button", { name: "Review" }).click();
        const allow = card.locator('[data-decision="allow-once"]');
        await expect(allow).toBeFocused();
        await expect(allow).toBeInViewport({ ratio: 1 });
        await expect(face).toBeInViewport({ ratio: 1 });
        // Nothing of the page lies over it: its first and last lines are what is there to see.
        await expect
          .poll(() =>
            face.evaluate((node) => {
              const { left, top, bottom } = node.getBoundingClientRect();
              return [top + 4, bottom - 4].map((y) =>
                node.contains(document.elementFromPoint(left + 4, y)),
              );
            }),
          )
          .toEqual([true, true]);
        const reason = card.locator(".request-reason");
        expect(await lines(reason)).toEqual({ shown: 3, more: true });
        expect(await drawsMark(reason)).toBe(true);
      }
      const card = page.getByTestId("transcript").getByTestId("approval-card");
      await picture(card, `approval-command-reason-long-dark-${size.name}.png`);
      const whole = card.locator(".request-full dd").first();
      await expect(whole).toBeHidden();
      await card.getByText("Details", { exact: true }).click();
      await expect(whole).toHaveText(LONG_REASON);
    });

    test("#6585: a request to delete a folder names it, over what the bot says of it and the whole command", async ({
      page,
    }) => {
      const says = "Clear away one old list";
      const { card, face } = await asked(page, FOLDER, "dark", says);
      await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
        TITLES[FOLDER]!,
      );
      await expect(card.locator(".request-reason")).toHaveText(`Otto's explanation: ${says}`);
      await expect(face).toHaveText(FOLDER);
    });

    for (const [name, { command, folder }] of Object.entries(OUTSIDE))
      test(`#6653: a read outside the bot's folder is in the title, over the whole command and the same choices: ${name}`, async ({
        page,
      }) => {
        const says = "Read the notes";
        const { card, face } = await asked(page, command, "dark", says, folder);
        await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
          TITLES[command]!,
        );
        await expect(card.locator(".request-reason")).toHaveText(`Otto's explanation: ${says}`);
        await expect(face).toHaveText(command);
        await expect(card.locator('[data-decision="allow-once"]')).toBeVisible();
        await expect(card.locator('[data-decision="deny"]')).toBeVisible();
        await pictureOnly(card).toHaveScreenshot(
          `approval-command-outside-${name}-${size.name}.png`,
        );
        await card.getByText("Details", { exact: true }).click();
        await expect(card.locator(".request-inset code")).toHaveText(command);
      });

    test("#4918: a cut that falls at a line break has its mark too", async ({ page }) => {
      // The first line takes two, so the second is the last that shows.
      const first = `sort ${"beds.csv ".repeat(size.phone ? 6 : 13)}`.trim();
      const { face } = await asked(page, `${first}\nuniq\nwc`, "dark");
      expect(await lines(face)).toEqual({ shown: 3, more: true });
      const rows = await face.evaluate((node, end) => {
        const range = document.createRange();
        range.setStart(node.firstChild!, 0);
        range.setEnd(node.firstChild!, end);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      }, first.length);
      expect(rows).toBe(2);
      expect(await drawsMark(face)).toBe(true);
    });
  });
}
