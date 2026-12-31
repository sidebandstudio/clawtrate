// An agent's own free models, offered and not chosen yet (`offersFreeModels`), in the Mac's words:
// what using them means for a person's chats, above the one press that chooses them. Nothing else
// chooses them, not even with nothing else to run on. With a team only the owner may; anyone else
// reads why there is nothing to press.

import { sameStamp, type ConnectionState, type GatewayAccount } from "@clawtrate/core";
import { useRef, useState } from "react";
import { View } from "react-native";
import { OWNER_DOES, runsComputer } from "../../../../packages/ui/src/access.ts";
import { engineState } from "../../../../packages/ui/src/bots/words.ts";
import { FIRST_RUN_WORDS as W } from "../../../../packages/ui/src/setup/first-run-words.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { Button, Txt, useSpoken } from "./ui.tsx";

export function FreeModels({
  account,
  connection,
  computer,
  testID,
}: {
  account: GatewayAccount;
  connection: ConnectionState;
  computer: string;
  testID: string;
}) {
  const { client, send, redact } = useRuntime();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useSpoken(refused);
  if (!connection.canManage || !runsComputer(connection))
    return (
      <Txt testID={testID} size={S["text-sm"]} color="text-muted">
        {`${engineState(account, computer)}. ${OWNER_DOES}`}
      </Txt>
    );
  const choose = () => {
    const now = client.store.get().connection;
    if (
      pending.current ||
      !sameStamp(connection, now) ||
      now.status !== "connected" ||
      !now.canManage ||
      !runsComputer(now)
    )
      return;
    pending.current = true;
    setBusy(true);
    setRefused(null);
    // Chosen, the engine's row says so and this goes.
    send({ type: "useFreeModels" })
      .catch((failure: unknown) =>
        setRefused(redact(failure instanceof Error ? failure.message : String(failure))),
      )
      .finally(() => {
        pending.current = false;
        setBusy(false);
      });
  };
  return (
    <View testID={testID} style={{ gap: S["space-2"] }}>
      <Txt size={S["text-sm"]} color="text-muted">
        {W.freeModelsLine}
      </Txt>
      {refused && (
        <Txt size={S["text-sm"]} color="danger" accessibilityRole="alert">
          {refused}
        </Txt>
      )}
      <Button
        label={W.useFreeModels}
        testID={`${testID}-use`}
        disabled={busy || connection.status !== "connected"}
        busy={busy}
        onPress={choose}
      />
    </View>
  );
}
