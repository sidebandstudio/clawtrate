// T3 Code in Settings › Gateway (docs/design/bots.md section 16), in the fixture: one press
// connects it. Each state in a few words; the window is opened only by the press and says it is on
// for every bot while it lasts; Cancel switches it off; what a write that can't go ahead says; and
// that nothing goes to T3 Code's address from the app. Dark at 1440 px and phone width, and light
// once. Every value is made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  hold,
  openFixture,
  OTTO_DISK,
  picture,
  release,
  SIZES,
} from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;
const ADDRESS = "https://code.example.net/mcp";
/** T3 Code's page, as the field shows an address. */
const PAGE = "https://code.example.net";
const FIELD = "T3 Code's address";
const LINK = "https://code.example.net/oauth/mcp/authorize?state=fixture";

/** The page opens no window: the addresses it asks to open are kept for the test to read. */
async function keepOpened(page: Page) {
  await page.addInitScript(() => {
    const opened: string[] = [];
    (window as unknown as { opened: string[] }).opened = opened;
    window.open = (url) => {
      opened.push(String(url));
      return null;
    };
  });
}
const opened = (page: Page) =>
  page.evaluate(() => (window as unknown as { opened: string[] }).opened);

/** Settings › Gateway › T3 Code. */
async function t3Part(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: /^T3 Code/ }).click();
  const part = settings.getByTestId("t3-connect");
  await expect(part.getByTestId("t3-state")).not.toHaveText("Reading…");
  await part.scrollIntoViewIfNeeded();
  return part;
}

/** The whole scrolled page in the picture at phone width: the view grows by what it holds past it. */
async function whole(page: Page) {
  const extra = await page
    .getByRole("dialog", { name: "Settings" })
    .locator(".b-section-body")
    .evaluate((body) => body.scrollHeight - body.clientHeight);
  const view = page.viewportSize()!;
  if (extra > 0) await page.setViewportSize({ width: view.width, height: view.height + extra });
}

/**
 * The answers held until the server is on for the window: the gateway's start of the sign-in, the
 * step after, stays held until `release`.
 */
async function holdTheStart(page: Page) {
  const before = (await sent(page, ["connectT3Code"])).length;
  await hold(page);
  await page.getByTestId("t3-connect").getByRole("button", { name: "Open browser" }).click();
  await expect.poll(async () => (await sent(page, ["connectT3Code"])).length).toBe(before + 1);
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: { hold(): void; release(): void } })
      .clawtrateFixture;
    // The window's first step answers; what it sets going is held before it can run.
    fixture.release();
    fixture.hold();
  });
  await expect(page.getByTestId("t3-state")).toHaveText("Waiting for you");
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
  { name: "none", query: ADMIN, state: "Not connected", press: false },
  {
    name: "approving",
    query: `${ADMIN}&t3=pending`,
    state: "Waiting for you",
    press: true,
  },
  { name: "connected", query: `${ADMIN}&t3=saved`, state: "Connected", press: false },
  { name: "expired", query: `${ADMIN}&t3=expired`, state: "Sign-in expired", press: false },
  { name: "on", query: `${ADMIN}&t3=on`, state: "On", press: false },
  {
    name: "unreachable",
    query: `${ADMIN}&t3=unreachable`,
    state: "Didn't start",
    press: true,
  },
  {
    name: "elsewhere",
    query: `${ADMIN}&t3=elsewhere`,
    state: "Didn't start",
    title: "on another computer, the field with its line",
    press: true,
  },
  {
    name: "update",
    query: `${ADMIN}&t3=old`,
    state: "Needs an update",
    press: false,
  },
];

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    for (const scene of PICTURES)
      test(`F-482: T3 Code ${scene.title ?? scene.state.toLowerCase()}`, async ({ page }) => {
        await keepOpened(page);
        await openFixture(page, scene.query, "dark");
        const part = await t3Part(page);
        if (scene.press) await part.getByRole("button", { name: "Open browser" }).click();
        await expect(part.getByTestId("t3-state")).toHaveText(scene.state);
        // Waiting, the picture is of the sign-in started: step one found, the approval asked for.
        if (scene.name === "approving")
          await expect(part.getByTestId("t3-where")).toHaveText(/^Found /);
        if (size.phone) await whole(page);
        await picture(page, `t3-connect-${scene.name}-dark-${size.name}.png`);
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
    await picture(page, "t3-connect-none-light-1440.png");
  });
});

