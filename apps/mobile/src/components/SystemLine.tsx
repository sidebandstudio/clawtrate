import { S } from "../theme/index.ts";
import { Txt } from "./ui.tsx";

/** A system line in a chat, such as the engine's "Otto scheduled the routine …": centred. */
export function SystemLine({ line }: { line: string }) {
  return (
    <Txt testID="event-line" size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
      {line}
    </Txt>
  );
}
