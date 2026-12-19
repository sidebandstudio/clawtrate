import { expect, it, vi } from "vitest";
import type { MachinesRuntime } from "../../src/host/machines.ts";
import type { OtherComputerRuntime } from "../../src/host/other-computer.ts";
import { answerMachineCommand } from "../../src/main/machine-commands.ts";
import { answerOtherComputerCommand } from "../../src/main/other-computer-commands.ts";

for (const type of ["otherComputerForget", "machineForget"] as const) {
  const ask = (forget: () => Promise<void>, caller = () => true) => {
    return type === "machineForget"
      ? answerMachineCommand(
          { type },
          { closed: false, forgetHere: forget } as MachinesRuntime,
          caller,
          async () => {},
        )
      : answerOtherComputerCommand({ type }, { forget } as OtherComputerRuntime, caller);
  };

  it(`#654: ${type} refuses another page without removing the connection`, async () => {
    const forget = vi.fn(async () => {});
    expect(await ask(forget, () => false)).toEqual({ kind: "failed" });
    expect(
      await ask(forget, () => {
        throw new Error("page closed");
      }),
    ).toEqual({ kind: "failed" });
    expect(forget).not.toHaveBeenCalled();
  });

  it(`#654: ${type} keeps errors private and confirms a successful retry`, async () => {
    const forget = vi
      .fn(async () => {})
      .mockImplementationOnce(() => {
        throw new Error("private host error");
      })
      .mockRejectedValueOnce(new Error("private storage error"));
    expect(await ask(forget)).toEqual({ kind: "failed" });
    expect(await ask(forget)).toEqual({ kind: "failed" });
    expect(await ask(forget)).toEqual({ kind: "removed" });
    expect(forget).toHaveBeenCalledTimes(3);
  });
}
