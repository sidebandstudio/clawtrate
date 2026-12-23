// "What's different", on a skill's page in Settings: the shared skill, or another bot's own, beside
// a bot's own, as lines with a sign beside each that differs.
import { CompareLines } from "../work/CompareLines.tsx";
import { SettingsGroup } from "./parts.tsx";
import type { Sides, SkillDiff } from "./skills-diff.ts";
import { capital, SKILLS_WORDS as W } from "./skills-words.ts";

export function SkillDiffView({ diff, sides }: { diff: SkillDiff; sides: Sides }) {
  const [left, right] = [capital(sides.left), capital(sides.right)];
  return (
    <div data-testid="skill-diff">
      <p className="sk-key">
        <span>
          <i data-kind="del">−</i>
          {left}
        </span>
        <span>
          <i data-kind="add">+</i>
          {right}
        </span>
      </p>
      {diff.parts.length === 0 && <p className="b-hint">{diff.same ? W.nothing : W.sameWords}</p>}
      {diff.parts.map((part) => (
        <SettingsGroup key={part.title} heading={part.title} foot={part.notes.join(" ") || null}>
          {part.rows && (
            <div className="sk-diff" data-code={part.code || undefined}>
              <CompareLines
                rows={part.rows}
                sides={{ removed: `${left}: `, added: `${right}: ` }}
              />
            </div>
          )}
        </SettingsGroup>
      ))}
    </div>
  );
}
