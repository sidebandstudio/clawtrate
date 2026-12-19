# Check OpenCode on Windows

The [Windows adapter tests](../../packages/agents/test/acp/opencode-windows.test.ts) use a stand-in. The [engine test](../../packages/engine/test/opencode-real.test.ts) also runs the installed OpenCode 1.x program when you opt in. Run it in a disposable PowerShell session with a test npm prefix on the same drive as the temporary folder. Allow space for both Windows packages and the npm cache.

```powershell
$env:CLAWTRATE_OPENCODE_NPM_PREFIX = Join-Path $env:TEMP ("opencode-test-" + [guid]::NewGuid())
npm.cmd install -g --prefix $env:CLAWTRATE_OPENCODE_NPM_PREFIX opencode-ai@1
$env:CLAWTRATE_REAL_OPENCODE = "1"
node node_modules/vitest/vitest.mjs run packages/engine/test/opencode-real.test.ts
```

The test copies the npm shim and hard links the executable into a temporary folder on the engine's PATH. Check again sees the install without restarting. The test gives OpenCode an empty profile, then a scripted provider and a made-up sign-in. It checks the first streamed words, stops a second turn, restarts the engine and checks what the next prompt carries. It refuses a file write and checks that the file stays absent.

The model listens on loopback. The Windows test limits OpenCode to that provider in its configuration. It has no operating system network sandbox. It never runs a provider login. The test removes its temporary profile. The separate npm prefix stays until you remove it.
