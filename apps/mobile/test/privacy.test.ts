import { describe, expect, it } from "vitest";
import { createSecrets } from "../src/host/secrets.ts";

describe("credentials never leave in a string the app shows or logs", () => {
  it("ignores values that are not credentials", async () => {
    const secrets = createSecrets();
    secrets.learn("roster:gateway:x", JSON.stringify({ token: "notasecretbutlong" }));
    secrets.learn("connection", "not json");
    expect(secrets.redact("notasecretbutlong")).toBe("notasecretbutlong");
  });
});
