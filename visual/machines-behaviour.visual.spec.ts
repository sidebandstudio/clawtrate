// How Settings, Machines behaves (docs/design/controls.md sections 2, 15 and 19)
// in the fixture: the defaults as one radio group with one tab stop, a save
// announced only once read back, what device access alone allows, another
// record changed only with admin, and Back returning to the row that opened it.
import { expect, test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import {
  contextFor,
  moveTarget,
  openFixture,
  OTTO_DISK,
  picture,
  sentStamp,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const PANE = `scene=main&${OTTO_DISK}&panel=open&tab=settings`;

test.use(contextFor(WIDE, "light"));

const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
    ).clawtrateFixture.sent.map((each) => ({ ...each })),
  );
/** Settings' live region. */
const settingsAnnouncer = (page: Page) =>
  page.getByRole("dialog", { name: "Settings" }).getByTestId("b-announcer");

/** Settings › Computer, and from there a machine's page by its name, or "devices". */
async function openMachines(page: Page, to?: string) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Computer", exact: true }).click();
  await expect(page.getByTestId("machine-rows")).toBeVisible();
  if (to) await machinePage(page, to);
}

/** From Computer's first level, a machine's page by its name, or the paired devices. */
async function machinePage(page: Page, to: string) {
  const settings = page.getByRole("dialog", { name: "Settings" });
  await (
    to === "devices"
      ? settings.getByTestId("paired-devices")
      : settings.locator(`[data-machine="${to}"] button`)
  ).click();
  const title = settings.locator("#b-section-title");
  await expect(title).toHaveText(to === "devices" ? "Paired devices" : to);
  // The machine page moves focus on the next frame. Wait for it before using the keyboard.
  await expect(title).toBeFocused();
}

/** Back from a machine's page or the paired devices to Computer's first level. */
const backToComputer = (page: Page) =>
  page.getByRole("button", { name: "Back to Computer" }).click();

type Fixture = {
  invoke: (command: { type: string }) => Promise<unknown>;
  getState: () => ClawtrateState;
  setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
};
/** The connection again, with other scopes: a reconnect at another tier. */
const reconnect = (page: Page, admin: boolean) =>
  page.evaluate((admin) => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        scopes: admin ? ["operator.read", "operator.admin"] : ["operator.read"],
        canAdmin: admin,
        canWrite: admin,
        connectedAt: (state.connection.connectedAt ?? 0) + 1,
      },
    }));
  }, admin);

test("#450: a Remove confirmation sends the target of the read its row came from, not the host's now", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "media-box");
  await page.getByRole("button", { name: "Remove media-box…" }).click();
  // The host is pointed at a gateway anew while the confirmation is open.
  const before = await moveTarget(page);
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => sentStamp(page, "removeMachine")).toEqual(before);
});

test("F-157: a removal that completes after the connection's access changed leaves nothing behind", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "media-box");
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "removeMachine"
        ? new Promise((_resolve, reject) => {
            (window as unknown as { finishRemove: () => void }).finishRemove = () =>
              reject(new Error("Details from the old admin connection"));
          })
        : original(command);
  });
  await page.getByRole("button", { name: "Remove media-box…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await reconnect(page, false);
  // The connection changed: Computer is back at its first level.
  await expect(page.getByTestId("paired-devices")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { finishRemove: () => void }).finishRemove());
  await page.waitForTimeout(300);
  await expect(page.getByText("Details from the old admin connection")).toHaveCount(0);
});

test("F-156: a machine's defaults are one radio group: one tab stop, arrows move and choose, saved only once read back", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "media-box");
  const file = page.locator('[data-testid="approvals-file"][data-machine="media-box"]');
  const group = file.getByRole("radiogroup");
  await expect(group).toHaveAccessibleName("File defaults");
  // The `*` entry is counted as what it is: another entry of the file.
  await expect(file).toContainText("Other file entries: 1.");
  await expect(group.getByRole("radio", { checked: true })).toHaveAccessibleName(
    "Ask for commands not on the allowlist",
  );
  await expect(group.locator('[tabindex="0"]')).toHaveCount(1);
  await group.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(group.getByRole("radio", { name: "Ask every time" })).toBeFocused();
  await expect(settingsAnnouncer(page)).toHaveText("Saved. media-box: Ask every time");
  await expect(group.getByRole("radio", { checked: true })).toHaveAccessibleName("Ask every time");
  expect((await sent(page)).filter((c) => c.type === "setMachineDefaults")).toEqual([
    {
      type: "setMachineDefaults",
      machineId: expect.any(String),
      choice: "always",
      expectedHash: "m1",
    },
  ]);
  // The file's settings, and no outcome of a command worked out from them.
  await expect(page.getByTestId("machines")).not.toContainText("Effective");
  await expect(page.getByTestId("machines")).not.toContainText("Every command asks");
});

