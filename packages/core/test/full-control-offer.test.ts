// The one-time offer of full control to a device paired before it (setup-effortless.md §6,
// F-500): a read pairing at a protected address on a host with secure storage is offered it
// once; accepting sends one request for the six; granted, narrower, refused and dismissed
// are each saved per device and gateway endpoint, so nothing asks again by itself, across a
// restart and at another spelling of the address.

import { describe, expect, it } from "vitest";
import { endpointSpellings, gatewayEndpoint, validateGatewayUrl } from "../src/gateway-url.ts";

describe("the one-time offer of full control (F-500)", () => {
  it("F-549: endpoints ignore the scheme, case, a trailing dot and a written default port", () => {
    expect(gatewayEndpoint("wss://GW.example.:443")).toBe(gatewayEndpoint("ws://gw.example:443"));
    expect(gatewayEndpoint("wss://gw.example")).toBe("gw.example:443");
    expect(gatewayEndpoint("ws://gw.example")).toBe("gw.example:80");
    expect(gatewayEndpoint("wss://gw.example/base/")).toBe("gw.example:443/base");
    expect(gatewayEndpoint("wss://gw.example:1")).not.toBe(gatewayEndpoint("wss://gw.example:2"));
    expect(gatewayEndpoint("http://gw.example")).toBeNull();
    expect(endpointSpellings("wss://gw.example").sort()).toEqual(
      ["wss://gw.example.", "ws://gw.example:443", "ws://gw.example.:443"].sort(),
    );
    expect(endpointSpellings("wss://[2001:db8::5]:9000")).toEqual(["ws://[2001:db8::5]:9000"]);
  });

  it("F-549: an address whose query ends in a slash takes up no other spelling's pairing", () => {
    const dialled = validateGatewayUrl("wss://gateway.example/?tenant=one//");
    expect(dialled).toBe("wss://gateway.example/?tenant=one/");
    expect(endpointSpellings(dialled)).toEqual([]);
    // The same query, character for character, in every spelling of an ordinary one.
    for (const each of endpointSpellings("wss://gateway.example/?tenant=one"))
      expect(each).toMatch(/\?tenant=one$/);
  });
});
