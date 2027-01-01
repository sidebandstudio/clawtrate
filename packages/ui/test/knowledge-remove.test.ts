// Remove on a memory in a bot's Knowledge page, on a real in-process engine: it takes the memory as
// it was listed when its card opened, never one whose link changed elsewhere since.
import { gatewayStamp } from "@clawtrate/core";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { bot, engine, peer } from "../../engine-client/test/engine.ts";
import { KnowledgePage } from "../src/bots/BotKnowledge.tsx";
import { SkillPage } from "../src/bots/BotSkills.tsx";
import {
  fileGoneLine,
  givenLine,
  MEMORY_NOT_REMOVED,
  MEMORY_REMOVED,
  OPTIONS,
  REMOVE,
  REMOVE_MEMORY,
  REMOVE_STEPS,
} from "../src/bots/knowledge-words.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { featureUpdateWords } from "../src/feature-update-words.ts";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { act, bridgeFor, create, setUpRailWorld, storage, type Instance } from "./rail-harness.ts";

setUpRailWorld();

it("#8666: the Knowledge warning tells a reader without a computer name which update is needed", () => {
  expect(featureUpdateWords("steps").line).toBe(
    "The engine needs an update to check these steps before removing them.",
  );
});

const PLAN = "- See [the plan](https://example.com/one).\n";
const MOVED = "- See [the plan](https://example.com/two).\n";
const OTHER = "- Likes tea.\n";

function words(node: Instance | string): string {
  if (typeof node === "string") return node;
  const { children } = node as unknown as { children: (Instance | string)[] };
  return children.map(words).join("");
}

/** The page of a bot that remembers the plan from a passage given here, and has a note of its own. */
async function page(
  steps: "knowledge" | "skill" | null = null,
  options: Parameters<typeof peer>[1] = {},
) {
  const { address, home } = await engine([]);
  const me = await peer(address, options);
  const botId = await bot(me, "Ada", "Helps with the garden.");
  const at = join(home, "bots", botId, "MEMORY.md");
  const skill = join(home, "bots", botId, "skills", "weekly", "SKILL.md");
  if (steps) {
    await me.apply({
      type: "addBotSkill",
      botId,
      name: "weekly",
      description: "Once a week.",
      text: "Check the garden.",
      from: { kind: "passage" },
      stamp: gatewayStamp(me.client.state.connection),
    });
  }
  await me.apply({
    type: "addMemoryItem",
    botId,
    scope: "bot",
    text: PLAN.slice(2),
    from: { kind: "passage" },
    stamp: gatewayStamp(me.client.state.connection),
  });
  expect(readFileSync(at, "utf8")).toBe(PLAN);
  writeFileSync(at, PLAN + OTHER);
  const said: string[] = [];
  const nothing = () => {};
  function Page({ activity }: { activity: string }) {
    const { connection } = useClawtrateState();
    if (steps === "skill") {
      return createElement(SkillPage, {
        botId,
        name: "Ada",
        agent: "Codex",
        admin: true,
        unused: false,
        skill: "weekly",
        connection,
        announce: (line: string) => said.push(line),
        onBack: nothing,
        onRemoved: nothing,
      });
    }
    return createElement(KnowledgePage, {
      ...{ botId, name: "Ada", usesProfile: true, visible: true, admin: true, connection },
      ...{ activity, show: null, changes: { by: () => null, gone: () => [] } },
      ...{ announce: (line: string) => said.push(line), onBack: nothing, onShow: nothing },
    });
  }
  const bridge = bridgeFor(me);
  const drawn = (activity: string) =>
    createElement(BridgeProvider, { bridge, children: createElement(Page, { activity }) });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(drawn("0"));
  });
  onTestFinished(() => act(() => tree.unmount()));
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
  const until = async <T>(read: () => T | undefined | false): Promise<T> => {
    for (let tries = 0; tries < 400; tries++) {
      const value = read();
      if (value) return value;
      await settle();
    }
    throw new Error(`never shown: ${words(tree.root)}`);
  };
  const button = (name: string) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || words(node) === name),
    )[0];
  const press = async (name: string) => {
    const found = await until(() => button(name));
    await act(async () => (found.props.onClick as () => void)());
  };
  return {
    root: tree.root,
    me,
    said,
    until,
    press,
    button,
    choose: async (label: string) => {
      const radio = await until(() =>
        tree.root.findAllByProps({ role: "radio" }).find((node) => words(node).startsWith(label)),
      );
      await act(() => (radio.props.onClick as () => void)());
    },
    pick: async (name: string, text: string) => {
      const input = tree.root.findAllByProps({ type: "file" })[0]!;
      const pick = input.props.onChange as (event: { target: { files: File[] } }) => void;
      await act(() => pick({ target: { files: [new File([text], name)] } }));
      await until(() => tree.root.findAllByProps({ value: text }).length > 0);
    },
    text: () => words(tree.root),
    skill,
    editKey: `engine:${me.client.state.connection.gatewayId}|skill-edit:${botId}/weekly`,
    instructions: () => tree.root.findAll((node) => node.type === "textarea")[0],
    file: () => readFileSync(at, "utf8"),
    write: (text: string) => writeFileSync(at, text),
    /** The page lists what the bot has again, as after its next turn. */
    refresh: async () => {
      await act(async () => tree.update(drawn("1")));
      for (let turn = 0; turn < 20; turn++) await settle();
    },
    ask: async () => {
      await press(OPTIONS("See the plan."));
      await press(REMOVE);
      await until(() => button(REMOVE_MEMORY));
    },
  };
}

