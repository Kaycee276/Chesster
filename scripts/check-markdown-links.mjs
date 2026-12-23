import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;
const ROOT_FILES = ["README.md", "CONTRIBUTING.md", "DEVELOPMENT.md"];

function markdownFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? markdownFiles(target) : entry.name.endsWith(".md") ? [target] : [];
  });
}

export function brokenLinks(files) {
  const failures = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(LINK_RE)) {
      let href = match[1].trim().replace(/^<|>$/g, "");
      if (!href || href.startsWith("#") || /^(?:https?:|mailto:|tel:)/i.test(href)) continue;
      href = decodeURIComponent(href.split("#")[0].split("?")[0]);
      const target = path.resolve(path.dirname(file), href);
      if (!fs.existsSync(target)) {
        const line = source.slice(0, match.index).split("\n").length;
        failures.push(`${file}:${line} -> ${match[1]}`);
      }
    }
  }
  return failures;
}

if (process.argv.includes("--self-test")) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "chesster-links-"));
  const fixture = path.join(temp, "fixture.md");
  fs.writeFileSync(fixture, "[missing](./does-not-exist.md)\n");
  if (brokenLinks([fixture]).length !== 1) process.exitCode = 1;
  fs.rmSync(temp, { recursive: true, force: true });
} else {
  const files = [
    ...ROOT_FILES.filter(fs.existsSync),
    ...markdownFiles("docs"),
    ...markdownFiles(path.join("backend", "docs")),
  ];
  const failures = brokenLinks(files);
  if (failures.length) {
    console.error(`Broken relative Markdown links:\n${failures.join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log(`Validated ${files.length} Markdown files.`);
  }
}
