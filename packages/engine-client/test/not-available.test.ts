// The screens tell this client's refusal apart by its sentence where its class's name doesn't reach
// them: their copy of the sentence is this client's.
import { describe, expect, it } from "vitest";
import { ENGINE_NOT_AVAILABLE, isNotAvailable } from "../../ui/src/NotAvailable.tsx";
import { NOT_AVAILABLE, NotAvailable } from "../src/index.ts";

describe("the refusal the screens recognise", () => {
  it("is this client's sentence, and its error is recognised", () => {
    expect(ENGINE_NOT_AVAILABLE).toBe(NOT_AVAILABLE);
    expect(isNotAvailable(new NotAvailable())).toBe(true);
  });
});
