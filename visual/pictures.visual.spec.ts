// A picture a bot made, in the conversation (F-535): it matches its baseline at
// 1440 and phone width in both themes, loaded and failed, and it is drawn only
// from what the host read. The scene is the task's events as the engine stores
// them (apps/desktop/src/fixture/pictures.ts); the live check, on the engine, is
// e2e-engine/handed-files.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const ALT = "A picture the bot handed over";

const open = (page: Page, scene: string, theme: "light" | "dark") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
const picture = (page: Page) => page.getByTestId("picture");
/** The gateway the page drew its pictures from, as a read is held to it. */
const drawnOn = (page: Page) =>
  page.evaluate(() => {
    const { connection } = (
      window as unknown as {
        clawtrateFixture: {
          getState(): { connection: { gatewayId: string | null; target: number } };
        };
      }
    ).clawtrateFixture.getState();
    return { gatewayId: connection.gatewayId, target: connection.target };
  });
const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
    ).clawtrateFixture.sent.filter((command) => command.type === "readChatPicture"),
  );

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`pictures ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      const scenes = ["pictures", "pictures-failed", "pictures-message"];
      for (const scene of scenes) {
        test(`F-535: ${scene} matches its baseline`, async ({ page }) => {
          await open(page, scene, theme);
          await expect(picture(page)).toHaveAttribute(
            "data-state",
            scene === "pictures-failed" ? "failed" : "shown",
          );
          if (scene !== "pictures-failed")
            await expect
              .poll(() =>
                picture(page)
                  .getByRole("img")
                  .evaluate((img: HTMLImageElement) => img.complete),
              )
              .toBe(true);
          await picture(page).scrollIntoViewIfNeeded();
          await settle(page);
          await expect(page).toHaveScreenshot(`pictures-${scene}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

test.describe("a picture the bot drew", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-535: a table the bot drew with code as a PNG and handed over is drawn in the chat as a picture", async ({
    page,
  }) => {
    await open(page, "pictures-drawn", "dark");
    await expect(picture(page)).toHaveAttribute("data-state", "shown");
    await expect
      .poll(() =>
        picture(page)
          .getByRole("img")
          .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 640),
      )
      .toBe(true);
    await expect(page.getByText("Here it is as a picture.")).toBeVisible();
    await picture(page).scrollIntoViewIfNeeded();
    await settle(page);
    await expect(page).toHaveScreenshot("pictures-pictures-drawn-dark-1440.png");
  });
});

test.describe("pictures behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-535: the picture is drawn under the message that handed it over, from the host's read", async ({
    page,
  }) => {
    await open(page, "pictures", "dark");
    const turn = page
      .getByTestId("transcript-turn")
      .filter({ hasText: "Here is the picture you asked for." });
    const img = turn.getByRole("img", { name: ALT });
    await expect(img).toBeVisible();
    expect(await img.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(256);
    expect(await img.getAttribute("src")).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    expect(await sent(page)).toEqual([
      {
        type: "readChatPicture",
        key: "agent:otto:disk-space",
        artifactId: "artifact_managed_image_2de197ca-510c-4299-bd7a-ded7fe92de0c",
        stamp: await drawnOn(page),
      },
    ]);
    // The message that asked for it shows no picture.
    await expect(
      page
        .getByTestId("transcript-turn")
        .filter({ hasText: "I asked for the picture" })
        .getByTestId("picture"),
    ).toHaveCount(0);
  });

  test("F-535: a picture sent with the message tool is drawn under that message's bubble, before the bot's next words, once", async ({
    page,
  }) => {
    await open(page, "pictures-message", "dark");
    const turn = page.getByTestId("transcript-turn").filter({ hasText: "Here is the picture." });
    const img = turn.getByRole("img", { name: "A picture the bot handed over" });
    await expect(img).toBeVisible();
    await expect(turn.getByTestId("picture")).toHaveCount(1);
    // Under the message's bubble, and above the line the bot said after sending it.
    const bubble = (await turn.getByText("Here is the picture.").boundingBox())!;
    const shown = (await img.boundingBox())!;
    const after = (await page.getByText("It fits the top of the newsletter.").boundingBox())!;
    expect(shown.y).toBeGreaterThan(bubble.y);
    expect(shown.y + shown.height).toBeLessThan(after.y);
    expect(await sent(page)).toEqual([
      {
        type: "readChatPicture",
        key: "agent:otto:disk-space",
        artifactId: "artifact_managed_image_fbabd0fe-ab39-4db6-88ba-6bb4bb348ea3",
        stamp: await drawnOn(page),
      },
    ]);
  });

  test("F-535 #1903: a failed picture keeps the reason behind the info button and Try again shows it", async ({
    page,
  }) => {
    await open(page, "pictures-failed", "dark");
    const alert = picture(page).getByRole("alert");
    await expect(alert).toHaveCSS("text-align", "left");
    await expect(alert).toHaveText(/^The picture didn't load\.\s*Try again$/, {
      useInnerText: true,
    });
    const reason = alert.getByText("The gateway refused this picture's download ticket.");
    await expect(reason).toBeHidden();
    await alert.getByRole("button", { name: "About this picture" }).click();
    await expect(reason).toBeVisible();
    await expect(page.getByRole("img", { name: ALT })).toHaveCount(0);
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("img", { name: ALT })).toBeVisible();
    expect(await sent(page)).toHaveLength(2);
  });

  test("#1903: the engine's usual picture error appears once, without an empty explanation", async ({
    page,
  }) => {
    await open(page, "pictures-failed", "dark");
    const alert = picture(page).getByRole("alert");
    await expect(alert).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = async (command) =>
        command.type === "readChatPicture"
          ? { status: "failed", message: "The picture didn't load." }
          : invoke(command);
    });
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(alert).toHaveText("The picture didn't load.Try again");
    await expect(alert.getByRole("button")).toHaveCount(1);
  });
});
