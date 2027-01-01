// A press right after an answer does what it was meant to (#5668): the pointer goes down on a control,
// the working line under it goes, and the pointer comes up on the same control. In a chat that follows
// its end all above that line would come down by it, and the browser makes no click of a pointer that
// comes up beside where it went down. Pressed near its top edge, a control that moved is missed. The
// button is let go only once the line is gone, whatever the machine's speed. Measured, with no
// pictures. The chats are the fixture's (cards.ts, bot-pages.ts), a later run added to each.
import { test, type Locator, type Page } from "@playwright/test";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { newRun } from "../packages/core/src/runs.ts";
import { BUDGET } from "../tools/budget-page.ts";
import {
  contextFor,
  expect,
  holdClock,
  NOW,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const LATER = "run-later";
/** The later run: its answer is written, and only its working line is still to go. */
const RUN = {
  ...newRun(LATER, { state: "running", origin: "gateway", bound: true }, AT),
  text: "I'll look at it next.",
  textComplete: true,
};
/** More than a screen of messages before the chat's own. */
const EARLIER = Array.from({ length: 16 }, (_, n): TranscriptItem => ({
  ...{ id: `earlier-${n}`, messageId: `m-earlier-${n}`, role: "user", model: null },
  timestamp: AT - 3_600_000 + n * 1000,
  blocks: [{ kind: "text", text: `Shelf ${n + 1} is painted.` }],
}));

const transcript = (page: Page) => page.getByTestId("transcript");
const workingLine = (page: Page) => transcript(page).locator(".status-line");
/** How tall what the chat holds is, and how much empty room is left under it in the view. */
const measured = (page: Page) =>
  transcript(page).evaluate((element) => {
    const inner = element.firstElementChild!.getBoundingClientRect();
    return { height: inner.height, room: element.getBoundingClientRect().bottom - inner.bottom };
  });
const followsEnd = (page: Page) =>
  expect.poll(async () => (await measured(page)).room).toBeLessThanOrEqual(1);

/** The later run is at work in the chat `key`, under `earlier` and, unless `alone`, what the chat has. */
async function startRun(page: Page, key: string, earlier: TranscriptItem[], alone = false) {
  await page.evaluate(
    ({ key, run, earlier, alone }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const has = alone ? { items: [], runs: [] } : chat;
        const next = { ...chat, items: [...earlier, ...has.items], runs: [...has.runs, run] };
        return { ...state, transcripts: { ...state.transcripts, [key]: next } };
      });
    },
    { key, run: RUN, earlier, alone },
  );
  await expect(workingLine(page)).toHaveCount(1);
  await settle(page);
}

/** The chat `key`, more than a screen long and at its end, with the later run at work in it. */
async function working(page: Page, key: string) {
  await startRun(page, key, EARLIER);
  await followsEnd(page);
  expect(await transcript(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
}

/** The later run ends. */
const endRun = (page: Page, key: string) =>
  page.evaluate(
    ({ key, id }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const runs = chat.runs.map((run) =>
          run.id === id ? { ...run, state: "completed" as const, endedAt: Date.now() } : run,
        );
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, runs } } };
      });
    },
    { key, id: LATER },
  );

/** The later run writes `lines` more lines. */
const writes = (page: Page, lines: number) =>
  page.evaluate(
    ({ key, id, lines }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const more = Array.from({ length: lines }, () => "\n\nAnd another shelf.").join("");
        const runs = chat.runs.map((run) =>
          run.id === id ? { ...run, text: run.text + more } : run,
        );
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, runs } } };
      });
    },
    { key: "agent:otto:disk-space", id: LATER, lines },
  );

/** Presses `control`, the later run ending and its working line going before the button is up. */
async function pressAsTheLineGoes(
  page: Page,
  key: string,
  control: Locator,
  /** Until what the press has said has been heard. */
  heard = async () => {},
  letGo = () => page.mouse.up(),
) {
  await expect(control).toBeInViewport({ ratio: 1 });
  const box = (await control.boundingBox())!;
  const before = await measured(page);
  await page.mouse.move(box.x + box.width / 2, box.y + 3);
  await page.mouse.down();
  await heard();
  await endRun(page, key);
  await expect(workingLine(page)).toHaveCount(0);
  await settle(page);
  // The line took more room than the control has above the pointer: moved by it, it is missed.
  expect(before.height - (await measured(page)).height).toBeGreaterThan(4);
  await letGo();
}

