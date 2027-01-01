import { writeFileSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import type { BotHome, BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  showList,
  SIZES,
} from "./fixture.ts";

type Fixture = {
  switchTarget?: string;
  studioPairing?: string;
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
    send(command: BridgeCommand): Promise<void>;
    sent: BridgeCommand[];
    holdSnapshots(): void;
    releaseSnapshots(): void;
    openLink(raw: string): void;
  };
};

async function homes(page: Page, more = "") {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin${more}`);
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const state = fixture.getState();
    const bots = state.bots.filter((bot) => bot.id === "otto" || bot.id === "pip");
    const tasksByBot = { otto: state.tasksByBot.otto!, pip: state.tasksByBot.pip! };
    const here: BotHome = {
      id: "here",
      name: "this Mac",
      kind: "here",
      current: true,
      connected: true,
      gatewayId: state.connection.gatewayId,
      bots,
      tasksByBot,
    };
    const studio: BotHome = {
      ...here,
      id: "studio",
      name: "Studio",
      kind: "code",
      current: false,
      gatewayId: "studio-engine",
      tasksByBot: {
        ...tasksByBot,
        otto: tasksByBot.otto.map((task) =>
          task.key.endsWith("disk-space") ? { ...task, title: "Studio storage" } : task,
        ),
      },
    };
    const away: BotHome = {
      ...studio,
      id: "office",
      name: "Office",
      gatewayId: "office-engine",
      connected: false,
      bots: bots.slice(0, 1),
    };
    fixture.setState((state) => ({
      ...state,
      bots,
      tasksByBot,
      // The library reads each app's maker. These homes have Pip and Otto only.
      ...(state.apps && {
        apps: state.apps.map((app) => (app.botId === "marlow" ? { ...app, botId: "pip" } : app)),
      }),
      botHomeId: here.id,
      botHomes: [here, studio, away],
      connection: { ...state.connection, engine: true, computer: here.name },
    }));
    const { invoke, send } = fixture;
    fixture.invoke = async (command) => {
      // Remove asks, and hears what ran: the entry goes as a send would take it.
      if (command.type === "otherComputerForget") {
        await fixture.send(command);
        return { state: "removed" };
      }
      if (command.type !== "useBotHome") return invoke(command);
      fixture.sent.push(command);
      const home = fixture.getState().botHomes!.find((home) => home.id === command.homeId);
      if (!home?.connected) return false;
      fixture.setState((state) => {
        const { studioPairing } = window as unknown as Fixture;
        const connection = {
          ...state.connection,
          ...(studioPairing && { pairingId: home.id === "studio" ? studioPairing : "local" }),
          gatewayId: home.gatewayId!,
          computer: home.name,
          status: "connected" as const,
        };
        const read = {
          gatewayId: connection.gatewayId,
          target: connection.target,
          connectedAt: connection.connectedAt,
        };
        return {
          ...state,
          connection,
          discovery: { ...state.discovery, botsRead: read, tasksRead: read },
          botHomes: state.botHomes!.map((each) => ({ ...each, current: each.id === home.id })),
          botHomeId: home.id,
          bots: home.bots,
          tasksByBot: home.tasksByBot,
        };
      });
      return true;
    };
    fixture.send = async (command) => {
      if (command.type !== "retryBotHome" && command.type !== "otherComputerForget")
        return send(command);
      fixture.sent.push(command);
      fixture.setState((state) => {
        const botHomes = state.botHomes!.flatMap((home) =>
          home.id !== command.homeId
            ? [home]
            : command.type === "retryBotHome"
              ? [{ ...home, connected: true }]
              : [],
        );
        // The computer in use removed: This Mac is in use again, as the host does it.
        if (botHomes.some((home) => home.current)) return { ...state, botHomes };
        return {
          ...state,
          botHomeId: here.id,
          botHomes: botHomes.map((home) => ({ ...home, current: home.id === here.id })),
        };
      });
    };
  });
  await showList(page);
  await expect(page.getByTestId("bot")).toHaveCount(5);
}

const otto = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^Otto, .*${name}`) }));
const selected = (page: Page) => page.locator('.bot[aria-current="true"]');

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`Bots on several machines at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#3721: a machine stays beside each bot and one offline machine can retry independently", async ({
      page,
    }) => {
      await homes(page);
      await expect(selected(page)).toHaveAccessibleName(/This Mac/);
      await picture(page, `bot-homes-dark-${size.name}.png`);
      await page.getByRole("button", { name: "Retry Office" }).click();
      await expect(page.getByRole("button", { name: "Retry Office" })).toHaveCount(0);
      await expect(selected(page)).toHaveAccessibleName(/This Mac/);
      await otto(page, "Studio").click();
      await expect(page.locator(".composer-input")).toBeVisible();
      await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto, Studio/);
      await expect(page.locator(".title-pill-machine")).toBeVisible();
      // This Mac's Otto is no longer the open bot, so its list folds: wait out the fade.
      await expect(page.getByRole("list", { name: "Otto's tasks, This Mac" })).toHaveCount(0);
      await picture(page, `bot-home-chat-dark-${size.name}.png`);
      await showList(page);
      await expect(selected(page)).toHaveAccessibleName(/Studio/);
      await page.getByRole("button", { name: /^Pip, .*Studio/ }).click();
      await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Pip, Studio/);
    });

    test("#8929: Routines names the computer whose routines it lists", async ({ page }) => {
      await homes(page, "&routines=on");
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const title = page.getByTestId("routines-view").getByRole("heading", { level: 1 });
      await expect(title).toHaveText("Routines on this Mac");
      // The name is whole beside the page's title.
      expect(await title.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    });

    test("#3721: Settings removes just the selected code pairing", async ({ page }) => {
      await homes(page);
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      const list = page.getByTestId("machines");
      await expect(list.locator('[data-machine="code"]')).toHaveCount(2);
      await picture(page, `machines-many-dark-${size.name}.png`);
      // Remove is for the computer in use: Studio, switched to with Settings closed.
      const toSettings = settings.getByRole("button", { name: "Back to settings" });
      if (await toSettings.isVisible()) await toSettings.click();
      await settings.getByRole("button", { name: "Back to chats" }).click();
      await expect(list).toHaveCount(0);
      expect(
        await page.evaluate(() =>
          (window as unknown as Fixture).clawtrateFixture.invoke({
            type: "useBotHome",
            homeId: "studio",
          }),
        ),
      ).toBe(true);
      await page.keyboard.press("ControlOrMeta+,");
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      await list.getByRole("button", { name: /^Studio/ }).click();
      await page.locator(".mh-remove").click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Remove", exact: true })
        .click();
      // This Mac is in use again, which closes Settings; Computers shows the rest.
      await expect(list).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+,");
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      await expect(list.locator('[data-machine="code"]')).toHaveCount(1);
      await expect(list).toContainText("Office");
    });
  });
}

const pairStudio = (page: Page, id: string) =>
  page.evaluate((id) => {
    (window as unknown as Fixture).studioPairing = id;
  }, id);

async function editGroceries(page: Page) {
  await homes(page, "&apps=some&updates=ready");
  await pairStudio(page, "first");
  // Neither the form nor its app saves the text. Only the frame can keep it.
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { invoke } = fixture;
    fixture.invoke = async (command) => {
      const answer = await invoke(command);
      if (command.type !== "readAppSource" || command.appId !== "app-shopping") return answer;
      const source = `<label>Item<input id="item"></label><button id="add">Add</button>
          <script>
            const item = document.getElementById("item");
            document.getElementById("add").addEventListener("click", async () => {
              await app.records("items").add({ name: item.value });
              item.value = "";
            });
          </script>`;
      return { ...(answer as object), source };
    };
  });
  const groceries = page.locator(".rail-apps").getByRole("button", { name: "Groceries" });
  const field = page.getByTestId("app-surface").frameLocator("iframe").getByLabel("Item");
  const back = async () => {
    await otto(page, "Studio").click();
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto, Studio/);
    await groceries.click();
  };
  await back();
  await field.fill("Green beans");
  return { groceries, field, back };
}

async function addOnceInStudio(page: Page) {
  const field = page.getByTestId("app-surface").frameLocator("iframe").getByLabel("Item");
  await page.getByTestId("app-surface").frameLocator("iframe").getByText("Add").click();
  await expect(field).toHaveValue("");
  const writes = await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent.filter((c) => c.type === "writeApp"),
  );
  expect(writes).toMatchObject([
    { stamp: { gatewayId: "studio-engine" }, ops: [{ values: { name: "Green beans" } }] },
  ]);
}

for (const from of ["Search", "the sidebar"]) {
  test(`#7959: switching computers from ${from} keeps an unfinished app form only for its pairing`, async ({
    page,
  }) => {
    const { field, back } = await editGroceries(page);
    if (from === "Search") {
      await page.locator(".rail-top").getByRole("button", { name: "Search", exact: true }).click();
      await page.getByRole("combobox", { name: "Search" }).fill("Otto");
      await page.getByRole("option", { name: /^Bot Otto, .*on [Tt]his Mac$/ }).click();
    } else await otto(page, "This Mac").click();
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto, This Mac/);
    const parked = page.locator(".a-place[hidden][inert] .a-surface[hidden][inert] iframe");
    await expect(parked).toHaveCount(1);
    // The same edit that holds an idle install also warns before a requested restart.
    await page.getByRole("button", { name: /^Restart to Update/ }).click();
    await page
      .locator(":popover-open")
      .getByRole("button", { name: "Restart", exact: true })
      .click();
    const ask = page.getByRole("alertdialog", { name: "Restart to update?" });
    await expect(ask).toContainText("Restarting discards changes on 1 page.");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await back();
    await expect(field).toHaveValue("Green beans");
    const sentAway = await page.evaluate(() => {
      const { sent } = (window as unknown as Fixture).clawtrateFixture;
      const left = sent.findIndex((c) => c.type === "useBotHome" && c.homeId === "here");
      const returned = sent.findIndex((c, i) => i > left && c.type === "useBotHome");
      if (left < 0 || returned < 0) throw new Error("Missing computer switch");
      return sent.slice(left + 1, returned).filter((c) => "appId" in c);
    });
    expect(sentAway).toEqual([]);
    await addOnceInStudio(page);

    await field.fill("Sweet peas");
    await otto(page, "This Mac").click();
    await expect(parked).toHaveCount(1);
    await pairStudio(page, "replacement");
    await back();
    await expect(field).toHaveValue("");
  });
}

