"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");

function runCommitlint(message) {
  return spawnSync("pnpm", ["exec", "commitlint"], {
    cwd: ROOT_DIR,
    input: message,
    encoding: "utf8",
  });
}

test("accepts valid conventional commit with Chesster scope", () => {
  const res = runCommitlint("feat(escrow): add fee cap\n");
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("accepts valid conventional commit without scope", () => {
  const res = runCommitlint("chore: update lockfile\n");
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("rejects non-conforming commit message", () => {
  const res = runCommitlint("fixed stuff\n");
  assert.notEqual(res.status, 0);
});

test("rejects commit message with uppercase subject", () => {
  const res = runCommitlint("feat(backend): Add new endpoint\n");
  assert.notEqual(res.status, 0);
});

test("permits merge commits via defaultIgnores", () => {
  const res = runCommitlint("Merge branch 'dev' into feature/test\n");
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("permits semantic-release automated commits via defaultIgnores", () => {
  const res = runCommitlint("chore(release): 1.42.0 [skip ci]\n");
  assert.equal(res.status, 0, res.stderr || res.stdout);
});
