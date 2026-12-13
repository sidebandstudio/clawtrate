import { describe, expect, it } from "vitest";
import { hostMode } from "../src/web-host/mode.ts";

describe("the web preview host's mode", () => {
  it("runs the engine with no flags, and with --engine or CLAWTRATE_ENGINE=1", () => {
    expect(hostMode({}, {})).toBe("engine");
    expect(hostMode({ engine: true }, {})).toBe("engine");
    expect(hostMode({}, { CLAWTRATE_ENGINE: "1" })).toBe("engine");
    expect(hostMode({ gateway: false, "dev-gateway": false, "read-only": false }, {})).toBe(
      "engine",
    );
  });

  it("runs the gateway on --gateway or a flag only a gateway takes", () => {
    expect(hostMode({ gateway: true }, {})).toBe("gateway");
    expect(hostMode({ "dev-gateway": true }, {})).toBe("gateway");
    expect(hostMode({ "no-access-token": true }, {})).toBe("gateway");
    expect(hostMode({ "read-only": true }, {})).toBe("gateway");
    expect(hostMode({ "setup-look": true }, {})).toBe("gateway");
    expect(hostMode({ private: true }, {})).toBe("gateway");
    expect(hostMode({ "data-dir": "/tmp/x" }, {})).toBe("gateway");
  });

  it("refuses a gateway's flags with the engine asked for", () => {
    expect(() => hostMode({ engine: true, gateway: true }, {})).toThrow(
      "--gateway cannot be used with the engine.",
    );
    expect(() => hostMode({ "dev-gateway": true }, { CLAWTRATE_ENGINE: "1" })).toThrow(
      "--dev-gateway cannot be used with the engine.",
    );
  });
});