test.describe("a press as the working line goes", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#7286: Allow works at once while another run writes below the request and the chat follows", async ({
    page,
  }) => {
    await openFixture(page, "scene=approval-run-ended");
    const card = page.getByTestId("approval-card");
    const allow = card.getByRole("button", { name: "Allow once", exact: true });
    await expect(allow).toBeEnabled();
    await holdClock(page);
    const before = (await allow.boundingBox())!.y;
    await working(page, "agent:otto:transcode-cache");
    await expect(allow).toBeInViewport({ ratio: 1 });
    expect(Math.abs((await allow.boundingBox())!.y - before)).toBeGreaterThan(2);
    await allow.click();
    await expect(card).toHaveAttribute("data-state", "allowed");
  });

  for (const [motion, query] of [
    ["", ""],
    [", with reduced motion", "&motion=reduce"],
  ])
    test(`#5668: Allow pressed as an answer ends allows, and the chat follows its end again${motion}`, async ({
      page,
    }) => {
      const key = "agent:otto:transcode-cache";
      await openFixture(page, `scene=approval-run-ended${query}`);
      await working(page, key);
      const allow = page
        .getByTestId("approval-card")
        .getByRole("button", { name: "Allow once", exact: true });
      await pressAsTheLineGoes(page, key, allow);
      const decisions = () =>
        page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap(
            (command) => (command.type === "resolveApproval" ? [command.decision] : []),
          ),
        );
      await expect.poll(decisions).toEqual(["allow-once"]);
      await followsEnd(page);
    });

  test.describe("a finger that scrolls", () => {
    test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

    test("#9220: a finger scrolls the chat back while the bot writes, and the chat stays where it was let go", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      await working(page, "agent:otto:disk-space");
      const top = () => transcript(page).evaluate((element) => element.scrollTop);
      const grown = async () => {
        const { height } = await measured(page);
        await writes(page, 3);
        await expect.poll(async () => (await measured(page)).height).toBeGreaterThan(height + 40);
      };
      const box = (await transcript(page).boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 3;
      const cdp = await page.context().newCDPSession(page);
      const finger = (type: "touchStart" | "touchMove", down: number) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x, y: y + down }] });
      const end = await top();
      await finger("touchStart", 0);
      for (let down = 10; down <= 100; down += 10) await finger("touchMove", down);
      await expect.poll(top).toBeLessThan(end - 60);
      await grown();
      const before = await top();
      for (let down = 110; down <= 200; down += 10) await finger("touchMove", down);
      await expect.poll(top).toBeLessThan(before - 80);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      // Its run-out is over once two frames leave it where it is.
      await expect
        .poll(async () => {
          const was = await top();
          await settle(page);
          return (await top()) - was;
        })
        .toBe(0);
      const rests = await top();
      await grown();
      await settle(page);
      expect(await top()).toBe(rests);
    });
  });

  // With nothing to scroll, the view can't follow what moves up (take-back.spec.ts met it once).
  test.describe("in a chat that fits the screen", () => {
    const KEY = "agent:otto:disk-space";
    const DRAFT = "And the photos folder";
    const WORDS = "Then send me a summary.";
    const field = (page: Page) => page.getByTestId("composer-input");
    const sent = (page: Page) =>
      page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap(
          (command) => (command.type === "sendMessage" ? [command.text] : []),
        ),
      );
    /** A message waits beside the draft, under the working line of a later run. */
    const waits = async (page: Page, query = "") => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed${query}`);
      await field(page).fill(DRAFT);
      await page.getByTestId("shelf-row").getByRole("button", { name: "Edit" }).click();
      await page.getByRole("button", { name: "Stop Otto" }).click();
      await expect(page.getByTestId("status-line")).toHaveCount(0);
      await page.getByTestId("editing-waiting").getByRole("button", { name: "Cancel" }).click();
      const row = page.getByTestId("waiting-send");
      await expect(row).toContainText(WORDS);
      await startRun(page, KEY, EARLIER.slice(0, 1), true);
      const scrolls = () =>
        transcript(page).evaluate(({ scrollTop, scrollHeight, clientHeight }) => [
          scrollTop,
          scrollHeight - clientHeight,
        ]);
      await expect.poll(scrolls).toEqual([0, 0]);
      return { row, send: row.getByRole("button", { name: "Send" }) };
    };
    /** Nothing is left of the room that the press had, and the draft is as it was. */
    const asBefore = async (page: Page) => {
      const room = () =>
        transcript(page).evaluate(
          ({ firstElementChild }) => (firstElementChild as HTMLElement).style.marginTop,
        );
      await expect.poll(room).toBe("");
      await expect(field(page)).toHaveValue(DRAFT);
    };

    test("#9220: Send pressed on a message that waits sends it once as the working line above it goes", async ({
      page,
    }) => {
      const { row, send } = await waits(page);
      await pressAsTheLineGoes(page, KEY, send);
      await expect.poll(() => sent(page)).toEqual([WORDS]);
      await expect(row).toHaveCount(0);
      await asBefore(page);
      await expect(field(page)).toBeFocused();
      await settle(page);
      expect(await sent(page)).toEqual([WORDS]);
    });

    test("#9220: let go outside the window, the press sends nothing and the message moves up to its place", async ({
      page,
    }) => {
      const { row, send } = await waits(page);
      const { y } = (await send.boundingBox())!;
      await pressAsTheLineGoes(page, KEY, send, undefined, async () => {
        expect(Math.abs((await send.boundingBox())!.y - y)).toBeLessThan(1);
        await page.mouse.move(-20, y);
        await page.mouse.up();
        await page.mouse.move(20, y);
      });
      await asBefore(page);
      await settle(page);
      expect((await send.boundingBox())!.y).toBeLessThan(y - 4);
      await expect(row).toContainText(WORDS);
      expect(await sent(page)).toEqual([]);
    });

    test.describe("with a finger", () => {
      test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

      for (const [up, messages] of [
        ["touchEnd", [WORDS]],
        ["touchCancel", []],
      ] as const)
        test(`#9220: Send touched as the working line above it goes sends ${up === "touchEnd" ? "once" : "nothing where the touch is cancelled"}`, async ({
          page,
        }) => {
          // With reduced motion the line goes at once: a finger held for half a second taps nothing.
          const { send } = await waits(page, "&motion=reduce");
          const box = (await send.boundingBox())!;
          const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const { height } = await measured(page);
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
          await endRun(page, KEY);
          const after = await measured(page);
          await cdp.send("Input.dispatchTouchEvent", { type: up, touchPoints: [] });
          expect(height - after.height).toBeGreaterThan(box.height);
          await asBefore(page);
          await settle(page);
          await expect.poll(() => sent(page)).toEqual(messages);
        });
    });
  });

  test("#5668: a switch on a bot's page pressed as an answer ends is set, and the chat follows its end again", async ({
    page,
  }) => {
    await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`);
    const surface = page.getByTestId("interactive-page").frameLocator("iframe");
    const toggle = surface.getByRole("switch", { name: BUDGET.toggle });
    await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
    await working(page, "agent:otto:disk-space");
    // Started again if its row was drawn anew.
    await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
    // The app hears what the page's frame says in its order: once it has this, it has the press.
    await page.evaluate(() =>
      window.addEventListener("message", ({ data }) => {
        if (data?.afterPress) document.documentElement.dataset.afterPress = "";
      }),
    );
    await pressAsTheLineGoes(page, "agent:otto:disk-space", toggle, async () => {
      await surface.locator("body").evaluate(() => parent.postMessage({ afterPress: true }, "*"));
      await expect(page.locator("html[data-after-press]")).toHaveCount(1);
    });
    await expect(toggle).toBeChecked();
    await expect(surface.locator("#left")).toHaveText(BUDGET.left.on);
    await followsEnd(page);
  });

  test("#8912: Add edit stays under the pointer as a new version of the page grows, before a frame is drawn", async ({
    page,
  }) => {
    await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`);
    const sheet = page.getByTestId("interactive-page");
    const surface = sheet.frameLocator("iframe");
    await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
    await sheet.getByRole("button", { name: "Mark an edit" }).click();
    const note = sheet.getByRole("textbox", { name: /^Describe the edit: / });
    const add = sheet.getByRole("button", { name: "Add edit" });
    // With so many edits listed under it, the note is far from the edge it is kept in view at.
    for (let n = 1; n <= 8; n++) {
      await surface.locator("#title").click();
      await note.fill(`Edit number ${n}`);
      if (n < 8) await add.click();
    }
    await add.evaluate((button) => button.scrollIntoView({ block: "center" }));
    await settle(page);
    const box = (await add.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    // What is under the pointer as the page gets its new height. The browser tells of it a frame later.
    await sheet.locator(".interactive-content").evaluate((content, { x, y }) => {
      new MutationObserver(() => {
        const under = document.elementFromPoint(x, y)?.textContent ?? "";
        document.documentElement.dataset.under = `${under}, ${(content as HTMLElement).style.height}`;
      }).observe(content, { attributes: true, attributeFilter: ["style"] });
    }, at);
    const { height } = (await sheet.locator(".interactive-content").boundingBox())!;
    await surface.locator("body").evaluate((body) => {
      const more = body.appendChild(document.createElement("div"));
      more.style.height = "85px";
    });
    await expect(page.locator("html")).toHaveAttribute(
      "data-under",
      `Add edit, ${Math.round(height) + 85}px`,
    );
    await page.mouse.up();
    await expect(note).toHaveCount(0);
    await expect(sheet.getByRole("region", { name: "Pending edits · 8" })).toBeVisible();
  });
});
