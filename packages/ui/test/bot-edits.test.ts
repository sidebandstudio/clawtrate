// A bot's name and label edited where they are shown (bots.md section 24): what a field's Enter or
// click away sends, and the Work pane hero as each connection draws it. Bots are made up.
import type { Bot } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fieldSends, HeroText, heroAdminWords } from "../src/bots/InPlace.tsx";

const pip = (theme: string | null = null): Bot => ({
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme,
  model: null,
  isDefault: false,
});

const hero = (props: Partial<Parameters<typeof HeroText>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(HeroText, {
      bot: pip(),
      canEdit: true,
      online: true,
      editing: null,
      seen: null,
      onOpen: () => {},
      onSave: async () => {},
      onDone: () => {},
      ...props,
    }),
  );

describe("F-026, F-038, F-039: what a field sends", () => {
  it("F-026: an unchanged name, or one only spaced otherwise, sends nothing; a new one is sent made plain", () => {
    expect(fieldSends("Pip", "Pip", false)).toBeNull();
    expect(fieldSends("  Pip ", "Pip", false)).toBeNull();
    expect(fieldSends("  Maple   Leaf ", "Pip", false)).toBe("Maple Leaf");
  });

  it("F-038: an emptied name leaves the name as it was", () => {
    expect(fieldSends("   ", "Pip", false)).toBeNull();
  });

  it("F-039: an emptied label is sent, to take the label away; an empty one left empty sends nothing", () => {
    expect(fieldSends("", "Research help", true)).toBe("");
    expect(fieldSends(" ", "", true)).toBeNull();
  });
});

describe("F-038, F-039: the Work pane hero", () => {
  it("F-038: on admin the name is a button that renames it in place", () => {
    const html = hero();
    expect(html).toContain('aria-label="Rename Pip"');
    expect(html).toContain('data-hero="name"');
  });

  it('F-039: on admin an empty label reads "Add a label" in grey, and a label is a button to change it', () => {
    const empty = hero();
    expect(empty).toMatch(
      /<button[^>]*class="work-label"[^>]*data-empty="true"[^>]*>Add a label<\/button>/,
    );
    expect(empty).toContain('aria-label="Add a label to Pip"');
    const labelled = hero({ bot: pip("Research help") });
    expect(labelled).toContain('aria-label="Change Pip&#x27;s label, Research help"');
    expect(labelled).toContain(">Research help</button>");
    expect(labelled).not.toContain("Add a label");
  });

  it("F-038: while a field is open, it starts from the value it was opened on", () => {
    const html = hero({ editing: "name", seen: "Pip" });
    expect(html).toContain('aria-label="Rename Pip"');
    expect(html).toContain('value="Pip"');
    expect(html).not.toContain('data-hero="name"');
    const label = hero({ editing: "label", seen: null });
    expect(label).toContain('placeholder="Add a label"');
    expect(label).toContain('aria-label="Pip&#x27;s label"');
  });

  it("F-038: a connection without the admin tier shows the name and label as text, the reason behind an i", () => {
    const html = hero({ canEdit: false, bot: pip("Research help") });
    expect(html).not.toContain('<button type="button" class="work-name"');
    expect(html).not.toContain("work-label");
    expect(html).toContain("<p>Research help</p>");
    expect(html).toContain("About changing Pip&#x27;s name");
    expect(html).toContain(heroAdminWords("Pip").replace("'", "&#x27;"));
    expect(heroAdminWords("Pip")).toBe("Changing Pip's name and label needs admin access.");
    // Below admin, an empty label offers nothing.
    expect(hero({ canEdit: false })).not.toContain("Add a label");
  });

  it("F-038: offline, nothing is offered and no reason is given", () => {
    const html = hero({ canEdit: false, online: false });
    expect(html).not.toContain("Rename Pip");
    expect(html).not.toContain("admin access");
  });
});
