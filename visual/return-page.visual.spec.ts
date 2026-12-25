// The page a browser comes back to from Google, in a browser: with its own headers, at an address like
// the one this Mac serves it at. Nothing is asked of the network.
import { test } from "@playwright/test";
import { RETURN_HEADERS, RETURN_PAGE } from "../apps/desktop/src/host/return-page.ts";
import { contextFor, expect, picture, SIZES } from "./fixture.ts";

const HERE = "http://127.0.0.1:49152/";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const theme of ["light", "dark"] as const)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#5729: the page after a Google sign-in is Clawtrate's own, clears its address and asks for nothing else", async ({
        page,
      }) => {
        const asked: string[] = [];
        const said: string[] = [];
        page.on("console", (message) => said.push(message.text()));
        await page.route("**/*", (route) => {
          asked.push(route.request().url());
          return route.fulfill({ status: 200, headers: RETURN_HEADERS, body: RETURN_PAGE });
        });
        const back = `${HERE}?state=made-up-state&code=made-up-code`;
        await page.goto(back);
        await expect(page).toHaveURL(HERE);
        await expect(page.getByText("Return to Clawtrate.")).toBeVisible();
        const [ground, words, logo] = await page.evaluate(() => {
          const { backgroundColor, color } = getComputedStyle(document.body);
          return [backgroundColor, color, document.querySelector("img")!.naturalWidth];
        });
        expect([ground, words]).toEqual(
          theme === "light"
            ? ["rgb(255, 255, 255)", "rgb(17, 18, 19)"]
            : ["rgb(16, 17, 18)", "rgb(243, 243, 242)"],
        );
        expect(logo).toBe(112);
        await picture(page, `return-page-${theme}-${size.name}.png`);
        // Nothing was refused by its own rules either, which the browser would have said.
        expect(said).toEqual([]);
        expect(asked).toEqual([back]);
      });
    });
