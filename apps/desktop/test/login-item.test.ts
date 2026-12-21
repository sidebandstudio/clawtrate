import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  addedOnceFile,
  keepOpenAtLogin,
  opensWindow,
  type AddedOnce,
  type LoginItems,
} from "../src/main/login-item.ts";

type State = Parameters<typeof keepOpenAtLogin>[1];

/** This Mac's engine with these bots, or another computer's. */
function engine(bots: string[], otherComputer = false): State {
  return {
    connection: {
      status: "connected",
      gatewayId: "here",
      ...(otherComputer
        ? { otherComputer: { name: "mini", host: "mini:1", current: true, here: "x" } }
        : {}),
    },
    bots: bots.map((id) => ({ id, name: id })),
    tasksByBot: {},
  } as unknown as State;
}

/** macOS's login items as a stand-in: what it lists, and each time Clawtrate adds itself. */
function loginItems(status: ReturnType<LoginItems["status"]> = "not-registered") {
  const items = {
    added: 0,
    status: () => status,
    register: () => {
      items.added += 1;
      status = "enabled";
    },
    remove: () => {
      status = "not-registered";
    },
  };
  return items;
}

/** The mark Clawtrate keeps once it added itself, in memory. */
function mark(): AddedOnce & { marked: boolean } {
  const once = {
    marked: false,
    added: () => once.marked,
    mark: () => {
      once.marked = true;
    },
  };
  return once;
}

describe("Clawtrate opens at login so bots can keep using this Mac", () => {
  it("#4123: adds itself at login once bots live on this Mac's engine, and only once", () => {
    const items = loginItems();
    const once = mark();
    // No bot here yet: nothing.
    expect(keepOpenAtLogin(true, engine([]), items, once)).toBe("left");
    expect(items.added).toBe(0);
    expect(keepOpenAtLogin(true, engine(["otto"]), items, once)).toBe("added");
    expect(items.added).toBe(1);
    expect(once.marked).toBe(true);
    // Every later look leaves it.
    expect(keepOpenAtLogin(true, engine(["otto", "pip"]), items, once)).toBe("left");
    expect(items.added).toBe(1);
  });

  it("#4123: leaves a Mac whose bots live only on another computer, and any app that isn't a person's installed Mac app", () => {
    const items = loginItems();
    const once = mark();
    expect(keepOpenAtLogin(true, engine(["otto"], true), items, once)).toBe("left");
    expect(keepOpenAtLogin(true, null, items, once)).toBe("left");
    // A development build, a test or a launch something automates never adds itself.
    expect(keepOpenAtLogin(false, engine(["otto"]), items, once)).toBe("left");
    expect(items.added).toBe(0);
    expect(once.marked).toBe(false);
  });

  it("#4123: never adds itself again after the person removed it in macOS's Login Items", () => {
    const items = loginItems();
    const once = mark();
    keepOpenAtLogin(true, engine(["otto"]), items, once);
    items.remove();
    expect(keepOpenAtLogin(true, engine(["otto"]), items, once)).toBe("left");
    expect(items.status()).toBe("not-registered");
    expect(items.added).toBe(1);
  });

  it("#4123: a login item the person already added is only noted, and kept as theirs", () => {
    const items = loginItems("enabled");
    const once = mark();
    expect(keepOpenAtLogin(true, engine(["otto"]), items, once)).toBe("added");
    expect(items.added).toBe(0);
    expect(once.marked).toBe(true);
  });

  it("#4123: opened by macOS at login, it opens no window; opened by the person, it does", () => {
    expect(opensWindow(true, true)).toBe(false);
    expect(opensWindow(true, false)).toBe(true);
    // Only a person's installed Mac app starts hidden.
    expect(opensWindow(false, true)).toBe(true);
  });

  it("#4123: the mark that it added itself is kept in the data folder", () => {
    const path = join(tempDir("login-item-"), "login-item-added");
    const once = addedOnceFile(path);
    expect(once.added()).toBe(false);
    once.mark();
    expect(existsSync(path)).toBe(true);
    expect(addedOnceFile(path).added()).toBe(true);
  });
});
