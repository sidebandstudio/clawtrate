import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  addedOnceFile,
  afterLoginStart,
  keepOpenAtLogin,
  loginItemHistory,
  loginItemKeeper,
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

/**
 * macOS's login items as a stand-in: what it lists, each time Clawtrate adds itself, and what an
 * add leaves (`takes`): on, waiting for approval, or nothing, as for an app macOS won't take.
 */
function loginItems(
  status: ReturnType<LoginItems["status"]> = "not-registered",
  takes: ReturnType<LoginItems["status"]> = "enabled",
) {
  const items = {
    added: 0,
    status: () => status,
    register: () => {
      items.added += 1;
      status = takes;
    },
    remove: () => {
      status = "not-registered";
    },
  };
  return items;
}

/** The mark Clawtrate keeps once it added itself, in memory; `kept` false when it can't be written. */
function mark(kept = true): AddedOnce & { marked: boolean } {
  const once = {
    marked: false,
    added: () => once.marked,
    mark: () => {
      once.marked = kept;
      return kept;
    },
    unmark: () => {
      once.marked = false;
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

  it("#7414: an engine-only restore keeps a removal from Login Items", () => {
    const dir = tempDir("login-item-");
    const home = join(dir, "engine");
    mkdirSync(home);
    const items = loginItems();
    loginItemKeeper(true, items, loginItemHistory(dir, home))(engine(["otto"]));
    expect(items.added).toBe(1);
    items.remove();
    rmSync(join(dir, "login-item-added"));
    const ask = () => {
      throw new Error("The engine remembers the decision.");
    };
    loginItemKeeper(true, items, loginItemHistory(dir, home), ask)(engine(["otto"]));
    expect(items.added).toBe(1);
    expect(items.status()).toBe("not-registered");
    expect(existsSync(join(dir, "login-item-added"))).toBe(true);
  });

  it("#7414: the earlier app mark is copied to the engine without a second registration", () => {
    const dir = tempDir("login-item-");
    const home = join(dir, "engine");
    mkdirSync(home);
    addedOnceFile(join(dir, "login-item-added")).mark();
    const items = loginItems();
    loginItemKeeper(true, items, loginItemHistory(dir, home))(engine(["otto"]));
    expect(existsSync(join(home, "login-item-added"))).toBe(true);
    expect(items.added).toBe(0);
  });

  it.each([false, true])(
    "#7414: an older restore with neither mark waits for a visible question and remembers %s",
    async (yes) => {
      const items = loginItems();
      const once = mark();
      const answer = Promise.withResolvers<boolean>();
      let visible = false;
      let asked = 0;
      const ask = () => {
        if (!visible) return null;
        asked++;
        return answer.promise;
      };
      const keep = loginItemKeeper(true, items, once, ask);
      keep(engine(["otto"]));
      expect(asked).toBe(0);
      expect(once.added()).toBe(false);
      visible = true;
      keep(engine(["otto"]));
      keep(engine(["otto", "mia"]));
      expect(items.added).toBe(0);
      answer.resolve(yes);
      await answer.promise;
      expect(items.added).toBe(yes ? 1 : 0);
      expect(once.added()).toBe(true);
      items.remove();
      loginItemKeeper(true, items, once, ask)(engine(["otto"]));
      expect(asked).toBe(1);
      expect(items.status()).toBe("not-registered");
    },
  );

  it("#7414: no registration if the engine cannot keep its copy of the decision", () => {
    const dir = tempDir("login-item-");
    const items = loginItems();
    loginItemKeeper(true, items, loginItemHistory(dir, join(dir, "missing")))(engine(["otto"]));
    expect(items.added).toBe(0);
    expect(existsSync(join(dir, "login-item-added"))).toBe(false);
  });

  it("#4123: a login item the person already added is only noted, and kept as theirs", () => {
    const items = loginItems("enabled");
    const once = mark();
    expect(keepOpenAtLogin(true, engine(["otto"]), items, once)).toBe("added");
    expect(items.added).toBe(0);
    expect(once.marked).toBe(true);
  });

  it("#4169: a login item removed while the app starts stays removed at the next start", () => {
    const items = loginItems("enabled");
    const once = mark();
    // There at the first read, and removed by the person before any other.
    const removedOnceRead: LoginItems = {
      status: () => {
        const read = items.status();
        items.remove();
        return read;
      },
      register: items.register,
    };
    loginItemKeeper(true, removedOnceRead, once)(engine(["otto"]));
    expect(once.marked).toBe(true);
    // The next start adds nothing.
    loginItemKeeper(true, items, once)(engine(["otto"]));
    expect(items.status()).toBe("not-registered");
    expect(items.added).toBe(0);
  });

  it("#4123: a mark that can't be kept adds nothing, so a removal can never be undone by a lost mark", () => {
    const items = loginItems();
    expect(keepOpenAtLogin(true, engine(["otto"]), items, mark(false))).toBe("failed");
    expect(items.added).toBe(0);
  });

  it("#4123: an add macOS doesn't take leaves no mark, and is tried again on the next start, not on the next change", () => {
    const items = loginItems("not-registered", "not-registered");
    const once = mark();
    const keep = loginItemKeeper(true, items, once);
    keep(engine(["otto"]));
    expect(items.added).toBe(1);
    expect(once.marked).toBe(false);
    // Every later change of this run leaves it.
    keep(engine(["otto", "pip"]));
    expect(items.added).toBe(1);
    // The next start tries once more.
    loginItemKeeper(true, items, once)(engine(["otto"]));
    expect(items.added).toBe(2);
  });

  it("#4123: an add waiting for the person's approval in System Settings counts as added", () => {
    const items = loginItems("not-registered", "requires-approval");
    const once = mark();
    expect(keepOpenAtLogin(true, engine(["otto"]), items, once)).toBe("added");
    expect(once.marked).toBe(true);
  });

  it("#4123: once started at login, the window opens if the person opened Clawtrate meanwhile; else the menu bar, or it goes", () => {
    expect(afterLoginStart(true, true)).toBe("window");
    expect(afterLoginStart(true, false)).toBe("window");
    expect(afterLoginStart(false, true)).toBe("menu bar");
    expect(afterLoginStart(false, false)).toBe("quit");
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
    expect(once.mark()).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(addedOnceFile(path).added()).toBe(true);
    once.unmark();
    expect(existsSync(path)).toBe(false);
  });
});