for (const pairing of ["first", "replacement"]) {
  test(`#7959: returning to a sleeping computer keeps the form until its ${pairing} pairing connects`, async ({
    page,
  }) => {
    const { groceries, field } = await editGroceries(page);
    await otto(page, "This Mac").click();
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto, This Mac/);
    await page.evaluate(() => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        botHomes: state.botHomes!.map((home) =>
          home.id === "studio" ? { ...home, connected: false } : home,
        ),
      }));
    });
    await expect(page.getByRole("button", { name: "Retry Studio" })).toBeVisible();

    // The host selects Studio before its connection has come back.
    await page.evaluate(() => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => {
        const connection = { ...state.connection };
        delete connection.pairingId;
        return {
          ...state,
          botHomeId: "studio",
          botHomes: state.botHomes!.map((home) => ({ ...home, current: home.id === "studio" })),
          connection: {
            ...connection,
            computer: "Studio",
            status: "reconnecting",
            gatewayId: null,
          },
          discovery: { ...state.discovery, botsRead: null, tasksRead: null },
        };
      });
    });
    await expect(page.locator(".a-place")).toHaveCount(1);
    await groceries.click();
    const offline = page.getByTestId("app-surface").getByText("Not connected");
    await expect(offline).toBeVisible();
    await expect(field).toBeVisible();
    await expect(field).toHaveValue("Green beans");

    await pairStudio(page, pairing);
    await page.evaluate(async () => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      await fixture.send({ type: "retryBotHome", homeId: "studio" });
      await fixture.invoke({ type: "useBotHome", homeId: "studio" });
    });
    await expect(offline).toHaveCount(0);
    if (pairing === "first") {
      await expect(field).toHaveValue("Green beans");
      await addOnceInStudio(page);
    } else {
      await expect(field).toHaveValue("");
    }
  });
}

