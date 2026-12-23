import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

describe("Frontend Script & Asset Security Audit (Issue #325)", () => {
  const indexPath = path.resolve(__dirname, "../../index.html");
  const indexHtml = fs.readFileSync(indexPath, "utf-8");

  it("ensures no unbundled external Google Fonts or CDNs exist in index.html", () => {
    expect(indexHtml).not.toContain("fonts.googleapis.com");
    expect(indexHtml).not.toContain("cdnjs.cloudflare.com");
    expect(indexHtml).not.toContain("unpkg.com");
    expect(indexHtml).not.toContain("cdn.jsdelivr.net");
  });

  it("ensures any external scripts or links have subresource integrity (SRI) attributes", () => {
    // Regex matching any <script src="http..."> or <link href="http...">
    const externalScriptOrLinkRegex = /<(?:script|link)[^>]+(?:src|href)=["']https?:\/\/[^"']+["'][^>]*>/gi;
    const matches = indexHtml.match(externalScriptOrLinkRegex) || [];

    for (const tag of matches) {
      expect(tag).toMatch(/integrity=["']sha(?:256|384|512)-/);
      expect(tag).toMatch(/crossorigin=["']anonymous["']/);
    }
  });

  it("ensures index.css does not load remote stylesheets via @import", () => {
    const cssPath = path.resolve(__dirname, "../../src/index.css");
    const cssContent = fs.readFileSync(cssPath, "utf-8");

    expect(cssContent).not.toMatch(/@import\s+url\(["']?https?:\/\//i);
  });

  it("requires sha384/sha512 integrity and crossorigin=anonymous on every external script and stylesheet", () => {
    const violations = findExternalResourceViolations(indexHtml);
    expect(violations).toEqual([]);
  });

  it("contains no inline executable <script> blocks or inline event handlers in index.html", () => {
    expect(findInlineScriptViolations(indexHtml)).toEqual([]);
  });

  it("does not allow unsafe-inline or unsafe-eval in index.html or vite.config.ts", () => {
    const viteConfig = fs.readFileSync(path.resolve(__dirname, "../../vite.config.ts"), "utf-8");
    for (const source of [indexHtml, viteConfig]) {
      expect(source).not.toMatch(/unsafe-inline/i);
      expect(source).not.toMatch(/unsafe-eval/i);
    }
  });

  it("does not inject remote scripts through vite.config.ts", () => {
    const viteConfig = stripComments(
      fs.readFileSync(path.resolve(__dirname, "../../vite.config.ts"), "utf-8"),
    );
    expect(viteConfig).not.toMatch(/<script[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i);
    expect(viteConfig).not.toMatch(/injectTo\s*:/);
  });

  describe("frontend/src static scan", () => {
    const srcRoot = path.resolve(__dirname, "../../src");
    const files = listSourceFiles(srcRoot);

    it("scans a non-empty set of source files", () => {
      expect(files.length).toBeGreaterThan(0);
    });

    it("never uses eval() or new Function()", () => {
      const offenders = files.filter((file) =>
        findDynamicCodeUsage(stripComments(fs.readFileSync(file, "utf-8"))),
      );
      expect(offenders.map((f) => path.relative(srcRoot, f))).toEqual([]);
    });

    it("only uses dangerouslySetInnerHTML in files that sanitize their input", () => {
      const offenders = files.filter((file) => {
        const code = stripComments(fs.readFileSync(file, "utf-8"));
        return usesUnsanitizedInnerHtml(code);
      });
      expect(offenders.map((f) => path.relative(srcRoot, f))).toEqual([]);
    });
  });

  describe("audit helpers detect violations", () => {
    it("flags external resources missing SRI or crossorigin", () => {
      const html = [
        '<script src="https://cdn.example.com/a.js"></script>',
        '<link rel="stylesheet" href="//cdn.example.com/a.css" integrity="sha384-abc" />',
        '<script src="https://cdn.example.com/b.js" integrity="sha256-abc" crossorigin="anonymous"></script>',
      ].join("\n");
      expect(findExternalResourceViolations(html)).toHaveLength(3);
    });

    it("accepts a fully pinned external resource and ignores same-origin ones", () => {
      const html = [
        '<script src="https://cdn.example.com/a.js" integrity="sha384-abc" crossorigin="anonymous"></script>',
        '<script type="module" src="/src/main.tsx"></script>',
        '<link rel="icon" href="https://example.com/favicon.ico" />',
      ].join("\n");
      expect(findExternalResourceViolations(html)).toEqual([]);
    });

    it("flags inline scripts and inline handlers", () => {
      expect(findInlineScriptViolations("<script>alert(1)</script>")).toHaveLength(1);
      expect(findInlineScriptViolations('<img src="x" onerror="alert(1)">')).toHaveLength(1);
      expect(findInlineScriptViolations('<script type="module" src="/a.js"></script>')).toEqual([]);
    });

    it("flags eval and new Function but not lookalike identifiers", () => {
      expect(findDynamicCodeUsage("const x = eval(code);")).toBe(true);
      expect(findDynamicCodeUsage("const f = new Function('a', 'return a');")).toBe(true);
      expect(findDynamicCodeUsage("const x = retrieval(code); medieval(1);")).toBe(false);
    });

    it("flags dangerouslySetInnerHTML without a sanitizer", () => {
      const unsafe = "<div dangerouslySetInnerHTML={{ __html: html }} />";
      expect(usesUnsanitizedInnerHtml(unsafe)).toBe(true);
      const safe = `import { sanitizeHtml } from "../utils/sanitize";\n${unsafe}`;
      expect(usesUnsanitizedInnerHtml(safe)).toBe(false);
      expect(usesUnsanitizedInnerHtml("const a = 1;")).toBe(false);
    });
  });
});

const SRI_PATTERN = /\bintegrity\s*=\s*["']sha(?:384|512)-[A-Za-z0-9+/=]+["']/i;
const CROSSORIGIN_PATTERN = /\bcrossorigin\s*=\s*["']anonymous["']/i;
const SANITIZER_IMPORT_PATTERN = /from\s+["'][^"']*(?:\/sanitize|dompurify)["']/;

/** Removes block and line comments so documentation does not trigger scans. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** External (http, https or protocol-relative) scripts and stylesheets lacking SRI. */
function findExternalResourceViolations(html: string): string[] {
  const tags = html.match(/<(?:script|link)\b[^>]*>/gi) ?? [];
  return tags.filter((tag) => {
    const isLink = /^<link/i.test(tag);
    if (isLink && !/\brel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag)) return false;
    const urlMatch = tag.match(/\b(?:src|href)\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/i);
    if (!urlMatch) return false;
    return !(SRI_PATTERN.test(tag) && CROSSORIGIN_PATTERN.test(tag));
  });
}

/** Inline executable <script> blocks and inline on* event handler attributes. */
function findInlineScriptViolations(html: string): string[] {
  const violations: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const [, attrs, body] = match;
    const hasSrc = /\bsrc\s*=/i.test(attrs);
    const isDataBlock = /\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap)["']/i.test(attrs);
    if (!hasSrc && !isDataBlock && body.trim().length > 0) violations.push(match[0]);
  }
  for (const match of html.matchAll(/<[a-z][^>]*\s(on[a-z]+)\s*=/gi)) {
    violations.push(match[0]);
  }
  return violations;
}

function findDynamicCodeUsage(code: string): boolean {
  return /(?<![\w$.])eval\s*\(/.test(code) || /\bnew\s+Function\s*\(/.test(code);
}

function usesUnsanitizedInnerHtml(code: string): boolean {
  return /dangerouslySetInnerHTML/.test(code) && !SANITIZER_IMPORT_PATTERN.test(code);
}

function listSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [full] : [];
  });
}
