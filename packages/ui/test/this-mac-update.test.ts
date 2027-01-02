import type { ThisMacUpdate, ThisMacUpdateReply } from "@clawtrate/core";
import { expect, it, vi } from "vitest";
import {
  nameList,
  otherComputersLine,
  partsOf,
  ThisMacReading,
  thisMacFace,
  thisMacWords,
} from "../src/this-mac-update.ts";

const ready: ThisMacUpdate = {
  revision: 1,
  running: { app: "0.2.254", engine: null },
  ready: {
    id: "offer",
    version: "0.2.255",
    app: "0.2.255",
    engine: null,
    downloaded: false,
    blocked: null,
  },
  working: [],
  step: { kind: "idle" },
  last: null,
};
const at = (patch: Partial<ThisMacUpdate>): ThisMacUpdate => ({ ...ready, ...patch });

function host(answer: () => Promise<ThisMacUpdateReply | null>) {
  let listener: ((now: ThisMacUpdate) => void) | undefined;
  const update = vi.fn(answer);
  const seen = vi.fn(async () => ({
    outcome: "seen" as const,
    now: at({ revision: 99, ready: null }),
  }));
  return {
    host: {
      get: async () => ready,
      subscribe: (each: (now: ThisMacUpdate) => void) => {
        listener = each;
        return () => {};
      },
      update,
      stop: vi.fn(async () => null),
      seen,
      openDownloadPage: vi.fn(async () => {}),
    },
    update,
    seen,
    say: (now: ThisMacUpdate) => listener?.(now),
  };
}

