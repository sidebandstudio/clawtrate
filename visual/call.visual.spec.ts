// A call with a task's bot from the screen, on the fixture's scripted listening and voice
// (`callspeech=` in the address) and an engine that keeps calls (`calls=`): Call beside Dictate,
// Calling, the strip in each state, the live transcript sheet, every way a call ends and the line
// it leaves, Call again on the row, a second window, the call staying quiet, offline, and every
// key on the composer's row. No real microphone, recognizer or voice. Everything that moves is
// driven by the page clock, held before the page loads and run in steps, never waited for.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";
import { STILL_MS } from "../packages/ui/src/cards/still.ts";
import { TASK, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&access=admin`;
/** A task whose question waits for its answer. */
const QUESTION =
  "scene=question-single&bot=otto&task=agent:otto:transcode-cache&panel=closed&access=admin";
/** What the person says, and how long the scripted listener takes to settle it. */
const FREE = "How much space is free on the media box";
const SAY_MS = FREE.split(" ").length * 240 + 600;
/** The bot's turn in the fixture, and how long its reply takes to read at 15 characters a second. */
const WORK_MS = 1_800;
const REPLY =
  "About 120 GB, after this morning's cleanup. The camera imports folder is the biggest.";
const SECOND = "Anything else on the media box?";
const readMs = (text: string) => Math.ceil((text.length / 15) * 1000) + 300;
const ENDED = "Call ended. The microphone is off.";
const DROPPED = "Call ended: the connection dropped.";

type Scripted = { listens: number; cancels: number; microphoneOn: boolean };
type Voice = { spoken: string[]; given: unknown[]; stops: number; speaking: boolean };
type Host = {
  clawtrateFixture: Fixture & { badge?: number };
  clawtrateCallSpeech: Scripted & { say(text: string): boolean; offer(): void };
  clawtrateVoice: Voice;
  clawtrateNotifications: { callingTask: string | null } | null;
};

test.use(contextFor(WIDE, "dark"));

/** Hold the clock before navigation: loading the app and its fonts can take more than a second. */
async function open(
  page: Page,
  extra = "&calls=history&callspeech=on",
  scene = SCENE,
  theme: Theme = "dark",
) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
  await page.goto(`/?${scene}${extra}&theme=${theme}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(field(page)).toBeVisible();
}

/** runFor fires every frame and timer between assertions, even on a long step. */
async function run(page: Page, ms: number) {
  await page.clock.runFor(ms);
}

const composer = (page: Page) => page.getByTestId("composer");
const field = (page: Page) => page.getByTestId("composer-input");
const callButton = (page: Page) => composer(page).getByTestId("call");
const dictate = (page: Page) => composer(page).getByTestId("dictate");
const strip = (page: Page) => page.getByTestId("call-strip");
const state = (page: Page) => page.getByTestId("call-state");
const hears = (page: Page) => page.getByTestId("call-hears");
const sheet = (page: Page) => page.getByRole("region", { name: "Live transcript" });
const hangUp = (page: Page) => strip(page).getByRole("button", { name: "Hang up" });
const mute = (page: Page) => strip(page).getByRole("button", { name: "Mute" });
const line = (page: Page) => page.getByTestId("call-line");
const say = (page: Page, text = FREE) =>
  page.evaluate((text) => (window as unknown as Host).clawtrateCallSpeech.say(text), text);
const listener = (page: Page) =>
  page.evaluate(() => {
    const source = (window as unknown as Host).clawtrateCallSpeech;
    return { listens: source.listens, cancels: source.cancels, microphoneOn: source.microphoneOn };
  });
const voice = (page: Page) =>
  page.evaluate(() => {
    const source = (window as unknown as Host).clawtrateVoice;
    return { spoken: [...source.spoken], stops: source.stops, speaking: source.speaking };
  });
/** The commands the fixture was sent, of the call's kinds or `kinds`, in order. */
const sent = (
  page: Page,
  kinds = ["startCall", "endCall", "sendSpoken", "heard", "callFeedback"],
) =>
  page.evaluate(
    (kinds) =>
      (window as unknown as Host).clawtrateFixture.sent.filter((each) => kinds.includes(each.type)),
    kinds,
  ) as Promise<BridgeCommand[]>;
/** The fixture's connection with `change` made to it. */
const connect = (page: Page, change: Partial<ClawtrateState["connection"]>) =>
  page.evaluate((change) => {
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);
/** The call on now in the task, ended in the record as `how`. */
const endInRecord = (page: Page, how: "hung-up" | "disconnected") =>
  page.evaluate(
    ({ key, how }) => {
      (window as unknown as Host).clawtrateFixture.setState((state) => {
        const held = state.transcripts[key]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...held,
              calls: held.calls!.map((each) =>
                each.ended === null ? { ...each, ended: how, endedAt: Date.now() } : each,
              ),
            },
          },
        };
      });
    },
    { key: TASK, how },
  );

/** Press Call and run the clock until the call is on and listening. */
async function callOn(page: Page) {
  await callButton(page).click();
  await expect(page.getByTestId("call-calling")).toBeVisible();
  await run(page, 200);
  await expect(strip(page)).toBeVisible();
  await expect(state(page)).toContainText("Listening");
}

/** Say `FREE` and run the clock through the bot's turn until its reply is being read. */
async function toSpeaking(page: Page) {
  expect(await say(page)).toBe(true);
  await run(page, SAY_MS + 50);
  await expect(state(page)).toContainText("Otto is working");
  await run(page, WORK_MS + 100);
  await expect(state(page)).toContainText("Speaking");
}