test("F-156: a second choice waits until the file the first one wrote is shown", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "media-box");
  const group = page
    .locator('[data-testid="approvals-file"][data-machine="media-box"]')
    .getByRole("radiogroup");
  await group.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await expect(settingsAnnouncer(page)).toHaveText("Saved. media-box: Ask every time");
  await expect(group.getByRole("radio", { checked: true })).toHaveAccessibleName("Ask every time");
  expect((await sent(page)).filter((c) => c.type === "setMachineDefaults")).toHaveLength(1);
  await expect(page.getByTestId("approvals-error")).toHaveCount(0);
});

test("F-156: an approvals file is shown only with admin, and a machine not connected says so", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=write&machine=offline`, "light");
  await openMachines(page);
  await expect(page.getByTestId("approvals-unavailable").first()).toHaveText(
    "Seeing a machine's approvals needs admin access.",
  );
  await expect(page.getByRole("radiogroup")).toHaveCount(0);
  await page.goto(page.url().replace("access=write", "access=admin"));
  await openMachines(page, "media-box");
  await expect(page.locator('[data-machine="media-box"]').first()).toContainText(
    "Not connected · Last seen",
  );
  await expect(
    page.locator('[data-testid="approvals-file"][data-machine="media-box"]'),
  ).toContainText("media-box isn't connected, so its file can't be read now.");
});

test("F-157: without device access the section says why; with it alone, only this device's own name changes", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=write&devices=noscope&pairing=grant`, "light");
  await openMachines(page, "devices");
  await expect(page.getByTestId("devices-unavailable")).toHaveText(
    "Seeing paired devices needs device access.",
  );
  // The gateway grants device access (the fixture's pairing=grant), asked for outside this page.
  await page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { send: (command: object) => Promise<void> } }
    ).clawtrateFixture.send({ type: "requestAccess", tier: "pairing" }),
  );
  // The new access reads Computer again, at its first level.
  await machinePage(page, "devices");
  const list = page.getByTestId("device-list");
  await expect(list).toBeVisible();
  await expect(list.locator("dt").first()).toHaveText("This device");
  // Below admin the gateway lists only this device, and the page says so.
  await expect(list.locator("dt")).toHaveCount(1);
  await expect(page.getByTestId("devices-own-only")).toHaveText(
    "Without admin access, the gateway lists only this device.",
  );
  // The gateway lets a device token below admin change only its own record.
  await expect(list.getByRole("button", { name: "Rename" })).toHaveCount(1);
  await expect(list.getByRole("button", { name: "Remove" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await expect(
    page.getByTestId("machine-list").getByRole("button", { name: "Rename" }),
  ).toHaveCount(0);
  await list.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: /New name for Clawtrate on this Mac/ }).fill("Desk");
  await page.keyboard.press("Enter");
  await expect(settingsAnnouncer(page)).toHaveText("Renamed");
  await expect(list).toContainText("Desk");
});

test("F-157: a paired-device list cut to its bound says how many it leaves out", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const result = await original(command);
      return command.type === "readMachines"
        ? { ...(result as object), devicesOmitted: 3 }
        : result;
    };
  });
  await openMachines(page, "devices");
  await expect(page.getByTestId("devices-omitted")).toHaveText(
    "3 more paired devices aren't listed.",
  );
});

test("F-157: a rename that completes after its form was cancelled leaves another form open", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "devices");
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "renameDevice"
        ? new Promise((resolve) => {
            (window as unknown as { finishRename: () => void }).finishRename = () =>
              resolve(undefined);
          })
        : original(command);
  });
  const list = page.getByTestId("device-list");
  await list.getByRole("button", { name: "Rename" }).nth(1).click();
  await page.getByRole("textbox", { name: /New name for Clawtrate on iPhone/ }).fill("Phone");
  await page.keyboard.press("Enter");
  await list.getByRole("button", { name: "Cancel" }).click();
  await list.getByRole("button", { name: "Rename" }).first().click();
  const other = page.getByRole("textbox", { name: /New name for Clawtrate on this Mac/ });
  await other.fill("Desk");
  await page.evaluate(() => (window as unknown as { finishRename: () => void }).finishRename());
  await expect(settingsAnnouncer(page)).toHaveText("Renamed");
  await expect(other).toHaveValue("Desk");
});

