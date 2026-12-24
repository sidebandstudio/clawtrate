// What a bot does in Computers and Updates when the person asks it to in the chat (#3873), on the
// engine with scripted agents (asked-in-chat.ts). The computers are a made-up list, carried by the
// desktop app's own host code in this process: none is reached. The phones are clients in this
// process that joined with a real code, and the program that would update the engine is a stand-in.

import { expect, test } from "@playwright/test";
import { carryOn, type ComputersHere } from "../apps/desktop/src/host/computer-requests.ts";
import type { BotHome } from "../packages/core/src/index.ts";
import {
  createEngineClient,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";

/** What a tool for computers and devices answers in a run that no message of the person's began. */
const NOT_ASKED = "This run didn't begin with a message from the person, so it can't do this.";

test("#3873: a bot adds, connects again and renames a computer when asked, each said in the chat, Undo puts the name back, and another bot's message does none of it", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const { ask, said, undone, status, unasked } = await askingPip(page, engine);
    const home = (id: string, name: string, connected: boolean): BotHome => ({
      ...{ id, name, ownName: name, kind: "ssh", current: false, connected },
      ...{ bots: [], tasksByBot: {} },
    });
    let homes = [home("home-1", "mini-2", false)];
    const change = (id: string, to: object) => {
      homes = homes.map((each) => (each.id === id ? { ...each, ...to } : each));
    };
    // Removing one has its own check (asked-changes.spec.ts).
    const here: Partial<ComputersHere> = {
      shown: () => homes,
      found: async () => [{ name: "attic", names: ["attic"] }],
      address: async () => "attic.example.com",
      wayBack: () => "retry",
      async connectAgain({ id, name }, started) {
        started();
        change(id, { connected: true });
        return { outcome: "connected", name };
      },
      async rename({ id, name, called = null }, to) {
        const now = to ?? "mini-2";
        change(id, { name: now, called: to ?? undefined });
        return { renamed: { from: { name, called }, to: { name: now, called: to } } };
      },
      async add(name) {
        homes = [...homes, home("home-2", name, true)];
        return { added: { name, connected: true, bots: 0 } };
      },
    };
    carryOn(engine.ownerHost().client as EngineClient, "this-mac", here as ComputersHere);

    await ask(["list_computers", {}]);
    const list = said(/mini-2 \(id c[0-9a-f]{12}\): not connected/u);
    await expect(list).toContainText("attic");
    const computer = /id (c[0-9a-f]{12})/u.exec((await list.textContent())!)![1]!;

    await ask(["connect_computer_again", { computer }]);
    await expect(said("mini-2 is connected.")).toBeVisible();
    expect(homes[0]!.connected).toBe(true);

    await ask(["rename_computer", { computer, name: "Office" }]);
    await expect(status("Pip renamed mini-2 to Office.")).toBeVisible();
    expect(homes[0]!.name).toBe("Office");
    await undone("Pip renamed mini-2 to Office.", "Office is called mini-2 again.");
    expect(homes[0]!.name).toBe("mini-2");

    // The person's own words name it, so it is added at once.
    await ask(["add_computer", { computer: "attic" }]);
    await expect(said("Pip added attic. It's connected and has no bots yet.")).toBeVisible();
    expect(homes.map(({ name }) => name)).toEqual(["mini-2", "attic"]);

    await unasked("rename_computer", { computer, name: "Den" }, NOT_ASKED);
    expect(homes[0]!.name).toBe("mini-2");
  } finally {
    await engine.remove();
  }
});

test("#3873: a bot renames a paired phone with Undo, removes it and turns sharing off after a card each, and another bot's message does none of it", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  const phones: EngineClient[] = [];
  try {
    const { ask, said, undone, final, allow, status, unasked, open } = await askingPip(
      page,
      engine,
    );
    const names = async () =>
      ((await engine.owner.read("devices.list", {})) as { name: string }[]).map(({ name }) => name);
    for (const name of ["Kitchen phone", "Tablet"]) {
      const { code } = (await engine.owner.call("device.code.create", {})) as { code: string };
      const phone = createEngineClient({
        pair: { code, name },
        onPaired: () => {},
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      phones.push(phone);
      await phone.connect({ url: `ws://127.0.0.1:${engine.address.port}/ws` });
      await expect.poll(names).toContain(name);
    }

    await ask(["list_devices", {}]);
    await expect(said("Kitchen phone: connected")).toContainText("Sharing is on.");

    await ask(["rename_device", { device: "Kitchen phone", name: "Hall phone" }]);
    await expect(status("Pip renamed Kitchen phone to Hall phone.")).toBeVisible();
    expect(await names()).toContain("Hall phone");
    await undone(
      "Pip renamed Kitchen phone to Hall phone.",
      "Hall phone is called Kitchen phone again.",
    );
    expect(await names()).toContain("Kitchen phone");

    await unasked("remove_device", { device: "Kitchen phone" }, NOT_ASKED);
    expect(await names()).toHaveLength(2);
    await open("Pip");

    await ask(["remove_device", { device: "Kitchen phone" }]);
    await allow(
      "Remove Kitchen phone?",
      "Kitchen phone will no longer open the bots on studio. To use it again, pair it with a new code.",
    );
    await final("Pip removed Kitchen phone from your paired devices.");
    expect(await names()).toEqual(["Tablet"]);

    await ask(["turn_sharing_off", {}]);
    await allow("Turn off sharing?", "Paired now: Tablet.");
    await final("Pip turned off sharing. Phones and other apps are no longer paired.");
    expect(await names()).toEqual([]);
  } finally {
    for (const phone of phones) phone.stop();
    await engine.remove();
  }
});

test("#3873: a bot looks for an update of the engine, calls one off, and starts one at once only after a card, and says in the chat how it ended", async ({
  page,
}) => {
  const updates: (readonly string[])[] = [];
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    {
      // The program an engine's update runs, made up: a newer version is out, and there's no room.
      update: async (args) => {
        if (args[0] === "--check") return '{"available":"99.0.0","current":"1.0.0"}\n';
        updates.push(args);
        return '{"refused":"no-room"}\n';
      },
    },
  );
  try {
    const { ask, said, final, allow, card, transcript, unasked, open } = await askingPip(
      page,
      engine,
    );
    await ask(["check_for_update", {}]);
    await expect(said("Clawtrate on studio is on 1.0.0. 99.0.0 is out")).toBeVisible();

    // It waits for this very run, which calls it off.
    await ask(["update_clawtrate", { when: "idle" }], ["cancel_update", {}]);
    await final("Pip is updating Clawtrate on studio to 99.0.0. It restarts by itself.");
    await expect(transcript.getByText(/^The update was called off\. Clawtrate/u)).toBeVisible();
    expect(updates).toEqual([]);

    await unasked(
      "cancel_update",
      {},
      "You can call it off only when the person asks you to in the chat.",
    );
    await open("Pip");

    await ask(["update_clawtrate", { when: "now" }]);
    await expect(card).toBeVisible();
    expect(updates).toEqual([]);
    await allow(
      "Update Clawtrate on studio to 99.0.0 now? It restarts by itself, which stops every bot at work there.",
    );
    await expect(
      transcript.getByText(
        /^The update to 99\.0\.0 didn't go through\. There isn't enough free space there to back up your data before the update\./u,
      ),
    ).toBeVisible();
    expect(updates).toHaveLength(1);
  } finally {
    await engine.remove();
  }
});
