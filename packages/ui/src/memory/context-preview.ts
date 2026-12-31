import { utf8Length, type ContextPart, type TurnContext } from "@clawtrate/core";
import { knowsHeading, remembersHeading } from "../bots/file-words.ts";
import { size } from "../file-limits.ts";

export const PREVIEW_CONTEXT = "Preview context";
export const AHEAD = "Ahead of its next message";
export const LOADED = "Loaded by its agent program itself";
export const SKILLS = "Skills";
export const previewOffline = (where: string, name: string) =>
  `Connect to ${where} to preview what ${name} gets.`;
export const previewError = (error: string) => `Couldn't read this. ${error}`;
export const previewInfo = (name: string) =>
  `What ${name} is given when its next turn starts in its main conversation, in order. Reading it sends nothing.`;

const bytes = (count: number) => (count < 1024 ? `${count} bytes` : size(count));

/** A part's name, as the memory page names what it holds. */
function partName(part: ContextPart, name: string): string {
  switch (part.kind) {
    case "instructions":
      return "Instructions";
    case "job":
      return "Personality";
    case "frame":
      return "Clawtrate's words";
    case "team-notes":
      return "Shared with the team";
    case "left-out":
      return "Size limit";
    case "situation":
      return "Where it is";
    case "memory":
      if (part.scope === "personal") return "Your profile";
      if (part.scope === "task") return "Notes from this conversation";
      return part.file === "USER.md" ? knowsHeading(name) : remembersHeading(name);
  }
}

export function contextPreview(context: TurnContext, name: string) {
  let total = 0;
  const parts = context.parts.map((part) => {
    const length = part.fullSize ?? utf8Length(part.text);
    total += length;
    return {
      heading: partName(part, name),
      size: bytes(length),
      text: part.text,
      line: part.cut
        ? "Cut to fit the size limit."
        : part.fullSize !== undefined
          ? `Shortened here. ${name} gets all of it.`
          : undefined,
    };
  });
  return {
    before: `${name}'s main conversation is named after its next message. Until then, `,
    after: " stands in for the name.",
    opening: `When its session opens, ${bytes(total)}`,
    parts,
    note: {
      heading: "Clawtrate's note",
      size: bytes(utf8Length(context.note)),
      text: context.note,
      line: undefined,
    },
    loads: context.loads.map((file) => ({ name: file.name, value: bytes(file.size) })),
    skillsLine:
      context.skills === null
        ? `Known after ${name}'s next turn.`
        : context.skills.length === 0
          ? "None."
          : null,
    skills: (context.skills ?? []).map((skill) => ({
      name: skill.name,
      value: skill.source === "bot" ? `${name}'s own` : "The program's",
    })),
  };
}