test.describe("Call in the composer", () => {
  test("#3535: Call sits beside Dictate, between the field and Send, with its own name, tooltip and keyboard stop", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&speech=words");
    await expect(callButton(page)).toHaveAccessibleName("Call");
    await expect(callButton(page)).toHaveAttribute("title", "Call Otto");
    const order = await composer(page)
      .locator(".composer-row > :is(textarea, button)")
      .evaluateAll((all) =>
        all
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map((el) => el.getAttribute("data-testid") ?? el.getAttribute("aria-label")),
      );
    expect(order.slice(-4)).toEqual(["composer-input", "dictate", "call", "send"]);
    await dictate(page).focus();
    await page.keyboard.press("Tab");
    await expect(callButton(page)).toBeFocused();
  });

  test("#3535: with no listening and voice on the device there is no Call", async ({ page }) => {
    await open(page, "&calls=history");
    await expect(composer(page).getByTestId("send")).toBeVisible();
    await expect(callButton(page)).toHaveCount(0);
    await page.locator('[data-call="call-subject"] .call-row-toggle').click();
    await expect(page.getByRole("button", { name: "Call again" })).toHaveCount(0);
  });

  test("#3665: Call comes into its place once the device says it can hold a call, and the draft, focus and buttons beside it stay", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=later");
    await expect(callButton(page)).toHaveCount(0);
    await page.locator('[data-call="call-subject"] .call-row-toggle').click();
    await expect(page.getByRole("button", { name: "Call again" })).toHaveCount(0);
    await field(page).fill("A draft");
    await field(page).evaluate((el) => void Object.assign(el, { kept: true }));
    const attach = composer(page).getByRole("button", { name: "Attach files" });
    const send = composer(page).getByTestId("send");
    const before = [await attach.boundingBox(), await send.boundingBox()];
    await page.evaluate(() => (window as unknown as Host).clawtrateCallSpeech.offer());
    await run(page, 100);
    await expect(callButton(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Call again" })).toBeVisible();
    // The same field, never made again: its words and focus stay, and nothing beside Call moved.
    await expect(field(page)).toHaveValue("A draft");
    await expect(field(page)).toBeFocused();
    expect(await field(page).evaluate((el) => "kept" in el)).toBe(true);
    expect([await attach.boundingBox(), await send.boundingBox()]).toEqual(before);
  });

  test("#4658: on an engine that takes no calls there is no Call and no Call again, and a past call stays", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on");
    const past = page.locator('[data-testid="call-row"][data-call="call-subject"]');
    await past.locator(".call-row-toggle").click();
    await expect(callButton(page)).toBeVisible();
    await expect(page.getByTestId("call-again").first()).toBeVisible();
    await connect(page, { calls: false });
    await expect(callButton(page)).toHaveCount(0);
    await expect(page.getByTestId("call-again")).toHaveCount(0);
    await expect(past).toBeVisible();
    expect(await sent(page)).toEqual([]);
  });

  test("#3535: offline, Call is disabled with no words of its own, and starts nothing", async ({
    page,
  }) => {
    await open(page);
    await connect(page, { status: "disconnected" });
    await expect(callButton(page)).toHaveAttribute("aria-disabled", "true");
    await expect(callButton(page)).not.toHaveAttribute("aria-description");
    await expect(callButton(page)).not.toHaveAttribute("title");
    await callButton(page).click({ force: true });
    // A row's Call again waits too, with no words.
    await page.locator('[data-call="call-subject"] .call-row-toggle').click();
    const again = page
      .locator('[data-testid="call-row"][data-call="call-subject"]')
      .getByRole("button", { name: "Call again" });
    await expect(again).toHaveAttribute("aria-disabled", "true");
    await expect(again).not.toHaveAttribute("title");
    await again.click({ force: true });
    await run(page, 300);
    expect(await listener(page)).toMatchObject({ listens: 0 });
  });

  test("#3535: a second window: while the task is on a call it didn't make, Call is disabled with why", async ({
    page,
  }) => {
    await open(page, "&calls=on&callspeech=on");
    await expect(callButton(page)).toHaveAttribute("aria-disabled", "true");
    await expect(callButton(page)).toHaveAttribute(
      "title",
      "This task is on a call in another window.",
    );
    // Its row says the call is on, and isn't this window's to open.
    const live = page.locator('[data-testid="call-row"][data-live]');
    await expect(live).toContainText("On a call with Otto");
    await expect(live.getByRole("button")).toHaveCount(0);
    await callButton(page).click({ force: true });
    await run(page, 300);
    expect(await sent(page)).toEqual([]);
  });
});

/** Away from the end of the chat, its jump button carries the running turn's phrase. */
async function expectThinkingJump(page: Page) {
  await page.getByTestId("transcript").evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
  });
  await run(page, 100);
  await expect(page.getByRole("button", { name: "Jump to latest: Thinking" })).toBeVisible();
}