for (const paired of ["the same pairing", "a new pairing"])
  test(`#7990: an app's form in a chat stays on its own computer, and comes back to ${paired}`, async ({
    page,
  }) => {
    await homes(page, "&apps=chat");
    await pairStudio(page, "first");
    // Both computers list the same chat with the same app: only the computer tells them apart.
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      const { invoke } = fixture;
      fixture.invoke = async (command) => {
        const answer = await invoke(command);
        if (command.type !== "readAppSource") return answer;
        return { ...(answer as object), source: "<label>Draft<input></label>" };
      };
    });
    const to = async (name: string) => {
      await otto(page, name).click();
      await expect(page.locator(".title-pill")).toHaveAccessibleName(new RegExp(`^Otto, ${name}`));
      const chats = page.getByRole("list", { name: `Otto's tasks, ${name}` });
      await chats.getByRole("button", { name: /^(Disk almost full|Studio storage)/ }).click();
    };
    const draft = page.getByTestId("app-card").frameLocator("iframe").getByLabel("Draft");
    await to("Studio");
    await draft.fill("Slow squats");
    await to("This Mac");
    await expect(page.locator(".kept-pages iframe")).toHaveCount(1);
    await expect(draft).toHaveValue("");
    await draft.fill("Here only");
    if (paired === "a new pairing") await pairStudio(page, "replacement");
    await to("Studio");
    await expect(draft).toHaveValue(paired === "a new pairing" ? "" : "Slow squats");
    await to("This Mac");
    await expect(draft).toHaveValue("Here only");
    const writes = await page.evaluate(() =>
      (window as unknown as Fixture).clawtrateFixture.sent.filter((c) => c.type === "writeApp"),
    );
    expect(writes).toEqual([]);
  });

