// Settings › Allowed without asking with a team, on a real engine with stand-in people: the page
// lists what Claude Code kept in a bot's folder for the original owner alone. Everyone else who may
// change bots is told, as where it can't be told, that there may be some.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { AllowedSection } from "../../ui/src/bots/AllowedSection.tsx";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { connected, peer, until, type Peer } from "./engine.ts";
import { team } from "./team.ts";

// A bot's picture writes its own style into a browser's page; no page is here.
vi.mock("../../ui/src/Avatar.tsx", () => ({ Avatar: () => null }));

type Drawn = { type: string; props: Record<string, unknown>; children: (Drawn | string)[] | null };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { toJSON(): Drawn | null; unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};
beforeAll(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

const OWN = { kind: "command", command: "git status" };
const RULE = "npm run kept-by-hand";
const LINE =
  "Claude Code may also keep things you always allowed Ada in an older Clawtrate. They aren't listed here.";

/** The page's words of this bot in this person's app, once all it asked the engine for has come. */
async function page({ client, apply }: Peer, botId: string) {
  await until(client, (state) => state.bots.find((each) => each.id === botId));
  const asked: Promise<unknown>[] = [];
  const answers: unknown[] = [];
  const { state } = client;
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke(command: BridgeCommand) {
      const answer = apply(command);
      asked.push(answer.then((value) => answers.push(value)));
      return answer;
    },
  };
  let drawn!: ReturnType<typeof create>;
  await act(() => {
    drawn = create(
      createElement(BridgeProvider, {
        bridge: bridge as unknown as ClawtrateBridge,
        children: createElement(AllowedSection, {
          bots: state.bots.filter((each) => each.id === botId),
          announce: () => {},
          onClose: () => {},
        }),
      }),
    );
  });
  await act(async () => void (await Promise.all(asked)));
  const words = (node: Drawn | string | null): string[] =>
    node === null ? [] : typeof node === "string" ? [node] : (node.children ?? []).flatMap(words);
  const alerts = (node: Drawn | string | null): number =>
    node === null || typeof node === "string"
      ? 0
      : (node.children ?? []).reduce(
          (sum, child) => sum + alerts(child),
          node.props.role === "alert" ? 1 : 0,
        );
  const tree = drawn.toJSON();
  await act(() => drawn.unmount());
  return { text: words(tree).join(" "), alerts: alerts(tree), answers };
}

/** A team whose bot has an action allowed and one that Claude Code kept. */
const teamWith = (role: "owner" | "manager") =>
  team(true, role, (db, botId, home) => {
    db.prepare("UPDATE bots SET allowed_json = ?, kept_always_json = ? WHERE id = ?").run(
      JSON.stringify([OWN]),
      '["claude"]',
      botId,
    );
    const folder = join(home, "bots", botId, ".claude");
    mkdirSync(folder, { recursive: true });
    const settings = { permissions: { allow: [`Bash(${RULE})`] } };
    writeFileSync(join(folder, "settings.local.json"), JSON.stringify(settings));
  });

it.each(["owner", "manager", "unmarked"] as const)(
  "#4443: with a team the original owner's page lists what Claude Code kept, and %s's has the line that there may be some",
  async (who) => {
    const { address, unmarked, owner, sam, botId } = await teamWith(
      who === "unmarked" ? "manager" : who,
    );
    const other = who === "unmarked" ? await peer(address, { credential: unmarked }) : sam;
    await connected(other.client);
    const mine = await page(owner, botId);
    expect(mine.text).toContain(RULE);
    expect(mine.text).not.toContain(LINE);

    const theirs = await page(other, botId);
    // The engine's own list, today's line under it, and nothing that says a read failed.
    expect(theirs.text).toContain(OWN.command);
    expect(theirs.text.endsWith(LINE)).toBe(true);
    expect(theirs.alerts).toBe(0);
    // An app that only reads doesn't ask.
    expect(theirs.answers).toEqual(who === "unmarked" ? [] : [null]);
    expect(theirs.text).not.toContain(RULE);
  },
);
