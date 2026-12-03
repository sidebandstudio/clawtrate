// T3 Code in Settings › Gateway (docs/design/bots.md section 16), in the fixture: not connected,
// waiting for the person's approval on T3 Code's page, and connected (a T3 Code call through the
// gateway's T3 Code server worked); what a write that can't go ahead says; and that nothing goes
// to T3 Code's address. Dark at 1440 px and phone width, and light once. Every value is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;
const ADDRESS = "https://code.example.net/mcp";

/** Settings, on Gateway, with the T3 Code part in view. */
async function t3Part(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  if ((page.viewportSize()?.width ?? 1440) < 688)
    await settings.getByRole("button", { name: /^Gateway/ }).click();
  const part = settings.getByTestId("t3-connect");
  await expect(part.getByTestId("t3-state")).not.toHaveText("Reading…");
  await part.scrollIntoViewIfNeeded();
  return part;
}

/** The commands the fixture was sent of these types, in order. */
const sent = (page: Page, types: string[]) =>
  page.evaluate(
    (types) =>
      (
        window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
      ).clawtrateFixture.sent.filter((each) => types.includes(each.type)),
    types,
  );

const PICTURES = [
  { name: "none", query: ADMIN, state: "Not connected" },
  { name: "waiting", query: `${ADMIN}&t3=waiting`, state: "Waiting for approval" },
  { name: "connected", query: `scene=t3-call-made&access=admin&t3=waiting`, state: "Connected" },
];

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    for (const picture of PICTURES)
      test(`F-482: T3 Code ${picture.state.toLowerCase()}`, async ({ page }) => {
        await openFixture(page, picture.query, "dark");
        const part = await t3Part(page);
        await expect(part.getByTestId("t3-state")).toHaveText(picture.state);
        await settle(page);
        await expect(page).toHaveScreenshot(`t3-connect-${picture.name}-dark-${size.name}.png`);
      });
  });
}

test.describe("1440 light", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "light",
    ),
  );
  test("F-482: T3 Code not connected, light", async ({ page }) => {
    await openFixture(page, ADMIN, "light");
    await t3Part(page);
    await settle(page);
    await expect(page).toHaveScreenshot("t3-connect-none-light-1440.png");
  });
});

test.describe("behaviour", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );

  test("F-482: connecting asks for T3 Code's MCP URL, refuses one the gateway can't use and keeps focus, then waits for approval with Undo", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    const field = part.getByRole("textbox", { name: /MCP URL/ });
    const connect = part.getByRole("button", { name: "Connect" });
    for (const [address, words] of [
      ["", "Enter T3 Code's MCP URL."],
      [
        "http://code.example.net/mcp",
        "Use an https address, or http on the gateway's own machine.",
      ],
      ["ftp://code.example.net", "That isn't an address the gateway can use."],
    ] as const) {
      await field.fill(address);
      await connect.click();
      await expect(part.getByRole("alert")).toHaveText(words);
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute("aria-invalid", "true");
    }
    expect(await sent(page, ["connectT3Code"])).toEqual([]);
    await field.fill(ADDRESS);
    await field.press("Enter");
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for approval");
    await expect(part.getByTestId("t3-url")).toHaveText(ADDRESS);
    await expect(part.getByTestId("t3-line")).toHaveText(
      "T3 Code is connected to the gateway. · Undo",
    );
    await expect(part.getByTestId("t3-signin")).toContainText(
      "Waiting for your approval on T3 Code's page.",
    );
    expect(await sent(page, ["connectT3Code"])).toEqual([
      { type: "connectT3Code", address: ADDRESS },
    ]);
    // Undo takes out what was written.
    await part.getByRole("button", { name: "Undo" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await expect(part.getByTestId("t3-line")).toHaveText(
      "T3 Code is disconnected from the gateway. · Undo",
    );
  });

  test("F-482 F-138: the sign-in is the gateway's own page, opened only when pressed; nothing goes to T3 Code's address", async ({
    page,
    context,
  }) => {
    const outbound: string[] = [];
    context.on("request", (request) => {
      if (!request.url().startsWith("http://127.0.0.1:")) outbound.push(request.url());
    });
    await openFixture(page, `${ADMIN}&t3=waiting`, "dark");
    const part = await t3Part(page);
    const signIn = part.getByRole("link", { name: "Sign in on the gateway's page" });
    const href = await signIn.getAttribute("href");
    expect(href).toMatch(/^https?:\/\/[^/]+\/settings\/mcp$/);
    await part.getByRole("button", { name: "Disconnect T3 Code" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await part.getByRole("textbox", { name: /MCP URL/ }).fill(ADDRESS);
    await part.getByRole("button", { name: "Connect" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for approval");
    expect(outbound.filter((url) => url.includes("code.example.net"))).toEqual([]);
  });

  test("F-482: a T3 Code server Clawtrate didn't add is shown as it is and left alone", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=theirs`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Added outside Clawtrate");
    await expect(part.getByTestId("t3-url")).toHaveText("https://t3.example.org/mcp");
    await expect(part.getByTestId("t3-theirs")).toHaveText(
      "This T3 Code server was added outside Clawtrate. Clawtrate leaves it as it is.",
    );
    await expect(part.getByRole("button", { name: /^(Connect|Disconnect T3 Code)$/ })).toHaveCount(
      0,
    );
  });

  test("F-482: the gateway's settings changed meanwhile: nothing is written over them", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=stale`, "dark");
    const part = await t3Part(page);
    await part.getByRole("textbox", { name: /MCP URL/ }).fill(ADDRESS);
    await part.getByRole("button", { name: "Connect" }).click();
    await expect(part.getByTestId("t3-line")).toHaveText(
      "The gateway's settings changed meanwhile. They show as they are now.",
    );
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    expect(await sent(page, ["connectT3Code"])).toHaveLength(1);
  });

  test("F-482: with reload off, a saved write isn't connected until the gateway applies it", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=saved`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Saved, not applied yet");
    await expect(part.getByRole("link", { name: "Sign in on the gateway's page" })).toHaveCount(0);
    await expect(part.getByRole("button", { name: "Read again" })).toBeVisible();
  });

  test("F-482: a write the gateway refuses says so, and nothing changed", async ({ page }) => {
    await openFixture(page, `${ADMIN}&t3=refused`, "dark");
    const part = await t3Part(page);
    await part.getByRole("textbox", { name: /MCP URL/ }).fill(ADDRESS);
    await part.getByRole("button", { name: "Connect" }).click();
    await expect(part.getByRole("alert")).toHaveText(
      "The gateway refused it: invalid config: mcp.servers.t3code.url. Nothing changed.",
    );
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  });

  test("F-487: below admin the part is shown, its control off, and says it needs admin access", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await expect(part.getByRole("textbox", { name: /MCP URL/ })).toBeDisabled();
    await expect(part.getByRole("button", { name: "Connect" })).toBeDisabled();
    await expect(part).toContainText("Connecting T3 Code needs admin access.");
  });
});