test("#7959: a fresh pairing cannot refill the form from values the app kept itself", async ({
  page,
}) => {
  await homes(page, "&apps=some");
  const groceries = page.locator(".rail-apps").getByRole("button", { name: "Groceries" });
  const field = page.getByTestId("app-surface").frameLocator("iframe").getByLabel("Item");
  await pairStudio(page, "first");
  await otto(page, "Studio").click();
  await expect(selected(page)).toHaveAccessibleName(/Studio/);
  await groceries.click();
  await field.fill("Green beans");
  // The sample Groceries app writes its field to localStorage on every change.
  await otto(page, "This Mac").click();
  await expect(selected(page)).toHaveAccessibleName(/This Mac/);
  await pairStudio(page, "replacement");
  await otto(page, "Studio").click();
  await expect(selected(page)).toHaveAccessibleName(/Studio/);
  await groceries.click();
  await expect(field).toHaveValue("");
});

test("#3721: a delayed switch opens the exact task and each engine keeps its draft and keyboard focus", async ({
  page,
}) => {
  await homes(page);
  const input = page.locator(".composer-input");
  await input.fill("Local draft");
  const remote = otto(page, "Studio");
  await remote.focus();
  await page.keyboard.press("ArrowRight");
  const disk = page.getByRole("button", { name: /^Studio storage, .*Studio/ });
  await expect(disk).toBeVisible();
  await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.holdSnapshots());
  await disk.press("Enter");
  await expect(input).toHaveValue("Local draft");
  await expect(selected(page)).toHaveAccessibleName(/This Mac/);
  await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.releaseSnapshots());
  await expect(disk).toHaveAttribute("aria-current", "true");
  await expect(disk).toBeFocused();
  await expect(input).toHaveValue("");
  await input.fill("Studio draft");
  await otto(page, "This Mac").click();
  await expect(input).toHaveValue("Local draft");
  await remote.click();
  await expect(input).toHaveValue("Studio draft");
  await expect(disk).toHaveAttribute("aria-current", "true");
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.current ? { ...home, connected: false } : home,
      ),
      bots: [],
      tasksByBot: {},
      discovery: { ...state.discovery, botsRead: null, tasksRead: null },
      connection: {
        ...state.connection,
        status: "error",
        otherComputer: { name: "Studio", here: "this Mac", current: true, host: "studio.example" },
      },
    }));
  });
  // The offline row appears above Otto, moving the button this click is meant for.
  const retry = page.getByRole("button", { name: "Retry Studio" });
  await expect(retry).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener(
      "click",
      ({ target }) => {
        if (target instanceof Element)
          (window as unknown as Fixture).switchTarget =
            target.closest("button")?.getAttribute("aria-label") ?? target.tagName;
      },
      { capture: true, once: true },
    );
  });
  try {
    await otto(page, "This Mac").click();
    await expect(input).toHaveValue("Local draft");
    await expect(retry).toBeVisible();
  } catch (error) {
    const state = await page.evaluate(() => {
      const { clawtrateFixture, switchTarget } = window as unknown as Fixture;
      return {
        clicked: switchTarget ?? null,
        requests: clawtrateFixture.sent.filter((command) => command.type === "useBotHome"),
        active: clawtrateFixture.getState().botHomeId,
      };
    });
    // The first attempt has no trace. Keep the evidence in its results folder.
    const path = test.info().outputPath("switch-home.json");
    writeFileSync(path, JSON.stringify(state));
    await test.info().attach("switch-home", { path, contentType: "application/json" });
    throw error;
  }
});

