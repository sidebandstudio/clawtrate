// This Mac for the bot (this-mac.ts): when the node starts, what the Computer row says, and what
// the pill's Stop ends. The helper and the node are doubles: nothing captures, posts or connects.

import { describe, expect, it } from "vitest";
import { projectDetails } from "../src/actions.ts";

describe("what ties a use to its task", () => {
  it("keeps the node a computer call's result names, which the tie reads", () => {
    expect(projectDetails({ node: "node", action: "screenshot" })).toMatchObject({ node: "node" });
  });
});
