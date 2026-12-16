/**
 * Commitlint configuration enforcing Conventional Commits.
 * Used by .husky/commit-msg and `pnpm run lint:commit`.
 */
module.exports = {
  extends: ["@commitlint/config-conventional"],
  defaultIgnores: true,
  rules: {
    "header-max-length": [2, "always", 100],
    "type-enum": [
      2,
      "always",
      [
        "feat",
        "fix",
        "docs",
        "style",
        "refactor",
        "perf",
        "test",
        "build",
        "ci",
        "chore",
        "revert",
      ],
    ],
    "scope-enum": [
      1,
      "always",
      [
        "escrow",
        "contracts",
        "backend",
        "frontend",
        "database",
        "api",
        "ui",
        "ci",
        "docs",
        "security",
        "tournament",
        "puzzles",
        "matchmaking",
        "deps",
        "hooks",
        "quality",
        "scripts",
      ],
    ],
  },
};
