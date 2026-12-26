// The button under an answer that names a place in the file asked about, pressed while the
// conversation's older part isn't loaded: what it asks the host for, and what it offers then.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type HandedFileList,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CitedOpen } from "../src/CitedOpen.tsx";
import type { Cited } from "../src/work/cited-place.ts";
import { WorkLinksContext, type WorkLinks } from "../src/work/links.tsx";

type Instance = { type: unknown; props: { onClick(): void } };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): {
    root: { findAll(test: (node: Instance) => boolean): Instance[] };
    unmount(): void;
  };
  act<T>(work: () => T): Promise<T>;
};

it("#5262: of an older file and one sent during the answer, neither loaded, the person picks", async () => {
  vi.stubGlobal("document", { activeElement: null, body: {} });
  onTestFinished(() => void vi.unstubAllGlobals());
  const entry = (id: string, seq: number) => ({
    ...{ artifactId: id, name: "report.csv", mimeType: "text/csv", sizeBytes: 40, seq },
  });
  const asked: BridgeCommand[] = [];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand): Promise<HandedFileList> => {
      asked.push(command);
      // As the host answers: the one sent since only to a press that names the answer.
      const since = command.type === "listHandedFiles" && command.named?.until === "answer";
      const files = [...(since ? [entry("newer", 5)] : []), entry("older", 1)];
      return { files, total: files.length };
    },
  } as unknown as ClawtrateBridge;
  const opened: (string | null)[] = [];
  const links = {
    openArtifact: ({ file }) => void opened.push(file.artifactId),
  } as Partial<WorkLinks> as WorkLinks;
  const cited: Cited = {
    kind: "open",
    name: "report.csv",
    at: { row: 4 },
    handed: null,
    check: true,
    before: "question",
  };
  const drawn = await act(() =>
    create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          WorkLinksContext.Provider,
          { value: links },
          createElement(CitedOpen, { taskKey: "t1", cited, answerId: "answer" }),
        ),
      }),
    ),
  );
  onTestFinished(() => act(() => drawn.unmount()));
  const buttons = () => drawn.root.findAll((node) => node.type === "button");
  await act(async () => buttons()[0]!.props.onClick());
  expect(asked).toMatchObject([{ named: { before: "question", until: "answer" } }]);
  expect(opened).toEqual([]);
  expect(buttons()).toHaveLength(2);
  await act(async () => buttons()[1]!.props.onClick());
  expect(opened).toEqual(["older"]);
});