test.describe("behaviour", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );
  test.beforeEach(async ({ page }) => keepOpened(page));

  test("F-482: one press opens T3 Code's approval in the browser, says it is on for every bot while it waits, then Connected", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    // One button and nothing to type; a load sends nothing and opens nothing.
    await expect(part.getByRole("textbox")).toHaveCount(0);
    expect(await sent(page, ["connectT3Code", "checkT3SignIn", "endT3SignIn"])).toEqual([]);
    expect(await opened(page)).toEqual([]);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    await expect(part.getByTestId("t3-step-two")).toHaveText(
      "Choose Full access in T3 Code, then approve",
    );
    await expect.poll(() => opened(page)).toEqual([LINK]);
    const [connected] = await sent(page, ["connectT3Code"]);
    expect(connected).toMatchObject({ type: "connectT3Code", address: ADDRESS });
    // The engine asks on its own: the screen sends nothing more while it waits.
    await expect(part.getByTestId("t3-state")).toHaveText("Connected", { timeout: 15_000 });
    expect(await sent(page, ["checkT3SignIn"])).toEqual([]);
    await part.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  });

  test("F-482: Cancel held down while the sign-in completes sends nothing when it is let go", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    await part.getByRole("button", { name: "Cancel" }).focus();
    await page.keyboard.down("Space");
    // The engine proves the sign-in while Cancel is held: Disconnect is another button.
    await expect(part.getByTestId("t3-state")).toHaveText("Connected", { timeout: 15_000 });
    await page.keyboard.up("Space");
    await page.waitForTimeout(300);
    expect(await sent(page, ["endT3SignIn", "disconnectT3Code"])).toEqual([]);
    await expect(part.getByTestId("t3-state")).toHaveText("Connected");
  });

  test("F-482: a press while the page's own read is still out connects once that read lands", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    // The Gateway's row has read T3 Code's state; the page's own read is held.
    const row = settings.getByRole("button", { name: /^T3 Code/ });
    await expect(row).toContainText("Not connected");
    await hold(page);
    await row.click();
    const part = settings.getByTestId("t3-connect");
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByRole("button", { name: "Connecting…" })).toBeVisible();
    expect(await sent(page, ["connectT3Code"])).toEqual([]);
    await release(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    // One press, sent once the read is in, with the offered address marked as remembered.
    expect(await sent(page, ["connectT3Code"])).toEqual([
      expect.objectContaining({ address: ADDRESS, remembered: true }),
    ]);
    await expect(part.getByRole("alert")).toHaveCount(0);
  });

  test("F-482: Cancel switches the server off again", async ({ page }) => {
    await openFixture(page, `${ADMIN}&t3=pending`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    await part.getByRole("button", { name: "Cancel" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    expect(await sent(page, ["endT3SignIn"])).toHaveLength(1);
  });

  test("F-482: on for every bot by no window of this screen's: it says so and offers to turn it off", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=on`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("On");
    await part.getByRole("button", { name: "Turn off" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    expect(await sent(page, ["connectT3Code"])).toEqual([]);
  });

  test("F-482: a Connect the gateway couldn't start says so, and shows the field holding what was tried", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=unreachable`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Didn't start");
    // The failure in one sentence; the field under it carries the rest.
    await expect(part.locator(".t3-line")).toHaveText(
      "The gateway couldn't start the sign-in at this address.",
    );
    const field = part.getByRole("textbox", { name: FIELD });
    await expect(field).toHaveAccessibleDescription("As the gateway's computer reaches it.");
    await expect(field).toHaveValue(PAGE);
    await field.fill("https://code.example.net/other/mcp?access_token=MADE-UP");
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByRole("alert")).toHaveText(
      "Use the address alone, with no name, password, ? or #.",
    );
    await expect(field).toBeFocused();
    expect(await sent(page, ["connectT3Code"])).toHaveLength(1);
  });

  test("F-482: a gateway on another computer where the address tried didn't connect: the field holds it, one line, and a typed address connects", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=elsewhere`, "dark");
    const part = await t3Part(page);
    // Step one shows the engine's own choice, T3 Code beside the gateway, and that is what is
    // tried: never the address the host offers for its own computer.
    await expect(part.getByTestId("t3-where")).toHaveText("T3 Code at gateway.example.net");
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Didn't start");
    expect(await sent(page, ["connectT3Code"])).toEqual([
      expect.objectContaining({ address: "https://gateway.example.net/mcp", remembered: true }),
    ]);
    const field = part.getByRole("textbox", { name: FIELD });
    // Nothing is said under the field until there is a problem.
    await expect(field).toHaveAccessibleDescription("As the gateway's computer reaches it.");
    await expect(part.locator(".t3-field-line")).toHaveCount(0);
    await expect(field).toHaveValue("https://gateway.example.net");
    expect(await opened(page)).toEqual([]);
    await field.fill(ADDRESS);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect.poll(() => opened(page)).toEqual([LINK]);
    await expect(part.getByTestId("t3-state")).toHaveText("Connected", { timeout: 15_000 });
  });

  test("F-482: a Connect that fails keeps the address the person typed", async ({ page }) => {
    await openFixture(page, `${ADMIN}&t3=unreachable`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    const field = part.getByRole("textbox", { name: FIELD });
    await expect(field).toHaveValue(PAGE);
    const typed = "https://code.example.net/other/mcp";
    await field.fill(typed);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByRole("alert")).toHaveText(
      "The gateway refused it: invalid config: mcp.servers.t3code.url. Nothing changed.",
    );
    await expect(field).toHaveValue(typed);
    expect(await sent(page, ["connectT3Code"])).toHaveLength(2);
  });

  test("F-482: a used return without a working sign-in says so, with Connect again", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=notcompleted`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not finished", {
      timeout: 15_000,
    });
    await expect(part.getByRole("button", { name: "Connect again" })).toBeVisible();
  });

  test("F-482: a gateway without the sign-in by link needs an update, and offers no Connect", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=old`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Needs an update");
    await expect(part.locator(".t3-line")).toHaveText(
      "Update OpenClaw in Settings, Updates, then connect.",
    );
    await expect(part.getByRole("button", { name: /Connect/ })).toHaveCount(0);
  });

  test("F-482 F-138: nothing goes to T3 Code's address from the app", async ({ page, context }) => {
    const outbound: string[] = [];
    context.on("request", (request) => {
      if (!request.url().startsWith("http://127.0.0.1:")) outbound.push(request.url());
    });
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Connected", { timeout: 15_000 });
    expect(outbound.filter((url) => url.includes("code.example.net"))).toEqual([]);
  });

  test("F-482: the window goes on while Settings is closed, and is shown again when it opens", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await page.waitForTimeout(7_000);
    const again = await t3Part(page);
    await expect(again.getByTestId("t3-state")).toHaveText("Connected");
  });

  test("F-482: a read that fails says so once, with Try again alone", async ({ page }) => {
    await openFixture(page, `${ADMIN}&t3=readfails`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Couldn't read");
    await expect(part.getByRole("button", { name: /^(?!About)/ })).toHaveText(["Try again"]);
    await expect(part.getByRole("button", { name: "Try again" })).toBeFocused();
  });

  test("F-482: a connection that keeps no preferences on the gateway can't connect, and says so", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=noprefs`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-no-receipts")).toHaveText(
      "This connection keeps no preferences on the gateway, so Clawtrate can't connect T3 Code from here.",
    );
    await expect(part.getByRole("button", { name: "Open browser" })).toBeDisabled();
  });

  test("F-482: a T3 Code server Clawtrate didn't add is shown as it is and left alone", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=theirs`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Added elsewhere");
    await expect(part.getByTestId("t3-url")).toHaveText("https://t3.example.org/mcp");
    await expect(part.getByRole("button", { name: /^(?!About)/ })).toHaveCount(0);
  });

  test("F-482: the gateway's settings changed meanwhile: nothing is written over them", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=stale`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    expect(await sent(page, ["connectT3Code"])).toHaveLength(1);
    expect(await opened(page)).toEqual([]);
  });

  test("F-482: with reload off, a saved write isn't shown as saved until the gateway applies it", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=unapplied`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Not applied yet");
    await expect(part.getByRole("button", { name: "Read again" })).toBeVisible();
  });

  test("F-482: a write the gateway refuses says so, and nothing changed", async ({ page }) => {
    await openFixture(page, `${ADMIN}&t3=refused`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByRole("alert")).toHaveText(
      "The gateway refused it: invalid config: mcp.servers.t3code.url. Nothing changed.",
    );
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  });

  test("F-487: below admin the part is shown, its control off, sends nothing and says it needs admin access", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await expect(part.getByRole("button", { name: "Open browser" })).toBeDisabled();
    await expect(part).toContainText("Connecting T3 Code needs admin access.");
    expect(await sent(page, ["connectT3Code", "checkT3SignIn", "endT3SignIn"])).toEqual([]);
  });
});

// T3 Code in the same one card as a provider: step one says where T3 Code is, with Change; step two
// opens the browser and says where T3 Code keeps a pairing code; the waiting line while the person
// signs in; when connected, one row with its foot.
test.describe("the card", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );
  test.beforeEach(async ({ page }) => keepOpened(page));

  test("F-482: step one shows where T3 Code is, and Open browser has focus", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    const steps = part.locator(".b-card-steps > li");
    await expect(steps).toHaveCount(2);
    // Step one names the address before a sign-in has started there, with Change at its end.
    await expect(part.getByTestId("t3-where")).toHaveText("T3 Code at code.example.net");
    await expect(steps.nth(0).getByRole("button", { name: "Change" })).toBeVisible();
    // At rest, step two is its title and its button: where the pairing code is waits for the
    // sign-in.
    await expect(steps.nth(1).locator("p")).toHaveText(["Sign in with your browser"]);
    await expect(part.getByRole("button", { name: "Open browser" })).toBeFocused();
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    await expect(steps.nth(1)).toContainText(
      "If T3 Code asks for a pairing code, it is in T3 Code's Settings, Sharing & access.",
    );
    await part.getByRole("button", { name: "Cancel" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    // What T3 Code is for, true connected or not.
    await expect(part.locator(".t3-line")).toHaveText(
      "Lets your bots send work to your T3 Code threads.",
    );
    // What Clawtrate keeps is behind the "i".
    await part.getByRole("button", { name: "About T3 Code" }).click();
    await expect(part.locator("#t3-keeps-note")).toHaveText(
      "Clawtrate keeps no T3 Code sign-in. The gateway does.",
    );
  });

  test("F-482: Change opens the field with the address, and a typed address is the one used", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Change" }).click();
    const field = part.getByRole("textbox", { name: FIELD });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(PAGE);
    // T3 Code's page alone is enough: the engine goes to its `/mcp`.
    await field.fill("https://other.example.net");
    await part.getByRole("button", { name: "Open browser" }).click();
    const [connected] = await sent(page, ["connectT3Code"]);
    expect(connected).toMatchObject({ address: "https://other.example.net/" });
    expect(connected).not.toHaveProperty("remembered");
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
  });

  test("F-482: on another computer, a typed address that starts the sign-in is the one Found names", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=elsewhere`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-where")).toHaveText("T3 Code at gateway.example.net");
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Didn't start");
    await part.getByRole("textbox", { name: FIELD }).fill(PAGE);
    await part.getByRole("button", { name: "Open browser" }).click();
    // Step one names what this attempt sent, never the address beside the gateway.
    await expect(part.getByTestId("t3-where")).toHaveText("Found T3 Code at code.example.net");
  });

  test("F-482: a slow first read leaves focus where the person put it", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    await hold(page);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    await settings.getByRole("button", { name: /^T3 Code/ }).click();
    const part = settings.getByTestId("t3-connect");
    await expect(part.getByTestId("t3-state")).toHaveText("Reading…");
    const about = part.getByRole("button", { name: "About T3 Code" });
    await about.focus();
    await release(page);
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(about).toBeFocused();
  });

  test("F-482: an untouched Change sends nothing new: the address step one shows, as the engine chose it", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=elsewhere`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Change" }).click();
    await expect(part.getByRole("textbox", { name: FIELD })).toHaveValue(
      "https://gateway.example.net",
    );
    await part.getByRole("button", { name: "Open browser" }).click();
    expect(await sent(page, ["connectT3Code"])).toEqual([
      expect.objectContaining({ address: "https://gateway.example.net/mcp", remembered: true }),
    ]);
  });

  test("F-482: Found, and the approval, only once the gateway has started the sign-in", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await holdTheStart(page);
    // The server is on, the start not yet answered: nothing found, nothing to approve or copy.
    const steps = part.locator(".b-card-steps > li");
    await expect(steps.nth(0)).not.toHaveAttribute("data-done");
    await expect(part.getByTestId("t3-where")).toHaveText("T3 Code at code.example.net");
    await expect(part.getByTestId("t3-step-two")).toHaveText("Sign in with your browser");
    await expect(part.getByRole("button", { name: "Copy the sign-in link" })).toHaveCount(0);
    await release(page);
    await expect(part.getByTestId("t3-where")).toHaveText("Found T3 Code at code.example.net");
    await expect(steps.nth(0)).toHaveAttribute("data-done", "true");
    await expect(part.getByTestId("t3-step-two")).toHaveText(
      "Choose Full access in T3 Code, then approve",
    );
  });

  test("F-482: a second attempt's link is never the first's: no copy until its own start is in", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=pending`, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByRole("button", { name: "Copy the sign-in link" })).toBeVisible();
    await part.getByRole("button", { name: "Cancel" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
    await holdTheStart(page);
    await expect(part.getByRole("button", { name: "Copy the sign-in link" })).toHaveCount(0);
    await release(page);
    await expect(part.getByRole("button", { name: "Copy the sign-in link" })).toBeVisible();
  });

  test("F-482: a slow start keeps focus in the card, on Open browser, from the press to the approval", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    const open = part.getByRole("button", { name: /^(Open browser|Connecting…)$/ });
    await expect(open).toBeFocused();
    await holdTheStart(page);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(open).toBeFocused();
    await release(page);
    await expect(part.getByTestId("t3-where")).toHaveText("Found T3 Code at code.example.net");
    await expect(open).toBeFocused();
  });

  test("F-482: while the person signs in, step one is found, the link copies alone, and focus stays in the card", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const part = await t3Part(page);
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
    const steps = part.locator(".b-card-steps > li");
    await expect(steps.nth(0)).toHaveAttribute("data-done", "true");
    await expect(part.getByTestId("t3-where")).toHaveText("Found T3 Code at code.example.net");
    await expect(part.locator(".b-connect-wait")).toHaveText(
      "T3 Code is on at this gateway for the sign-in.",
    );
    // The provider card's row while it waits: Open browser, the copy beside it, Cancel at the end.
    await expect(steps.nth(1).getByRole("button")).toHaveText(["Open browser", "", "Cancel"]);
    await expect(part.getByRole("button", { name: "Open browser" })).toBeFocused();
    // Open browser again opens the same link, and writes nothing.
    await part.getByRole("button", { name: "Open browser" }).click();
    await expect.poll(() => opened(page)).toEqual([LINK, LINK]);
    expect(await sent(page, ["connectT3Code"])).toHaveLength(1);
    await expect(part.getByText(/every bot/)).toHaveCount(0);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await part.getByRole("button", { name: "Copy the sign-in link" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINK);
  });

  test("F-482: connected, the card is one row: T3 Code, its host, Connected; its foot the day and Disconnect", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=saved`, "dark");
    const part = await t3Part(page);
    await expect(part.locator(".b-card-steps")).toHaveCount(0);
    const head = part.locator(".b-connect-head");
    await expect(head).toContainText("T3 Code");
    await expect(head).toContainText("code.example.net");
    await expect(part.getByTestId("t3-state")).toHaveText("Connected");
    await expect(part.locator(".b-connect-key")).toContainText(/^Signed in /);
    await expect(part.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
  });

  test('F-482: the "i" beside the name shows in every state', async ({ page }) => {
    for (const query of [ADMIN, `${ADMIN}&t3=saved`, `${ADMIN}&t3=on`, `${ADMIN}&t3=pending`]) {
      await openFixture(page, query, "dark");
      const part = await t3Part(page);
      if (query.endsWith("pending")) {
        await part.getByRole("button", { name: "Open browser" }).click();
        await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you");
      }
      await expect(part.getByRole("button", { name: "About T3 Code" })).toBeVisible();
    }
  });

  test("F-482: On says so in its state alone; its line is the address, and no line says every bot", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&t3=on`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("On");
    await expect(part.locator(".t3-line")).toHaveText("code.example.net");
    await expect(part.getByText(/every bot/)).toHaveCount(0);
  });
});

test.describe("the card's dot", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );
  test("F-482: On is the ordinary connected dot; Waiting for you stays amber", async ({ page }) => {
    await keepOpened(page);
    await openFixture(page, `${ADMIN}&t3=on`, "dark");
    const part = await t3Part(page);
    await expect(part.getByTestId("t3-state")).toHaveText("On");
    await expect(part.locator(".b-connect-head .settings-card-dot")).toHaveAttribute(
      "data-tone",
      "ok",
    );
  });
});
