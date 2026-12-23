# Development Guide & Pre-Commit Git Hooks ♟️

This document outlines the local development setup, CI verification checks, and pre-commit Git hook configurations for **Chesster**.

## Full-stack Playwright smoke suite

Start PostgreSQL 16 and Redis 7, apply `backend/database/schema.sql` and migrations, then run the backend on port 3001 and `pnpm --dir frontend preview --host 127.0.0.1 --port 4173`. Execute `PLAYWRIGHT_BASE_URL=http://127.0.0.1:4173 pnpm --dir frontend exec playwright test e2e/smoke.spec.ts`. The `Full-stack E2E` workflow performs these steps with disposable service containers and uploads traces and screenshots on failure.

---

## 🛠️ Local Setup & CI Checks

For the complete local Soroban Testnet, Friendbot, contract deployment, and
Freighter walkthrough, see [`docs/STELLAR_TESTNET_SETUP.md`](docs/STELLAR_TESTNET_SETUP.md).

For zero-faucet development with a local Stellar Quickstart network, see
[`docs/LOCALNET_TESTING_GUIDE.md`](docs/LOCALNET_TESTING_GUIDE.md).

### 1. Node.js Version

This project requires **Node.js 20.18.0** or higher. The `.nvmrc` file at the repository root specifies the exact version used in CI.

