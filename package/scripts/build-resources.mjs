import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = path.join(root, "package/bundled");
const catalog = await readFile(path.join(root, "tools/README.md"), "utf8");
const sections = catalog.split(/^### /m);
const lock = JSON.parse(await readFile(path.join(root, "package/src/official-tools.lock.json"), "utf8"));
const essential = [];
for (const name of Object.keys(lock.tools)) {
  const file = await readFile(path.join(root, "tools", name, "tool.manifest.json"));
  const tool = JSON.parse(file);
  if (!tool.keywords?.includes("essential")) continue;
  if (tool.name !== name || createHash("sha256").update(file).digest("hex") !== lock.tools[name].files["tool.manifest.json"]) {
    throw new Error(`Essential manifest does not match the release lock: ${name}`);
  }
  const section = sections.find(text => text.includes(`](./${name}/)`));
  const match = section?.match(/^- \*\*Install footprint:\*\* \*\*(Low|Medium|High)\*\*(.*)$/m);
  if (!match) throw new Error(`Missing install footprint for ${name}`);
  essential.push({ name, description: tool.description, footprint: match[1], setup: match[2].replace(/^, /, "") });
}

const skills = {};
await rm(output, { recursive: true, force: true });
for (const entry of await readdir(path.join(root, "skills"), { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
  const source = path.join(root, "skills", entry.name);
  const files = {};
  for (const item of await readdir(source, { recursive: true, withFileTypes: true })) {
    const file = path.join(item.parentPath, item.name);
    const relative = path.relative(source, file).split(path.sep).join("/");
    if (!item.isFile() || /(^|\/)(test|node_modules|\.[^/]+)(\/|$)/.test(relative)) continue;
    const destination = path.join(output, "skills", entry.name, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(file, destination);
    files[relative] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  if (!files["SKILL.md"]) throw new Error(`Missing SKILL.md for ${entry.name}`);
  skills[entry.name] = files;
}
await writeFile(path.join(output, "index.json"), JSON.stringify({ essential, skills }));
