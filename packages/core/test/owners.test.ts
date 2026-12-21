// Everything the host keeps outside its state is named in one registry
// (`owners.ts`) with its bound. These tests reflect over the live client, a
// viewer's bridge session and the waiting files, through their own
// properties and the values of every map, set and array they hold, and fail
// for any collection the registry does not name, any past its count, and any
// object of a class the walk does not know. They also drive the client with
// the inputs that grew private owners before (round 5's A8 reproductions).
// Collections a closure or a module keeps are found in source, in the desktop
// app's `owner-sources.test.ts`, which can read files.

import { describe, expect, it } from "vitest";
import { AttachmentStore } from "../src/attachments.ts";
import { MAX_CHECKED_RUN_CHARS } from "../src/bot-names.ts";
import { MAX_PENDING_SAVES, MAX_SAVE_BYTES, PendingSaves } from "../src/files.ts";
import {
  ATTACHMENT_NOT_WALKED,
  ATTACHMENT_OWNERS,
  CLIENT_OWNERS,
  CLIENT_PARTS,
  SAVE_OWNERS,
  type Owner,
} from "../src/owners.ts";

type Found = { path: string; size: number | null; holder: string };

/** Classes whose instances the walk enters: the host's own. */
const WALKED = new Set([
  "ClawtrateClient",
  "ViewerSession",
  "AttachmentStore",
  "RawTable",
  "ChatTextBaselines",
  "ObservableStore",
  "FileTransfers",
  "PendingSaves",
  "AccountsEngine",
  "RoutinesEngine",
  "UsageEngine",
  "GatewaySettingsEngine",
  "BotNames",
  "OpenClawUpdates",
  "DeviceApprovals",
  "MachinesEngine",
  "WaitingIndex",
  "QuietChecks",
  "QuietTailReads",
  "NotRunFiles",
  "ComputerViews",
]);
/**
 * Classes whose instances hold no collection of their own: handles. An `AbortController`'s
 * signal holds only the listeners of the waits under way on its connection, each taken off
 * when its wait ends (`readAgain`, "leaves no listener on its connection once a wait is over").
 */
const HANDLES = new Set(["Promise", "Timeout", "Immediate", "AbortController"]);

/**
 * Every map, set, array, weak map and weak set reachable through own
 * properties and through the values of maps, sets and arrays, by path (`*`
 * for a value), with the class of the object holding it; and every object of
 * a class the walk does not know.
 */
function collections(
  root: object,
  owners: Record<string, Owner>,
  notWalked: Record<string, string>,
): { found: Found[]; unknown: string[] } {
  const found: Found[] = [];
  const unknown: string[] = [];
  const seen = new Set<object>();
  const className = (value: object) => Object.getPrototypeOf(value)?.constructor?.name ?? "null";
  const visit = (value: unknown, path: string, holder: string): void => {
    if (value === null || typeof value !== "object") return;
    if (path in notWalked || seen.has(value)) return;
    seen.add(value);
    const values = (items: Iterable<unknown>) => {
      if (owners[path]?.opaque) return;
      for (const item of items) visit(item, `${path}.*`, holder);
    };
    if (value instanceof Map) {
      found.push({ path, size: value.size, holder });
      values(value.values());
    } else if (value instanceof Set) {
      found.push({ path, size: value.size, holder });
      values(value.values());
    } else if (Array.isArray(value)) {
      found.push({ path, size: value.length, holder });
      values(value);
    } else if (value instanceof WeakMap || value instanceof WeakSet) {
      found.push({ path, size: null, holder });
    } else {
      const name = className(value);
      if (HANDLES.has(name)) return;
      if (name !== "Object" && name !== "null" && !WALKED.has(name)) {
        unknown.push(`${path} (${name})`);
        return;
      }
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string") continue;
        visit((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key, name);
      }
    }
  };
  visit(root, "", className(root));
  return { found, unknown };
}

/** Fails for a collection the registry does not name, one past its count, or an unknown object. */
function expectRegistered(
  root: object,
  owners: Record<string, Owner>,
  notWalked: Record<string, string>,
): Found[] {
  const { found, unknown } = collections(root, owners, notWalked);
  expect(unknown, "objects of classes the walk does not know").toEqual([]);
  const unnamed = found.filter((each) => !(each.path in owners)).map((each) => each.path);
  expect([...new Set(unnamed)], "collections the registry does not name").toEqual([]);
  for (const each of found) {
    const owner = owners[each.path]!;
    if (owner.weak) expect(each.size, each.path).toBeNull();
    else expect(each.size, each.path).toBeLessThanOrEqual(owner.max);
  }
  // Each own field the registry names exists, held by the class it says.
  const paths = new Set(found.map((each) => each.path));
  for (const path of Object.keys(owners).filter((each) => !each.includes("*")))
    expect(paths.has(path), path).toBe(true);
  for (const each of found) {
    const part = each.path.split(".");
    if (part.length === 2 && CLIENT_PARTS[part[0]!])
      expect(each.holder).toBe(CLIENT_PARTS[part[0]!]);
  }
  return found;
}

const size = (value: unknown) => JSON.stringify(value).length;

describe("the registry of what the host keeps", () => {
  it("F-552: budgets the JSON-escaped run ID of a start read", () => {
    const start = { botId: "pip", name: "Pip" };
    expect(size(["\u0000".repeat(MAX_CHECKED_RUN_CHARS), start])).toBeLessThanOrEqual(
      CLIENT_OWNERS["botNames.starts"]!.each,
    );
  });

  it("names the waiting files' collections", () => {
    const store = new AttachmentStore({ newId: () => "a" });
    expectRegistered(store, ATTACHMENT_OWNERS, ATTACHMENT_NOT_WALKED);
  });

  it("names the files waiting for a save dialog, full, and refuses one more", () => {
    const saves = new PendingSaves();
    for (let window = 1; window <= MAX_PENDING_SAVES; window += 1)
      saves.hold(window, new ArrayBuffer(MAX_SAVE_BYTES));
    expectRegistered(saves, SAVE_OWNERS, {});
    expect(() => saves.hold(MAX_PENDING_SAVES + 1, new ArrayBuffer(1))).toThrow(/waiting/);
    expect(saves.size).toBe(MAX_PENDING_SAVES);
  });
});
