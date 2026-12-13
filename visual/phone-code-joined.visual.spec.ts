// The phone that joined with a code, on both of Settings › Machines' code sheets (F-506), dark at
// 1440 and at phone width: This Mac's, and a machine added over SSH. Once phone A joins with the
// sheet's code, another phone B joining with its own code, even with the same name, leaves the
// sheet on A, with Remove and none of the spent code's QR, Copy or Make a new code; Cancel in
// Remove's question sends nothing, and Remove removes A alone, once. A phone that joined with an
// earlier code never claims the sheet, and a closed sheet or another connection lets A go. Every
// name, id and code is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

type Fixture = {
  invoke(command: { type: string; deviceId?: string }): Promise<unknown>;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

/** A sheet's two uses: how each makes its code, removes its phone, and opens. */
const USES = [
  {
    use: "This Mac",
    make: "phoneWifiCode",
    remove: "phoneRemove",
    sheet: "this-mac-phone-sheet",
    card: "this-mac-phone",
    machine: "here",
    query: `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`,
  },
  {
    use: "a machine added over SSH",
    make: "otherComputerPhoneCode",
    remove: "machinePhoneRemove",
    sheet: "machine-phone-sheet",
    card: "machine-phone",
    machine: "ssh",
    query: `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
  },
] as const;
type Use = (typeof USES)[number];

/**
 * The app with each code the use's engine makes numbered `code-1`, `code-2`…, and its phone
 * removals answered here and kept, by device id. Settings opens on the machine's page.
 */
async function open(page: Page, use: Use) {
  await openFixture(page, use.query);
  await page.evaluate(
    ({ make, remove, machine }) => {
      const w = window as unknown as { clawtrateFixture: Fixture; removed: string[] };
      const fixture = w.clawtrateFixture;
      w.removed = [];
      let codes = 0;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type === remove) {
          w.removed.push(command.deviceId!);
          return Promise.resolve({ kind: "removed" });
        }
        if (command.type === "machinesFound") return Promise.resolve([]);
        if (command.type !== make) return invoke(command);
        const codeId = `code-${++codes}`;
        if (make === "otherComputerPhoneCode")
          return Promise.resolve({
            kind: "made",
            link: "clawtrate://pair?host=homelab.example.com&code=PICTURESONLYABCDEFGH",
            expiresAtMs: Date.now() + 5 * 60_000,
            host: "homelab.example.com",
            codeId,
          });
        return invoke(command).then((answer) => ({ ...(answer as object), codeId }));
      };
      // A machine added over SSH, the app on it.
      if (machine === "ssh")
        fixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            engine: true,
            computer: "homelab",
            otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
            machine: {
              kept: { name: "homelab", current: true, revoked: false, removal: null },
              run: null,
            },
          },
        }));
    },
    { make: use.make, remove: use.remove, machine: use.machine },
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await settings.locator(`[data-machine="${use.machine}"] .mh-open`).click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** Make a code on the machine's page: the sheet it opens on that code. */
async function makeCode(page: Page, use: Use) {
  await page
    .getByTestId(use.card)
    .getByRole("button", { name: "Make a code", exact: true })
    .click();
  const sheet = page.getByTestId(use.sheet);
  await expect(sheet.getByRole("button", { name: "Copy code" })).toBeVisible();
  return sheet;
}

/** The engine's notice: `deviceId`, named `name`, joined with `codeId`. */
const joins = (page: Page, codeId: string, deviceId: string, name = "iPhone") =>
  page.evaluate(
    (joined) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, joined },
      })),
    { codeId, deviceId, name },
  );

const removed = (page: Page) =>
  page.evaluate(() => (window as unknown as { removed: string[] }).removed);

/** Panel 2, the phone that joined: its name, Remove, and nothing of the spent code. */
async function onPhone(sheet: Locator, name = "iPhone") {
  await expect(sheet.getByText(`${name} is connected`)).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Remove" })).toBeVisible();
  await expect(sheet.getByRole("img", { name: "QR code of the setup code" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Copy code" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Make a new code" })).toHaveCount(0);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const use of USES)
    test.describe(`The phone that joined, on ${use.use}'s code sheet, at ${size.name}`, () => {
      test.use(contextFor(size));

      test("another phone of the same name joining with its own code leaves the sheet on the first", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        // B, with a code made elsewhere.
        await joins(page, "code-9", "device-b");
        await onPhone(sheet);
      });

      test("Cancel sends nothing, even as another phone joins; then Remove removes the first alone, once", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await sheet.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        // B joins while the question is open: it stays, on A.
        await joins(page, "code-9", "device-b");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(ask).toHaveCount(0);
        await onPhone(sheet);
        expect(await removed(page)).toEqual([]);
        await sheet.getByRole("button", { name: "Remove" }).click();
        await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
        await expect(sheet).toHaveCount(0);
        expect(await removed(page)).toEqual(["device-a"]);
      });

      test("a phone that joined with an earlier code never claims the sheet", async ({ page }) => {
        await open(page, use);
        await joins(page, "code-0", "device-old", "iPad");
        const sheet = await makeCode(page, use);
        await expect(sheet.getByText("iPad is connected")).toHaveCount(0);
        await joins(page, "code-9", "device-b");
        await expect(sheet.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(sheet.getByText("is connected")).toHaveCount(0);
      });

      test("a closed sheet lets the phone go: a new code's sheet is its own", async ({ page }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await sheet.getByRole("button", { name: "Done" }).click();
        await expect(sheet).toHaveCount(0);
        const again = await makeCode(page, use);
        await joins(page, "code-9", "device-b");
        await expect(again.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(again.getByText("is connected")).toHaveCount(0);
      });

      test("another connection lets the phone go, and it is not taken back", async ({ page }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        // A new hello: another connection to the engine. The notice for this code is still there.
        await page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
            (state) => ({
              ...state,
              connection: { ...state.connection, hello: state.connection.hello + 1 },
            }),
          ),
        );
        await expect(sheet.getByText("is connected")).toHaveCount(0);
        expect(await removed(page)).toEqual([]);
      });
    });
