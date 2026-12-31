// Files on an iPhone card as their names and sizes, with nothing to open: those a bot asks to send
// another bot, and those of a message that never went (`MessageFiles`).

import type { MessageFile } from "@clawtrate/core";
import { View } from "react-native";
import { attachedSize } from "../../../../packages/ui/src/file-limits.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { FileIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

export function FileNames({ files }: { files: readonly MessageFile[] | undefined }) {
  const { redact } = useRuntime();
  const { c } = useTheme();
  if (files === undefined || files.length === 0) return null;
  return (
    <View testID="file-names" style={{ gap: S["space-1"] }}>
      {files.map((file, index) => {
        const name = redact(file.name);
        const size = file.sizeBytes === null ? "" : attachedSize(file.sizeBytes);
        return (
          <View
            key={index}
            testID="file-name"
            accessible
            accessibilityLabel={[name, size].filter(Boolean).join(", ")}
            style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}
          >
            <FileIcon color={c["text-muted"]} />
            <Txt size={S["text-base"]} style={{ flexShrink: 1 }}>
              {name}
            </Txt>
            {size !== "" && (
              <Txt size={S["text-sm"]} color="text-muted">
                {size}
              </Txt>
            )}
          </View>
        );
      })}
    </View>
  );
}
