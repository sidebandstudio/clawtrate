// What a skill says, and what is said over a change being typed when the skill isn't as it was.
import type { SharedSkill } from "@clawtrate/core";
import type { Read } from "../bots/skill-edit.ts";
import { FileIcon } from "../icons.tsx";
import { Markdown } from "../Markdown.tsx";
import { SettingsCard } from "./parts.tsx";
import { SKILLS_WORDS as W } from "./skills-words.ts";
import "./skills.css";

/** Instructions longer than this are shown as they are written, not laid out. */
const MAX_LAID_OUT = 100_000;

/** What the skill says, laid out as it reads. */
export function Says({ read, files }: { read: Read; files: SharedSkill["files"] }) {
  const others = files.filter((file) => file.path !== "SKILL.md");
  return (
    <SettingsCard testId="skill-says">
      <div className="sk-says">
        {read.description && <p className="sk-when">{read.description}</p>}
        {read.text.length > MAX_LAID_OUT ? (
          <div className="md">
            <pre className="md-plain">{read.text}</pre>
          </div>
        ) : (
          <Markdown text={read.text} />
        )}
        {others.length > 0 && (
          <p className="sk-files">
            <FileIcon />
            <span>{others.map((file) => W.file(file.path, file.executable)).join("; ")}</span>
          </p>
        )}
      </div>
    </SettingsCard>
  );
}

/** Over the fields: the skill isn't as it was when the person began, and what it says now. */
export function SaysNow({ read, another }: { read: Read; another: boolean }) {
  return (
    <div className="sk-since" data-testid="skill-since">
      <p role="alert">{another ? W.anotherSince : W.changedSince}</p>
      <Says read={read} files={[]} />
    </div>
  );
}
