// A device that gives a code on the engine's own computer waits for a yes from a device already
// connected (`ClawtrateState.joining`). Each one is asked about once, in the system's alert, one
// alert at a time across every machine, and the answer goes as `answerJoin`; an answer that didn't
// go asks again. An alert answered on any device meanwhile is taken away
// (`modules/clawtrate-alerts`), with words that say so unless this phone gave that answer itself and
// only the reply got lost. One whose device stopped waiting by itself stays, and is answered too:
// the engine's refusal says so.
import { requireNativeModule } from "expo";
import { Alert } from "react-native";
import { clockTime } from "../../../packages/ui/src/format.ts";
import { LET_IN_WORDS } from "../../../packages/ui/src/join-words.ts";
import { JOIN_WORDS as J } from "./presentation/connect-words.ts";
import { phoneMachine } from "./presentation/gateway-state.ts";
import type { Runtime } from "./runtime.ts";

type Machine = Pick<Runtime, "client" | "send" | "redact" | "engineSession">;

/** What modules/clawtrate-alerts gives JavaScript: whether that alert was up and has gone. */
const alerts = requireNativeModule<{ close(title: string, message: string): Promise<boolean> }>(
  "ClawtrateAlerts",
);

/** Request ids are UUIDs, so one set serves every engine. */
const asked = new Set<string>();
/** Each answer this phone sent, as `<id> <yes>`: the engine may have taken it, its reply lost. */
const sent = new Set<string>();
/** The request whose alert is up, with the words it shows. */
let shown: { machine: Machine; id: string; message: string } | null = null;

/** Asks about the devices waiting on `machines` as they come; returns what stops listening. */
export function askJoins(machines: readonly Machine[], scheme: "light" | "dark"): () => void {
  const style = { userInterfaceStyle: scheme };
  const next = () => {
    if (shown) {
      const answered = shown.machine.client.state.joining?.answered;
      if (answered?.id !== shown.id) return;
      const elsewhere = !sent.has(`${answered.id} ${answered.yes}`);
      void alerts.close(J.title, shown.message).then((closed) => {
        if (closed && elsewhere) Alert.alert(LET_IN_WORDS.answered, undefined, undefined, style);
      });
      shown = null;
    }
    for (const machine of machines) {
      const { joining, connection } = machine.client.state;
      const request = joining?.requests.find(({ id }) => !asked.has(id));
      if (!joining || !request) continue;
      asked.add(request.id);
      const answer = (yes: boolean) => {
        shown = null;
        sent.add(`${request.id} ${yes}`);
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
      const message = machine.redact(joining.letIn ? asking : `${asking}\n\n${J.elsewhere}`);
      shown = { machine, id: request.id, message };
      Alert.alert(
        J.title,
        message,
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
