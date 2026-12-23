// What a subscription is called: in the engine's sentences, and in the phone's own lists for the
// place it stands in.
import { describe, expect, it } from "vitest";
import {
  ownPart,
  programNameOf,
  subscriptionNameOf,
  type NamedSubscription,
} from "../src/wire/subscription-name.ts";

const own = (plan: string | null = null): NamedSubscription => ({
  id: "codex",
  agent: "codex",
  name: null,
  plan,
});
const named = (name: string, agent = "codex"): NamedSubscription => ({
  id: name,
  agent,
  name,
  plan: null,
});

describe("a subscription's name", () => {
  it("#4656: the engine's sentences name its program, then the name the person gave it", () => {
    expect(programNameOf("codex", null)).toBe("Codex");
    expect(programNameOf("claude", "Work")).toBe("Claude Code\u00a0·\u00a0Work");
    expect(programNameOf("claude", "Your Claude plan")).toBe(
      "Claude Code\u00a0·\u00a0Your Claude plan",
    );
  });

  it("#4425: it has its capital at a start and a small letter inside a sentence", () => {
    expect(subscriptionNameOf("codex", "Work", "start")).toBe("Your ChatGPT plan\u00a0·\u00a0Work");
    expect(subscriptionNameOf("codex", "Work", "inside")).toBe(
      "your ChatGPT plan\u00a0·\u00a0Work",
    );
    expect(subscriptionNameOf("claude", null, "start")).toBe("Your Claude plan");
    expect(subscriptionNameOf("claude", null, "inside")).toBe("your Claude plan");
  });

  it("#4425: a name the person gave, and a program's, is the same in both places", () => {
    for (const name of ["YOUR Stuff", "your stuff", "Your ChatGPT plan"]) {
      expect(subscriptionNameOf("codex", name, "start")).toBe(
        `Your ChatGPT plan\u00a0·\u00a0${name}`,
      );
      expect(subscriptionNameOf("codex", name, "inside")).toBe(
        `your ChatGPT plan\u00a0·\u00a0${name}`,
      );
    }
    for (const place of ["start", "inside"] as const) {
      expect(subscriptionNameOf("opencode", null, place)).toBe("OpenCode");
      expect(subscriptionNameOf("opencode", "Work", place)).toBe("OpenCode\u00a0·\u00a0Work");
    }
  });

  it("#4425: the agent's own takes its plan's name only beside another of its agent's", () => {
    expect(ownPart(own("plus"), [own("plus"), named("Work", "claude")])).toBeNull();
    expect(ownPart(own("plus"), [own("plus"), named("Work")])).toBe("Plus");
    expect(ownPart(own(), [own(), named("Work")])).toBe("Default");
    // Never two alike, and never a plan Clawtrate doesn't know.
    expect(ownPart(own("plus"), [own("plus"), named(" plus ")])).toBe("Default");
    expect(ownPart(own("new-tier"), [own("new-tier"), named("Work")])).toBe("Default");
    expect(ownPart(named("Work"), [own("plus"), named("Work")])).toBe("Work");
  });
});
