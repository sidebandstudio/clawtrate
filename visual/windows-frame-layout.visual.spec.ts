import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const desktop = SIZES.find((size) => size.name === "1440")!;
test.use(contextFor(desktop));

// The first connection to a new engine, with one agent still to set up and no other machines.
async function firstRun(page: Page, query: string) {
  await openFixture(
    page,
    `scene=first-bot&access=admin&accounts=none&host=windows&engine=on&${query}`,
  );
  await page.getByTestId("new-bot").waitFor();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await provideAgent(page, "not-signed-in");
}

async function provideAgent(page: Page, status: "ready" | "not-signed-in") {
  await page.evaluate((agentState) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: {
        invoke(command: { type: string }): Promise<unknown>;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = (command) =>
      command.type === "machinesFound" ? Promise.resolve([]) : invoke(command);
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this computer",
        scopes: ["read", "operate", "manage", "owner"],
      },
      engineAgents: [
        {
          agent: "codex",
          state: agentState,
          canInstall: true,
          canSignIn: true,
          installCommand: null,
          installing: false,
          installUnfinished: false,
          signingIn: false,
          lastSignIn: null,
        },
      ],
    }));
  }, status);
}

for (const { name, width, height, query, row } of [
  { name: "a wide window", width: 1440, height: 900, query: "zoom=1", row: 40 },
  {
    name: "one pane in full screen",
    width: 600,
    height: 450,
    query: "zoom=2&fullScreen=true",
    row: 24,
  },
]) {
  test(`#312: on Windows both first-run pages fill the space below the title row in ${name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await firstRun(page, query);
    await expect(page.getByTestId("titlebar")).toHaveCSS("height", `${row}px`);
    for (const id of ["where-bots-live", "first-run"]) {
      const dialog = page.getByTestId(id);
      await expect(dialog).toBeVisible();
      expect(await dialog.boundingBox()).toEqual({ x: 0, y: row, width, height: height - row });
      expect(await dialog.evaluate((el) => getComputedStyle(el, "::backdrop").top)).toBe(
        `${row}px`,
      );
      const bar = page.getByTestId("titlebar");
      await expect(bar).toHaveCSS("-webkit-app-region", "drag");
      const onePane = width < 688;
      if (onePane) {
        // One pane shows no brand in the row: F10 opens the menu there.
        await expect(bar.locator(":scope > :visible")).toHaveCount(0);
      } else {
        // The brand opens the menu.
        const menu = bar.getByRole("button", { name: /^Clawtrate\b/ });
        await expect(menu).toHaveCSS("-webkit-app-region", "no-drag");
        const box = (await menu.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(row);
        await menu.click();
      }
      await page.keyboard.press("F10");
      expect(
        await page.evaluate(
          (count) =>
            (window as unknown as { windowMenus: { keyboard: boolean }[] }).windowMenus
              .slice(-count)
              .map((at) => at.keyboard),
          onePane ? 1 : 2,
        ),
      ).toEqual(onePane ? [true] : [false, true]);
      await expect(dialog).toBeVisible();
      if (id === "where-bots-live")
        await dialog.getByRole("button", { name: "Use this computer" }).click();
    }
    await page.getByTestId("first-run").getByRole("button", { name: "Skip for now" }).click();
    await expect(page.getByTestId("first-run")).toHaveCount(0);
    // The window's own row has the menu again, in one pane through the rail's brand, and once.
    const own = page.locator(".app > [data-testid=titlebar] .window-menu");
    if (width < 688) await expect(own).toBeHidden();
    else await expect(own).toBeVisible();
    expect(await page.locator(".window-menu:visible").count()).toBeLessThanOrEqual(1);
    await expect(page.locator("dialog .window-menu")).toHaveCount(0);
  });
}

test("#312: a Windows restart confirmation stays usable when the title row narrows to one pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 688, height: 560 });
  await openFixture(
    page,
    `scene=stopped-not-sent&${OTTO_DISK}&updates=ready&host=windows&panel=closed`,
  );
  const bar = page.getByTestId("titlebar");
  await bar.locator(".update-button").click();
  await bar
    .getByTestId("update-panel")
    .getByRole("button", { name: "Restart", exact: true })
    .click();
  const confirm = page.getByRole("alertdialog", { name: "Restart to update?" });
  const cancel = confirm.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await page.setViewportSize({ width: 687, height: 560 });
  await expect(bar.locator(".update-button")).toBeHidden();
  await expect(confirm).toBeInViewport({ ratio: 1 });
  expect((await confirm.boundingBox())!.y).toBeGreaterThanOrEqual(
    (await bar.boundingBox())!.height,
  );
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(confirm).toHaveCount(0);
  await expect(bar).toHaveCSS("-webkit-app-region", "drag");
});

test("#312: minimizing the theme editor leaves the Windows title row draggable until a modal opens", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&host=windows&panel=closed&access=admin&engine=on&designer=on`,
  );
  const bar = page.getByTestId("titlebar");
  const editor = page.getByTestId("theme-panel");
  const pill = page.getByTestId("theme-panel-pill");
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await editor.getByRole("button", { name: "Minimize" }).click();
  await expect(editor).toBeHidden();
  await expect(bar).toHaveCSS("-webkit-app-region", "drag");
  await expect(bar.getByRole("button", { name: /^Clawtrate\b/ })).toHaveCSS(
    "-webkit-app-region",
    "no-drag",
  );
  await expect(pill).toHaveCSS("-webkit-app-region", "no-drag");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator(".search-layer:modal")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-covered", "");
  // Chromium can serialize a cleared app region as no-drag.
  await expect(bar).not.toHaveCSS("-webkit-app-region", "drag");
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCSS("-webkit-app-region", "drag");
  await pill.click();
  await expect(editor).toBeVisible();
});

test("#312: the minimized Windows theme draft can reopen after machine setup closes", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&host=windows&panel=closed&access=admin&engine=on&designer=on`,
  );
  await provideAgent(page, "ready");
  const editor = page.getByTestId("theme-panel");
  const name = editor.getByRole("textbox", { name: "Theme name" });
  const pill = page.getByTestId("theme-panel-pill");
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await name.fill("Winter notebook");
  await editor.getByRole("button", { name: "Minimize" }).click();
  await expect(pill).toBeVisible();

  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.getByRole("button", { name: /^Computers/ }).first()).toBeVisible();
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.locator('[data-machine="here"] .mh-open').click();
  await settings.getByRole("button", { name: "What your bots run on" }).click();
  const setup = page.getByTestId("first-run");
  await expect(
    setup.getByTestId("titlebar").getByRole("button", { name: /^Clawtrate\b/ }),
  ).toBeVisible();
  await setup.getByRole("button", { name: "Done" }).click();
  await expect(setup).toHaveCount(0);

  await expect(page.getByTestId("titlebar").getByTestId("theme-panel-pill")).toBeVisible();
  await pill.click();
  await expect(name).toHaveValue("Winter notebook");
});
