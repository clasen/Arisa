import config from "../config.mjs";

async function readRegistry(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(config.timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > config.maxRegistryBytes) throw new Error("Registry exceeds size limit");
    chunks.push(chunk);
  }
  let clis;
  try {
    clis = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.clis;
  } catch {
    throw new Error("Invalid registry JSON");
  }
  if (!Array.isArray(clis) || !clis.length || !clis.every(cli =>
    ["name", "display_name", "description", "entry_point", "category"].every(key =>
      typeof cli?.[key] === "string" && cli[key].trim()
    )
  )) throw new Error("Invalid CLI-Hub registry");
  return clis;
}

function normalize(value) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matchScore(cli, query) {
  const names = [cli.name, cli.display_name, cli.entry_point].map(normalize);
  if (names.includes(query)) return 3;
  if (names.some(name => name.includes(query))) return 2;
  const metadata = [...names, normalize(cli.description), normalize(cli.category)].join(" ");
  return query.split(" ").every(term => metadata.includes(term)) ? 1 : 0;
}

export async function searchCliHub(input, fetchImpl = fetch) {
  const query = normalize(input);
  if (!query) throw new Error("Provide a product name or capability");
  const registries = Object.entries(config.registries);
  const results = await Promise.allSettled(registries.map(([, url]) => readRegistry(url, fetchImpl)));
  const unavailable = [];
  const hits = [];
  for (const [index, result] of results.entries()) {
    const [registry] = registries[index];
    if (result.status === "rejected") {
      unavailable.push({ registry, error: result.reason.message });
      continue;
    }
    for (const cli of result.value) {
      const score = matchScore(cli, query);
      if (!score) continue;
      const { name, display_name, description, entry_point, category, version, requires, homepage, source_url } = cli;
      hits.push({
        score,
        match: { registry, name, display_name, description, entry_point, category, version, requires, homepage, source_url }
      });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return { matches: hits.slice(0, config.maxMatches).map(hit => hit.match), total: hits.length, unavailable };
}

if (import.meta.main) {
  try {
    const result = await searchCliHub(process.argv.slice(2).join(" "));
    console.log(JSON.stringify(result));
    if (result.unavailable.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
