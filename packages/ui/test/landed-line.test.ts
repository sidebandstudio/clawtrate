// #1008: the line under a connected sign-in that says where its account landed. When the read that
// tells where couldn't be had (`landed: "unknown"`), the line is left out, and never taken from the
// account list instead: its reads of the other bots may have failed the same way, so it can show
// the account on one bot only when every bot can use it.
import type { GatewayAccount, SignInResult } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { landedLine } from "../src/bots/words.ts";

const bots = [
  { id: "main", name: "Juniper" },
  { id: "pip", name: "Pip" },
];
const read = (patch: Partial<SignInResult>): SignInResult => ({
  added: ["acme:typed"],
  landed: null,
  keptBy: null,
  readFailed: false,
  locks: [],
  modelChange: null,
  model: null,
  ...patch,
});
const listed = (keptBy: string | null): GatewayAccount => ({
  id: "acme:typed",
  provider: "acme",
  label: null,
  type: "api_key",
  status: "ok",
  expiresAt: null,
  kind: "key",
  made: "typed",
  keptBy,
  logoutSupported: true,
});

describe("#1008: where a connected account landed", () => {
  it("not known: no line, whatever the account list says", () => {
    const unknown = read({ landed: "unknown" });
    expect(landedLine(unknown, null, bots)).toBeNull();
    expect(landedLine(unknown, listed("main"), bots)).toBeNull();
    expect(landedLine(unknown, listed(null), bots)).toBeNull();
  });

  it("known from the read after the sign-in: said as before", () => {
    expect(landedLine(read({ landed: "shared" }), listed("main"), bots)).toBe(
      "Every bot can use it: the gateway shows it to other bots as shared.",
    );
    expect(landedLine(read({ landed: "kept", keptBy: "pip" }), null, bots)).toBe(
      "Saved for Pip only. Other bots can't use it.",
    );
  });

  it("with no read after it, from the account list, as before", () => {
    expect(landedLine(null, listed("main"), bots)).toBe(
      "Saved for Juniper only. Other bots can't use it.",
    );
    expect(landedLine(null, listed(null), bots)).toBe(
      "Every bot can use it: the gateway shows it to other bots as shared.",
    );
    expect(landedLine(null, null, bots)).toBe(
      "Clawtrate hasn't seen it in the gateway's lists yet, so it can't say which bots can use it.",
    );
  });
});
