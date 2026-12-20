import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { hostEnv } from "../e2e/global-setup.ts";

/** The IPC channel stays open after release. Disconnecting requests a graceful quit. */
export function spawnWindowsHost(
  root: string,
  instance: string,
  staticDir: string,
  env: NodeJS.ProcessEnv,
  port = 0,
) {
  return spawn(
    process.execPath,
    [
      join(import.meta.dirname, "windows-gate.ts"),
      join(root, "apps/desktop/src/web-host/main.ts"),
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--instance",
      instance,
      "--static-dir",
      staticDir,
    ],
    {
      cwd: root,
      env: hostEnv(env),
      stdio: ["ignore", "pipe", "inherit", "ipc"],
      windowsHide: true,
    },
  );
}

/** Only a complete line includes the whole access token, even across pipe reads. */
export function windowsHostUrl(
  child: ChildProcess,
  onError: (error: Error) => void = () => {},
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("the web host did not start")), 20_000);
    const failed = (error: Error) => {
      clearTimeout(timer);
      reject(error);
    };
    const read = (chunk: string) => {
      output += chunk;
      const match = /Local\s+(http:\/\/\S+)\r?\n/.exec(output);
      if (match) {
        clearTimeout(timer);
        child.stdout!.off("data", read);
        child.off("error", failed);
        resolve(match[1]!.replace("localhost", "127.0.0.1"));
      }
    };
    child.stdout?.setEncoding("utf8").on("data", read);
    // The child can still report a failed shutdown request after the URL resolves.
    child.on("error", onError);
    child.once("error", failed);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`the web host exited with ${code ?? signal} before startup`));
    });
  });
}
