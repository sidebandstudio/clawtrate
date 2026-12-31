import { expect, it } from "vitest";
import { TOOLS_RULES, TOOLS_RULES_ELSEWHERE, TOOLS_RULES_SENDING } from "../src/tools/index.ts";

it("#8651: a bot explains the result before a link an older app may not open", () => {
  for (const rules of [TOOLS_RULES, TOOLS_RULES_ELSEWHERE, TOOLS_RULES_SENDING]) {
    expect(rules).toContain("a sentence that stands on its own without the link");
    expect(rules).toContain("Keep the app and computer named by the tool.");
    expect(rules).toContain("end your reply with that exact Markdown link.");
  }
});