test("#3721: a late focus reply cannot replace a newer task or a different machine's menu", async ({
  page,
}) => {
  await homes(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { invoke } = fixture;
    fixture.holdSnapshots();
    fixture.invoke = async (command) => {
      // Remove asks, and hears what ran: the entry goes as a send would take it.
      if (command.type === "otherComputerForget") {
        await fixture.send(command);
        return { state: "removed" };
      }
      if (command.type !== "useBotHome") return invoke(command);
      fixture.invoke = invoke;
      return new Promise((resolve) =>
        window.addEventListener("release-first", () => resolve(true), { once: true }),
      );
    };
  });
  await page.getByRole("button", { name: /^Pip, .*Studio/ }).click();
  await otto(page, "Studio").press("ArrowRight");
  const disk = page.getByRole("button", { name: /^Studio storage, .*Studio/ });
  await disk.click();
  await page.evaluate(() => window.dispatchEvent(new Event("release-first")));
  await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.releaseSnapshots());
  await expect(disk).toHaveAttribute("aria-current", "true");
  await otto(page, "This Mac").press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(selected(page)).toHaveAccessibleName(/This Mac/);
});

test("#3721: the bot name stays on its own line at large text sizes with a long machine name", async ({
  page,
}) => {
  await homes(page);
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.id === "studio"
          ? { ...home, name: "Studio upstairs for the whole design team" }
          : home,
      ),
    }));
  });
  await page.addStyleTag({ content: ".rail .bot-name, .rail .bot-machine { font-size: 21px }" });
  const row = otto(page, "Studio upstairs");
  await expect(row).toHaveAttribute("title", /Studio upstairs for the whole design team/);
  const label = row.locator(".bot-name");
  expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  const machine = row.locator(".bot-machine bdi");
  expect(await machine.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  await picture(page, "bot-homes-large-text-dark.png");
  await row.click();
  await page.setViewportSize({ width: 390, height: 844 });
  const pill = page.locator(".title-pill");
  await expect(pill).toHaveAccessibleName(/Otto, Studio upstairs for the whole design team/);
  await expect(pill).toHaveAttribute("title", /Studio upstairs for the whole design team/);
  await expect(pill.locator(".title-pill-machine")).toBeVisible();
  expect(await pill.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await picture(page, "bot-home-chat-long-dark-phone.png");
});

test("#3721: the SSH removal sheet keeps its recovery actions when the client stops", async ({
  page,
}) => {
  await homes(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { invoke } = fixture;
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        machine: {
          kept: { name: "Workshop", current: true, revoked: false, removal: null },
          run: null,
        },
      },
      // In use: Remove is for the computer in use.
      botHomeId: "ssh",
      botHomes: [
        ...state.botHomes!.map((home) => ({ ...home, current: false })),
        {
          id: "ssh",
          kind: "ssh",
          name: "Workshop",
          connected: true,
          current: true,
          bots: [],
          tasksByBot: {},
        },
      ],
    }));
    fixture.invoke = async (command) => {
      if (command.type === "machinesFound") return [];
      if (command.type !== "machineRemove") return invoke(command);
      fixture.setState((state) => ({
        ...state,
        botHomes: state.botHomes!.filter((home) => home.kind !== "ssh"),
      }));
      return { state: "remove-failed", at: "running" };
    };
  });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.getByRole("button", { name: /^Workshop/ }).click();
  await settings.getByRole("button", { name: /^Remove Clawtrate from Workshop/ }).click();
  const sheet = page.getByTestId("machine-remove");
  await sheet.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Only remove it from/ })).toBeVisible();
});

test("#3721: a refused switch releases navigation and a keyboard switch keeps the composer focused", async ({
  page,
}) => {
  await homes(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { invoke } = fixture;
    fixture.invoke = async (command) => {
      // Remove asks, and hears what ran: the entry goes as a send would take it.
      if (command.type === "otherComputerForget") {
        await fixture.send(command);
        return { state: "removed" };
      }
      if (command.type !== "useBotHome") return invoke(command);
      fixture.invoke = invoke;
      return false;
    };
  });
  await otto(page, "Studio").click();
  await expect(page.getByText("Couldn't open Studio.", { exact: true }).first()).toBeVisible();
  await expect(selected(page)).toHaveAccessibleName(/This Mac/);
  const input = page.locator(".composer-input");
  await input.fill("Keep this on this Mac");
  await page.keyboard.press("ControlOrMeta+3");
  await expect(selected(page)).toHaveAccessibleName(/Studio/);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await page.keyboard.press("ControlOrMeta+1");
  await expect(input).toHaveValue("Keep this on this Mac");
  await expect(input).toBeFocused();
});

