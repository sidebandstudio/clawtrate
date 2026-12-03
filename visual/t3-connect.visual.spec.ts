// T3 Code in Settings › Gateway (docs/design/bots.md section 16), in the fixture: not connected,
// and its address saved on the gateway with the server switched off; what a write that can't go
// ahead says; and that nothing goes to T3 Code's address. Dark at 1440 px and phone width, and
// light once. Every value is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

/** A user name and password in an address, built in parts so no address-shaped text is written. */
const WITH_PASSWORD = `${["someone", "made-up"].join(":")}${"@"}`;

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
  { name: "saved", query: `${ADMIN}&t3=saved`, state: "Saved" },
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

  test("F-482: connecting asks for T3 Code's MCP URL, refuses one the gateway can't use or that could carry a secret and keeps focus, then saves it switched off", async ({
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
      [
        "https://code.example.net/mcp?access_token=MADE-UP",
        "Use the address alone, with no name, password, ? or #.",
      ],
      [
        "https://code.example.net/mcp#part",
        "Use the address alone, with no name, password, ? or #.",
      ],
      [
        `https://${WITH_PASSWORD}code.example.net/mcp`,
        "Use the address alone, with no name, password, ? or #.",
      ],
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
    await expect(part.getByTestId("t3-state")).toHaveText("Saved");
    await expect(part.getByTestId("t3-url")).toHaveText(ADDRESS);
    await expect(part.getByTestId("t3-line")).toHaveText(
      "T3 Code's address is saved on the gateway.",
    );
    await expect(part.getByTestId("t3-saved")).toContainText(
      "Saved on the gateway and switched off. No bot can use T3 Code yet.",
    );
    // No Undo: Disconnect is the way back.
    await expect(part.getByRole("button", { name: "Undo" })).toHaveCount(0);
    const [connected] = await sent(page, ["connectT3Code"]);
    expect(connected).toMatchObject({ type: "connectT3Code", address: ADDRESS });
    expect((connected as unknown as { stamp: unknown }).stamp).toMatchObject({
      gatewayId: expect.any(String),
      target: expect.any(Number),
    });
    await part.getByRole("button", { name: "Disconnect T3 Code" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await expect(part.getByTestId("t3-line")).toHaveText(
      "T3 Code's address is taken off the gateway.",
    );
  });

  test("F-482 F-138: no sign-in is offered while the server is switched off, and nothing goes to T3 Code's address", async ({
    page,
    context,
  }) => {
    const outbound: string[] = [];
    context.on("request", (request) => {
      if (!request.url().startsWith("http://127.0.0.1:")) outbound.push(request.url());
    });
    await openFixture(page, `${ADMIN}&t3=saved`, "dark");
    const part = await t3Part(page);
    await expect(part.getByRole("link")).toHaveCount(0);
    await part.getByRole("button", { name: "Disconnect T3 Code" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await part.getByRole("textbox", { name: /MCP URL/ }).fill(ADDRESS);
    await part.getByRole("button", { name: "Connect" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Saved");
    expect(outbound.filter((url) => url.includes("code.example.net"))).toEqual([]);
  });

  test("F-482: a connection that keeps no preferences on the gateway can't connect, and says so", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=noprefs`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-no-receipts")).toHaveText(
      "This connection keeps no preferences on the gateway, so Clawtrate can't connect T3 Code from here.",
    );
    await expect(part.getByRole("button", { name: "Connect" })).toBeDisabled();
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

  test("F-482: with reload off, a saved write isn't shown as saved until the gateway applies it", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=unapplied`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Saved, not applied yet");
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