test.describe("a call", () => {
  test("#3535: Call to Listening: Calling first, then the strip with who hears; Dictate is not offered during the call", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&speech=words");
    await callButton(page).click();
    await expect(page.getByTestId("call-calling")).toContainText("One moment…");
    await expect(page.getByTestId("call-calling")).toContainText("Turning the microphone on…");
    // The microphone is asked for first; the engine only once it is on.
    expect(await sent(page)).toEqual([]);
    await run(page, 200);
    expect((await sent(page)).map((each) => each.type)).toEqual(["startCall"]);
    await expect(page.getByTestId("call-calling")).toHaveCount(0);
    await expect(state(page)).toHaveText("0:00 · Listening");
    await expect(hears(page)).toHaveText("Mic on · only Otto hears you");
    await expect(callButton(page)).toHaveText("On call");
    await expect(dictate(page)).toHaveCount(0);
    await run(page, 1_000);
    await expect(page.getByTestId("call-time")).toHaveText("0:01");
  });

  test("#3535: the strip says who is working without repeating Thinking, and Hang up leaves the chat working", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    expect(await say(page)).toBe(true);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText("Otto is working");
    const thinking = page.getByTestId("status-line").getByTestId("status-phrase");
    await expect(thinking).toHaveText("Thinking");
    await expect(thinking).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Otto is working" })).toHaveCount(1);
    await expect(page.getByTestId("call-top").getByText("Thinking")).toHaveCount(0);

    await hangUp(page).click();
    await expect(strip(page)).toHaveCount(0);
    await expect(thinking).toHaveText("Thinking");
    await expectThinkingJump(page);
  });

  test("#3535: without a call, scrolling back still shows the chat's Thinking button", async ({
    page,
  }) => {
    await open(page, "", SCENE.replace("scene=main", "scene=run-thinking"));
    await run(page, 200);
    await expectThinkingJump(page);
  });

  test("#4658: a call is made and its replies are read in the voice and speed chosen in Settings", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("clawtrate.voice", "Samantha");
      localStorage.setItem("clawtrate.voicePace", "1.15");
    });
    await open(page);
    await callOn(page);
    const chosen = { voice: "Samantha", pace: 1.15 };
    expect(await sent(page)).toEqual([{ type: "startCall", key: TASK, ...chosen }]);
    await say(page);
    await run(page, SAY_MS + 50);
    await run(page, WORK_MS + 100);
    await expect(state(page)).toContainText("Speaking");
    expect(await page.evaluate(() => (window as unknown as Host).clawtrateVoice.given)).toEqual([
      chosen,
    ]);
  });

  test("#3535: Speaking to Listening: what is said goes as the task's message, its reply is read, then the call listens", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    expect(await say(page)).toBe(true);
    await run(page, SAY_MS + 50);
    expect((await sent(page)).at(-1)).toMatchObject({ type: "sendSpoken", key: TASK, text: FREE });
    await expect(state(page)).toContainText("Otto is working");
    await expect(page.getByTestId("call-meter")).toHaveAttribute("data-rest", "true");
    await run(page, WORK_MS + 100);
    await expect(state(page)).toContainText("Speaking");
    expect((await voice(page)).spoken).toEqual([REPLY]);
    await run(page, readMs(REPLY));
    await expect(state(page)).toContainText("Listening");
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 0 });
  });

  test("#3665: while Otto works and reads his reply the line says the call isn't listening; Stop reading ends it and the call listens", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    const stop = page.getByRole("button", { name: "Stop reading" });
    expect(await say(page)).toBe(true);
    await run(page, SAY_MS + 50);
    await expect(hears(page)).toHaveText("Not listening · Otto is answering");
    await expect(stop).toHaveCount(0);
    expect(await say(page, "Ignored")).toBe(false);
    await run(page, WORK_MS + 100);
    await expect(state(page)).toContainText("Speaking");
    await expect(hears(page)).toHaveText("Not listening · Otto is answering");
    await run(page, 1_000);
    await stop.focus();
    await page.keyboard.press("Enter");
    await expect(stop).toHaveCount(0);
    await expect(state(page)).toContainText("Listening");
    await expect(hears(page)).toHaveText("Mic on · only Otto hears you");
    // Focus stays on the strip, so the keyboard isn't sent back to the top of the page.
    await expect(strip(page).getByRole("button", { name: "Transcript" })).toBeFocused();
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 1 });
    expect((await sent(page)).at(-1)).toMatchObject({ type: "heard" });
    expect(await listener(page)).toMatchObject({ microphoneOn: true, listens: 1 });
  });

  test("#4658: Escape stops the reading, but with the transcript open closes that first", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await toSpeaking(page);
    const stop = page.getByRole("button", { name: "Stop reading" });
    await expect(stop).toHaveAttribute("title", "Stop reading (Esc)");
    await strip(page).getByRole("button", { name: "Transcript" }).click();
    await expect(sheet(page)).toBeVisible();
    await expect(stop).not.toHaveAttribute("title");
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await expect(state(page)).toContainText("Speaking");
    expect(await voice(page)).toMatchObject({ speaking: true, stops: 0 });
    await page.keyboard.press("Escape");
    await expect(stop).toHaveCount(0);
    await expect(state(page)).toContainText("Listening");
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 1 });
    expect((await sent(page)).at(-1)).toMatchObject({ type: "heard" });
  });

  test("#4658: Escape in the empty message box while the bot still writes stops the reading, and only a second one its run", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    expect(await say(page)).toBe(true);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText("Otto is working");
    // The run goes on after its reply has come.
    await page.evaluate((key) => {
      const { clawtrateFixture: fixture } = window as unknown as Host;
      fixture.setState((state) => {
        const held = state.transcripts[key]!;
        const runs = held.runs.map((run) => ({ ...run, id: `${run.id}-on` }));
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...held, runs } } };
      });
    }, TASK);
    await run(page, WORK_MS + 100);
    await expect(state(page)).toContainText("Speaking");
    await field(page).focus();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Stop reading" })).toHaveCount(0);
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 1 });
    await expect(state(page)).toContainText("Otto is working");
    expect(await sent(page, ["stopRun"])).toEqual([]);
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Escape");
    expect(await sent(page, ["stopRun"])).toHaveLength(1);
  });

  test("#4658: Escape in the message box with a draft stops only the reading, and the draft stays", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await toSpeaking(page);
    await field(page).fill("Next");
    await page.keyboard.press("Escape");
    await expect(state(page)).toContainText("Listening");
    await expect(field(page)).toHaveValue("Next");
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 1 });
    expect(await sent(page, ["stopRun", "endCall"])).toEqual([]);
  });

  test("#3535: two replies waiting are read one after the other, then the call listens", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&callbot=two");
    await callOn(page);
    await toSpeaking(page);
    await run(page, readMs(REPLY));
    expect((await voice(page)).spoken).toEqual([REPLY, SECOND]);
    await expect(state(page)).toContainText("Speaking");
    await run(page, readMs(SECOND));
    await expect(state(page)).toContainText("Listening");
  });

  test("#3535: a bot that never answers: its turn ends with nothing to read, and the call listens again", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&callbot=silent");
    await callOn(page);
    await say(page);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText("Otto is working");
    await run(page, WORK_MS + 200);
    await expect(state(page)).toContainText("Listening");
    expect((await voice(page)).spoken).toEqual([]);
  });

  test("#3535: Mute lets go of the microphone at once and says the bot waits; Unmute listens again", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await mute(page).click();
    expect(await listener(page)).toMatchObject({ microphoneOn: false, cancels: 1 });
    await expect(state(page)).toContainText("Muted");
    await expect(hears(page)).toHaveText("You're muted · Otto waits for you");
    await expect(mute(page)).toHaveAttribute("aria-pressed", "true");
    await expect(mute(page)).toHaveAttribute("title", "Unmute");
    expect(await say(page)).toBe(false);
    await mute(page).click();
    // On its way: the strip says so, and a screen reader hears only that it is on.
    expect(await listener(page)).toMatchObject({ microphoneOn: false, listens: 2 });
    await expect(state(page)).toContainText("One moment…");
    await expect(hears(page)).toHaveText("Turning the microphone on…");
    await expect(page.getByTestId("call-meter")).toHaveAttribute("data-rest", "true");
    expect(await hears(page).ariaSnapshot()).toBe("- status");
    await run(page, 200);
    expect(await listener(page)).toMatchObject({ microphoneOn: true, listens: 2 });
    await expect(hears(page)).toHaveText("Mic on · only Otto hears you");
  });

  test("#3878: muted while the bot works and reads its reply, the line says it can still answer; once read, that it waits", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    expect(await say(page)).toBe(true);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText("Otto is working");
    await mute(page).click();
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    await expect(state(page)).toContainText("Muted");
    await expect(hears(page)).toHaveText("You're muted · Otto can still answer");
    await run(page, WORK_MS + 100);
    expect((await voice(page)).spoken).toEqual([REPLY]);
    await expect(hears(page)).toHaveText("You're muted · Otto can still answer");
    await run(page, readMs(REPLY));
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 0 });
    await expect(hears(page)).toHaveText("You're muted · Otto waits for you");
    expect((await listener(page)).microphoneOn).toBe(false);
    await mute(page).click();
    await run(page, 200);
    await expect(state(page)).toContainText("Listening");
    expect((await listener(page)).microphoneOn).toBe(true);
  });

  test("#3535: the transcript sheet opens over the chat, closes with its button and with Esc, and the call continues", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await say(page);
    await run(page, SAY_MS + 50);
    const transcript = strip(page).getByRole("button", { name: "Transcript" });
    await transcript.click();
    await expect(sheet(page)).toContainText(FREE);
    await expect(sheet(page)).toContainText("Live captions can miss words. Audio isn't saved.");
    const close = sheet(page).getByRole("button", { name: "Close · the call continues" });
    await expect(close).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await transcript.click();
    await close.click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(strip(page)).toBeVisible();
    expect((await sent(page)).filter((each) => each.type === "endCall")).toEqual([]);
  });

  test("#3535: Call pressed twice quickly starts one call, and pressed during it nudges the strip", async ({
    page,
  }) => {
    await open(page);
    await callButton(page).click();
    await callButton(page).click();
    await run(page, 200);
    await expect(strip(page)).toBeVisible();
    await callButton(page).click();
    await expect(strip(page)).toHaveAttribute("data-nudged", "true");
    await expect(hangUp(page)).toBeFocused();
    expect((await sent(page)).filter((each) => each.type === "startCall")).toHaveLength(1);
    expect(await listener(page)).toMatchObject({ listens: 1 });
  });
});

