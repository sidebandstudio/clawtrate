import { describe, expect, it } from "vitest";
import { chatEngineId } from "../src/index.ts";

describe("an engine's id at the channel service", () => {
  it("#4187: is the SHA-256 of its raw public key", () => {
    // The bytes 0 to 31, and 32 bytes of 255.
    expect(chatEngineId("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")).toBe(
      "Yw3NKWbEM2aRElRIu7JbT_QSpJxzLbLIq8G4WBvXEN0",
    );
    expect(chatEngineId("__________________________________________8")).toBe(
      "r5YTdg9yY1-9tEpaCmPDnxKvMPlQpu5clxvhiOicQFE",
    );
  });

  it("#4187: is nothing for anything but a raw key", () => {
    for (const key of ["", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, "+".repeat(43)])
      expect(chatEngineId(key)).toBeNull();
  });
});
