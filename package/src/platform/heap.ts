export function javascriptHeapUsed(usage: NodeJS.MemoryUsage) {
  // Bun includes external allocations such as Buffer storage in heapUsed.
  const external = process.versions.bun ? usage.external : 0;
  return Math.max(0, usage.heapUsed - external);
}