it("#7152: Knowledge keeps the proposed link in the form when its words are taken", async () => {
  const e = await page();
  const remember = e.root.findAll(
    (node) => node.props.role === "radio" && words(node).includes("Remember this"),
  )[0]!;
  await act(async () => (remember.props.onClick as () => void)());
  const field = () => e.root.findAll((node) => node.type === "textarea")[0]!;
  const value = MOVED.slice(2).trim();
  const change = field().props.onChange as (event: { target: { value: string } }) => void;
  await act(async () => change({ target: { value } }));
  await e.press("Remember for Ada");
  const why = "Another note already has these words";
  await e.until(() => e.said.length > 0 || e.text().includes(why));
  expect(e.said).toEqual([]);
  expect(e.text()).toContain(why);
  expect(field().props.value).toBe(value);
  expect(e.file()).toBe(PLAN + OTHER);
});

it("#7331: saving and removing a note in About you name every bot that uses the profile", async () => {
  const e = await page();
  await e.choose("Remember this");
  await e.choose("About you");
  await e.pick("trip.txt", "Prefers the night ferry.");
  await e.press("Remember for Ada");
  await e.until(() => e.said.length > 0);
  const saved = "Saved to About you for every bot that uses your profile.";
  expect(e.said).toEqual([saved]);
  expect(e.text()).toContain(saved);
  await e.press(OPTIONS("Prefers the night ferry."));
  await e.press(REMOVE);
  const card = e.root.findAllByProps({ role: "group" })[0]!;
  expect(card.props["aria-label"]).toBe(
    "Remove this from About you for every bot that uses your profile?",
  );
  expect(words(card)).not.toContain("Ada stops getting this.");
  const remove = card.findAll((node) => node.type === "button" && words(node) === "Remove")[0]!;
  await act(() => (remove.props.onClick as () => void)());
  await e.until(() => e.said.includes(MEMORY_REMOVED));
  await e.until(() => !e.text().includes("Prefers the night ferry."));
  expect(e.file()).toBe(PLAN + OTHER);
});

it("#7332: remembering a file's words without adding the file leaves the memory in place", async () => {
  const e = await page();
  await e.choose("Remember this");
  await e.pick("trip.txt", "Prefers the night ferry.");
  await e.press("Remember for Ada");
  await e.until(() => e.button(OPTIONS("Prefers the night ferry.")));
  expect(e.said).toEqual(["Saved to Ada's memory."]);
  expect(e.text()).toContain("trip.txt isn't in Ada's files. The memory is still here.");
  expect(e.text()).not.toContain("was removed");
  await e.press(OPTIONS("Prefers the night ferry."));
  await e.press(REMOVE);
  expect(e.text()).toContain("Remove this memory?Ada stops getting this.");
  expect(e.button(REMOVE_MEMORY)).toBeDefined();
});

it("#7331 #7332: a page that gives no scope and no bot, as the iPhone's, keeps its sentences", () => {
  expect(givenLine("memory", "Ada")).toBe("Saved to Ada's memory.");
  expect(fileGoneLine("trip.txt")).toBe("trip.txt was removed. This stays until you remove it.");
});

describe("#6390: Remove on a memory in Knowledge", () => {
  it("#6390: a link changed elsewhere stays when the page lists it before the answer", async () => {
    const e = await page();
    await e.ask();
    e.write(MOVED + OTHER);
    await e.refresh();
    if (e.button(REMOVE_MEMORY)) await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.length > 0);
    expect(e.file()).toBe(MOVED + OTHER);
    expect(e.said).toEqual([MEMORY_NOT_REMOVED]);
    expect(e.text()).toContain(MEMORY_NOT_REMOVED);
    expect(e.button(REMOVE_MEMORY)).toBeUndefined();

    // Asked again, it is the memory as it is listed now.
    await e.press(REMOVE);
    expect(e.text()).not.toContain(MEMORY_NOT_REMOVED);
    await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.includes(MEMORY_REMOVED));
    expect(e.file()).toBe(OTHER);
  });

  it("#6390: a link changed elsewhere stays when the page hasn't listed it yet", async () => {
    const e = await page();
    await e.ask();
    e.write(MOVED + OTHER);
    await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.length > 0);
    expect(e.file()).toBe(MOVED + OTHER);
    expect(e.said).toEqual([MEMORY_NOT_REMOVED]);
    await e.until(() => !e.button(REMOVE_MEMORY));
    // Said on the page too, in the memory's own row.
    expect(e.text()).toContain(MEMORY_NOT_REMOVED);
  });

  it("#6390: a list read again with nothing changed leaves the card, and it removes the memory", async () => {
    const e = await page();
    await e.ask();
    await e.refresh();
    await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.includes(MEMORY_REMOVED));
    expect(e.file()).toBe(OTHER);
  });
});

