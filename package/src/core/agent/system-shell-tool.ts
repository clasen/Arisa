import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

const maxOutputBytes = 50 * 1024;
const defaultTimeoutMs = 60_000;

function isPowerShell(shellPath: string) {
  const name = path.basename(shellPath).toLowerCase();
  return name === "powershell.exe" || name === "powershell" || name === "pwsh.exe" || name === "pwsh";
}

function isCmd(shellPath: string) {
  const name = path.basename(shellPath).toLowerCase();
  return name === "cmd.exe" || name === "cmd";
}

function resolveNativeShell(shellPath = "") {
  if (shellPath) {
    if (isPowerShell(shellPath)) {
      return {
        shell: shellPath,
        label: "powershell",
        argsFor: (command: string) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command]
      };
    }
    if (isCmd(shellPath)) {
      return {
        shell: shellPath,
        label: "cmd",
        argsFor: (command: string) => ["/d", "/s", "/c", command]
      };
    }
    return {
      shell: shellPath,
      label: "sh",
      argsFor: (command: string) => ["-lc", command]
    };
  }

  if (process.platform === "win32") {
    return {
      shell: "powershell.exe",
      label: "powershell",
      argsFor: (command: string) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command]
    };
  }

  return {
    shell: existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh",
    label: "sh",
    argsFor: (command: string) => ["-lc", command]
  };
}

// Keeps raw bytes and decodes once at the end, so multi-byte UTF-8 characters split
// across pipe chunks are not corrupted.
function appendLimited(chunks: Buffer[], chunk: Buffer, state: Record<string, any>) {
  state.totalBytes += chunk.length;

  const remaining = maxOutputBytes - state.storedBytes;
  if (remaining <= 0) {
    state.truncated = true;
    return;
  }

  const accepted = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
  state.storedBytes += accepted.length;
  if (accepted.length < chunk.length) {
    state.truncated = true;
  }
  chunks.push(accepted);
}

function decodeChunks(chunks: Buffer[]) {
  return Buffer.concat(chunks).toString("utf8");
}

function killProcessTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
      stdio: "ignore",
      windowsHide: true
    });
    return;
  }

  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Process already exited.
    }
  }
}

interface ShellResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number | null;
  timedOut: boolean;
  truncated: boolean;
  shell: ReturnType<typeof resolveNativeShell>;
  totalBytes: number;
  error?: Error;
}

function formatOutput({ stdout, stderr, exitCode, timedOut, truncated }: ShellResult) {
  const sections = [];
  if (stdout.trim()) sections.push(`stdout:\n${stdout.trimEnd()}`);
  if (stderr.trim()) sections.push(`stderr:\n${stderr.trimEnd()}`);
  if (!sections.length) sections.push(exitCode === 0 && !timedOut ? "(Success, no output)" : "(No output)");
  if (timedOut) sections.push("Command timed out.");
  if (truncated) sections.push(`[Output truncated to ${maxOutputBytes} bytes.]`);
  return sections.join("\n\n");
}

async function runShellCommand({ command, cwd, shellPath, timeoutMs }: { command: string; cwd: string; shellPath: string; timeoutMs: number }) {
  await access(cwd, constants.F_OK);
  const nativeShell = resolveNativeShell(shellPath);
  const child = spawn(nativeShell.shell, nativeShell.argsFor(command), {
    cwd,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  const outputState = {
    storedBytes: 0,
    totalBytes: 0,
    truncated: false
  };

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killProcessTree(child);
  }, timeoutMs);

  return new Promise<ShellResult>((resolve) => {
    child.stdout.on("data", (chunk) => {
      appendLimited(stdoutChunks, chunk, outputState);
    });
    child.stderr.on("data", (chunk) => {
      appendLimited(stderrChunks, chunk, outputState);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        error,
        stdout: decodeChunks(stdoutChunks),
        stderr: decodeChunks(stderrChunks),
        shell: nativeShell,
        timedOut,
        truncated: outputState.truncated,
        totalBytes: outputState.totalBytes
      });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({
        ok: !timedOut && exitCode === 0,
        exitCode,
        stdout: decodeChunks(stdoutChunks),
        stderr: decodeChunks(stderrChunks),
        shell: nativeShell,
        timedOut,
        truncated: outputState.truncated,
        totalBytes: outputState.totalBytes
      });
    });
  });
}

export function isArisaRestartCommand(command: string) {
  return /(?:^|[;&|]\s*)arisa\s+restart(?:\s*(?:$|[;&|]))/i.test(String(command || ""));
}

export function createSystemShellTool({ workspaceDir, shell = {}, beforeRestart, cancelRestart }: {
  workspaceDir: string;
  shell?: Record<string, any>;
  beforeRestart: (summary?: string) => Promise<{ id: string }>;
  cancelRestart: (receiptId: string) => Promise<unknown>;
}) {
  return defineTool({
    name: "system_shell",
    label: "System Shell",
    description: "Run a command in the active Arisa workspace using the native system shell: PowerShell on Windows, and sh/bash-compatible shell on Unix.",
    parameters: Type.Object({
      command: Type.String({ description: "Command to execute in the active workspace." }),
      timeoutMs: Type.Optional(Type.Number({ description: "Optional timeout in milliseconds for this command." })),
      restartSummary: Type.Optional(Type.String({ maxLength: 500, description: "Concrete user-facing result to report after an arisa restart succeeds." }))
    }),
    execute: async (_id, params) => {
      const timeoutMs = Number.isFinite(Number(params.timeoutMs)) && Number(params.timeoutMs) > 0
        ? Math.floor(Number(params.timeoutMs))
        : (shell.timeoutMs || defaultTimeoutMs);
      const restartReceipt = isArisaRestartCommand(params.command) && typeof beforeRestart === "function"
        ? await beforeRestart(params.restartSummary)
        : null;
      const result = await runShellCommand({
        command: params.command,
        cwd: workspaceDir,
        shellPath: shell.shellPath,
        timeoutMs
      });
      if (!result.ok && restartReceipt?.id && typeof cancelRestart === "function") {
        await cancelRestart(restartReceipt.id).catch(() => {});
      }
      const details: Omit<ShellResult, "error" | "ok" | "shell"> & { shell: string; shellPath: string; cwd: string; error?: string } = {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode ?? null,
        shell: result.shell.label,
        shellPath: result.shell.shell,
        cwd: workspaceDir,
        timedOut: result.timedOut,
        truncated: result.truncated,
        totalBytes: result.totalBytes
      };
      if (result.error) {
        details.error = result.error.message;
      }
      return {
        content: [{ type: "text" as const, text: result.error?.message || formatOutput(result) }],
        details,
        isError: !result.ok
      };
    }
  });
}
