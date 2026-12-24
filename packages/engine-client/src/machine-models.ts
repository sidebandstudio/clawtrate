// The models the programs on each machine bots work on list. The shell carries only their mark
// (`ShellMachine.modelsMark`): they are read once for each mark, and the last ones stay until the
// next are read. A read that fails is tried again at the next shell.
import type { CatalogModel } from "@clawtrate/core";
import type { MachineModels, ShellMachine } from "@clawtrate/engine/wire";
import { machineCatalog } from "./fold/accounts.ts";

export interface ModelsThere {
  of(machineId: string): CatalogModel[] | undefined;
  follow(machines: readonly ShellMachine[] | undefined): void;
  /** Another engine, or none: nothing read is kept. */
  forget(): void;
}

/** `read` reads a machine's models; `shown` is told each time some were read. */
export function createModelsThere(
  read: (machineId: string) => Promise<MachineModels>,
  shown: (machineId: string) => void,
): ModelsThere {
  const lists = new Map<string, CatalogModel[]>();
  const asked = new Map<string, { mark: string | null }>();
  return {
    of: (machineId) => lists.get(machineId),
    follow(machines = []) {
      const marks = new Map(machines.map((each) => [each.id, each.modelsMark]));
      for (const id of asked.keys()) {
        if (marks.get(id) !== undefined) continue;
        asked.delete(id);
        lists.delete(id);
      }
      for (const [id, mark] of marks) {
        if (mark === undefined || asked.get(id)?.mark === mark) continue;
        const ask: { mark: string | null } = { mark };
        asked.set(id, ask);
        read(id).then(
          (answer) => {
            // The answer to an older ask counts only with the mark asked for since: another mark, or
            // another engine, is read on its own. One newer than the shell isn't read again.
            const now = asked.get(id);
            if (now === undefined || (now !== ask && now.mark !== answer.mark)) return;
            now.mark = answer.mark;
            lists.set(id, machineCatalog(answer.agents));
            shown(id);
          },
          () => void (asked.get(id) === ask && asked.delete(id)),
        );
      }
    },
    forget() {
      lists.clear();
      asked.clear();
    },
  };
}
