// A line the engine wrote in a task (`presentation/engine-lines.ts`), as the desktop's
// `EngineLine` draws it: a quiet centred line that wraps, its path in the code face, not a link,
// and its title, where it has one, in a heavier line above it.

import type { ShownEngineLine } from "../presentation/engine-lines.ts";
import { FONTS, S } from "../theme/index.ts";
import { Txt } from "./ui.tsx";

export function EngineLine({ words }: { words: ShownEngineLine }) {
  return (
    <Txt
      testID="engine-line"
      size={S["text-sm"]}
      color="text-faint"
      style={{ textAlign: "center", paddingHorizontal: 14, paddingVertical: 5 }}
    >
      {words.title !== undefined && (
        <Txt size={S["text-sm"]} color="text-muted" weight="strong">
          {`${words.title}\n`}
        </Txt>
      )}
      {words.before}
      {words.path !== null && (
        <Txt size={S["text-sm"] * 0.92} color="text-faint" style={{ fontFamily: FONTS.mono }}>
          {words.path}
        </Txt>
      )}
      {words.after}
    </Txt>
  );
}
