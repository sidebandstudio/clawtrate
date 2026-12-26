// Get help's scrubber (#1649, F-653): what another program said is data, with held credentials,
// key prefixes, assignments, long runs, sign-in parts of addresses and, for words that leave this
// device, addresses and known names taken out.

import { describe, expect, it } from "vitest";
import { gatewayWords } from "../src/diagnostics.ts";

// Every secret, address and folder below is made up. Each is put together at run time, so the
// repository's own leak check never reads a literal that looks like a real one.
const WINDOWS_HOME = ["C:", "Users", "pipkin"].join("\\");

describe("F-653: what the gateway said is data", () => {
  it("F-653: the scrubber takes out held credentials, key prefixes, assignments, long runs and sign-in parts of addresses, and folds controls", () => {
    expect(gatewayWords(`held abcdefgh1234 here`, ["abcdefgh1234"])).toBe("held [removed] here");
    // As the gateway's own redaction shortened it, around "…" (#1944).
    expect(gatewayWords("held abcdefgh…1234 here", ["abcdefgh1234"])).toBe("held [removed] here");
    // A piece of one never takes part of another before that one goes whole, in either order.
    const pair = ["abcdef-middle-WXYZ", "WXYZ12345678"];
    for (const held of [pair, [...pair].reverse()])
      expect(gatewayWords("…WXYZ12345678 and abcdef…WXYZ", held)).toBe("…[removed] and [removed]");
    // A shortened one whose kept start holds another's shortened start goes whole, in either order.
    const shared = [
      ["Qx7pZm", "AKIDn3", "Rt5uVw8y", "Ab3dEf6g", "pL2e"].join(""),
      "AKIDn3-more-padding-than-the-other-secret-WXYZ",
    ];
    for (const held of [shared, [...shared].reverse()])
      expect(gatewayWords("was Qx7pZmAKIDn3…pL2e then", held)).toBe("was [removed] then");
    expect(gatewayWords("api_key: AIzaSyD-abcdef123")).not.toContain("AIza");
    expect(gatewayWords("password=hunter2!")).toBe("password=[removed]");
    // A quoted value with spaces goes whole, whatever its quotes, and to the end when unclosed.
    expect(gatewayWords('password="red blue green" then more')).toBe(
      "password=[removed] then more",
    );
    expect(gatewayWords("token: 'one two three', next")).toBe("token: [removed], next");
    expect(gatewayWords('{"secret": "alpha beta gamma", "ok": true}')).toBe(
      '{"secret": [removed], "ok": true}',
    );
    expect(gatewayWords('password="never closed and more')).toBe("password=[removed]");
    expect(gatewayWords('key="a \\"quoted\\" word" after')).toBe("key=[removed] after");
    // A bare token with no label before it: a long run of letters and digits.
    expect(gatewayWords("device 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b refused")).toBe(
      "device [removed] refused",
    );
    const signedIn = `wss://${["pip", "pw"].join(":")}${"@"}gw.example/x`;
    expect(gatewayWords(signedIn)).toBe("wss://gw.example/x");
    expect(gatewayWords(`${WINDOWS_HOME}\\openclaw`)).toBe("~\\openclaw");
    expect(gatewayWords("a\u0000b\u202ec\n\nd")).toBe("a bc d");
    expect(gatewayWords("   ")).toBeNull();
    expect(Array.from(gatewayWords("x ".repeat(400))!)).toHaveLength(300);
  });

  it("F-677: for words that leave this device, the scrubber also takes out addresses and known names, and keeps loopback and file names recognisable", () => {
    const out = (text: string, known: string[] = []) => gatewayWords(text, [], { known });
    const ip = ["192", "0", "2", "9"].join(".");
    const email = ["pip", "example.com"].join("@");
    expect(out(`connect ECONNREFUSED 127.0.0.1:18789 and ${ip}:443`)).toBe(
      "connect ECONNREFUSED [loopback address]:18789 and [address]:443",
    );
    expect(out(`ws://localhost:19001 wss://gw.example.com/x [::1]:80`)).toBe(
      "ws://[loopback address]:19001 wss://[address]/x [loopback address]:80",
    );
    const ula = ["fd00", "0", "0", "0", "0", "0", "0", "9"].join(":");
    expect(out(`${ula} and 2001:db8::9 at 12:30:45`)).toBe("[address] and [address] at 12:30:45");
    expect(out(`mail ${email} via box.internal`)).toBe("mail [email] via [address]");
    expect(out("getaddrinfo ENOTFOUND pipnas", ["pipnas"])).toBe("getaddrinfo ENOTFOUND [address]");
    // A known name only as a whole word, and the method names, files and versions around it stay.
    expect(out("models.list read settings.json on 2026.10.6 in domain", ["main"])).toBe(
      "models.list read settings.json on 2026.10.6 in domain",
    );
    // Without the option, Help's own panel keeps what the person typed, as before.
    expect(gatewayWords(`wss://gw.example.com/x ${ip}`)).toBe(`wss://gw.example.com/x ${ip}`);
  });
});
