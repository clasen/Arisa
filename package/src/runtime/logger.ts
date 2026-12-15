export function createLogger({ verbose = false }: { verbose?: boolean } = {}) {
  function stamp() {
    return new Date().toISOString().replace("T", " ").slice(0, 19);
  }

  function format(scope: string, message: string) {
    return `[${stamp()}]${scope ? ` [${scope}]` : ""} ${message}`;
  }

  return {
    verbose,
    log(scope: string, message: string) {
      if (!verbose) return;
      console.log(format(scope, message));
    },
    error(scope: string, message: string) {
      console.error(format(scope, message));
    }
  };
}