test.describe("how a call ends", () => {
  test("#3535: Hang up mid-reply lets go first, says how far it was heard, ends incomplete, and folds the call into its row", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await toSpeaking(page);
    await run(page, 1_000);
    await hangUp(page).click();
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    expect(await voice(page)).toMatchObject({ speaking: false, stops: 1 });
    await expect(strip(page)).toHaveCount(0);
    await expect(line(page)).toHaveText(ENDED);
    const writes = await sent(page);
    expect(writes.filter((each) => each.type === "endCall")).toHaveLength(1);
    expect(writes.slice(-2).map((each) => each.type)).toEqual(["heard", "endCall"]);
    expect(writes.at(-1)).toMatchObject({ incomplete: true });
    const row = page.locator('[data-testid="call-row"][data-call^="fixture-call-"]');
    await expect(row.getByTestId("call-row-subject")).toHaveText(` · ${FREE}`);
    await row.locator(".call-row-toggle").click();
    await expect(row.getByTestId("call-line-cut")).toHaveText(" · cut off");
    await expect(page.locator(".turn").filter({ hasText: REPLY })).toHaveCount(0);
  });

  test("#3535: a call hung up before anything is said: one endCall, nothing sent, and a row with no subject", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await hangUp(page).click();
    await expect(line(page)).toHaveText(ENDED);
    const writes = await sent(page);
    expect(writes.map((each) => each.type)).toEqual(["startCall", "endCall"]);
    expect(writes.at(-1)).not.toHaveProperty("incomplete");
    const row = page.locator('[data-testid="call-row"][data-call^="fixture-call-"]');
    await expect(row).toContainText("Call with Otto");
    await expect(row.getByTestId("call-row-subject")).toHaveCount(0);
  });

  test("#3535: Call again on a row starts a new call in this task", async ({ page }) => {
    await open(page);
    const again = page
      .locator('[data-testid="call-row"][data-call="call-subject"]')
      .getByRole("button", { name: "Call again" });
    await page.locator('[data-call="call-subject"] .call-row-toggle').click();
    await expect(again).toBeVisible();
    await again.click();
    await expect(page.getByTestId("call-calling")).toBeVisible();
    await run(page, 200);
    await expect(strip(page)).toBeVisible();
    expect((await sent(page)).map((each) => each.type)).toEqual(["startCall"]);
    // During the call there is no Call again to press.
    await expect(again).toHaveCount(0);
  });

  test("#3535: leaving the task hangs up: the microphone goes, one endCall", async ({ page }) => {
    await open(page);
    await callOn(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Weekly backup check/ })
      .click();
    await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
    await expect(line(page)).toHaveCount(0);
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    expect((await sent(page)).filter((each) => each.type === "endCall")).toHaveLength(1);
    await expect(strip(page)).toHaveCount(0);
  });

  test("#3535: opening another bot hangs up: the microphone goes, one endCall", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Juniper(,|$)/ })
      .click();
    await run(page, 500);
    await expect(page.locator(".title-pill")).toContainText("Juniper");
    await expect(line(page)).toHaveCount(0);
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    expect((await sent(page)).filter((each) => each.type === "endCall")).toHaveLength(1);
  });

  test("#3535: closing the window hangs up; hiding it keeps the call on", async ({ page }) => {
    await open(page);
    await callOn(page);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await run(page, 500);
    expect(await listener(page)).toMatchObject({ microphoneOn: true });
    await expect(strip(page)).toBeVisible();
    expect((await sent(page)).filter((each) => each.type === "endCall")).toEqual([]);
    await expect(line(page)).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect(line(page)).toHaveText(ENDED);
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    expect((await sent(page)).filter((each) => each.type === "endCall")).toHaveLength(1);
  });

  test("#3535: the connection dropping ends the call at once, writes nothing, and says so", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    const before = (await sent(page)).length;
    await connect(page, { status: "reconnecting" });
    await expect(line(page)).toHaveText(DROPPED);
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    expect((await sent(page)).length).toBe(before);
  });

  test("#3535: a call the engine ends while the strip shows: dropped or ended elsewhere, it ends here and writes nothing", async ({
    page,
  }) => {
    for (const [how, words] of [
      ["disconnected", DROPPED],
      ["hung-up", ENDED],
    ] as const) {
      await open(page);
      await callOn(page);
      const before = (await sent(page)).length;
      await endInRecord(page, how);
      await expect(line(page)).toHaveText(words);
      expect(await listener(page)).toMatchObject({ microphoneOn: false });
      expect((await sent(page)).length).toBe(before);
    }
  });

  test("#3535: the engine refusing the call: the microphone goes, and the line says why", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&callbot=refuse");
    await callButton(page).click();
    await run(page, 200);
    await expect(line(page)).toHaveText("Call ended. The engine couldn't start the call.");
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
  });

  test("#3535: a refused microphone shows the line Dictate shows, and writes nothing", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=refused");
    await callButton(page).click();
    await run(page, 200);
    await expect(page.getByTestId("dictation-line")).toContainText(
      "Clawtrate can’t use the microphone.",
    );
    expect(await sent(page)).toEqual([]);
  });

  test("#3535: the listener stopping on its own ends the call with its reason, in one endCall", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=failed");
    await callOn(page);
    await run(page, 3_100);
    await expect(line(page)).toHaveText("Call ended. The microphone was disconnected.");
    expect((await sent(page)).filter((each) => each.type === "endCall")).toHaveLength(1);
  });

  test("#3535: the voice failing ends the call with its reason, in one endCall", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=voice-failed");
    await callOn(page);
    await say(page);
    await run(page, SAY_MS + WORK_MS + 200);
    await expect(line(page)).toHaveText("Call ended. The voice stopped working.");
    expect(await listener(page)).toMatchObject({ microphoneOn: false });
    expect((await sent(page)).filter((each) => each.type === "endCall")).toHaveLength(1);
  });
});

test.describe("a call stays quiet", () => {
  test("#3535: its replies don't count as unread in this window, hidden or not, and the host is told not to notify", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&notify=on&engine=on");
    await callOn(page);
    expect(
      await page.evaluate(() => (window as unknown as Host).clawtrateNotifications?.callingTask),
    ).toBe(TASK);
    const badge = () => page.evaluate(() => (window as unknown as Host).clawtrateFixture.badge);
    const before = await badge();
    expect(before).toEqual(expect.any(Number));
    await toSpeaking(page);
    expect(await badge()).toBe(before);
    await run(page, readMs(REPLY));
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await say(page);
    await run(page, SAY_MS + WORK_MS + 200);
    await expect(state(page)).toContainText("Speaking");
    expect(await badge()).toBe(before);
    await hangUp(page).click();
    expect(await badge()).toBe(before);
    expect(
      await page.evaluate(() => (window as unknown as Host).clawtrateNotifications?.callingTask),
    ).toBeNull();
    // New activity after hang-up must reach the badge while the window is still hidden.
    await page.evaluate((key) => {
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((task) =>
            task.key === key ? { ...task, updatedAt: Date.now() + 1, unread: true } : task,
          ),
        },
      }));
    }, TASK);
    await expect.poll(badge).toBe(before! + 1);
  });

  test("#7243: replies heard behind Settings stay off the badge once the call has ended there", async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&notify=on&engine=on");
    await callOn(page);
    const badge = () => page.evaluate(() => (window as unknown as Host).clawtrateFixture.badge!);
    const before = await badge();
    await page.keyboard.press("ControlOrMeta+,");
    await run(page, 100);
    await expect(page.getByTestId("settings")).toBeVisible();
    const replied = (later: number) =>
      page.evaluate(
        ({ key, later }) =>
          (window as unknown as Host).clawtrateFixture.setState((state) => ({
            ...state,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map((task) =>
                task.key === key ? { ...task, updatedAt: Date.now() + later, unread: true } : task,
              ),
            },
          })),
        { key: TASK, later },
      );
    await replied(1);
    await run(page, 100);
    expect(await badge()).toBe(before);
    await endInRecord(page, "disconnected");
    await run(page, 100);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as Host).clawtrateNotifications?.callingTask),
      )
      .toBeNull();
    expect(await badge()).toBe(before);
    // What comes after the call is news.
    await replied(1_000);
    await expect.poll(badge).toBe(before + 1);
  });

  test("#3535: a message typed during the call stays an ordinary message, and its reply isn't read aloud", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    await field(page).fill("Typed during the call");
    await composer(page).getByTestId("send").click();
    await run(page, 3_000);
    await expect(page.locator(".turn").filter({ hasText: "Typed during the call" })).toHaveCount(1);
    expect((await sent(page)).filter((each) => each.type === "sendSpoken")).toEqual([]);
    expect((await voice(page)).spoken).toEqual([]);
    await expect(state(page)).toContainText("Listening");
  });
});

