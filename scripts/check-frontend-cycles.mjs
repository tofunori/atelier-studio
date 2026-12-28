// Static value imports inside src/. Dynamic imports intentionally cross lazy boundaries.
import { parse } from "@babel/parser";
import { readdirSync, readFileSync } from "node:fs";
import { posix as path } from "node:path";

const files = new Set(readdirSync("src", { recursive: true })
  .filter(name => /\.tsx?$/.test(name) && !/(?:\.(?:test|spec|d)\.|^test\/)/.test(name))
  .map(name => "src/" + name.replaceAll("\\", "/")));

function imports(file) {
  const source = parse(readFileSync(file, "utf8"), {
    sourceType: "module",
    plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
  });
  const result = new Set();
  for (const node of source.program.body) {
    if (!["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type)) continue;
    const typeOnly = entry => entry.importKind === "type" || entry.exportKind === "type";
    if (typeOnly(node) || (node.specifiers?.length && node.specifiers.every(typeOnly))) continue;
    const name = node.source?.value;
    if (!name || !(name.startsWith(".") || name.startsWith("@/"))) continue;
    const base = (name.startsWith("@/") ? "src/" + name.slice(2) : path.join(path.dirname(file), name)).replace(/\.js$/, "");
    const target = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map(suffix => base + suffix).find(id => files.has(id));
    if (target) result.add(target);
  }
  return result;
}

const stack = [];
const visited = new Set();
function visit(file) {
  if (visited.has(file)) return;
  const start = stack.indexOf(file);
  if (start >= 0) throw new Error([...stack.slice(start), file].join(" → "));
  stack.push(file);
  for (const dep of imports(file)) visit(dep);
  stack.pop();
  visited.add(file);
}
for (const file of files) visit(file);
console.log("Acyclic frontend modules", visited.size);
