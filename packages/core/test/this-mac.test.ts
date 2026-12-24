// What ties a computer call to its task: the node its result names, as `projectDetails` keeps it.

import { describe, expect, it } from "vitest";
import { projectDetails } from "../src/actions.ts";

describe("what ties a use to its task", () => {
  it("keeps the node a computer call's result names, which the tie reads", () => {
    expect(projectDetails({ node: "node", action: "screenshot" })).toMatchObject({ node: "node" });
  });
});
