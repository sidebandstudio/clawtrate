// The engine a render test starts runs in Node. Expo requires NODE_ENV in the app bundle,
// but a child process can start with just the environment the test supplies.
declare namespace NodeJS {
  interface ProcessEnv {
    NODE_ENV?: "development" | "production" | "test";
  }
}