test("F-157: with admin, another device is renamed and a machine removed after a confirmation that promises nothing more", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  // media-box as the gateway can list a machine that is connected but not paired.
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const result = await original(command);
      if (command.type !== "readMachines") return result;
      const view = result as { machines: Array<{ name: string; node: object | null }> };
      return {
        ...view,
        machines: view.machines.map((row) =>
          row.name === "media-box" ? { ...row, node: { ...row.node, paired: false } } : row,
        ),
      };
    };
  });
  await openMachines(page, "media-box");
  // The gateway removes only a paired record: no Remove for the unpaired one.
  await expect(page.getByRole("button", { name: "Remove media-box…" })).toHaveCount(0);
  await backToComputer(page);
  await machinePage(page, "devices");
  const list = page.getByTestId("device-list");
  // A paired client's last-seen reason, as the gateway gives it.
  await expect(list).toContainText(/Last seen .+ \(connect\)/);
  await expect(page.getByTestId("devices-own-only")).toHaveCount(0);
  await list.getByRole("button", { name: "Rename" }).nth(1).click();
  await page.getByRole("textbox", { name: /New name for Clawtrate on iPhone/ }).fill("Phone");
  await page.keyboard.press("Enter");
  await expect(settingsAnnouncer(page)).toHaveText("Renamed");
  await expect(list).toContainText("Phone");
  await backToComputer(page);
  await machinePage(page, "studio-mac");
  await page.getByRole("button", { name: "Remove studio-mac…" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Asks the gateway to remove studio-mac's pairing.");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(settingsAnnouncer(page)).toHaveText("Removed");
  // Its page is gone with it: Computer's rows, without it.
  await expect(page.getByTestId("machine-rows")).toBeVisible();
  await expect(page.getByTestId("machine-rows")).not.toContainText("studio-mac");
});

