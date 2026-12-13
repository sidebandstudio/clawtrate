// The phone that joined with a sheet's code (F-506), mounted: kept by its id through the engine's
// notices for other codes, which name only the newest phone; never claimed by a notice for another
// code; let go on another code, another owner, or a closed sheet, and not taken back after.
// Every name and id is made up.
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
type At = { joined: Notice; codeId: string | undefined; owner: string };

/** What the sheet shows, as of each render. */
let shown: (JoinedPhone | null)[] = [];
function Sheet({ joined, codeId, owner }: At) {
  shown.push(useJoinedPhone(joined, codeId, owner));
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

const OWNER = "engine-a, connection 1, admin";
const A = { codeId: "code-1", deviceId: "device-a", name: "iPhone" };
// Another phone with the same name, joined with its own code.
const B = { codeId: "code-2", deviceId: "device-b", name: "iPhone" };

describe("the phone that joined with a sheet's code", () => {
  it("stays the one that joined with it, by id, after another phone joins with its own code", async () => {
    await mount({ joined: undefined, codeId: "code-1", owner: OWNER });
    expect(now()).toBeNull();
    await to({ joined: A, codeId: "code-1", owner: OWNER });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
    await to({ joined: B, codeId: "code-1", owner: OWNER });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
  });

  it("is never one that joined with a code made before this one", async () => {
    const before = { codeId: "code-0", deviceId: "device-old", name: "iPad" };
    await mount({ joined: before, codeId: "code-1", owner: OWNER });
    expect(now()).toBeNull();
    await to({ joined: B, codeId: "code-1", owner: OWNER });
    expect(now()).toBeNull();
  });

  it("is let go on a new code, and not taken back", async () => {
    await mount({ joined: undefined, codeId: "code-1", owner: OWNER });
    await to({ joined: A, codeId: "code-1", owner: OWNER });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
    await to({ joined: B, codeId: "code-3", owner: OWNER });
    expect(now()).toBeNull();
    await to({ joined: B, codeId: "code-1", owner: OWNER });
    expect(now()).toBeNull();
  });

  it("is let go for another owner, and not taken back when the first comes again", async () => {
    await mount({ joined: undefined, codeId: "code-1", owner: OWNER });
    await to({ joined: A, codeId: "code-1", owner: OWNER });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
    await to({ joined: B, codeId: "code-1", owner: "engine-a, connection 2, admin" });
    expect(now()).toBeNull();
    await to({ joined: B, codeId: "code-1", owner: OWNER });
    expect(now()).toBeNull();
  });

  it("after another owner, the notice already there never claims it; one that comes after does", async () => {
    await mount({ joined: undefined, codeId: "code-1", owner: OWNER });
    await to({ joined: A, codeId: "code-1", owner: OWNER });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
    await to({ joined: A, codeId: "code-1", owner: "engine-a, connection 2, admin" });
    expect(now()).toBeNull();
    const again = { codeId: "code-1", deviceId: "device-c", name: "iPhone" };
    await to({ joined: again, codeId: "code-1", owner: "engine-a, connection 2, admin" });
    expect(now()).toEqual({ deviceId: "device-c", name: "iPhone" });
  });

  it("is let go once the sheet closes: opened again, it is not claimed", async () => {
    await mount({ joined: undefined, codeId: "code-1", owner: OWNER });
    await to({ joined: A, codeId: "code-1", owner: OWNER });
    expect(now()).toEqual({ deviceId: "device-a", name: "iPhone" });
    await act(() => tree!.unmount());
    tree = undefined;
    await mount({ joined: B, codeId: "code-1", owner: OWNER });
    expect(now()).toBeNull();
  });
});
