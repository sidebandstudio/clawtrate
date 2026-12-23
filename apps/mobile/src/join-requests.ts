// A device that gives a code on the engine's own computer waits for a yes from a device already
// connected (`ClawtrateState.joining`). Each one is asked about once, in the system's alert, one
// alert at a time across every machine, and the answer goes as `answerJoin`; an answer that didn't
// go asks again. An alert can't be put away, so a device that stopped waiting meanwhile is answered
// too: the engine's refusal says so.
import { Alert } from "react-native";
import { clockTime } from "../../../packages/ui/src/format.ts";
import { JOIN_WORDS as J } from "./presentation/connect-words.ts";
import { phoneMachine } from "./presentation/gateway-state.ts";
import type { Runtime } from "./runtime.ts";

type Machine = Pick<Runtime, "client" | "send" | "redact" | "engineSession">;

/** Request ids are UUIDs, so one set serves every engine. */
const asked = new Set<string>();
let up = false;

/** Asks about the devices waiting on `machines` as they come; returns what stops listening. */
export function askJoins(machines: readonly Machine[], scheme: "light" | "dark"): () => void {
  const style = { userInterfaceStyle: scheme };
  const next = () => {
    if (up) return;
    for (const machine of machines) {
      const { joining, connection } = machine.client.state;
      const request = joining?.requests.find(({ id }) => !asked.has(id));
      if (!joining || !request) continue;
      asked.add(request.id);
      up = true;
      const answer = (yes: boolean) => {
        up = false;
        void machine
          .send({ type: "answerJoin", requestId: request.id, yes })
          .catch(() => ({ kind: "failed" as const }))
          .then((answered) => {
            if (answered.kind === "answered") return;
            if (answered.kind === "refused")
              return Alert.alert(machine.redact(answered.reason), undefined, undefined, style);
            // Once this is put away, the device is asked about again if it still waits.
            const again = () => {
              asked.delete(request.id);
              next();
            };
            Alert.alert(J.failed, undefined, [{ text: "OK", onPress: again }], style);
          });
        next();
      };
      const computer = phoneMachine(connection, machine.engineSession);
      const asking = J.asked(request.name, computer, clockTime(request.askedAt));
      Alert.alert(
        J.title,
        machine.redact(joining.letIn ? asking : `${asking}\n\n${J.elsewhere}`),
        [
          { text: J.no, style: "cancel", onPress: () => answer(false) },
          ...(joining.letIn ? [{ text: J.letIn, onPress: () => answer(true) }] : []),
        ],
        style,
      );
      return;
    }
  };
  const stops = machines.map((machine) => machine.client.store.subscribe(next));
  next();
  return () => {
    for (const stop of stops) stop();
  };
}
