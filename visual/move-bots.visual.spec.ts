// Moving this computer's bots to the engine it joined (#2535), from Settings › Computers. On this
// computer: Move bots, Choose, a move waiting for that engine to allow it, one going, one stopped
// with the engine's words and Move again, one that went, and one that went but for a bot removed
// on the computer it joined. On the engine the bots go to: letting
// a computer that joined it, linked while its move waits, bring some of its bots. The engine's frames are the test's, shaped as the
// engine's shell carries them. Every name is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineMove, EngineWork } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";

// As this computer's engine says them, naming its computer and the one it joined.
const CHANGED = "That bot changed while it moved, so it stayed on studio. Move it again to finish.";
const TURNED_OFF = "Running a bot on another computer isn't turned on yet.";
const STOPPED = "The move stopped on studio. Move the bots again to finish.";

type Fixture = {
  invoke(command: { type: string }): Promise<unknown>;
  getState(): ClawtrateState;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};
type Asked = {
  type: string;
  botIds?: string[];
  machineId?: string;
  bots?: number;
  linkId?: string;
};

/**
 * This Mac's page in Settings › Computers, with `work` as its engine's shell says it, or with none
 * the computers that joined it, and the move commands answered here: each move started gets the
 * next id, and Allow answers `allow`.
 */
async function open(page: Page, theme: Theme, work: EngineWork | null, allow: unknown = null) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
    theme,
  );
  await page.evaluate(
    ({ work, allow }) => {
      const host = window as unknown as { clawtrateFixture: Fixture; moveAsked: Asked[] };
      const fixture = host.clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      host.moveAsked = [];
      fixture.invoke = (command) => {
        const asked = command as Asked;
        if (asked.type === "moveBots") {
          host.moveAsked.push(asked);
          return Promise.resolve({ kind: "started", moveId: `move-${host.moveAsked.length}` });
        }
        if (asked.type === "moveAllow") {
          host.moveAsked.push(asked);
          if ((allow as { kind?: string } | null)?.kind === "allowed") {
            fixture.setState((state) => ({
              ...state,
              workMachines: state.workMachines!.map((each) =>
                each.id === asked.machineId &&
                each.moveLink &&
                each.moveLink.id === asked.linkId &&
                asked.bots !== undefined
                  ? { ...each, moveLink: { ...each.moveLink, bots: asked.bots } }
                  : each,
              ),
            }));
          }
          return Promise.resolve(allow);
        }
        return invoke(command);
      };
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        ...(work && { engineWork: work }),
        // The computers that joined this one, as its shell lists them: one linked for its move.
        ...(work === null && {
          workMachines: [
            {
              id: "machine-air",
              name: "MacBook Air",
              connected: true,
              lastSeenAt: 0,
              moveLink: { id: "first" },
            },
            { id: "machine-studio", name: "Studio", connected: false, lastSeenAt: 0 },
          ],
        }),
      }));
    },
    { work, allow },
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.locator('[data-machine="here"] .mh-open').click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** This computer's engine says how the move goes now. */
const said = (page: Page, move: EngineMove) =>
  page.evaluate((move) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      engineWork: { joined: true, computer: "office.local", move },
    }));
  }, move);

const asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { moveAsked: Asked[] }).moveAsked);

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `move-bots-${scene}-${theme}-${size.name}.png`;

    test.describe(`Moving bots, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("F-713 #2535: this computer moves its bots, sees each go, and moves again after a stop", async ({
        page,
      }) => {
        const settings = await open(page, theme, { joined: true, computer: "office.local" });
        const row = settings.getByRole("button", { name: /^Move bots/ });
        await expect(row).toContainText("They go to office, and keep working on this Mac.");
        await picture(page, name("row"));

        await row.click();
        const sheet = page.getByTestId("move-bots");
        const all = await page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture
            .getState()
            .bots.map(({ id, name }) => ({ id, name })),
        );
        // Every bot here is ticked at first; three of them go.
        await expect(sheet.getByTestId("move-choose")).toHaveCount(all.length);
        const bots = all.filter((bot) => ["Juniper", "Otto", "Pip"].includes(bot.name));
        for (const bot of all.filter((each) => !bots.includes(each)))
          await sheet.getByRole("checkbox", { name: bot.name }).uncheck();
        await expect(sheet.getByRole("button", { name: "Move 3 bots" })).toBeEnabled();
        await picture(page, name("choose"));

        await sheet.getByRole("button", { name: "Move 3 bots" }).click();
        expect(await asked(page)).toEqual([
          { type: "moveBots", botIds: bots.map((bot) => bot.id) },
        ]);
        // Linked now, it waits for the engine it joined to allow it.
        await said(page, { id: "move-1", bots, moved: 0, state: "moving", waitsForAllow: true });
        const rows = sheet.getByTestId("move-bot");
        await expect(sheet.getByRole("status")).toHaveText(
          "Allow it on office, in its Settings › Computers. The move goes on once it does.",
        );
        await expect(rows.nth(0)).toContainText("Waiting");
        await expect(rows.nth(2)).toContainText("Waiting");
        await expect(settings.getByRole("button", { name: /^Move bots/ })).toContainText(
          "Waiting for office to allow it.",
        );
        await picture(page, name("waiting"));

        await said(page, { id: "move-1", bots, moved: 1, state: "moving" });
        await expect(sheet.getByRole("status")).toHaveCount(0);
        await expect(rows.nth(0)).toContainText("Moved");
        await expect(rows.nth(1)).toContainText("Moving…");
        await expect(rows.nth(2)).toContainText("Waiting");
        await expect(sheet.getByText("You can close this. The move goes on.")).toBeVisible();
        await picture(page, name("moving"));

        await said(page, { id: "move-1", bots, moved: 1, state: "stopped", reason: CHANGED });
        await expect(rows.nth(1)).toContainText("Didn't move");
        await expect(sheet.getByRole("alert")).toHaveText(CHANGED);
        await picture(page, name("stopped"));

        // Move again takes the bots that didn't go, from the one that stopped.
        await sheet.getByRole("button", { name: "Move again" }).click();
        expect((await asked(page)).at(-1)).toEqual({
          type: "moveBots",
          botIds: bots.slice(1).map((bot) => bot.id),
        });
        await said(page, { id: "move-2", bots: bots.slice(1), moved: 2, state: "moved" });
        await expect(sheet.getByText("2 bots are on office")).toBeVisible();
        await expect(
          sheet.getByText("They run on this Mac whenever this Mac is connected to office."),
        ).toBeVisible();
        await picture(page, name("moved"));
        await sheet.getByRole("button", { name: "Done" }).click();
        await expect(sheet).toHaveCount(0);
      });

      if (theme === "dark")
        test("#8671: a move stopped by a weekly limit names the destination without changing anything", async ({
          page,
        }) => {
          const reason =
            "The Clawtrate engine on office can't keep that bot's weekly limit, so the bot stays on studio.";
          const settings = await open(page, theme, {
            joined: true,
            computer: "office.local",
            move: {
              id: "move-0",
              bots: [
                { id: "juniper", name: "Juniper" },
                { id: "otto", name: "Otto" },
                { id: "pip", name: "Pip" },
              ],
              moved: 1,
              state: "stopped",
              reason,
            },
          });
          await settings.getByRole("button", { name: /^Move bots/ }).click();
          const sheet = page.getByTestId("move-bots");
          await expect(sheet.getByRole("alert")).toHaveText(reason);
          await expect(sheet.getByRole("button", { name: /update|remove/i })).toHaveCount(0);
          expect(await asked(page)).toEqual([]);
          await picture(page, name("weekly-limit"));
        });

      test("F-713 #4464 #4495: Move again leaves out a bot removed or left on another computer, and the rest go", async ({
        page,
      }) => {
        const bots = [
          { id: "juniper", name: "Juniper" },
          { id: "otto", name: "Otto" },
          { id: "pip", name: "Pip" },
        ];
        const stopped = {
          id: "move-0",
          bots,
          moved: 1,
          state: "stopped",
          reason: STOPPED,
        } as const;
        const settings = await open(page, theme, {
          joined: true,
          computer: "office.local",
          move: stopped,
        });
        await settings.getByRole("button", { name: /^Move bots/ }).click();
        const sheet = page.getByTestId("move-bots");
        await sheet.getByRole("button", { name: "Move again" }).click();
        expect((await asked(page)).at(-1)).toEqual({ type: "moveBots", botIds: ["otto", "pip"] });

        // Otto had left here, and a person there removed it since: its move ends, and Pip goes.
        const left = [{ ...bots[1]!, removedThere: true as const }, bots[2]!];
        await said(page, { id: "move-1", bots: left, moved: 2, state: "moved" });
        await expect(sheet.getByText("1 bot is on office")).toBeVisible();
        const rows = sheet.getByTestId("move-bot");
        await expect(rows.nth(0)).toHaveText("OttoOtto was removed on office.");
        await expect(rows.nth(1)).toHaveText("PipMoved");
        await picture(page, name("removed"));

        const reason = "studio left the computer that bot moved to.";
        await said(page, {
          id: "move-1",
          bots: [{ ...bots[1]!, otherJoin: reason }, bots[2]!],
          moved: 2,
          state: "moved",
        });
        await expect(rows.nth(0)).toHaveText("Otto" + reason);
        await expect(rows.nth(1)).toHaveText("PipMoved");
        await expect(sheet.getByText("1 bot is on office")).toBeVisible();
        await expect(sheet.getByRole("button", { name: "Move again" })).toHaveCount(0);
      });

      test("#4320: a bot that was closed to some bots says, once moved, that it takes messages from no other bot there", async ({
        page,
      }) => {
        const bots = [
          { id: "otto", name: "Otto" },
          { id: "pip", name: "Pip" },
        ];
        const move = { id: "move-0", bots, moved: 0, state: "stopped", reason: STOPPED } as const;
        const work = { joined: true, computer: "office.local", move };
        const settings = await open(page, theme, work);
        await settings.getByRole("button", { name: /^Move bots/ }).click();
        const sheet = page.getByTestId("move-bots");
        await sheet.getByRole("button", { name: "Move again" }).click();
        const closed = [{ ...bots[0]!, closedToAll: true as const }, bots[1]!];
        await said(page, { id: "move-1", bots: closed, moved: 2, state: "moved" });
        const rows = sheet.getByTestId("move-bot");
        await expect(rows.nth(0)).toHaveText(
          "OttoOtto takes messages from no other bot on office. You can change that in its settings.Moved",
        );
        await expect(rows.nth(1)).toHaveText("PipMoved");
        await picture(page, name("closed"));
      });

      test("F-713 #2535: the engine the bots go to lets a computer that joined it bring some", async ({
        page,
      }) => {
        const settings = await open(page, theme, null, { kind: "allowed" });
        await expect(settings.getByRole("button", { name: /^Move bots/ })).toHaveCount(0);
        const row = settings.getByRole("button", { name: /^Let a computer bring its bots/ });
        await expect(row).toContainText(
          "A computer that runs bots for this Mac can move its own bots here.",
        );
        await picture(page, name("allow-row"));

        await row.click();
        const sheet = page.getByTestId("allow-moves");
        const machines = sheet.getByTestId("allow-machine");
        await expect(machines).toHaveCount(2);
        await expect(machines.nth(1)).toContainText("StudioNot connected");
        await expect(machines.nth(1).getByRole("button", { name: "Allow" })).toHaveCount(0);
        await picture(page, name("allow-sheet"));

        await sheet.getByRole("spinbutton", { name: "Bots MacBook Air may bring" }).fill("2");
        await machines.nth(0).getByRole("button", { name: "Allow" }).click();
        await expect(machines.nth(0)).toContainText("Allowed up to 2 bots");
        expect(await asked(page)).toEqual([
          { type: "moveAllow", machineId: "machine-air", bots: 2, linkId: "first" },
        ]);
        await picture(page, name("allow-allowed"));
      });

      test("#8009: a computer that reconnects keeps the typed number and needs a new Allow", async ({
        page,
      }) => {
        const settings = await open(page, theme, null, { kind: "allowed" });
        await settings.getByRole("button", { name: /^Let a computer bring its bots/ }).click();
        const machine = page.getByTestId("allow-machine").first();
        const count = machine.getByRole("spinbutton");
        const allow = machine.getByRole("button", { name: "Allow" });
        const connect = (connected: boolean, id = "next") =>
          page.evaluate(
            ({ connected, id }) => {
              const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
              clawtrateFixture.setState((state) => ({
                ...state,
                workMachines: state.workMachines!.map((each) =>
                  each.id === "machine-air" ? { ...each, connected, moveLink: { id } } : each,
                ),
              }));
            },
            { connected, id },
          );
        await count.fill("2");
        await allow.click();
        await expect(machine).toContainText("Allowed up to 2 bots");
        await count.fill("3");
        // The new link can replace the old one without a disconnected frame.
        await connect(true, "replacement");
        await expect(machine).not.toContainText("Allowed");
        await expect(count).toHaveValue("3");
        await connect(false);
        await expect(machine).toHaveText("MacBook AirNot connected");
        await connect(true);
        await expect(count).toHaveValue("3");
        await expect(machine).not.toContainText("Allowed");
        // The next answer comes after its connection has gone.
        await page.evaluate(() => {
          const w = window as unknown as { clawtrateFixture: Fixture; finishAllow: () => void };
          const fixture = w.clawtrateFixture;
          const invoke = fixture.invoke;
          fixture.invoke = async (command) => {
            if (command.type !== "moveAllow") return invoke(command);
            fixture.invoke = invoke;
            const reply = await invoke(command);
            await new Promise<void>((resolve) => (w.finishAllow = resolve));
            return reply;
          };
        });
        await allow.click();
        await expect(machine).toContainText("Allowing…");
        await count.fill("4");
        await connect(true, "last");
        await expect(count).toHaveValue("4");
        await expect(machine).not.toContainText("Allowed");
        await allow.click();
        await expect(machine).toContainText("Allowed up to 4 bots");
        await page.evaluate(() => (window as unknown as { finishAllow: () => void }).finishAllow());
        await settle(page);
        await expect(machine).toContainText("Allowed up to 4 bots");
        expect(await asked(page)).toMatchObject([
          { linkId: "first", bots: 2 },
          { linkId: "next", bots: 3 },
          { linkId: "last", bots: 4 },
        ]);
        // The same link can outlive its allowance.
        await connect(true, "last");
        await expect(machine).not.toContainText("Allowed");
      });

      test("#2531: a computer two have connected as says so in the sheet that lets one bring its bots, with nothing to allow", async ({
        page,
      }) => {
        const settings = await open(page, theme, null);
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            workMachines: state.workMachines!.map((each) => ({ ...each, twoConnected: true })),
          }));
        });
        await settings.getByRole("button", { name: /^Let a computer bring its bots/ }).click();
        const machines = page.getByTestId("allow-machine");
        await expect(machines).toHaveText([
          "MacBook AirTwo computers have connected as MacBook Air",
          "StudioTwo computers have connected as Studio",
        ]);
        await expect(machines.getByRole("button")).toHaveCount(0);
        await picture(page, name("allow-two"));
      });

      test("F-713 #2535: an engine that runs no bots on another computer says so at Allow", async ({
        page,
      }) => {
        await open(page, theme, null, { kind: "refused", reason: TURNED_OFF });
        await settingsPage(page)
          .getByRole("button", { name: /^Let a computer bring its bots/ })
          .click();
        const machine = page.getByTestId("allow-machine").first();
        await machine.getByRole("button", { name: "Allow" }).click();
        await expect(machine.getByRole("alert")).toHaveText(TURNED_OFF);
        await picture(page, name("allow-refused"));
      });
    });
  }
}
