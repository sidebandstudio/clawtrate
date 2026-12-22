import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  picture,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";

const states = [
  "not-checked",
  "checking",
  "nothing-newer",
  "offered",
  "downloading",
  "verified",
  "failcheck",
  "nofile",
  "faildl",
  "preferences",
  "storage",
  "history",
  "invalid",
  "unsupported",
  "pending",
  "prior-time",
  "only-nightly",
  "long-host",
  "dev",
  "no-source",
  "no-updater",
  "refused",
  "other-current",
  "nightly-build",
  // F-561: a Beta build numbered with three numbers, and the build's details for both forms:
  // open in short-build and dated-details, closed, as they start, in short-offered.
  "short-build",
  "short-offered",
  "dated-details",
];
const actionable = new Set([
  "offered",
  "downloading",
  "verified",
  "failcheck",
  "nofile",
  "faildl",
  "short-offered",
]);
/** The F-561 states, with one source only. */
const shortStates = new Set(["short-build", "short-offered", "dated-details"]);

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const state of states)
        for (const tracks of ["one", "two"]) {
          if (["pending"].includes(state) && tracks === "one") continue;
          if (
            ["prior-time", "only-nightly", "long-host", "invalid", "unsupported"].includes(state) &&
            tracks === "two"
          )
            continue;
          if ((state === "nightly-build" || shortStates.has(state)) && tracks === "two") continue;
          if (tracks === "one" && ["refused", "other-current"].includes(state)) continue;
          if (tracks === "two" && ["dev", "no-source", "no-updater"].includes(state)) continue;
          const ids = shortStates.has(state) ? "F-231 F-030 F-561" : "F-231 F-030";
          test(`${ids}: Updates ${state} ${tracks} tracks`, async ({ page }) => {
            const query =
              state === "only-nightly"
                ? "not-checked"
                : state === "long-host"
                  ? "not-checked&longhost=1"
                  : state === "prior-time"
                    ? "nothing-newer&lastTrack=nightly"
                    : state === "nightly-build"
                      ? "not-checked&buildTrack=nightly"
                      : state === "short-build"
                        ? "not-checked&buildTrack=nightly&short=1&build=1"
                        : state === "short-offered"
                          ? "offered&buildTrack=nightly&short=1&build=1"
                          : state === "dated-details"
                            ? "not-checked&buildTrack=nightly&build=1"
                            : state === "refused"
                              ? "not-checked&save=failed"
                              : state === "other-current"
                                ? "nothing-newer&track=nightly"
                                : state;
            await openFixture(
              page,
              `scene=main&updates=${query}&tracks=${state === "only-nightly" ? "nightly" : tracks}`,
              theme,
            );
            await showList(page);
            // An offer's button opens its panel; the others open Updates.
            const offer = state === "offered" || state === "short-offered";
            const footer = page.getByRole("button", {
              name: offer ? /^Update available/ : "Open Updates",
            });
            if (actionable.has(state)) {
              await expect(footer).toBeVisible();
              if (state === "offered" && tracks === "two")
                await expect(
                  page.locator(size.phone ? ".rail-top" : ".rail-footer"),
                ).toHaveScreenshot(`updates/footer-${size.name}-${theme}.png`);
              await expect(page.locator(".gateway-pill")).toBeVisible();
              await expect(footer).toHaveCount(1);
              if (size.phone) {
                const box = await footer.boundingBox();
                expect(box?.width).toBeGreaterThanOrEqual(44);
                expect(box?.height).toBeGreaterThanOrEqual(44);
              }
              if (offer) {
                await page.keyboard.press("ControlOrMeta+,");
                await page.getByRole("button", { name: "Updates", exact: true }).click();
              } else await footer.click();
            } else {
              await expect(footer).toHaveCount(0);
              await page.keyboard.press("ControlOrMeta+,");
              await page.getByRole("button", { name: "Updates", exact: true }).click();
            }
            await expect(page.locator(".updates-section")).toBeVisible();
            // F-561: the list's foot shows a three-numbered Beta build's channel beside its
            // number, as the card does; a dated one names Beta itself.
            if (!size.phone && shortStates.has(state))
              await expect(page.getByTestId("settings-version")).toHaveText(
                state === "dated-details" ? "Clawtrate 0.1.0" : "Clawtrate Beta · 0.2.2",
              );
            if (state === "refused") {
              const stable = page.getByRole("radio", { name: "Stable" });
              await stable.focus();
              await page.keyboard.press("ArrowRight");
              await expect(stable).toBeChecked();
              await expect(page.getByRole("group", { name: "Update status" })).toContainText(
                "Couldn't save the track. Stable is still selected.",
              );
            }
            if (state === "short-build" || state === "dated-details")
              // Opened as a person would leave it, with no pointer resting on its summary.
              await page
                .getByTestId("build-details")
                .evaluate((details: HTMLDetailsElement) => (details.open = true));
            await settle(page);
            expect(
              await page
                .locator(
                  ".updates-section dd,.update-status-line,.background-download small,.updates-section .settings-card-title",
                )
                .evaluateAll((rows) => rows.every((row) => row.scrollWidth <= row.clientWidth)),
            ).toBe(true);
            await picture(
              page.getByTestId("settings"),
              `updates/${state}-${tracks}-${size.name}-${theme}.png`,
            );
          });
        }
    });
  }