it("#9097: a second press before the host answers sends nothing", async () => {
  let answer!: (reply: ThisMacUpdateReply) => void;
  const fake = host(() => new Promise((resolve) => (answer = resolve)));
  const reading = new ThisMacReading(fake.host);
  reading.connect();
  await Promise.resolve();
  reading.update("offer");
  reading.update("offer");
  expect(fake.update).toHaveBeenCalledExactlyOnceWith("offer", undefined);
  expect(reading.get().pressed).toBe(true);
  answer({
    outcome: "started",
    now: at({
      revision: 2,
      step: { kind: "downloading", version: "0.2.255", received: 1, expected: 2 },
    }),
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(reading.get().pressed).toBe(false);
  expect(thisMacFace(reading.get().update!)).toBe("working");
});

it("#9097: an older revision changes nothing, and Update now asks to stop the bots", async () => {
  const fake = host(async () => null);
  const reading = new ThisMacReading(fake.host);
  reading.connect();
  fake.say(at({ revision: 5, step: { kind: "waiting", for: "bots" } }));
  fake.say(at({ revision: 4 }));
  expect(reading.get().update?.step.kind).toBe("waiting");
  reading.update("offer", true);
  expect(fake.update).toHaveBeenCalledExactlyOnceWith("offer", { now: true });
});

it("#9097: how the last one ended shows until it is seen", async () => {
  const fake = host(async () => null);
  const reading = new ThisMacReading(fake.host);
  reading.connect();
  fake.say(
    at({
      revision: 7,
      ready: null,
      last: { kind: "done", from: "0.2.254", version: "0.2.255", engineLeft: false },
    }),
  );
  expect(thisMacFace(reading.get().update!)).toBe("done");
  reading.seen();
  await vi.waitFor(() => expect(thisMacFace(reading.get().update!)).toBeNull());
  expect(fake.seen).toHaveBeenCalledOnce();
});

it("#9097: the panel's words say who it waits for and what is as before", () => {
  expect(nameList([])).toBe("");
  expect(nameList(["Otto", "Otto"])).toBe("Otto");
  expect(nameList(["Scout", "Otto", "Pip"])).toBe("Scout, Otto and Pip");
  expect(thisMacWords(ready)).toEqual({
    title: "An update is ready",
    line: "Clawtrate restarts, then opens this chat again with your draft.",
  });
  expect(
    thisMacWords(
      at({
        working: [
          { bot: "Scout", title: "a", asks: false },
          { bot: "Otto", title: "b", asks: true },
        ],
      }),
    ).line,
  ).toBe("Clawtrate restarts once Scout and Otto finish. Otto is waiting for your answer.");
  expect(
    thisMacWords(
      at({
        step: {
          kind: "downloading",
          version: "0.2.255",
          received: 41 * 1_048_576,
          expected: 120 * 1_048_576,
        },
      }),
    ),
  ).toEqual({ title: "Downloading the update…", line: "41 MB of 120 MB" });
  const failed = (
    reason: string,
    where: "download" | "restart",
    engineUpdated: string | null = null,
  ) => ({
    kind: "failed" as const,
    at: where,
    version: "0.2.255",
    reason,
    engineUpdated,
    again: true,
  });
  expect(thisMacWords(at({ last: failed("write-failed", "download") })).line).toBe(
    "Couldn't save the update on this Mac. Clawtrate 0.2.254 still works as before.",
  );
  expect(
    thisMacWords(
      at({
        running: { app: "0.2.254", engine: "0.2.254" },
        last: failed("old-version", "restart"),
      }),
    ).line,
  ).toBe("Clawtrate opened again on the old version. Clawtrate 0.2.254 still works as before.");
  expect(
    thisMacWords(
      at({
        running: { app: "0.2.254", engine: "0.2.255" },
        last: failed("interrupted", "restart", "0.2.255"),
      }),
    ).line,
  ).toBe(
    "Clawtrate closed before the update finished. Clawtrate 0.2.254 still works as before. The engine already runs 0.2.255.",
  );
});

it("#9097: a new version whose engine doesn't answer isn't said to work as before", () => {
  const last = { kind: "failed", at: "after-restart", version: "0.2.255", reason: "no-answer" };
  expect(
    thisMacWords(
      at({
        running: { app: "0.2.255", engine: null },
        ready: null,
        last: { ...last, engineUpdated: null, again: false } as ThisMacUpdate["last"],
      }),
    ).line,
  ).toBe("The new version is open, but its engine doesn't answer.");
});

it("#9097: an update that didn't go in says why, and how much room it needs", () => {
  const line = (last: object) =>
    thisMacWords(
      at({
        last: {
          ...{ kind: "failed", at: "restart", version: "0.2.255", reason: "no-room" },
          ...{ engineUpdated: null, again: true },
          ...last,
        } as ThisMacUpdate["last"],
      }),
    ).line;
  const room = { needed: 2_960_000_000, free: 1_870_000_000 };
  const both =
    "This update needs 3 GB free on this Mac. Only 1.8 GB is free. Make some room, then try again. Clawtrate 0.2.254 still works as before.";
  expect(line({ room })).toBe(both);
  expect(line({ at: "engine", room })).toBe(both);
  // An engine that says only how much more it needs.
  expect(line({ at: "engine", missing: 1_200_000_000 })).toBe(
    "There isn't enough free space on this Mac to back up your data before the update. Free up about 2 GB, then try again. Clawtrate 0.2.254 still works as before.",
  );
  expect(line({ at: "engine", reason: "disk-full" })).toBe(
    "There isn't enough free space on this Mac for the update. Make some room, then try again. Clawtrate 0.2.254 still works as before.",
  );
  const full = { reason: "disk-full", room: { needed: 0, free: 0, full: true } };
  expect(line({ at: "restart", ...full })).toBe(line({ at: "engine", reason: "disk-full" }));
  expect(line({ at: "engine", reason: "not-connected" })).toBe(
    "The engine couldn't be updated. The engine isn't connected. Clawtrate 0.2.254 still works as before.",
  );
  expect(line({ at: "download", reason: "proxy-refused" })).toBe(
    "Couldn't download the update. The proxy on this Mac refused the connection. Clawtrate 0.2.254 still works as before.",
  );
  // Without a connection, whether it was looking for the update or fetching it.
  for (const reason of ["unreachable", "timed-out"]) {
    expect(line({ at: "check", reason })).toBe(
      "Couldn't find the update. Check your internet connection. Clawtrate 0.2.254 still works as before.",
    );
    expect(line({ at: "download", reason })).toBe(
      "Couldn't download the update. Check your internet connection. Clawtrate 0.2.254 still works as before.",
    );
  }
});

it("#9097: the Mac's row says what updates together", () => {
  expect(partsOf(ready)).toBe("App and engine");
  expect(partsOf(at({ running: { app: "0.2.254", engine: "0.2.254" } }))).toBe("App");
  expect(
    partsOf(
      at({
        running: { app: "0.2.254", engine: "0.2.254" },
        ready: { ...ready.ready!, engine: "0.2.255" },
      }),
    ),
  ).toBe("App and engine");
  expect(partsOf(at({ ready: { ...ready.ready!, app: null, engine: "0.2.255" } }))).toBe("Engine");
});

it("#9097: another computer with an update is one line; this Mac and unready ones are left out", () => {
  const computer = {
    kind: "engine" as const,
    thisMac: false,
    name: "Studio Mac",
    homeId: "h",
    engineId: "e",
    engineStartId: null,
    running: "0.2.254",
    engineVersion: "0.2.254",
    lastSeen: null,
    offered: "0.2.255",
    checkedAt: null,
    work: [],
    reason: null,
  };
  expect(otherComputersLine(null)).toBeNull();
  expect(otherComputersLine([{ ...computer, thisMac: true, kind: "bundle" }])).toBeNull();
  expect(otherComputersLine([{ ...computer, reason: "offline" }])).toBeNull();
  expect(otherComputersLine([computer])).toBe("Studio Mac has an update too.");
  expect(otherComputersLine([computer, { ...computer, name: "Dev server" }])).toBe(
    "2 other computers have updates too.",
  );
});
