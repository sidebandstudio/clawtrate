// A recording playing as the pane moves to another gateway (#1623, F-634): it closes with the
// change, kept for the gateway it played on only, and a recording paused on the next gateway
// reopens there where it was paused; one closed while its gateway reconnects reopens where it
// closed once that gateway is back. No picture: nothing on screen is new. The scene is
// apps/desktop/src/fixture/bot-kinds.ts, all of it made up; the other gateway is the fixture's
// own connection, pointed elsewhere.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
test.use(contextFor(WIDE, "dark"));

type Fixture = {
  clawtrateFixture: {
    getState(): { connection: { gatewayId: string | null } };
    setState(change: (state: { connection: object }) => object): void;
  };
};

const open = (page: Page) =>
  openFixture(page, `scene=artifact-kinds&${OTTO_DISK}&panel=closed`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-tone.wav", { exact: true }) })
    .locator(".bot-file-open");
const tone = (page: Page) => reader(page).locator("audio");
const now = (page: Page) =>
  tone(page).evaluate((media: HTMLMediaElement) => ({
    at: media.currentTime,
    paused: media.paused,
    shown: getComputedStyle(media).visibility !== "hidden",
  }));

/** The recording opened from its row in the conversation, once its player has its length. */
async function opened(page: Page) {
  await opener(page).scrollIntoViewIfNeeded();
  await opener(page).click();
  await expect(reader(page)).toHaveAttribute("data-body", "audio");
  await expect
    .poll(() => tone(page).evaluate((media: HTMLMediaElement) => media.readyState), {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(1);
}

/** Played a little from `from`: paused there with `pause`, still playing without. */
const play = (page: Page, from: number, pause: boolean) =>
  tone(page).evaluate(
    async (media: HTMLMediaElement, [from, pause]) => {
      media.currentTime = from;
      await media.play();
      // play() settles before the clock moves, and a loaded runner can take longer than any fixed
      // wait to start the audio, so wait until it has.
      await new Promise<void>((done) => {
        const moved = () => {
          if (media.currentTime > from) done();
        };
        media.addEventListener("timeupdate", moved);
        moved();
      });
      if (pause) media.pause();
      return media.currentTime;
    },
    [from, pause] as const,
  );

const gatewayId = (page: Page) =>
  page.evaluate(
    () => (window as unknown as Fixture).clawtrateFixture.getState().connection.gatewayId,
  );
/** Point the connection at a gateway as the host would: its identity, null while unknown. */
const pointAt = (page: Page, id: string | null) =>
  page.evaluate((id) => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: id },
    }));
  }, id);

test("F-634: a recording playing as the pane moves to another gateway shows nothing there, and one paused there reopens where it was paused", async ({
  page,
}) => {
  await open(page);
  await opened(page);
  expect(await play(page, 0.4, false)).toBeGreaterThan(0.4);
  // Another gateway: the player closes as the file goes.
  await pointAt(page, "gateway-elsewhere");
  await expect(reader(page)).toHaveCount(0);
  // The same file on it opens at its start.
  await opened(page);
  await expect.poll(() => now(page)).toEqual({ at: 0, paused: true, shown: true });
  const paused = await play(page, 0.7, true);
  await reader(page).getByRole("button", { name: /^Back/ }).first().click();
  await expect(reader(page)).toHaveCount(0);
  await opened(page);
  await expect.poll(() => now(page)).toEqual({ at: paused, paused: true, shown: true });
});

test("F-634: a recording closed while its gateway reconnects reopens where it closed once that gateway is back", async ({
  page,
}) => {
  await open(page);
  const first = await gatewayId(page);
  await opened(page);
  expect(await play(page, 0.4, false)).toBeGreaterThan(0.4);
  // Its identity not known yet: the player closes, playing.
  await pointAt(page, null);
  await expect(reader(page)).toHaveCount(0);
  await pointAt(page, first);
  await opened(page);
  await expect.poll(() => now(page).then((state) => state.shown)).toBe(true);
  const closed = await now(page);
  expect(closed.paused).toBe(true);
  expect(closed.at).toBeGreaterThan(0.4);
});
