import { describe, expect, it } from "vitest";
import { t3ApprovalOrigin, t3ApprovalOrigins } from "../src/host/t3-approval.ts";

describe("the iPhone T3 Code approval origins", () => {
  it.each([
    "http://127.0.0.1:3773/mcp",
    "https://127.0.0.1:3773/oauth/mcp/authorize",
    "https://localhost./mcp",
    "https://foo.localhost/mcp",
    "https://127.1/mcp",
    "https://2130706433/mcp",
    "https://0x7f000001/mcp",
    "https://[::1]/mcp",
    "https://[::ffff:127.0.0.1]/mcp",
    "https://t3.example.com@127.0.0.1/mcp",
  ])("refuses %s before opening approval", (address) => {
    expect(t3ApprovalOrigin(address)).toBeNull();
  });

  it("uses exact HTTPS origins for the configured server and T3 Connect", () => {
    const configured = "https://T3.example.com:8443/mcp";
    const origins = t3ApprovalOrigins("https://t3.example.com:8443/approve", configured);
    expect(origins).toEqual(["https://t3.example.com:8443", "https://app.t3.codes"]);
    expect(origins).toContain(t3ApprovalOrigin("https://app.t3.codes:443/approve-agent"));
    expect(origins).not.toContain(
      t3ApprovalOrigin("https://app.t3.codes.example.com/approve-agent"),
    );
    expect(origins).not.toContain(t3ApprovalOrigin("https://t3.example.com/mcp"));
    expect(t3ApprovalOrigins("https://app.t3.codes/approve-agent", configured)).toBeNull();
  });
});