test("F-156: Home or End onto the checked choice saves nothing and leaves the choices usable", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "media-box");
  const group = page
    .locator('[data-testid="approvals-file"][data-machine="media-box"]')
    .getByRole("radiogroup");
  await group.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(settingsAnnouncer(page)).toHaveText("Saved. media-box: Ask every time");
  const first = group.getByRole("radio", { name: "Ask every time" });
  await expect(first).toHaveAttribute("aria-checked", "true");
  await expect(first).not.toHaveAttribute("aria-disabled", "true");
  // Ask every time is the first choice: Home stays on it, and End then Home comes back to it.
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await expect(first).not.toHaveAttribute("aria-disabled", "true");
  expect((await sent(page)).filter((c) => c.type === "setMachineDefaults")).toHaveLength(1);
  await page.keyboard.press("End");
  await expect(settingsAnnouncer(page)).toHaveText("Saved. media-box: Never allow");
  await expect(group.getByRole("radio", { name: "Never allow" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("End");
  await expect(group.getByRole("radio", { name: "Never allow" })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect((await sent(page)).filter((c) => c.type === "setMachineDefaults")).toHaveLength(2);
});

test("F-156: one machine's pending save keeps its choices waiting while another machine's is saved", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "media-box");
  // media-box's write is held until the test lets it go.
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "setMachineDefaults" &&
      (command as { machineId?: string }).machineId !== "gateway"
        ? new Promise((resolve) => {
            (window as unknown as { finishWrite: () => void }).finishWrite = () =>
              resolve(original(command));
          })
        : original(command);
  });
  const mediaGroup = page
    .locator('[data-testid="approvals-file"][data-machine="media-box"]')
    .getByRole("radiogroup");
  const gatewayGroup = page
    .locator('[data-testid="approvals-file"]:not([data-machine="media-box"])')
    .getByRole("radiogroup");
  await mediaGroup.getByRole("radio", { name: "Ask every time" }).click();
  await expect(mediaGroup.getByRole("radio", { name: "Ask every time" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  // Each file is on its machine's page.
  await backToComputer(page);
  await machinePage(page, "The gateway's machine");
  await gatewayGroup.getByRole("radio", { name: "Ask every time" }).click();
  await expect(settingsAnnouncer(page)).toHaveText(/^Saved\. .*: Ask every time$/);
  await expect(gatewayGroup.getByRole("radio", { checked: true })).toHaveAccessibleName(
    "Ask every time",
  );
  // media-box's file is still the one its pending write was made over.
  await backToComputer(page);
  await machinePage(page, "media-box");
  await expect(mediaGroup.getByRole("radio", { name: "Ask every time" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.evaluate(() => (window as unknown as { finishWrite: () => void }).finishWrite());
  await expect(mediaGroup.getByRole("radio", { checked: true })).toHaveAccessibleName(
    "Ask every time",
  );
  await expect(mediaGroup.getByRole("radio", { name: "Ask every time" })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("F-157: a removal that completes after its confirmation was cancelled leaves another confirmation open", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin`, "light");
  await openMachines(page, "studio-mac");
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "removeMachine"
        ? new Promise((resolve) => {
            (window as unknown as { finishRemove: () => void }).finishRemove = () =>
              resolve(original(command));
          })
        : original(command);
  });
  await page.getByRole("button", { name: "Remove studio-mac…" }).click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm.getByRole("button", { name: "Remove…" })).toBeDisabled();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await backToComputer(page);
  await machinePage(page, "devices");
  await page
    .getByTestId("device-list")
    .getByRole("button", { name: "Remove", exact: true })
    .first()
    .click();
  await expect(confirm).toContainText("Asks the gateway to remove");
  await expect(confirm).not.toContainText("studio-mac");
  // The other confirmation's removal isn't this one's.
  await expect(confirm.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
  await page.evaluate(() => (window as unknown as { finishRemove: () => void }).finishRemove());
  await expect(settingsAnnouncer(page)).toHaveText("Removed");
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
  // The machine is gone from Computer's own list, which the devices page doesn't draw.
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await backToComputer(page);
  await expect(page.getByTestId("machine-rows")).toBeVisible();
  await expect(page.getByTestId("machine-rows")).not.toContainText("studio-mac");
});

// Computer's first level as cards: Machines, then Paired devices, each machine's state a dot and
// words, no filled button with full access, and each row still opening its page.
test("Computer is cards: Machines with each state a dot and words, then the Paired devices row", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&access=admin&machine=offline`, "light");
  await openMachines(page);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const body = settings.locator(".b-section-body");
  // One label: the Paired devices row carries its own name.
  await expect(body.locator("h4.b-group")).toHaveText(["Machines"]);
  await expect(body.locator('.button[data-variant="primary"]')).toHaveCount(0);
  const cards = body.locator(".settings-card");
  await expect(cards).toHaveCount(2);
  await expect(body.locator("button")).toHaveCount(await cards.locator("button").count());
  // Each machine's name and state, as before; the dot says connected only when it is.
  for (const [name, state, tone] of [
    ["The gateway's machine", "Connected", "ok"],
    ["media-box", /^Last seen /, null],
    ["studio-mac", /^Last seen /, null],
  ] as const) {
    const row = cards.nth(0).locator(`[data-machine="${name}"] button`);
    await expect(row.locator(".settings-card-state")).toHaveText(state);
    const dot = row.locator(".settings-card-dot");
    if (tone) await expect(dot).toHaveAttribute("data-tone", tone);
    else await expect(dot).not.toHaveAttribute("data-tone");
  }
  await expect(cards.nth(1).getByTestId("paired-devices")).toHaveAccessibleName("Paired devices 2");
  await machinePage(page, "media-box");
  await backToComputer(page);
  await expect(cards.nth(0).locator('[data-machine="media-box"] button')).toBeFocused();
});

// A long machine name beside its state: where the two don't fit on one line, the state goes under
// the name, left-aligned, and the name keeps the row's width. Neither is cut.
const LONG = "Production Rendering and Video Archival Workstation 01";
for (const size of [{ name: "320", width: 320, height: 700, phone: true }, PHONE])
  test.describe(`a long machine name at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("the state goes under the name, and the name keeps the row's width", async ({ page }) => {
      await openFixture(page, `${PANE}&access=admin&machine=offline`, "dark");
      await page.evaluate((long) => {
        const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
        const original = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const result = await original(command);
          if (command.type !== "readMachines") return result;
          const view = result as { machines: Array<{ name: string }> };
          return {
            ...view,
            machines: view.machines.map((row) =>
              row.name === "studio-mac" ? { ...row, name: long } : row,
            ),
          };
        };
      }, LONG);
      await openMachines(page);
      const row = page.locator(`[data-machine="${LONG}"] button`);
      const name = row.locator(".m-row-name");
      const state = row.locator(".settings-card-state");
      await expect(state).toHaveText(/^Last seen /);
      const rowBox = (await row.boundingBox())!;
      const nameBox = (await name.boundingBox())!;
      const stateBox = (await state.boundingBox())!;
      expect(nameBox.width).toBeGreaterThanOrEqual(rowBox.width / 2);
      // Under the name, at its left, whole on one line.
      expect(stateBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1);
      expect(Math.abs(stateBox.x - nameBox.x)).toBeLessThanOrEqual(1);
      expect(await state.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      // The name on at most two lines.
      expect(nameBox.height).toBeLessThanOrEqual(
        2 * parseFloat(await name.evaluate((each) => getComputedStyle(each).lineHeight)) + 1,
      );
      await picture(page, `machines-long-name-dark-${size.name}.png`);
    });
  });
