import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { CHANGED_SINCE_READ } from "../src/index.ts";
import { bot, engine, peer, stamp } from "./engine.ts";

const disk = vi.hoisted(() => ({ open: undefined as ((path: string) => void) | undefined }));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  return {
    ...fs,
    openSync(...args: Parameters<typeof fs.openSync>) {
      disk.open?.(String(args[0]));
      return fs.openSync(...args);
    },
  };
});
afterEach(() => {
  disk.open = undefined;
});

it.each(["unchanged", "edited"])(
  "#6117: saving a skill retries the read of its front matter while locked, then finds it %s",
  async (state) => {
    const { address, home, clock } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const name = "notes";
    const path = join(home, "bots", botId, "skills", name, "SKILL.md");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "---\nname: notes\nversion: 2\n---\n\nBefore.\n");
    const { hash } = await me.apply({ type: "readBotSkill", botId, name });
    const held = Promise.withResolvers<void>();
    disk.open = (opened) => {
      if (opened !== path) return;
      held.resolve();
      throw Object.assign(new Error("held"), { code: "EBUSY" });
    };
    const saved = me.apply({
      type: "saveBotSkill",
      botId,
      name,
      hash,
      description: "Notes",
      text: "After.",
      stamp: stamp(me.client),
    });
    const result = saved.catch((error: unknown) => error);
    await held.promise;
    await setImmediate();
    disk.open = undefined;
    if (state === "edited") writeFileSync(path, "Changed elsewhere.");
    clock.advance(100);
    if (state === "edited") {
      expect(await result).toEqual(new Error(CHANGED_SINCE_READ));
      expect(readFileSync(path, "utf8")).toBe("Changed elsewhere.");
    } else {
      await saved;
      expect(readFileSync(path, "utf8")).toBe(
        '---\nname: notes\nversion: 2\ndescription: "Notes"\n---\n\nAfter.\n',
      );
    }
  },
);