test("#3535: every key and control on the composer's row during a call, and what one press writes", async ({
  page,
}) => {
  await open(page, "&calls=history&callspeech=on&speech=words");
  await callOn(page);
  const writes = () =>
    sent(page, ["startCall", "endCall", "sendSpoken", "heard", "sendMessage", "stopRun"]);
  const after = async (press: () => Promise<void>) => {
    const before = (await writes()).length;
    await press();
    await run(page, 100);
    return (await writes()).slice(before).map((each) => each.type);
  };
  // Dictate is not offered while the call has the microphone.
  await expect(dictate(page)).toHaveCount(0);
  // Call: a nudge, nothing written.
  expect(await after(() => callButton(page).click())).toEqual([]);
  // Transcript and Mute: nothing written.
  expect(
    await after(() => strip(page).getByRole("button", { name: "Transcript" }).click()),
  ).toEqual([]);
  expect(await after(() => page.keyboard.press("Escape"))).toEqual([]);
  await expect(sheet(page)).toHaveCount(0);
  expect(await after(() => mute(page).click())).toEqual([]);
  expect(await after(() => mute(page).click())).toEqual([]);
  // Esc in the field: the call goes on.
  await field(page).focus();
  expect(await after(() => page.keyboard.press("Escape"))).toEqual([]);
  await expect(strip(page)).toBeVisible();
  // A typed message: one ordinary send.
  await field(page).fill("Noted in writing");
  expect(await after(() => page.keyboard.press("ControlOrMeta+Enter"))).toEqual(["sendMessage"]);
  // Hang up: one endCall.
  expect(await after(() => hangUp(page).click())).toEqual(["endCall"]);
});

async function renameBot(page: Page, name: string) {
  await page.evaluate((name) => {
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, name } : bot)),
    }));
  }, name);
}

async function checkCallName(page: Page, name: string) {
  await expect(strip(page)).toHaveAccessibleName(`Call with ${name}`);
  await expect(strip(page).locator(".call-name")).toHaveText(name);
  await expect(hears(page)).toContainText(name);
  for (const label of [strip(page).locator(".call-name"), hears(page)]) {
    const fits = await label.evaluate((el) => {
      const style = getComputedStyle(el);
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      return (
        Math.round(el.getBoundingClientRect().height - padding) <=
        Math.round(2 * parseFloat(style.lineHeight))
      );
    });
    expect(fits).toBe(true);
  }
  for (const button of [
    strip(page).getByRole("button", { name: "Transcript" }),
    mute(page),
    hangUp(page),
  ]) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click({ trial: true });
  }
}

