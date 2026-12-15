import { writeSync } from "node:fs";
import { javascriptHeapUsed } from "../../platform/heap.js";

declare const Bun: { gc(force: boolean): void };

const limitMb = Number(process.env.ARISA_TOOL_HEAP_MB);
const pollMs = Number(process.env.ARISA_TOOL_HEAP_POLL_MS);
delete process.env.ARISA_TOOL_HEAP_MB;
delete process.env.ARISA_TOOL_HEAP_POLL_MS;
if (!Number.isSafeInteger(limitMb) || limitMb <= 0 || !Number.isSafeInteger(pollMs) || pollMs <= 0) {
  throw new Error("Invalid tool heap budget");
}

const limitBytes = limitMb * 1024 * 1024;

function exceedsHeapLimit() {
  // Refresh Bun's last collection snapshot and exclude unreachable allocations.
  Bun.gc(true);
  if (javascriptHeapUsed(process.memoryUsage()) <= limitBytes) return false;
  writeSync(2, `Tool exceeded its ${limitMb} MiB heap limit\n`);
  return true;
}

setInterval(() => {
  if (javascriptHeapUsed(process.memoryUsage()) > limitBytes && exceedsHeapLimit()) process.exit(1);
}, pollMs).unref();

process.once("exit", (code) => {
  if (code === 0 && process.memoryUsage().rss > limitBytes && exceedsHeapLimit()) process.exitCode = 1;
});