test("#8964: folding the sidebar from another computer's chat keeps the keyboard on that computer's bot", async ({
  page,
}) => {
  await homes(page);
  await page.getByRole("button", { name: "Otto's chats, Studio" }).press("Enter");
  await page.getByRole("button", { name: /^Studio storage/ }).focus();
  for (const shown of ["Expand sidebar", "Collapse sidebar"]) {
    // The chat's row goes with the sidebar's width.
    await page.keyboard.press("ControlOrMeta+b");
    await expect(page.getByRole("button", { name: shown })).toBeVisible();
    await expect(otto(page, "Studio")).toBeFocused();
  }
});

test("#3721: rename and settle on another machine use the chosen task and its engine stamp", async ({
  page,
}) => {
  await homes(page);
  await otto(page, "Studio").press("ArrowRight");
  const disk = page.getByRole("button", { name: /^Studio storage, .*Studio/ });
  await disk.press("F2");
  const rename = page.getByRole("textbox", { name: "Rename Studio storage" });
  await expect(rename).toBeFocused();
  await rename.press("Escape");
  await otto(page, "This Mac").click();
  await page.getByRole("button", { name: "Settle Studio storage, Studio" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as Fixture).clawtrateFixture.sent.filter(
          (command) => command.type === "archiveTask",
        ),
      ),
    )
    .toEqual([
      expect.objectContaining({
        key: "agent:otto:disk-space",
        stamp: expect.objectContaining({ gatewayId: "studio-engine" }),
      }),
    ]);
});

test("F-248: a chat link opens its task on its own machine and adds its words to the draft, unsent", async ({
  page,
}) => {
  const studio = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const task = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  await homes(page);
  // The engine's ids: the machine's engine id, and the task's id as its key.
  await page.evaluate(
    ({ studio, task }) =>
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        botHomes: state.botHomes!.map((home) =>
          home.id !== "studio"
            ? home
            : {
                ...home,
                gatewayId: studio,
                tasksByBot: {
                  ...home.tasksByBot,
                  otto: home.tasksByBot.otto!.map((each) =>
                    each.title === "Studio storage" ? { ...each, key: task } : each,
                  ),
                },
              },
        ),
      })),
    { studio, task },
  );
  const input = page.locator(".composer-input");
  await input.fill("Local draft");
  const notice = page.getByTestId("rail-notice");
  const open = (raw: string) =>
    page.evaluate((raw) => (window as unknown as Fixture).clawtrateFixture.openLink(raw), raw);
  const link = (rest: string) => `clawtrate://chat?bot=otto&gateway=${studio}&${rest}`;

  await open(link(`task=${task}&text=Check%20the%20backups`));
  await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto, Studio/);
  await expect(page.getByRole("button", { name: /^Studio storage, .*Studio/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(input).toHaveValue("Check the backups");
  await expect(input).toBeFocused();
  await expect(notice).toHaveText(/Link text added to your draft\. Nothing was sent\./);

  // A second link adds after the draft; it never replaces it.
  await open(link(`task=${task}&text=And%20the%20logs`));
  await expect(input).toHaveValue("Check the backups\n\nAnd the logs");

  await open(link(`task=${"b".repeat(8)}-0000-4000-8000-000000000000&text=Hi`));
  await expect(notice).toHaveText(/That task isn't on Studio any more\./);
  await open(
    `clawtrate://chat?bot=otto&gateway=${"c".repeat(8)}-0000-4000-8000-000000000000&text=Hi`,
  );
  await expect(notice).toHaveText(/That chat is on a computer you haven't added to this app\./);
  await open(link("text=Hi&send=1"));
  await expect(notice).toHaveText(/That link can't be opened\./);
  await expect(input).toHaveValue("Check the backups\n\nAnd the logs");

  // Nothing was sent, and This Mac's draft is where it was.
  const sent = await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent.map((command) => command.type),
  );
  expect(sent).not.toContain("sendMessage");
  await otto(page, "This Mac").click();
  await expect(input).toHaveValue("Local draft");
});