test("F-231: focusing a track as Updates opens keeps the next arrow key on that track", async ({
  page,
}) => {
  await openFixture(page, "scene=main&updates=not-checked&save=failed&tracks=two", "light");
  await page.keyboard.press("ControlOrMeta+,");
  // Move focus at the first opportunity after the section's controls enter the document.
  await page
    .getByRole("button", { name: "Updates", exact: true })
    .evaluate((button: HTMLButtonElement) => {
      const observer = new MutationObserver(() => {
        const track = document.querySelector<HTMLInputElement>(".updates-section input:checked");
        if (!track) return;
        observer.disconnect();
        track.focus();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      button.click();
    });
  await settle(page);
  await expect(page.getByRole("radio", { name: "Stable" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("group", { name: "Update status" })).toContainText(
    "Couldn't save the track. Stable is still selected.",
  );
});

test("F-231: a build that can't install updates itself says so in a plain line, with no amber or triangle", async ({
  page,
}) => {
  await openFixture(page, "scene=main&updates=checking&tracks=one", "dark");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(page.locator(".updates-plain-note")).toHaveText(
    "This build can't install updates itself.",
  );
  await expect(page.locator('.updates-section [data-tone="warn"]')).toHaveCount(0);
});

test("F-231: background downloads stay off until switched on", async ({ page }) => {
  await openFixture(page, "scene=main&updates=offered", "dark");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  const background = page.getByRole("switch", { name: "Download updates in the background" });
  await expect(background).toHaveAttribute("aria-checked", "false");
  await background.click();
  await expect(background).toHaveAttribute("aria-checked", "true");
  await background.click();
  await expect(background).toHaveAttribute("aria-checked", "false");
});

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  test.describe(size.name, () => {
    test.use(contextFor(size));
    test(`#4317: with background downloads on, a Mac installs while idle until switched off, at ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, "scene=main&updates=offered", "dark");
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      const idle = page.getByRole("switch", { name: "Install while this Mac is idle" });
      await expect(idle).toHaveCount(0);
      await page.getByRole("switch", { name: "Download updates in the background" }).click();
      await expect(idle).toHaveAttribute("aria-checked", "true");
      await expect(idle).toHaveAccessibleDescription(
        "Only when the screen is locked, the Mac has been idle for 10 minutes, and no bot is working or waiting for you.",
      );
      expect(
        await page
          .locator(".idle-install small")
          .evaluate((line) => line.scrollWidth <= line.clientWidth),
      ).toBe(true);
      await picture(page.getByTestId("settings"), `updates/idle-install-${size.name}.png`);
      await idle.click();
      await expect(idle).toHaveAttribute("aria-checked", "false");
    });
  });

test("F-030: opens Updates from the footer and keeps keyboard focus on the chosen track", async ({
  page,
}) => {
  await openFixture(page, "scene=main&updates=failcheck", "light");
  const entry = page.getByRole("button", { name: "Open Updates" });
  await entry.click();
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  await entry.click();
  const group = page.getByRole("radiogroup", { name: "Update track" });
  await group.getByRole("radio", { name: "Stable" }).focus();
  // The update's own row, with Try again, comes first in its card; the track is one stop after it.
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(group.getByRole("radio", { name: "Stable" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const nightly = group.getByRole("radio", { name: "Beta" });
  await expect(nightly).toBeChecked();
  await expect(nightly).toBeFocused();
  await expect(page.getByTestId("update-line")).toHaveText("Not checked yet.");
  await page.keyboard.press("Escape");
  await expect(entry).toHaveCount(0);
  await expect(page.locator(".gateway-pill")).toBeFocused();
});

/** Settings → Updates on a Beta build, as the fixture's address chooses it. */
async function openBetaUpdates(page: Page, state: string, extra = "") {
  await openFixture(page, `scene=main&updates=${state}&buildTrack=nightly&tracks=two${extra}`);
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(page.locator(".updates-section")).toBeVisible();
}
const sections = (page: Page) => page.getByTestId("whats-new");

test.describe("what an update adds", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-554: nothing before a check; after it, the offer's list open, a skipped build's and this build's closed, as plain text", async ({
    page,
  }) => {
    await openBetaUpdates(page, "not-checked");
    await expect(sections(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Check for Updates" }).click();
    await expect(page.getByRole("group", { name: "Update status" })).toContainText("0.2.0");
    await expect(sections(page).locator(":scope > summary")).toHaveText([
      "What's new in 0.2.0-beta.20261116.1",
      "What's new in 0.1.1-beta.20261115.4",
      "What's new in this build",
    ]);
    const [offered, skipped, running] = await sections(page).all();
    await expect(offered!).toHaveAttribute("open", "");
    await expect(skipped!).not.toHaveAttribute("open");
    await expect(running!).not.toHaveAttribute("open");
    await expect(offered!.getByRole("listitem")).toHaveText([
      "Settings shows what an update adds (#457)",
      "The download page lists what each beta added (#456)",
      "Conversations hide a bot's thinking unless you turn it on (#447)",
    ]);
    await skipped!.locator(":scope > summary").click();
    await expect(skipped!.getByRole("listitem")).toHaveText([
      "iPhone Settings can show chats from Discord, Telegram and others (#441)",
      "Holding a message on a touch screen opens its actions (#380)",
    ]);
    await expect(page.locator(".updates-section").getByRole("link")).toHaveCount(0);
  });

  test("F-554: with nothing newer only this build's list shows; no lists, or the Stable source, show none", async ({
    page,
  }) => {
    await openBetaUpdates(page, "nothing-newer", "&track=nightly");
    await expect(sections(page).locator(":scope > summary")).toHaveText([
      "What's new in this build",
    ]);
    await openBetaUpdates(page, "offered", "&track=nightly&whatsNew=none");
    await expect(page.getByRole("group", { name: "Update status" })).toContainText("0.2.0");
    await expect(sections(page)).toHaveCount(0);
    await openBetaUpdates(page, "offered", "&track=stable");
    await expect(page.getByRole("group", { name: "Update status" })).toContainText("0.2.0");
    await expect(sections(page)).toHaveCount(0);
  });
});

for (const size of SIZES)
  test.describe(`what an update adds at ${size.name}`, () => {
    test.use(contextFor(size));
    test(`F-554: an offer's lists at ${size.name}`, async ({ page }) => {
      await openBetaUpdates(page, "offered", "&track=nightly");
      await expect(sections(page)).toHaveCount(3);
      await settle(page);
      await picture(page.getByTestId("settings"), `updates/whats-new-offered-${size.name}.png`);
    });
    test(`F-554: this build's list, opened, at ${size.name}`, async ({ page }) => {
      await openBetaUpdates(page, "nothing-newer", "&track=nightly");
      await sections(page).locator(":scope > summary").click();
      await expect(sections(page).getByRole("listitem").first()).toBeVisible();
      await settle(page);
      await picture(page.getByTestId("settings"), `updates/whats-new-running-${size.name}.png`);
    });
  });

test.describe("what this build added, by keyboard", () => {
  test.use(contextFor(SIZES[0]!, "light"));

  test("F-554: this build's list opens from the keyboard, light, at 1440", async ({ page }) => {
    await openFixture(
      page,
      "scene=main&updates=nothing-newer&buildTrack=nightly&tracks=two&track=nightly",
      "light",
    );
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByRole("button", { name: "Updates", exact: true }).click();
    const summary = sections(page).locator(":scope > summary");
    await summary.focus();
    await expect(summary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sections(page)).toHaveAttribute("open", "");
    await expect(sections(page).getByRole("listitem").first()).toBeVisible();
    await settle(page);
    await picture(page.getByTestId("settings"), "updates/whats-new-keyboard-light-1440.png");
  });
});

test("F-231: a failed check's row carries a small, untinted triangle before its sentence", async ({
  page,
}) => {
  await openFixture(page, "scene=main&updates=failcheck&tracks=one", "dark");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  const line = page.getByTestId("update-line");
  await expect(line).toHaveText("Couldn't check for updates.");
  await expect(line.locator(".update-failed-mark")).toHaveCount(1);
  await expect(page.locator('.updates-section [data-tone="warn"]')).toHaveCount(0);
  // "This build can't install updates itself." stays the plain line above the card.
  await expect(page.locator(".updates-plain-note")).toHaveText(
    "This build can't install updates itself.",
  );
});
