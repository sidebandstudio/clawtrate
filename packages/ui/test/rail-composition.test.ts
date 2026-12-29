import { expect, it, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { act, drawRail, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();

it.each(["ArrowDown", "Enter"])(
  "#7182: Search bots leaves %s to the suggestion list",
  async (key) => {
    const { address } = await engine([]);
    const me = await peer(address);
    const id = await bot(me, "Moss");
    await until(me.client, (state) => state.tasksByBot[id]?.find((task) => task.isMain));
    const tree = await drawRail(me);
    await act(() =>
      (tree.root.findAllByProps({ className: "rail-find" })[0]!.props.onClick as () => void)(),
    );
    const search = () => tree.root.findAllByProps({ "aria-label": "Search bots" })[0]!;
    await act(() =>
      (search().props.onChange as (event: object) => void)({ target: { value: "Moss" } }),
    );
    const preventDefault = vi.fn();
    const press = (isComposing: boolean, keyCode: number) =>
      act(() =>
        (search().props.onKeyDown as (event: object) => void)({
          key,
          nativeEvent: { isComposing, keyCode },
          keyCode,
          preventDefault,
        }),
      );
    const code = key === "Enter" ? 13 : 40;
    await press(true, code);
    expect(preventDefault).not.toHaveBeenCalled();
    await press(false, 229);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(search().props.value).toBe("Moss");
    await press(false, code);
    expect(preventDefault).toHaveBeenCalledOnce();
    if (key === "Enter") expect(search()).toBeUndefined();
  },
);
