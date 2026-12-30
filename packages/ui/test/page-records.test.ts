// What a page in a chat hears of its app's records while it is put away and once it is back
// (#7990), over the real session.
import {
  createAppSession,
  type AppLink,
  type AppToPage,
  type ClawtrateState,
} from "@clawtrate/core";
import { expect, it } from "vitest";
import { pageRecords } from "../src/work/page-records.ts";

const by = { kind: "person", you: true } as const;
const record = (n: number) => ({
  ...{ id: `r${n}`, collection: "sets", values: { reps: n }, revision: 1 },
  ...{ createdAt: n, createdBy: by, updatedAt: n, updatedBy: by },
});
const settled = () => new Promise((resolve) => setTimeout(resolve));

async function start(count: number) {
  const records = Array.from({ length: count }, (_, n) => record(n));
  let changed = 0;
  const answer = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  const link = {
    records: async () => ({ records, next: null, changed }),
    changes: async (after: number) => ({
      ...{ records: records.slice(count + after), removed: [], changed },
    }),
    async write(_id: string, change: unknown) {
      writes.push(change);
      await answer.promise;
      return { outcome: "taken" };
    },
  } as unknown as AppLink;
  const session = createAppSession({ appId: "garden", gatewayId: "e1", link });
  const follow = () =>
    session.follow({
      connection: { status: "connected", gatewayId: "e1" },
      apps: [{ id: "garden", changed }],
    } as unknown as ClawtrateState);
  follow();
  await settled();
  const heard: AppToPage[] = [];
  const page = pageRecords((message) => heard.push(message));
  page.follow(session);
  page.start();
  return {
    ...{ page, session, heard, writes },
    add(n: number) {
      records.push(record(n));
      changed += 1;
      follow();
      return settled();
    },
    write: (n: number) =>
      page.receive({
        appWrite: { n, ops: [{ op: "add", collection: "sets", values: { reps: 1 } }] },
      }),
    answer: () => {
      answer.resolve();
      return settled();
    },
  };
}

it("#7990: a page put away hears nothing of its records, writes nothing, and has them whole on return", async () => {
  // More than the session tells in one message.
  const { page, session, heard, writes, add, write } = await start(1200);
  heard.length = 0;
  page.follow(null);
  await add(5000);
  expect(heard).toEqual([]);
  write(1);
  expect(heard).toEqual([{ appReply: { n: 1, error: "Open the chat to save this entry." } }]);
  expect(writes).toEqual([]);
  heard.length = 0;
  page.follow(session);
  // In one piece and never "loading": a form drawn only once they are there would be drawn anew.
  expect(heard).toHaveLength(2);
  const [records, connected] = heard as [
    { appRecords: { reset?: true; loading?: true; changed: unknown[] } },
    unknown,
  ];
  expect(records.appRecords).toMatchObject({ reset: true, removed: [] });
  expect(records.appRecords.loading).toBeUndefined();
  expect(records.appRecords.changed).toHaveLength(1201);
  expect(connected).toEqual({ appConnected: true });
});

it("#7990: a write on its way as the page is put away is answered there, once", async () => {
  const { page, session, heard, writes, write, answer } = await start(1);
  write(1);
  await settled();
  page.follow(null);
  heard.length = 0;
  await answer();
  expect(writes).toHaveLength(1);
  expect(heard).toEqual([{ appReply: { n: 1, ids: [expect.any(String)] } }]);
  page.follow(session);
  heard.length = 0;
  write(2);
  await settled();
  expect(heard.filter((message) => "appReply" in message)).toHaveLength(1);
  expect(writes).toHaveLength(2);
});
