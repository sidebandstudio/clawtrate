// A welcome that names the engine's own computer as a PC (#2880): an app takes it with or without
// the field, keeps it only while the engine says it, and reads any other value as none.
import { initialState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { welcomed } from "../src/fold/connection.ts";
import { decodeServerFrame } from "../src/socket.ts";

const WELCOME = {
  t: "welcome",
  protocol: 1,
  engineId: "engine",
  startId: "s",
  version: "0.0.0",
  scopes: ["read", "operate", "manage", "owner"],
};

/** The welcome as an app reads it off the wire, and the connection it folds to from `before`. */
function read(more: Record<string, unknown>, before = initialState.connection) {
  const frame = decodeServerFrame(JSON.stringify({ ...WELCOME, ...more }));
  if (frame?.t !== "welcome") throw new Error("The welcome wasn't read.");
  return welcomed(before, frame, 1);
}

describe("#2880: the welcome's own computer", () => {
  it("#2880: an app reads a welcome that names a PC, and drops it once a welcome says nothing of it", () => {
    const windows = read({ ownComputer: "windows" });
    expect(windows).toMatchObject({ status: "connected", ownComputer: "windows" });
    const after = read({}, windows);
    expect(after.status).toBe("connected");
    expect(after).not.toHaveProperty("ownComputer");
  });

  it("#2880: a welcome without it is read as before, and one with a value this app doesn't know as none", () => {
    expect(read({})).not.toHaveProperty("ownComputer");
    for (const value of ["mac", "Windows", 1, true, { os: "windows" }, null]) {
      const connection = read({ ownComputer: value });
      expect(connection.status).toBe("connected");
      expect(connection).not.toHaveProperty("ownComputer");
    }
  });
});
