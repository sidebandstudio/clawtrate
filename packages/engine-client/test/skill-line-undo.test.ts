// A skill's change that has no Undo, on its line as the engine client draws it from the record.
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

it("#4491: a skill's line says that it has no Undo, and only when it has none", () => {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  for (const [name, more] of [
    ["tide-table", {}],
    ["star-map", { noUndo: true }],
  ] as const) {
    record.commit({
      id: `turn-1:learned:${name}`,
      kind: "turn.skill.learned",
      payload: {
        ...{ taskId, turnId: "turn-1", botId: "bot-1", name, path: `skills/${name}/SKILL.md` },
        ...{ change: "made", hash: "h", before: null, ...more },
      },
      at: 3000,
    });
  }
  const snapshot = record.snapshot(taskId);
  const held = fromSnapshot({
    t: "task.snapshot",
    taskId,
    ...snapshot,
    task: snapshot.task ?? null,
  });
  const lines = transcriptOf(taskId, held, null).items.flatMap((item) =>
    item.engineLine?.kind === "skill-learned" ? [item.engineLine] : [],
  );
  expect(lines.map(({ name }) => name)).toEqual(["tide-table", "star-map"]);
  expect(lines[0]).not.toHaveProperty("noUndo");
  expect(lines[1]).toMatchObject({ noUndo: true, undone: false });
});
