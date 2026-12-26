import { test } from "@playwright/test";
import { contextFor, expect, openFixture, picture, showList, SIZES } from "./fixture.ts";

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(`Windows updates ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#5946: an update for everyone on this PC opens Settings with the Windows installer link", async ({
      page,
    }) => {
      await openFixture(
        page,
        "scene=main&engine=on&engineupdate=current&host=windows&platform=win32&updates=offered&tracks=one&place=all-users",
        "dark",
      );
      await showList(page);
      await page.getByRole("button", { name: /^Update available/ }).click();
      const settings = page.getByTestId("settings");
      await expect(settings.getByRole("link", { name: "Windows download page" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/download/windows/",
      );
      await expect(
        settings.getByRole("button", { name: /Download|Restart to Update/ }),
      ).toHaveCount(0);
      await expect(settings.getByRole("switch")).toHaveCount(0);
      await picture(settings, `windows-updates-${size.name}-dark.png`);
    });
  });
}
