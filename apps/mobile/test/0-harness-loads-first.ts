// Type-checked, never run (Vitest runs only `*.test.ts`). Its name sorts before every test here,
// so the mobile app's type check loads the simulator harness, and the dev gateway's code it
// reaches, before any other test file. React Native's globals are in the same program, and that
// code must compile all the same (#1105).
import { simctlRead } from "../simulator/harness.ts";

export const harnessLoadsFirst: unknown = simctlRead;