for (const size of [PHONE, WIDE]) {
  test.describe(`the microphone line at ${size.width}`, () => {
    test.use(contextFor(size));
    test("#3570: only the visible name is shortened after 40 whole characters, listening and muted", async ({
      page,
    }) => {
      await open(page);
      await callOn(page);
      const padding = await hears(page).evaluate((el) => getComputedStyle(el).paddingInline);
      const forty = "Willow Creek Mountain Weather Watch Team";
      const prefix = "a".repeat(39);
      for (const [name, shown] of [
        [forty, forty],
        [forty + "s", forty + "…"],
        [forty.repeat(2), forty + "…"],
        ["W".repeat(39), "W".repeat(39)],
        ["W".repeat(40), "W".repeat(40)],
        ["W".repeat(80), "W".repeat(40) + "…"],
        [prefix + "👩🏽‍🚀b", prefix + "👩🏽‍🚀…"],
        [prefix + "e\u0301", prefix + "e\u0301"],
        [prefix + "e\u0301b", prefix + "e\u0301…"],
        [prefix + " b", prefix + "…"],
      ] as const) {
        await renameBot(page, name);
        for (const muted of [false, true]) {
          if (muted) await mute(page).click();
          const sentence = (bot: string) =>
            muted ? `You're muted · ${bot} waits for you` : `Mic on · only ${bot} hears you`;
          const visible = hears(page).locator(".call-hears-text");
          await expect(visible).toHaveText(sentence(shown));
          const clipped = await visible.evaluate((el) => el.scrollHeight > el.clientHeight);
          if (clipped || name !== shown)
            await expect(hears(page)).toHaveAttribute("title", sentence(name));
          else await expect(hears(page)).not.toHaveAttribute("title");
          expect(await hears(page).ariaSnapshot()).toContain(sentence(name));
          await expect(hears(page)).toHaveCSS("padding-inline", padding);
          if (size.phone && shown.startsWith("W".repeat(40))) {
            // At the usual padding, forty wide letters can push the last words past two lines.
            const lines = await visible.evaluate((el) =>
              Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
            );
            expect(lines).toBe(2);
          } else {
            expect(await visible.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
          }
        }
        await mute(page).click();
        await run(page, 200);
      }
    });
  });
}

for (const size of [PHONE, SIZES.find((each) => each.width === 800)!, WIDE]) {
  test.describe(`the call strip at ${size.width}`, () => {
    test.use(contextFor(size));
    test("#3566: messages fade in below the microphone line and scroll into full view as the strip wraps", async ({
      page,
    }) => {
      await open(page);
      const chat = page.getByTestId("transcript");
      const mask = () => chat.evaluate((el) => getComputedStyle(el).maskImage);
      const original = await mask();
      await callOn(page);
      const message = chat.locator(".bubble").filter({ hasText: "Is the archive disk still" });
      let gap: number | undefined;
      // The name field allows 40 characters. A bot can give itself an 80-character name.
      for (const name of ["Otto", "W".repeat(40), "W".repeat(80)]) {
        await renameBot(page, name);
        for (const muted of [false, true]) {
          if (muted) await mute(page).click();
          await expect(hears(page).locator("span:not([aria-hidden])")).toHaveText(
            muted ? `You're muted · ${name} waits for you` : `Mic on · only ${name} hears you`,
          );
          const band = await message.evaluate(async (bubble) => {
            // Text can change before the browser delivers the new layout to resize observers.
            const stack = document.querySelector(".call-top")!;
            await new Promise<void>((resolve) => {
              const resize = new ResizeObserver(() => {
                resize.disconnect();
                resolve();
              });
              resize.observe(stack);
            });
            const chat = bubble.closest(".transcript")!;
            const view = chat.getBoundingClientRect();
            // At the start of the chat, scroll padding alone cannot move the first message down.
            const first = chat.querySelector(".bubble")!;
            first.scrollIntoView({ block: "start", behavior: "instant" });
            const firstTop = first.getBoundingClientRect().top - view.top;
            bubble.scrollIntoView({ block: "start", behavior: "instant" });
            const style = getComputedStyle(chat);
            const stops = [...style.maskImage.matchAll(/([\d.]+)px/g)].map((m) => Number(m[1]));
            const bottom = stack.querySelector(".call-hears")!.getBoundingClientRect().bottom;
            const box = bubble.getBoundingClientRect();
            return {
              firstTop,
              gap: stops[0]! - Math.round(bottom - view.top),
              clear: stops.at(-1)!,
              padding: Number.parseFloat(style.scrollPaddingTop),
              top: Math.round(box.top - view.top),
              fits: box.bottom <= view.bottom,
            };
          });
          expect(band.gap).toBeGreaterThan(0);
          gap ??= band.gap;
          expect(band.gap).toBe(gap);
          expect(band.padding).toBe(band.clear);
          expect(band.top).toBe(Math.round(band.clear));
          expect(band.fits).toBe(true);
          expect(band.firstTop).toBeGreaterThanOrEqual(band.clear - 1);
        }
        await mute(page).click();
        await run(page, 200);
      }
      // Measure the message on screen. Releasing the space above the first message
      // changes the scroll offset even when the reader stays on exactly the same line.
      const place = () => message.evaluate((el) => el.getBoundingClientRect().top);
      const before = await place();
      await hangUp(page).click();
      await expect(strip(page)).toHaveCount(0);
      expect(await mask()).toBe(original);
      expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
    });
  });
}

test.describe("at phone width", () => {
  test.use(contextFor(PHONE, "dark"));
  for (const atEnd of [true, false]) {
    test(`#3566: when the microphone line wraps, the chat ${atEnd ? "keeps following the end" : "keeps the line being read"}`, async ({
      page,
    }) => {
      await open(page);
      await callOn(page);
      const chat = page.getByTestId("transcript");
      const message = chat.locator(".bubble").filter({ hasText: "Is the archive disk still" });
      if (!atEnd) {
        await message.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await expect(
          page.getByRole("button", { name: "Jump to latest", exact: true }),
        ).toBeVisible();
      }
      const place = () =>
        atEnd
          ? chat.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
          : message.evaluate((el) => el.getBoundingClientRect().top);
      const before = atEnd ? 0 : await place();
      const edge = () =>
        chat.evaluate((el) => Number.parseFloat(getComputedStyle(el).scrollPaddingTop));
      const short = await edge();
      await renameBot(page, "W".repeat(80));
      await expect.poll(edge).toBeGreaterThan(short);
      await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
    });
  }

  test("#3570: clipped names and microphone words have their full tooltips until the chat widens", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    const label = strip(page).locator(".call-name");
    await expect(label).not.toHaveAttribute("title");
    await expect(hears(page)).not.toHaveAttribute("title");
    // Stay under the shortening threshold and force both lines to clip even with fallback fonts.
    await page.setViewportSize({ width: 320, height: PHONE.height });
    const name = "W".repeat(40);
    await renameBot(page, name);
    await expect(label).toHaveText(name);
    for (const text of [label, hears(page).locator(".call-hears-text")]) {
      expect(await text.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    }
    await expect(label).toHaveAttribute("title", name);
    await expect(hears(page)).toHaveAttribute("title", `Mic on · only ${name} hears you`);
    await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
    await expect(label).not.toHaveAttribute("title");
    await expect(hears(page)).not.toHaveAttribute("title");
  });

  test("#3570: the bot name and mic line fit two lines each and the controls stay usable throughout a call", async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    const longest = "W".repeat(80);
    for (const name of ["W".repeat(40), "天気".repeat(40), longest]) {
      await renameBot(page, name);
      await checkCallName(page, name);
      await mute(page).click();
      await expect(hears(page)).toContainText("You're muted");
      await checkCallName(page, name);
      await mute(page).click();
      await run(page, 200);
      expect((await listener(page)).microphoneOn).toBe(true);
    }
    expect(await say(page)).toBe(true);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText("is working");
    await checkCallName(page, longest);
    await run(page, WORK_MS + 100);
    await expect(state(page)).toContainText("Speaking");
    await checkCallName(page, longest);
    await hangUp(page).click();
    await expect(line(page)).toHaveText(ENDED);
  });

  test("#3535: the longest bot name, a long subject and a long voice stay inside the strip, the sheet and the row", async ({
    page,
  }) => {
    const key = "agent:quartermaster:errands";
    await open(
      page,
      "&calls=history&callspeech=on",
      `scene=main&bot=quartermaster&task=${key}&panel=closed&access=admin`,
    );
    const inside = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    const longest = "W".repeat(80);
    await page.evaluate((name) => {
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === "quartermaster" ? { ...bot, name } : bot)),
      }));
    }, longest);
    await callButton(page).click();
    await expect(page.getByTestId("call-calling")).toContainText(longest);
    expect(await inside(".call-calling")).toBe(true);
    await run(page, 200);
    await say(page);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText(longest);
    expect(await inside(".call-strip")).toBe(true);
    expect(await inside(".call-top")).toBe(true);
    await strip(page).getByRole("button", { name: "Transcript" }).click();
    await run(page, WORK_MS + 100);
    await expect(sheet(page)).toContainText(longest);
    expect(await inside(".call-sheet-body")).toBe(true);
    expect(await inside(".call-sheet")).toBe(true);
    await page.keyboard.press("Escape");
    // A past call with a long subject and voice, folded into its row.
    await hangUp(page).click();
    await page.evaluate((key) => {
      (window as unknown as Host).clawtrateFixture.setState((state) => {
        const held = state.transcripts[key]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...held,
              calls: held.calls!.map((each) => ({
                ...each,
                subject: "S".repeat(60),
                voice: "W".repeat(100),
              })),
            },
          },
        };
      });
    }, key);
    const row = page.locator('[data-testid="call-row"][data-call^="fixture-call-"]');
    await row.locator(".call-row-toggle").click();
    expect(
      await inside('[data-testid="call-row"][data-call^="fixture-call-"] .call-row-pill'),
    ).toBe(true);
    expect(
      await inside('[data-testid="call-row"][data-call^="fixture-call-"] .call-row-body'),
    ).toBe(true);
    const box = await row.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);
  });
});

