function parseTextJson(content) {
  for (const item of content || []) {
    if (item?.type !== "text" || typeof item.text !== "string") continue;
    try { return JSON.parse(item.text); } catch {}
  }
  return null;
}

export function mcpData(result) {
  const json = result?.output?.json;
  if (!result?.ok || json?.isError) throw new Error(json?.content?.[0]?.text || result?.error || "Magnific MCP call failed");
  return json?.structuredContent || parseTextJson(json?.content) || json;
}

export async function runMagnificClient(arisa, profile, args, timeoutMs = 120000) {
  const result = await arisa.tools.run({
    name: "mcp-client",
    args: { ...args, profile, ...(args.action === "tools" ? {} : { confirm: true }) }
  }, { timeoutMs });
  return mcpData(result);
}

export function callMagnific(arisa, profile, tool, args = {}, timeoutMs = 120000) {
  return runMagnificClient(arisa, profile, { action: "call", tool, arguments: args }, timeoutMs);
}

export function findFirst(value, keys) {
  if (!value || typeof value !== "object") return null;
  for (const key of keys) if (value[key] != null) return value[key];
  if (typeof value.text === "string") {
    for (const key of keys) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = value.text.match(new RegExp(`(?:^|\\n)${escaped}:\\s*("(?:[^"\\\\]|\\\\.)*"|[^\\n]+)`));
      if (match) {
        try { return JSON.parse(match[1]); } catch { return match[1].trim(); }
      }
    }
  }
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") {
      const found = findFirst(child, keys);
      if (found != null) return found;
    }
  }
  return null;
}

export function findAll(value, key, found = []) {
  if (!value || typeof value !== "object") return found;
  if (value[key] != null) found.push(value[key]);
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") findAll(child, key, found);
  }
  return found;
}

export function waitForCreations(arisa, profile, creationIdentifiers, timeoutSeconds) {
  return callMagnific(arisa, profile, "creations_wait", { creationIdentifiers, timeoutSeconds }, timeoutSeconds ? 60000 : 30000);
}

export async function registerDownload(arisa, profile, identifier, tool, fallbackUrl) {
  const result = await callMagnific(arisa, profile, "creations_register_download", { creationIdentifiers: [identifier], tool });
  if (result?.refused?.length) throw new Error("Magnific refused download; preview will not be saved");
  return result?.originals?.find(item => item.identifier === identifier)?.url || fallbackUrl;
}

export function findUpload(value) {
  if (!value || typeof value !== "object") return null;
  if (typeof value.path === "string" && value.path) {
    const url = value.proxyUploadUrl || value.url;
    if (typeof url === "string" && url) return { ...value, url };
  }
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") {
      const found = findUpload(child);
      if (found) return found;
    }
  }
  return null;
}