If you use [nvm](https://github.com/nvm-sh/nvm), run the following command to switch to the correct version:

```bash
nvm use
```

To install the required version if you don't have it:

```bash
nvm install
```

### 2. Root Installation

Run `npm install` at the repository root. This will install workspace tooling (such as **Husky** and **lint-staged**) and automatically register Git hooks via the `prepare` script in `package.json`.

```bash
npm install
```

### 3. Service Dependencies & Development Servers

- **Frontend**:
  ```bash
  cd frontend
  npm install
  npm run dev
  ```
- **Backend**:
  ```bash
  cd backend
  npm install
  npm run dev
  ```
  Interactive API documentation is available at `http://localhost:3001/api/docs` and is generated from `backend/docs/openapi.yaml`.
- **Smart Contracts**:
  ```bash
  cd contracts/soroban
  cargo build
  ```

### 4. Running CI Checks Locally

Before opening a Pull Request targeting `dev`, run the checks relevant to your changes. These commands mirror the repository's existing GitHub Actions workflows:

- **Frontend lint, type check, tests, and build**:
  ```bash
  cd frontend
  pnpm install --frozen-lockfile
  pnpm run lint
  pnpm run typecheck   # tsc --noEmit (Vite/esbuild does not type-check)
  pnpm run test:coverage

  # Run either half of the backend Jest suite (as used by CI)
  pnpm test -- --ci --shard=1/2 --coverage
  pnpm test -- --ci --shard=2/2 --coverage
  pnpm run build
  ```
- **Backend tests and coverage**:
  ```bash
  cd backend
  pnpm install --frozen-lockfile
  pnpm run test:coverage
  ```
- **Soroban formatting, lint, tests, and optimized build**:
  ```bash
  cd contracts/soroban
  cargo fmt --all -- --check
  cargo clippy --all-targets --all-features -- -D warnings
  cargo test
  make optimize
  ```
- **Dead-code and unused dependency check** (`knip` across `frontend` and `backend`):
  ```bash
  pnpm run lint:dead-code
  ```
- **Commit message lint & local Husky hook**:
  `.husky/commit-msg` automatically validates every commit message against `commitlint.config.cjs` (Conventional Commits). You can also test a message manually:
  ```bash
  echo "feat(escrow): add fee cap" | pnpm exec commitlint
  ```
- **Database schema validation & migration dry-run** (`backend`):
  ```bash
  cd backend
  node scripts/check-migration-order.js
  DATABASE_URL="postgresql://chesster_test:chesster_test_password@localhost:5432/chesster_test" \
  DIRECT_URL="postgresql://chesster_test:chesster_test_password@localhost:5432/chesster_test" \
  pnpm exec prisma validate
  pnpm exec prisma generate
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/schema.sql
  node database/migrate.js up
  node database/seed.js && node database/seed.js
  ```
- **Dependency vulnerability audit** (blocks CI on high or critical advisories in production dependencies):
  ```bash
  scripts/pnpm-audit.sh .          # root
  scripts/pnpm-audit.sh backend
  scripts/pnpm-audit.sh frontend
  ```
  Moderate and low findings are reported without failing. Advisories already known when the gate was introduced are listed in `.github/pnpm-audit-ignore.txt`; remove an entry when the dependency is upgraded, and do not add new entries without a short justification.
- **Security and license compliance gate** (`.github/workflows/security.yml`): every pull request and push to `dev` audits all three Node lockfiles and the Soroban lockfile. High/critical Node advisories and RustSec vulnerabilities block this gate, including findings suppressed by the older production-only audit. Each job writes its results to the Actions summary.
  Production dependency licenses must be MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, or ISC. SPDX `OR` expressions pass when a permitted license can be selected; every obligation in an `AND` expression must be permitted. Unknown, inferred, malformed, and incomplete license inventories fail. The application package itself is excluded; private third-party dependencies are checked.
  CI collects the installed dependency tree with pinned `license-checker`, then validates it with `scripts/license-policy.cjs`. Run its regression cases with `node --test scripts/license-policy.test.cjs` when using the normal local development workflow.
- **Soroban WASM size report** (pull requests only; CI posts a comment comparing the optimized size with the target branch):
  ```bash
  cd contracts/soroban
  make optimize
  WASM_SIZE_JSON_OUT=sizes.json ./scripts/check-wasm-size.sh target/wasm32-unknown-unknown/release/escrow.wasm
  ```
  Run the same on the target branch and pass both JSON files to `scripts/wasm-size-report.sh HEAD_JSON BASE_JSON` to preview the comment. Comments are only posted for branches of this repository; pull requests from forks still get the report in the job summary.
- **GitHub Actions workflow & YAML linting** (`.github/workflows/pr-lint.yml`):
  ```bash
  actionlint -color .github/workflows/*.yml
  yamllint -c .yamllint.yml .github/workflows/
  ```
  Run `actionlint` (with `shellcheck` installed for inline `run:` script validation) and `yamllint` locally before modifying any workflow under `.github/workflows/`.

---

## 🐳 Containerized Development with Docker Compose

For a complete containerized full-stack development environment without manually managing local dependencies (Node.js, PostgreSQL, etc.), use the root `docker-compose.yml`:

### 1. Start All Services
Launch the PostgreSQL database, Express backend, and Vite frontend with volume hot-reloading:

```bash
docker compose up --build
```

To run in detached mode in the background:
```bash
docker compose up -d
```

### 2. Service Endpoints
| Service | Local URL | Description |
| --- | --- | --- |
| **Frontend UI** | `http://localhost:3090` | Vite React development server with hot-module reloading |
| **Backend API** | `http://localhost:3001` | Express REST & WebSocket game server |
| **PostgreSQL** | `localhost:5432` | Postgres 16 database (`chesster_db`) |

### 3. View Logs & Container Status
- View combined live logs:
  ```bash
  docker compose logs -f
  ```
- View logs for a specific service:
  ```bash
  docker compose logs -f backend
  ```

### 4. Stop & Teardown
- Stop running containers:
  ```bash
  docker compose down
  ```
- Stop containers and purge persistent database volumes:
  ```bash
  docker compose down -v
  ```

---

## ⚓ Pre-Commit Git Hooks (Husky & Lint-Staged)

To ensure code quality and prevent broken code or unformatted commits from entering the repository, **Husky** and **lint-staged** are configured at the repository root.

### How It Works

When you run `git commit`, Husky intercepts the commit process via `.husky/pre-commit` and invokes `npx lint-staged`.

`lint-staged` inspects only the files currently staged for commit and runs specific linters and test suites:

| Target Files | Command Executed | Purpose |
| --- | --- | --- |
| `frontend/**/*.{js,jsx,ts,tsx}` | `eslint --fix --config frontend/eslint.config.js` | Auto-fixes ESLint errors and formatting issues on staged frontend code. |
| `backend/**/*.{js,ts}` | `npm test --prefix backend -- --passWithNoTests` | Runs Jest unit tests affected by staged backend code changes. |

If any check fails, the commit is aborted with clear error output detailing the issues that must be resolved.

### Manual Verification

You can manually trigger lint-staged at any time to verify staged files:

```bash
npx lint-staged
```

### Re-installing Hooks

If Husky hooks become uninstalled or out of sync (for instance, after cloning or pulling new changes), run:

```bash
npm run prepare
```

### Bypassing Hooks (Emergency Only)

If you must temporarily bypass pre-commit checks during local experimentation, pass `--no-verify` (or `-n`) to `git commit`:

```bash
git commit -m "WIP: temporary local test" --no-verify
```

> **Note:** Bypassing pre-commit hooks is strongly discouraged for Pull Requests, as failing checks will be caught by remote CI pipelines.

---

## 🔒 Branch Protection Verification

Maintaining branch governance requires ensuring that only pull requests passing all CI checks can merge into protected branches. This script audits GitHub branch protection rules to verify required status checks and review requirements.

### Prerequisites

- **GitHub Token**: A personal access token (classic) with the `repo` scope
  - Must have **push or admin access** to the target repository — the GitHub API returns 404 for branch protection endpoints without it
- **Node.js**: Installed and available in PATH
- **Git Remote**: Script auto-detects repository from `origin` remote

### Setting Up Authentication

```bash
export GITHUB_TOKEN=ghp_xxxxxxxxxxxx
```

You can generate a token at [GitHub Settings → Developer settings → Personal access tokens](https://github.com/settings/tokens).

### Usage

```bash
# Check default branches (dev, main)
npm run verify:branch-protection

# Check specific branches
npm run verify:branch-protection -- --branches dev,main

# Emit the structured audit report as JSON
npm run verify:branch-protection -- --branches dev,main --json

# Override repository (if not auto-detected from git remote)
npm run verify:branch-protection -- --repo owner/repo

# Combine flags
npm run verify:branch-protection -- --branches dev,main --repo owner/repo
```

### What It Checks

| Check | Description |
| --- | --- |
| **Protection configured** | Verifies classic branch protection or an active repository ruleset covers the branch |
| **PR reviews required** | Verifies at least 1 approving review for `dev` and 2 for `main` |
| **Conversation resolution** | Verifies required review thread resolution for `main` |
| **Status checks required** | Verifies CI status checks are configured |
| **Status checks match workflows** | Cross-checks required contexts against job ids/names in `.github/workflows/*.yml` |
| **Branch up-to-date** | Verifies branch must be up to date before merging |
| **Force pushes disabled** | Verifies force pushes are not allowed |
| **Admin enforcement** | Verifies admin bypass is disabled |

### Example Output

```
Branch Protection Report
==================================================
  Repository: ChessterOrg/Chesster
  Branches:  master, dev

✓ master — All checks passed
  ✓ PR reviews required — min 1 approval(s)
  ✓ Status checks required — 4 check(s): backend-ci, frontend-ci, contracts-ci, lint-pr
  ✓ Branch must be up date before merging — enabled
  ✓ Enforce for admins — enabled

✓ dev — All checks passed
  ✓ PR reviews required — min 1 approval(s)
  ✓ Status checks required — 4 check(s): backend-ci, frontend-ci, contracts-ci, lint-pr
  ✓ Branch must be up date before merging — enabled
  ✓ Enforce for admins — enabled

==================================================
Result: 2/2 branch(es) compliant ✓
```

### Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | All branches are compliant |
| `1` | One or more branches have violations or errors |

### CI Integration

This script can be run in CI pipelines to periodically audit branch protection:

```yaml
- name: Verify Branch Protection
  run: npm run verify:branch-protection
  env:
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

## WebSocket load simulation

The backend load harness in `backend/tests/load/websocketStress.js` opens 200
Socket.IO clients in 100 rooms, sends move traffic, records update latency,
and fails on connection errors or unexpected disconnects. Run it against a
disposable server rather than a production instance:

```bash
cd backend
LOAD_BASE_URL=http://localhost:3001 \
LOAD_DURATION_SECONDS=300 \
npm run test:load
```

The default ten-second smoke run is intentionally short. Set
`LOAD_ROOMS`, `LOAD_MOVES`, and `LOAD_MOVE_INTERVAL_MS` to reproduce a smaller
or longer scenario. The JSON report includes p95/p99 latency, rejected moves,
connection errors, and unexpected disconnects; a non-zero exit code means the
run cannot be considered healthy.
