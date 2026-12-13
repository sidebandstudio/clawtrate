// The phone that joined with a sheet's code (F-506), mounted: kept by its id through the engine's
// notices for other codes, which name only the newest phone; never claimed by a notice for another
// code; let go on another code or a closed sheet, and not taken back after. A change of connection,
// engine, address, grant or machine closes the whole sheet (its owner is keyed on them), which the
// visual spec proves through the app. Every name and id is made up.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { JoinedPhone } from "../src/PhoneCodeSheet.tsx";
import { useJoinedPhone } from "../src/ThisMacPhone.tsx";

type Renderer = { update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Notice = { codeId: string; deviceId: string; name: string } | undefined;
type At = { joined: Notice; codeId: string | undefined };

/** What the sheet shows, as of each render. */
let shown: (JoinedPhone | null)[] = [];
function Sheet({ joined, codeId }: At) {
  shown.push(useJoinedPhone(joined, codeId));
  return null;
}

let tree: Renderer | undefined;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
  shown = [];
});

const at = (props: At) => createElement(Sheet, props);
const mount = (props: At) =>
  act(() => {
    tree = create(at(props));
  });
const to = (props: At) => act(() => tree!.update(at(props)));
const now = () => shown.at(-1);

const A = { codeId: "code-1", deviceId: "device-a", name: "iPhone" };
// Another phone with the same name, joined with its own code.
const B = { codeId: "code-2", deviceId: "device-b", name: "iPhone" };

/** A sheet on code-1, and A joining with it. */
async function joinedA() {
  await mount({ joined: undefined, codeId: "code-1" });
  expect(now()).toBeNull();
  await to({ joined: A, codeId: "code-1" });
  expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
}

describe("the phone that joined with a sheet's code", () => {
  it("stays the one that joined with it, by id, after another phone joins with its own code", async () => {
    await joinedA();
    await to({ joined: B, codeId: "code-1" });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
  });

  it("is never one that joined with another code, before or after", async () => {
    const before = { codeId: "code-0", deviceId: "device-old", name: "iPad" };
    await mount({ joined: before, codeId: "code-1" });
    expect(now()).toBeNull();
    await to({ joined: B, codeId: "code-1" });
    expect(now()).toBeNull();
  });

  it("is let go on a new code, and not taken back", async () => {
    await joinedA();
    await to({ joined: B, codeId: "code-3" });
    expect(now()).toBeNull();
    await to({ joined: B, codeId: "code-1" });
    expect(now()).toBeNull();
  });

  it("is let go once the sheet closes: opened again on a new code, it is not claimed", async () => {
    await joinedA();
    await act(() => tree!.unmount());
    tree = undefined;
    await mount({ joined: B, codeId: "code-3" });
    expect(now()).toBeNull();
  });
});
