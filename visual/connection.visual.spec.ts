// Parity rows for connecting and pairing, on fixed state. The same flows run
// against a real development gateway in e2e/preview.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { defaultApprovalInstructions, type ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const steps = (page: Page) => page.getByTestId("setup-steps").locator("li");

const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
    ).clawtrateFixture.sent.map((command) => command.type),
  );

test.use(contextFor(WIDE, "light"));

test("F-002: the pending-approval screen lists exactly the scopes this device asks for", async ({
  page,
}) => {
  await openFixture(page, "scene=pairing", "light");
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible();
  const scopes = page.getByRole("list", { name: "This device asks to" }).locator("li");
  await expect(scopes).toHaveCount(1);
  await expect(scopes).toHaveAttribute("data-scope", "operator.read");
  await expect(scopes).toHaveText("Read bots, tasks and conversations");
  // Pairing happens here, in the app: the command to approve it, and the wait.
  await expect(page.locator(".command code")).toHaveText(/devices approve 5d2a90c4/);
});

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`OpenClaw profiles at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-002: the profile help opens separately and its option stays on one line", async ({
      page,
    }) => {
      await openFixture(page, "scene=pairing", "dark");
      const tip = page.getByRole("button", { name: "About OpenClaw profiles" });
      const line = page.locator(".info-tip-card").filter({ hasText: "--profile <name>" });
      await expect(tip).toHaveAttribute("aria-expanded", "false");
      await expect(line).toBeHidden();
      await tip.focus();
      await expect(line).toBeVisible();
      await expect(line.locator("span")).toHaveCSS("white-space", "nowrap");
      await pictureOnly(page).toHaveScreenshot(`1881-profile-open-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      await expect(line).toBeHidden();
    });

    test("F-002: the desktop step-up shows the approval note with profile help", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`, "dark");
      await page.evaluate(
        (approval) => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            }
          ).clawtrateFixture;
          fixture.setState((state) => ({
            ...state,
            connection: {
              ...state.connection,
              canWrite: false,
              upgrade: {
                ...state.connection.upgrade,
                status: "pending",
                requestId: "fixture-0001",
                approveCommand: approval.command,
                approveNote: approval.note,
              },
            },
          }));
        },
        defaultApprovalInstructions("ws://192.0.2.10:18789", "fixture-0001"),
      );
      const bar = page.getByTestId("access-bar");
      await expect(bar.getByText(/open http:\/\/127\.0\.0\.1:18789/)).toBeVisible();
      await expect(bar.getByRole("button", { name: "About OpenClaw profiles" })).toBeVisible();
      await pictureOnly(page).toHaveScreenshot(`1881-step-up-dark-${size.name}.png`);
    });
  });
}

test("F-002: the connect and pairing screens show the app's version, with this device's ids behind Details", async ({
  page,
}) => {
  for (const [scene, ids] of [
    ["connect", "This device a41c9e02"],
    ["pairing", "Request 5d2a90c4 · this device a41c9e02"],
  ] as const) {
    await openFixture(page, `scene=${scene}`, "light");
    const foot = page.locator(".connect-foot");
    await expect(foot.locator("> p")).toHaveText("Web preview 0.1.0");
    await expect(foot.getByText(ids, { exact: true })).toBeHidden();
    await foot.getByText("Details", { exact: true }).click();
    await expect(foot.getByText(ids, { exact: true })).toBeVisible();
  }
});

test("F-003: a step list says connecting, then pairing, then loading bots", async ({ page }) => {
  await openFixture(page, "scene=connecting", "light");
  await expect(steps(page)).toHaveText([
    "Connecting to 127.0.0.1:18789",
    "Pair this device",
    "Load bots",
  ]);
  await expect(steps(page).nth(0)).toHaveAttribute("aria-current", "step");
  await expect(steps(page).nth(1)).toHaveAttribute("data-state", "pending");

  await openFixture(page, "scene=pairing", "light");
  await expect(steps(page)).toHaveText([
    "Connected to 127.0.0.1:18789",
    /^Waiting for approval, checking again/,
    "Load bots",
  ]);
  await expect(steps(page).nth(0)).toHaveAttribute("data-state", "done");
  await expect(steps(page).nth(1)).toHaveAttribute("aria-current", "step");

  // Connected, the bots still loading: the steps stay, and nothing else shows.
  await openFixture(page, "scene=discovering", "light");
  await expect(steps(page)).toHaveText([
    "Connected to 127.0.0.1:18789",
    "This device is paired",
    "Loading bots",
  ]);
  await expect(steps(page).nth(2)).toHaveAttribute("aria-current", "step");
  await expect(page.getByTestId("bot-list")).toHaveCount(0);
});

test("F-003: the app opens, read-only, as soon as the bots have loaded, before the tasks have", async ({
  page,
}) => {
  await openFixture(page, "scene=discovering", "light");
  await expect(page.getByTestId("setup-steps")).toBeVisible();
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(f: (s: { bots: unknown[]; tasksByBot: unknown }) => unknown): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      bots: [
        {
          id: "otto",
          name: "Otto",
          emoji: null,
          avatarUrl: null,
          theme: null,
          model: null,
          isDefault: true,
        },
      ],
      tasksByBot: {},
    }));
  });
  await expect(page.getByTestId("setup-steps")).toHaveCount(0);
  await expect(page.getByTestId("bot")).toHaveCount(1);
  // Its tasks are still on their way, and its name says so; the row itself is its picture and name.
  await expect(page.getByTestId("bot")).toHaveAccessibleName("Otto, loading tasks, primary bot");
  await expect(page.getByTestId("bot").locator(".bot-line")).toHaveText("Otto");
});

test("F-009: unreachable, and a pairing request that was rejected or expired, each show a titled message with a retry", async ({
  page,
}) => {
  const cases: Array<[string, string, RegExp]> = [
    ["connect-unreachable", "Could not connect", /Nothing answered at 127\.0\.0\.1:18789/],
    ["connect-error", "Could not connect", /Nothing answered at 127\.0\.0\.1:18789/],
    // The gateway does not tell this client whether its request was rejected or
    // expired, so both read the same, and say what to do.
    [
      "pairing-ended",
      "The pairing request is no longer pending",
      /It was rejected, or it expired before anyone approved it; the gateway does not say which\. Try again to send a new request/,
    ],
  ];
  for (const [scene, title, message] of cases) {
    await openFixture(page, `scene=${scene}`, "light");
    const alert = page.getByRole("alert");
    await expect(alert.locator("strong")).toHaveText(title);
    await expect(alert).toContainText(message);
    await expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();
  }
  // Try again asks for pairing again.
  await openFixture(page, "scene=pairing-ended", "light");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible();
  expect(await sent(page)).toContain("retry");
});

test("F-009: Connect shows fixed refusal sentences and puts the gateway's scrubbed words behind the info tip", async ({
  page,
}) => {
  await openFixture(page, "scene=connect-error", "dark");
  const key = ["sk", "live", "9b1e4c2d7f3a6b8c"].join("-");
  const token = ["hunter", "two", "marker"].join("-");
  const setRefusal = (
    status: "error" | "connecting",
    code: string,
    message: string,
    hint: string | null,
  ) =>
    page.evaluate(
      ([nextStatus, nextCode, nextMessage, nextHint]) => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: {
              setState(f: (s: { connection: object }) => object): void;
            };
          }
        ).clawtrateFixture;
        fixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            status: nextStatus,
            error: { code: nextCode, message: nextMessage, hint: nextHint },
          },
        }));
      },
      [status, code, message, hint] as const,
    );

  // Pausing refusal on the form: code and scrubbed words sit behind the "i", never on the first level.
  await setRefusal(
    "error",
    "AUTH_DEVICE_TOKEN_MISMATCH",
    `refused: ${key}; token=${token}`,
    `Check token=${token} on the gateway.`,
  );
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(
    "The gateway refused this device's saved pairing. Enter the gateway token to pair again.",
  );
  await expect(alert).not.toContainText("AUTH_DEVICE_TOKEN_MISMATCH");
  await expect(alert).not.toContainText("refused:");
  await expect(alert).not.toContainText(key);
  await expect(alert).not.toContainText(token);

  const card = page.locator("#connect-error-words");
  await expect(card).toBeHidden();
  await page.getByTestId("connect-error-words-i").click();
  await expect(card).toBeVisible();
  await expect(card).toContainText("What the gateway said: “refused: [removed]; token=[removed]”");
  await expect(card).toContainText("The gateway's hint: “Check token=[removed] on the gateway.”");
  await expect(card).toContainText("The gateway's code: AUTH_DEVICE_TOKEN_MISMATCH");
  await expect(card).not.toContainText(key);
  await expect(card).not.toContainText(token);

  // Generic refusal: no code on either level, scrubbed words behind the "i".
  await setRefusal("error", "CONNECT_REFUSED", `rejected by gateway: ${key}`, null);
  await expect(alert).toContainText("The gateway refused this connection.");
  await expect(alert).not.toContainText("CONNECT_REFUSED");
  await expect(alert).not.toContainText("rejected by gateway");
  await expect(card).toContainText("What the gateway said: “rejected by gateway: [removed]”");
  await expect(card).not.toContainText("CONNECT_REFUSED");

  // Local stop: never labelled as the gateway's words.
  await setRefusal("error", "STOPPED", `socket failed: ${key}`, null);
  await expect(alert).toContainText("The connection stopped. Try again.");
  await expect(alert).not.toContainText("STOPPED");
  await expect(page.getByTestId("connect-error-words-i")).toHaveAttribute(
    "aria-label",
    "About why the connection stopped",
  );
  await expect(card).toContainText("This device reported: “socket failed: [removed]”");
  await expect(card).not.toContainText("What the gateway said");

  // Non-pausing token refusal while connecting: setup panel points to Use another gateway.
  await setRefusal("connecting", "AUTH_TOKEN_MISMATCH", `refused: ${key}`, null);
  await expect(alert).toContainText(
    "The gateway refused the token. Choose Use another gateway to enter another token.",
  );
  await expect(alert).not.toContainText("AUTH_TOKEN_MISMATCH");
  await page.getByTestId("setup-error-words-i").click();
  const setupCard = page.locator("#setup-error-words");
  await expect(setupCard).toBeVisible();
  await expect(setupCard).toContainText("What the gateway said: “refused: [removed]”");
  await expect(setupCard).toContainText("The gateway's code: AUTH_TOKEN_MISMATCH");
});

// A gateway on another protocol: the address form says both versions and what to do, with Try
// again, which repeats the handshake alone. No code is on the first level.
for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-263: a gateway on another protocol: the form names both versions and offers Try again, with no code first", async ({
        page,
      }) => {
        // Even with bots saved from before, the connection screen covers the window.
        await openFixture(page, `scene=protocol-mismatch&${OTTO_DISK}`, theme);
        const alert = page.getByRole("alert");
        await expect(alert.locator("strong")).toHaveText("Could not connect");
        await expect(alert).toContainText(
          "This gateway speaks protocol 5. This version of Clawtrate speaks protocol 4. Update the one that is older, then try again.",
        );
        await expect(page.getByText("PROTOCOL_MISMATCH")).toHaveCount(0);
        await expect(page.getByTestId("bot-list")).toHaveCount(0);
        await picture(page, `protocol-mismatch-form-${theme}-${size.name}.png`);
        // Nothing goes to a gateway on another protocol but the handshake, and only on Try again.
        expect(await sent(page)).toEqual([]);
        await alert.getByRole("button", { name: "Try again" }).click();
        await expect(page.getByRole("alert")).toContainText("This gateway speaks protocol 5.");
        expect(await sent(page)).toEqual(["retry"]);
      });
    });
  }
}

/** The connection failure's Get help, beside its Try again, then the panel's AI prompt. */
async function openPrompt(page: Page) {
  await page.getByRole("alert").getByRole("button", { name: "Get help" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByTestId("help-checks")).toBeVisible();
  await panel.getByTestId("help-prompt").click();
  await expect(panel.getByRole("heading", { name: "AI prompt" })).toBeVisible();
  return panel;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test("F-653 F-677: the connection failure's Get help, and its AI prompt's preview", async ({
      page,
    }) => {
      await openFixture(page, `scene=protocol-mismatch&${OTTO_DISK}`, "dark");
      const panel = await openPrompt(page);
      const text = panel.getByTestId("help-prompt-text");
      await expect(text).toContainText("- Error code: PROTOCOL_MISMATCH");
      await expect(text).not.toContainText("127.0.0.1");
      await expect(panel.getByTestId("help-prompt-copy")).toBeFocused();
      await picture(page, `protocol-mismatch-prompt-dark-${size.name}.png`);
    });
  });
}

test.describe("1440 dark, the AI prompt", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-677: Copy prompt copies exactly what the preview shows, sends nothing, and Back returns to the checks", async ({
    page,
  }) => {
    await openFixture(page, `scene=protocol-mismatch&${OTTO_DISK}`, "dark");
    await page.evaluate(() => {
      const written: string[] = [];
      (window as unknown as { written: string[] }).written = written;
      navigator.clipboard.writeText = async (text: string) => {
        written.push(text);
      };
    });
    const panel = await openPrompt(page);
    const shown = await panel.getByTestId("help-prompt-text").textContent();
    expect(shown).toContain("https://clawtrate.dev/docs/#troubleshooting");
    // Nothing is copied until Copy prompt is pressed.
    expect(await page.evaluate(() => (window as unknown as { written: string[] }).written)).toEqual(
      [],
    );
    await panel.getByTestId("help-prompt-copy").click();
    await expect(panel.getByTestId("help-prompt-status")).toHaveText(
      "Copied. Paste it into the AI assistant you use.",
    );
    expect(await page.evaluate(() => (window as unknown as { written: string[] }).written)).toEqual(
      [shown],
    );
    await panel.getByTestId("help-prompt-back").click();
    await expect(panel.getByTestId("help-prompt")).toBeFocused();
    await expect(panel.getByTestId("help-checks")).toBeVisible();
    expect(await sent(page)).toEqual(["helpCheck"]);
  });
});

test("F-227: Cmd/Ctrl+, opens Settings, whose Gateway shows the state, and its Details the address, this device and the granted scopes", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const opener = page.locator(".transcript");
  await opener.focus();
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close settings" })).toBeFocused();
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  await expect(dialog.getByTestId("gateway-state")).toHaveText("Connected");
  await dialog.getByRole("button", { name: "Details", exact: true }).click();
  const facts = dialog.getByTestId("gateway-facts");
  await expect(facts).toContainText("Addressws://127.0.0.1:18789");
  await expect(facts).toContainText("This deviceClawtrate Web · a41c9e02");
  await expect(dialog.getByTestId("granted-scopes")).toHaveText("operator.read");
  // Behind it, nothing can take focus; Tab stays inside, and Escape gives focus back.
  await expect(page.locator(".shell")).toHaveAttribute("inert", "");
  for (let i = 0; i < 6; i += 1) await page.keyboard.press("Tab");
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  // It also opens from the gateway menu.
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(dialog).toBeVisible();
});

test("F-227: the Gateway shows Pairing pending, Connecting and Offline, and the errors for rejected, unreachable and another protocol", async ({
  page,
}) => {
  const cases: Array<[string, string, string | null]> = [
    ["pairing", "Pairing pending", null],
    ["connecting", "Connecting", null],
    [`offline-unreachable&${OTTO_DISK}`, "Offline, trying again", "Can't reach the gateway"],
    [`offline&${OTTO_DISK}`, "Offline", "Can't reach the gateway"],
    ["pairing-ended", "Offline", "The pairing request is no longer pending"],
    [`protocol-mismatch&${OTTO_DISK}`, "Offline", "This gateway speaks another protocol"],
  ];
  for (const [scene, state, problem] of cases) {
    await openFixture(page, `scene=${scene}`, "light");
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
    await expect(dialog.getByTestId("gateway-state")).toHaveText(state);
    if (problem)
      await expect(dialog.getByTestId("gateway-problem").locator("strong")).toHaveText(problem);
    else await expect(dialog.getByTestId("gateway-problem")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Details", exact: true }).click();
    await expect(dialog.getByTestId("granted-scopes")).toHaveText("None while not connected");
  }
});

test("F-457 F-387: Disconnect keeps the pairing and what is on screen until Reconnect, which connects again", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Reconnect" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(dialog.getByTestId("gateway-state")).toHaveText("Disconnected");
  expect(await sent(page)).toContain("suspend");
  expect(await sent(page)).not.toContain("disconnect");
  await page.keyboard.press("Escape");
  // The shell stays, with its saved messages, and the strip and footer say so.
  await expect(page.getByTestId("transcript-turn").first()).toBeVisible();
  await expect(page.getByTestId("status-strip")).toContainText("Disconnected");
  await expect(
    page.getByRole("button", { name: /, disconnected\. Open the gateway menu\.$/ }).last(),
  ).toBeVisible();
  // Reconnect: Connecting, then Connected.
  await page.keyboard.press("ControlOrMeta+,");
  // The gateway's answer is held while the check looks: Connecting lasts only until it comes.
  await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
  );
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await expect(dialog.getByTestId("gateway-state")).toHaveText("Connecting");
  await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release(),
  );
  await expect(dialog.getByTestId("gateway-state")).toHaveText("Connected");
  await expect(dialog.getByRole("button", { name: "Disconnect" })).toBeVisible();
});

for (const action of [
  {
    label: "Reconnect",
    type: "retry",
    state: "Disconnected",
    message: "Could not reconnect to this gateway.",
  },
  {
    label: "Disconnect",
    type: "suspend",
    state: "Connected",
    message: "Could not disconnect from this gateway.",
  },
]) {
  test(`F-457: Settings reports a refused ${action.label} and keeps the gateway ${action.state}`, async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
    if (action.type === "retry") {
      await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
    }
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.evaluate(
      (type) =>
        (
          window as unknown as { clawtrateFixture: { refuse(type: string): void } }
        ).clawtrateFixture.refuse(type),
      action.type,
    );
    const button = dialog.getByRole("button", { name: action.label, exact: true });
    await button.click();
    await expect(dialog.getByRole("alert")).toHaveText(action.message);
    await expect(dialog.getByTestId("gateway-state")).toHaveText(action.state);
    await expect(button).toBeEnabled();
    expect(errors).toEqual([]);
  });
}

test("F-227 F-387 F-457: focus stays in Settings when Disconnect and Reconnect replace each other, and goes back to the gateway button", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  // Opened from the gateway menu, from the keyboard.
  const gatewayButton = page.getByRole("button", { name: /Open the gateway menu\.$/ }).last();
  await gatewayButton.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Settings" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("button", { name: "Close settings" })).toBeFocused();
  // The Gateway, its heading focused; Disconnect, the This gateway card's last row, pressed from
  // the keyboard: Reconnect takes its place, and focus.
  await dialog.getByRole("button", { name: "Gateway", exact: true }).press("Enter");
  await dialog.getByRole("button", { name: "Disconnect" }).focus();
  await expect(dialog.getByRole("button", { name: "Disconnect" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByTestId("gateway-state")).toHaveText("Disconnected");
  await expect(dialog.getByRole("button", { name: "Reconnect" })).toBeFocused();
  // And back: Disconnect takes Reconnect's place.
  await page.keyboard.press("Enter");
  await expect(dialog.getByTestId("gateway-state")).toHaveText("Connected");
  await expect(dialog.getByRole("button", { name: "Disconnect" })).toBeFocused();
  // Escape still reaches the dialog, and focus returns to the gateway button.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(gatewayButton).toBeFocused();
});

test("F-387: while it tries again by itself the row says so and offers Disconnect, which stops the retries; then Reconnect", async ({
  page,
}) => {
  await openFixture(page, `scene=offline-unreachable&${OTTO_DISK}`, "light");
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  const state = dialog.getByTestId("gateway-state");
  await expect(state).toHaveText("Offline, trying again");
  await expect(dialog.getByTestId("gateway-problem")).toContainText("Nothing answered");
  // One action: Disconnect while it retries, Reconnect once stopped.
  await expect(dialog.getByRole("button", { name: "Reconnect" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(state).toHaveText("Disconnected");
  expect(await sent(page)).toContain("suspend");
  await expect(dialog.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  expect(await sent(page)).toContain("retry");
});

test("F-387: Reconnect from a failed connection goes to Connecting, then back to trying again with the error", async ({
  page,
}) => {
  await openFixture(page, `scene=offline-down&${OTTO_DISK}`, "light");
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  const state = dialog.getByTestId("gateway-state");
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(state).toHaveText("Disconnected");
  // The gateway's answer is held while the check looks: Connecting lasts only until it comes.
  await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
  );
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await expect(state).toHaveText("Connecting");
  await expect(dialog.getByTestId("gateway-problem")).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release(),
  );
  await expect(state).toHaveText("Offline, trying again");
  const problem = dialog.getByTestId("gateway-problem");
  await expect(problem.locator("strong")).toHaveText("Can't reach the gateway");
  await expect(problem).toContainText("Nothing answered at 127.0.0.1:18789.");
  // It retries by itself again, so Disconnect is the row's action.
  await expect(dialog.getByRole("button", { name: "Disconnect" })).toBeVisible();
  expect((await sent(page)).filter((type) => type === "retry")).toHaveLength(1);
});