it("#7149: a bot's skill page keeps the draft beside the new steps after Remove is refused", async () => {
  const e = await page("skill");
  const field = await e.until(e.instructions);
  const change = field.props.onChange as (event: { target: { value: string } }) => void;
  const value = "Check the shed.";
  await act(async () => change({ target: { value } }));
  const next = readFileSync(e.skill, "utf8").replace("the garden", "the orchard");
  writeFileSync(e.skill, next);
  await e.press("Remove");
  await e.until(() => e.text().includes("the orchard") || e.said.length > 0);
  expect(e.said).toEqual([]);
  expect(e.text()).toContain("the orchard");
  expect(e.instructions()?.props.value).toBe(value);
  expect(readFileSync(e.skill, "utf8")).toBe(next);
});

it("#7149: Remove in Knowledge leaves steps changed after the question opened", async () => {
  const e = await page("knowledge");
  await e.press(OPTIONS("weekly"));
  await e.press(REMOVE);
  const next = readFileSync(e.skill, "utf8").replace("the garden", "the orchard");
  writeFileSync(e.skill, next);
  await e.press(REMOVE_STEPS);
  await e.until(() => e.said.length > 0);
  expect(readFileSync(e.skill, "utf8")).toBe(next);
  expect(e.said).toEqual(["Those steps changed, so they weren't removed."]);
  expect(e.button(REMOVE_STEPS)).toBeUndefined();
  await e.press(REMOVE);
  await e.press(REMOVE_STEPS);
  await e.until(() => !e.button(OPTIONS("weekly")));
});

it("#8013: Remove steps in Knowledge keeps edits made in Skills even after the question opens", async () => {
  const e = await page("knowledge");
  const key = e.editKey;
  const stored = `clawtrate.draft.${key}`;
  const base = { revision: "one", text: "Check the garden.", description: "Once a week." };
  const edit = JSON.stringify({ base, text: "Check the shed.", description: base.description });
  const other = JSON.stringify({ base, text: base.text, description: "Every Friday." });
  const warning = "Save or cancel your change in Skills before removing these steps.";
  const original = readFileSync(e.skill, "utf8");
  await e.press(OPTIONS("weekly"));
  await e.press(REMOVE);
  // An edit held only in this window.
  writeDraft(key, edit, true);
  await e.press(REMOVE_STEPS);
  await e.until(() => e.text().includes(warning));
  expect(readDraft(key)).toBe(edit);
  expect(readFileSync(e.skill, "utf8")).toBe(original);

  // After Cancel here, another window edits just the description.
  writeDraft(key, "");
  storage.set(stored, other);
  await e.press(REMOVE_STEPS);
  await e.until(() => e.text().includes(warning));
  expect(storage.get(stored)).toBe(other);
  expect(readFileSync(e.skill, "utf8")).toBe(original);

  // Once that change is cancelled, a different skill's draft does not prevent removal.
  storage.delete(stored);
  storage.set(stored + "-report", edit);
  await e.press(REMOVE_STEPS);
  await e.until(() => !e.button(OPTIONS("weekly")));
  expect(storage.get(stored + "-report")).toBe(edit);
  storage.delete(stored + "-report");
});

it("#8030: losing the connection before Add sends no file and gives the draft back for editing", async () => {
  const e = await page();
  const type = (value: string) =>
    act(async () => {
      const change = e.instructions()!.props.onChange as (event: {
        target: { value: string };
      }) => void;
      change({ target: { value } });
    });
  await type("Take the train.");
  e.me.cut.after = ({ kind }) => kind === "bot.created";
  await e.press("Add to Ada");
  const away = "Clawtrate isn't connected to your bots' computer right now. Try again once it is.";
  await e.until(() => e.text().includes(away));
  expect(e.instructions()?.props.disabled).toBe(false);
  expect(e.instructions()?.props.value).toBe("Take the train.");
  await type("Take the train at noon.");
  expect(e.instructions()?.props.value).toBe("Take the train at noon.");
  const sent = e.me.sockets.flatMap(({ sent }) => sent.map(({ kind }) => kind));
  expect(sent).toContain("bot.created");
  expect(sent).not.toContain("bot.reference.add");
});

it("#9021: a file picked in Knowledge keeps its name in any language, and gets a plain one on an engine from before", async () => {
  const given = async (e: Awaited<ReturnType<typeof page>>, name: string) => {
    await e.pick(name, "Ten years at sea.");
    const shown = e.root.findAll((node) => node.type === "input" && node.props.type === "text")[0]!;
    const { value } = shown.props;
    await e.press("Add to Ada");
    await e.until(() => e.button(OPTIONS(String(value))));
    return value;
  };
  const now = await page();
  expect(await given(now, "履歴書.txt")).toBe("履歴書.txt");
  expect(await given(now, "Отчёт.txt")).toBe("Отчёт.txt");
  const before = await page(null, {
    reshape(frame) {
      if (frame.t === "welcome") delete frame.givenNames;
    },
  });
  expect(await given(before, "履歴書.txt")).toBe("notes.txt");
});
