// Type-checked, never run (Vitest runs only `*.test.ts`). The mobile tests, the simulator harness
// and the dev gateway's code they reach run under Node, and tsconfig.node.json checks them with
// Node's globals alone. React Native's globals declare a `setTimeout` that returns a number, and in
// a program with both, the order files load decided which one a call got (#1105, #1143). A test
// that renders the app's components goes in tsconfig.render.json instead (#1144).

// Only React Native's globals declare `fetchBundle`. In whatever order the files load, this fails
// once a file here reaches `react-native` or an app component that imports it.
export const noReactNativeGlobals: "fetchBundle" extends keyof typeof globalThis
  ? "React Native's globals are in tsconfig.node.json: a file reaches react-native (#1144)"
  : true = true;

// Node's timer handle, as the tests and the dev gateway use it.
export function nodeTimer(): Set<NodeJS.Timeout> {
  const timer = setTimeout(() => {}, 1);
  timer.unref();
  return new Set([timer]);
}