for (const rate of [6, 30]) {
  test.describe(`at ${rate}x CPU throttle`, () => {
    test.slow(rate === 30, "drawn at 30x CPU throttle");
    test("#3535: a call from Call to Hang up, driven by the page clock alone", async ({ page }) => {
      // Load the fixture first. Throttle every interaction from Call through Hang up.
      await open(page);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await callOn(page);
      await callButton(page).click();
      await expect(hangUp(page)).toBeFocused();
      await run(page, 500);
      await toSpeaking(page);
      await run(page, 350);
      await expect(page.getByTestId("call-face")).toHaveAttribute("style", /scale/);
      await strip(page).getByRole("button", { name: "Transcript" }).click();
      await expect(sheet(page)).toContainText(REPLY);
      await page.keyboard.press("Escape");
      await run(page, readMs(REPLY));
      await expect(state(page)).toContainText("Listening");
      await mute(page).click();
      await expect(hears(page)).toHaveText("You're muted · Otto waits for you");
      await hangUp(page).click();
      await expect(line(page)).toHaveText(ENDED);
      expect((await sent(page)).map((each) => each.type)).toEqual([
        "startCall",
        "sendSpoken",
        "endCall",
      ]);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });
  });
}

test("#3535: Dictate keeps the microphone until it closes, including from a past call's row", async ({
  page,
}) => {
  await open(page);
  const row = page.locator('[data-testid="call-row"][data-call="call-subject"]');
  await row.locator(".call-row-toggle").click();
  const again = row.getByRole("button", { name: "Call again" });
  await expect(again).toBeEnabled();
  await dictate(page).click();
  await run(page, 200);
  await expect(page.getByTestId("dictation")).toBeVisible();
  await expect(again).toBeDisabled();
  await again.click({ force: true });
  await run(page, 200);
  expect(await listener(page)).toMatchObject({ listens: 1, microphoneOn: true });
  expect(await sent(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(again).toBeEnabled();
});

test("#3535: losing the connection while Calling cancels even before a record exists", async ({
  page,
}) => {
  await open(page);
  await callButton(page).click();
  await expect(page.getByTestId("call-calling")).toBeVisible();
  await connect(page, { status: "reconnecting" });
  await run(page, 300);
  expect(await listener(page)).toMatchObject({ microphoneOn: false, cancels: 1 });
  expect(await sent(page)).toEqual([]);
  await expect(line(page)).toHaveText(DROPPED);
  await expect(callButton(page)).toBeDisabled();
  await expect(callButton(page)).not.toHaveAttribute("title");
});

test("#3535: Hang up on the Calling card cancels before ready, without starting a call", async ({
  page,
}) => {
  await open(page);
  await callButton(page).click();
  await page.getByTestId("call-calling").getByRole("button", { name: "Hang up" }).click();
  await run(page, 300);
  await expect(line(page)).toHaveText(ENDED);
  expect(await sent(page)).toEqual([]);
  expect(await listener(page)).toMatchObject({ cancels: 1, microphoneOn: false });
});

test("#3535: the live row opens the sheet and the strip buttons follow one another by Tab", async ({
  page,
}) => {
  await open(page);
  await callOn(page);
  await page.getByRole("button", { name: "On a call with Otto. Live transcript" }).click();
  await expect(sheet(page)).toBeVisible();
  await say(page);
  await run(page, 500);
  await expect(sheet(page).getByTestId("call-hearing")).toContainText("How much");
  await page.keyboard.press("Escape");
  await expect(strip(page).getByRole("button", { name: "Transcript" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(mute(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(hangUp(page)).toBeFocused();
  expect((await sent(page)).map((each) => each.type)).toEqual(["startCall"]);
});

for (const key of ["ControlOrMeta+.", "Stop"]) {
  test(`#3535: ${key} during a call stops just the run, and the send mode and Attach write nothing`, async ({
    page,
  }) => {
    await open(page, "&calls=history&callspeech=on&callbot=silent");
    await callOn(page);
    await say(page);
    await run(page, SAY_MS + 50);
    await expect(state(page)).toContainText("working");
    const choose = page.waitForEvent("filechooser");
    await composer(page).getByRole("button", { name: "Attach files" }).click();
    await (await choose).setFiles([]);
    await field(page).fill("Next");
    await composer(page)
      .getByRole("button", { name: /How to send/ })
      .click();
    await expect(page.getByRole("menu", { name: "How to send" })).toBeVisible();
    await page.keyboard.press("Escape");
    const writes = () => sent(page, ["stopRun", "sendMessage", "endCall", "sendSpoken"]);
    expect((await writes()).map((each) => each.type)).toEqual(["sendSpoken"]);
    if (key === "Stop") await composer(page).getByTestId("stop").click();
    else await page.keyboard.press(key);
    await run(page, WORK_MS + 100);
    expect((await writes()).map((each) => each.type)).toEqual(["sendSpoken", "stopRun"]);
    await expect(state(page)).toContainText("Listening");
    await expect(field(page)).toHaveValue("Next");
  });
}

test("#3535: the page chip can be removed while the call controls stay within reach over a file", async ({
  page,
}) => {
  await open(
    page,
    "&calls=history&callspeech=on",
    SCENE.replace("scene=main", "scene=artifact-pane"),
  );
  await callOn(page);
  const file = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("reviews-draft.pdf", { exact: true }) })
    .locator(".bot-file-open");
  await file.click();
  await run(page, 500);
  await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-state", "content");
  await page.getByTestId("artifact-wide").click();
  await run(page, 500);
  await expect(page.getByTestId("page-chip")).toHaveText("Page 1");
  await page.getByRole("button", { name: "Remove Page 1" }).click();
  await expect(page.getByTestId("page-chip")).toHaveCount(0);
  expect(await sent(page, ["sendMessage", "endCall", "sendSpoken"])).toEqual([]);
  const longName = "W".repeat(80);
  await renameBot(page, longName);
  await checkCallName(page, longName);
  await expect(hangUp(page)).toBeVisible();
  await hangUp(page).click({ timeout: 3000 });
  await expect(line(page)).toHaveText(ENDED);
});

test("#3535: Enter sends one ordinary message during a call", async ({ page }) => {
  await open(page);
  await callOn(page);
  await field(page).fill("Typed in the chat");
  await page.keyboard.press("Enter");
  await run(page, 100);
  expect(
    (await sent(page, ["sendMessage", "endCall", "sendSpoken"])).map((each) => each.type),
  ).toEqual(["sendMessage"]);
});

test("#3535: reduced motion holds the meter and face still and skips the nudge", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await callOn(page);
  await toSpeaking(page);
  const meter = page.getByTestId("call-meter");
  await expect(meter).toHaveAttribute("data-still", "true");
  const levels = () =>
    meter.locator("span").evaluateAll((bars) => bars.map((bar) => bar.getAttribute("style")));
  const before = await levels();
  await run(page, 600);
  expect(await levels()).toEqual(before);
  await expect(page.getByTestId("call-face")).toHaveCSS("transform", "none");
  await callButton(page).click();
  await expect(hangUp(page)).toBeFocused();
  await expect(strip(page)).toHaveCSS("animation-name", "none");
});

test("#3535: Dictate alone offers neither Call nor Call again on a past row", async ({ page }) => {
  await open(page, "&calls=history&speech=words");
  await expect(dictate(page)).toBeVisible();
  await expect(callButton(page)).toHaveCount(0);
  await page.locator('[data-call="call-subject"] .call-row-toggle').click();
  await expect(page.getByRole("button", { name: "Call again" })).toHaveCount(0);
});

for (const phase of ["listening", "working"]) {
  test(`#3535: Escape in the empty field closes only the transcript while ${phase}`, async ({
    page,
  }) => {
    await open(page);
    await callOn(page);
    if (phase === "working") {
      await say(page);
      await run(page, SAY_MS + 50);
      await expect(state(page)).toContainText("Otto is working");
    }
    await strip(page).getByRole("button", { name: "Transcript" }).click();
    await expect(sheet(page)).toBeVisible();
    await field(page).click();
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await run(page, 100);
    expect(await sent(page, ["stopRun", "endCall"])).toEqual([]);
    await expect(sheet(page)).toHaveCount(0);
    await expect(strip(page)).toHaveAttribute("data-phase", phase);
    if (phase === "working") {
      await field(page).press("Escape");
      expect(await sent(page, ["stopRun"])).toHaveLength(1);
    }
  });
}

for (const words of ["constructor", "Testing"]) {
  test(`#3535: the scripted voice reads the default reply to “${words}”`, async ({ page }) => {
    await open(page);
    await callOn(page);
    expect(await say(page, words)).toBe(true);
    await run(page, 240 + 600 + WORK_MS + 100);
    expect((await voice(page)).spoken).toEqual(["Okay."]);
  });
}

for (const onCall of [true, false]) {
  for (const activity of ["running", "queued", "done", "failed", "question", "approval"] as const) {
    test(`#3535: the hidden window's badge for ${activity} ${onCall ? "during and after a call" : "without a call"}`, async ({
      page,
    }) => {
      await open(page, "&calls=history&callspeech=on&notify=on&engine=on");
      if (onCall) await callOn(page);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await run(page, 100);
      const badge = () => page.evaluate(() => (window as unknown as Host).clawtrateFixture.badge!);
      const before = await badge();
      await page.evaluate(
        ({ key, activity }) => {
          const change =
            activity === "approval" || activity === "question"
              ? { status: "waiting" as const, waitingFor: activity }
              : { status: activity };
          (window as unknown as Host).clawtrateFixture.setState((state) => ({
            ...state,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map((task) =>
                task.key === key
                  ? { ...task, ...change, updatedAt: Date.now() + 1, unread: true }
                  : task,
              ),
            },
          }));
        },
        { key: TASK, activity },
      );
      await run(page, 100);
      const expected =
        onCall && ["running", "queued", "done"].includes(activity) ? before : before + 1;
      expect.soft(await badge()).toBe(expected);
      if (onCall) {
        await hangUp(page).click();
        await run(page, 100);
        expect(await badge()).toBe(expected);
      }
    });
  }
}

test("#3535: Escape closes the send menu above the transcript before the sheet", async ({
  page,
}) => {
  await open(page);
  await callOn(page);
  await say(page);
  await run(page, SAY_MS + 50);
  await expect(state(page)).toContainText("working");
  await strip(page).getByRole("button", { name: "Transcript" }).click();
  await field(page).fill("Next");
  await composer(page)
    .getByRole("button", { name: /How to send/ })
    .click();
  const menu = page.getByRole("menu", { name: "How to send" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Next");
  expect(await sent(page, ["stopRun", "endCall"])).toEqual([]);
});

// The records of each state of a call, wide and at phone width, dark and light: on, reading a reply,
// with a question open, muted, ended with its row in the chat, and the microphone refused with the field still there to type in.
for (const theme of THEMES)
  for (const size of [WIDE, PHONE])
    test.describe(`a call's states, ${theme} at ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const name = (what: string) => `call-${what}-${theme}-${size.name}.png`;
      const shoot = async (page: Page, what: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(name(what));
      };

      test(`#3878: a call on, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, undefined, SCENE, theme);
        await callOn(page);
        await expect(dictate(page)).toHaveCount(0);
        await shoot(page, "on");
      });

      test(`#3878: a call muted, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, undefined, SCENE, theme);
        await callOn(page);
        await mute(page).click();
        await expect(hears(page)).toHaveText("You're muted · Otto waits for you");
        await shoot(page, "muted");
      });

      test(`#3665: a call reading a reply aloud, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, undefined, SCENE, theme);
        await callOn(page);
        await toSpeaking(page);
        await expect(hears(page)).toHaveText("Not listening · Otto is answering");
        await expect(page.getByRole("button", { name: "Stop reading" })).toBeInViewport({
          ratio: 1,
        });
        await shoot(page, "speaking");
      });

      test(`#3665: a call with a question open, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, undefined, QUESTION, theme);
        await callButton(page).click();
        await run(page, 200);
        await expect(state(page)).toContainText("Waiting for you");
        await expect(hears(page)).toHaveText("Not listening · answer on the card");
        expect(await listener(page)).toMatchObject({ microphoneOn: false });
        const question = page.getByTestId("question-card");
        await expect(question).toBeVisible();
        // The call clock is paused. Show the question once its choices are available.
        await run(page, STILL_MS);
        await expect(question.getByRole("group").getByRole("button").first()).toBeEnabled();
        await shoot(page, "asking");
      });

      // Its words are checked with Unmute above: pictures only.
      test(`#3665: the microphone on its way, at the start and after Unmute, ${theme}, ${size.name}`, async ({
        page,
      }) => {
        await open(page, undefined, SCENE, theme);
        await callButton(page).click();
        await page.mouse.move(0, 0);
        await expect(page.getByTestId("call-calling")).toContainText("Turning the microphone on…");
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(name("starting"));
        await run(page, 200);
        await mute(page).click();
        await mute(page).click();
        await page.mouse.move(0, 0);
        await expect(hears(page)).toHaveText("Turning the microphone on…");
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(name("unmuting"));
      });

      // The same words as muted, but for the line: a picture only. The turn's end, and the line
      // going back to "waits for you", is checked on a real engine (e2e-engine/call-turns.spec.ts).
      test(`#3878: a call muted while Otto works on a typed message, ${theme}, ${size.name}`, async ({
        page,
      }) => {
        await open(page, undefined, SCENE, theme);
        await callOn(page);
        await mute(page).click();
        await field(page).fill("Typed while muted");
        await composer(page).getByTestId("send").click();
        await run(page, 200);
        await expect(composer(page).getByRole("button", { name: "Stop Otto" })).toBeVisible();
        await expect(state(page)).toContainText("Muted");
        await expect(hears(page)).toHaveText("You're muted · Otto can still answer");
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(name("muted-working"));
      });

      test(`#3878: a call ended, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, undefined, SCENE, theme);
        await callOn(page);
        await toSpeaking(page);
        await run(page, readMs(REPLY));
        await expect(state(page)).toContainText("Listening");
        await hangUp(page).click();
        await expect(line(page)).toHaveText(ENDED);
        await expect(dictate(page)).toBeVisible();
        await shoot(page, "ended");
      });

      test(`#3878: a call with the microphone refused, ${theme}, ${size.name}`, async ({
        page,
      }) => {
        await open(page, "&calls=history&callspeech=refused", SCENE, theme);
        await callButton(page).click();
        await run(page, 200);
        await expect(page.getByTestId("dictation-line")).toHaveText(
          "Clawtrate can’t use the microphone.",
        );
        await expect(strip(page)).toHaveCount(0);
        await expect(field(page)).toBeEditable();
        await shoot(page, "refused");
      });
    });
