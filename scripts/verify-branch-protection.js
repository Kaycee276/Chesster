#!/usr/bin/env node

/**
 * Branch Protection Verification Script
 *
 * Audits GitHub branch protection rules for specified branches.
 * Inspects both classic branch protection and repository rulesets, verifies
 * required PR reviews, status checks (cross-checked against workflow jobs),
 * conversation resolution, admin enforcement, and force-push rules.
 *
 * Usage:
 *   GITHUB_TOKEN=ghp_xxx node scripts/verify-branch-protection.js
 *   GITHUB_TOKEN=ghp_xxx node scripts/verify-branch-protection.js --branches dev,main
 *   GITHUB_TOKEN=ghp_xxx node scripts/verify-branch-protection.js --repo user/repo
 *
 * Options:
 *   --branches <branches>  Comma-separated list of branches to check (alias: --branch)
 *                          (default: dev,main)
 *   --repo <owner/repo>    Override repository (default: auto-detect from git remote)
 *   --json                 Output the structured audit report as JSON
 *
 * Environment:
 *   GITHUB_TOKEN  - GitHub personal access token with 'repo' scope
 */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const DEFAULT_BRANCHES = ["dev", "main"];

const POLICY = {
  dev: { minApprovals: 1, requireConversationResolution: false },
  main: { minApprovals: 2, requireConversationResolution: true },
};

const DEFAULT_POLICY = { minApprovals: 1, requireConversationResolution: false };

const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  bold: "\x1b[1m",
};

function getPolicy(branch) {
  return POLICY[branch] || DEFAULT_POLICY;
}

function parseArgs(argv = process.argv.slice(2)) {
  const opts = { branches: DEFAULT_BRANCHES, owner: null, repo: null, json: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--branches" || arg === "--branch") && argv[i + 1]) {
      opts.branches = argv[i + 1]
        .split(",")
        .map((b) => b.trim())
        .filter(Boolean);
      i++;
    } else if (arg === "--repo" && argv[i + 1]) {
      const parts = argv[i + 1].split("/");
      opts.owner = parts[0];
      opts.repo = parts.slice(1).join("/");
      i++;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--workflows-dir" && argv[i + 1]) {
      opts.workflowsDir = argv[i + 1];
      i++;
    }
  }

  return opts;
}

function detectRepoInfo() {
  try {
    const remoteUrl = execSync("git remote get-url origin", {
      encoding: "utf8",
    }).trim();
    const match = remoteUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  } catch {
    // ignore
  }
  return null;
}

function stripYamlValue(raw) {
  const withoutComment = raw.replace(/\s+#.*$/, "").trim();
  if (
    (withoutComment.startsWith('"') && withoutComment.endsWith('"')) ||
    (withoutComment.startsWith("'") && withoutComment.endsWith("'"))
  ) {
    return withoutComment.slice(1, -1);
  }
  return withoutComment;
}

/**
 * Extracts job identifiers and display names from all workflow files. Required
 * status check contexts must correspond to one of these names.
 */
function collectWorkflowJobNames(
  workflowsDir = path.resolve(__dirname, "..", ".github", "workflows")
) {
  const names = new Set();
  if (!fs.existsSync(workflowsDir)) return names;

  for (const entry of fs.readdirSync(workflowsDir)) {
    if (!/\.ya?ml$/i.test(entry)) continue;
    const text = fs.readFileSync(path.join(workflowsDir, entry), "utf8");
    let inJobs = false;

    for (const line of text.split(/\r?\n/)) {
      if (/^jobs:\s*(#.*)?$/.test(line)) {
        inJobs = true;
        continue;
      }
      if (/^\S/.test(line)) {
        inJobs = false;
        continue;
      }
      if (!inJobs) continue;

      const jobId = line.match(/^  ([A-Za-z0-9_-]+):\s*(#.*)?$/);
      if (jobId) {
        names.add(jobId[1]);
        continue;
      }
      const displayName = line.match(/^    name:\s*(.+)$/);
      if (displayName) {
        const value = stripYamlValue(displayName[1]);
        if (value) names.add(value);
      }
    }
  }

  return names;
}

function createClient(token, fetchImpl) {
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("No fetch implementation available (Node.js 18+ is required)");
  }

  return {
    async request(route, params = {}) {
      const [method, template] = route.split(" ");
      let pathname = template;
      for (const [key, value] of Object.entries(params)) {
        pathname = pathname.replace(
          new RegExp(`\\{${key}\\}`, "g"),
          encodeURIComponent(String(value))
        );
      }

      const headers = {
        accept: "application/vnd.github+json",
        "user-agent": "chesster-branch-protection-audit",
        "x-github-api-version": "2022-11-28",
      };
      if (token) headers.authorization = `Bearer ${token}`;

      const response = await fetchFn(`https://api.github.com${pathname}`, { method, headers });
      const text = await response.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }

      if (!response.ok) {
        const message =
          data && typeof data === "object" && data.message
            ? data.message
            : `GitHub API request failed with status ${response.status}`;
        const error = new Error(message);
        error.status = response.status;
        error.data = data;
        throw error;
      }

      return { data, status: response.status };
    },
  };
}

async function getJson(client, route, params, { allowNotFound = false } = {}) {
  try {
    const response = await client.request(route, params);
    return response.data;
  } catch (err) {
    if (allowNotFound && err && err.status === 404) return null;
    throw err;
  }
}

function collectClassicRules(protection) {
  if (!protection) {
    return {
      approvals: 0,
      conversationResolution: false,
      checks: [],
      strict: false,
      allowsForcePush: true,
      enforceAdmins: false,
    };
  }

  const statusChecks = protection.required_status_checks || {};
  const checks = Array.isArray(statusChecks.checks)
    ? statusChecks.checks.map((check) => check.context).filter(Boolean)
    : Array.isArray(statusChecks.contexts)
      ? statusChecks.contexts
      : [];

  return {
    approvals: Number(
      protection.required_pull_request_reviews?.required_approving_review_count || 0
    ),
    conversationResolution: protection.required_conversation_resolution?.enabled === true,
    checks,
    strict: statusChecks.strict === true,
    allowsForcePush: protection.allow_force_pushes?.enabled === true,
    enforceAdmins: protection.enforce_admins?.enabled === true,
  };
}

function collectRulesetRules(branchRules, rulesetDetails) {
  const result = {
    approvals: 0,
    conversationResolution: false,
    checks: [],
    strict: false,
    blocksForcePush: false,
    enforceAdmins: false,
  };

  for (const rule of branchRules || []) {
    if (rule.type === "pull_request") {
      result.approvals = Math.max(
        result.approvals,
        Number(rule.parameters?.required_approving_review_count || 0)
      );
      if (rule.parameters?.required_review_thread_resolution === true) {
        result.conversationResolution = true;
      }
    } else if (rule.type === "required_status_checks") {
      const contexts = rule.parameters?.required_status_checks || [];
      for (const check of contexts) {
        if (check && check.context) result.checks.push(check.context);
      }
      if (rule.parameters?.strict_required_status_checks_policy === true) {
        result.strict = true;
      }
    } else if (rule.type === "non_fast_forward") {
      result.blocksForcePush = true;
    }
  }

  const activeRulesets = (rulesetDetails || []).filter(
    (ruleset) => ruleset && ruleset.enforcement === "active"
  );
  result.enforceAdmins =
    activeRulesets.length > 0 &&
    activeRulesets.every(
      (ruleset) => !Array.isArray(ruleset.bypass_actors) || ruleset.bypass_actors.length === 0
    );

  return result;
}

function evaluateBranch({ branch, protection, branchRules, rulesetDetails, workflowChecks }) {
  const policy = getPolicy(branch);
  const classic = collectClassicRules(protection);
  const ruleset = collectRulesetRules(branchRules, rulesetDetails);

  const configured = protection !== null || (branchRules && branchRules.length > 0);
  const approvals = Math.max(classic.approvals, ruleset.approvals);
  const conversationResolution = classic.conversationResolution || ruleset.conversationResolution;
  const requiredChecks = [...new Set([...classic.checks, ...ruleset.checks])];
  const strict = classic.strict || ruleset.strict;
  const allowsForcePush = !ruleset.blocksForcePush && classic.allowsForcePush;
  const enforceAdmins = classic.enforceAdmins || ruleset.enforceAdmins;

  const workflowNames =
    workflowChecks instanceof Set ? workflowChecks : new Set(workflowChecks || []);
  const normalizedWorkflowNames = new Set([...workflowNames].map((name) => name.toLowerCase()));
  const unmatchedChecks = requiredChecks.filter(
    (context) => !normalizedWorkflowNames.has(String(context).toLowerCase())
  );

  const checks = [];
  const addCheck = (id, name, passed, detail) => {
    checks.push({ id, name, passed, detail });
  };

  addCheck(
    "protection_configured",
    "Branch protection or ruleset configured",
    configured,
    configured ? "configured" : "NOT CONFIGURED"
  );

  addCheck(
    "required_approvals",
    "PR reviews required",
    approvals >= policy.minApprovals,
    `${approvals} approval(s) required, minimum ${policy.minApprovals}`
  );

  addCheck(
    "conversation_resolution",
    "Conversation resolution",
    !policy.requireConversationResolution || conversationResolution,
    policy.requireConversationResolution
      ? conversationResolution
        ? "required"
        : "NOT REQUIRED"
      : "not required for this branch"
  );

  addCheck(
    "status_checks",
    "Status checks required",
    requiredChecks.length > 0,
    requiredChecks.length > 0
      ? `${requiredChecks.length} check(s): ${requiredChecks.join(", ")}`
      : "NOT CONFIGURED"
  );

  addCheck(
    "required_checks_match_workflows",
    "Required checks match workflow jobs",
    workflowNames.size > 0 && unmatchedChecks.length === 0,
    workflowNames.size === 0
      ? "no workflow jobs discovered"
      : unmatchedChecks.length === 0
        ? "all required checks match workflow jobs"
        : `unknown context(s): ${unmatchedChecks.join(", ")}`
  );

  addCheck(
    "branch_up_to_date",
    "Branch must be up to date before merging",
    strict,
    strict ? "enabled" : "disabled"
  );

  addCheck(
    "force_pushes_disabled",
    "Force pushes disabled",
    !allowsForcePush,
    allowsForcePush ? "ALLOWED" : "disabled"
  );

  addCheck(
    "enforce_admins",
    "Enforce for admins",
    enforceAdmins,
    enforceAdmins ? "enabled" : "disabled"
  );

  const violations = checks.filter((check) => !check.passed);

  return {
    branch,
    policy,
    compliant: violations.length === 0,
    checks,
    violations,
    requiredChecks,
  };
}

function formatDetail(check) {
  return check.detail ? ` - ${check.detail}` : "";
}

function formatReport(report, { color = true } = {}) {
  const c = color ? COLORS : Object.fromEntries(Object.keys(COLORS).map((key) => [key, ""]));
  const lines = [];

  lines.push(`\n${c.bold}Branch Protection Report${c.reset}`);
  lines.push("=".repeat(50));
  lines.push(`  Repository: ${c.cyan}${report.repository}${c.reset}`);
  lines.push(`  Branches:  ${report.branches.map((b) => c.cyan + b.branch + c.reset).join(", ")}`);
  lines.push("");

  for (const result of report.branches) {
    if (result.compliant) {
      lines.push(`${c.green}[PASS] ${result.branch} - All checks passed${c.reset}`);
    } else {
      lines.push(
        `${c.red}[FAIL] ${result.branch} - ${result.violations.length} violation(s) found${c.reset}`
      );
    }
    for (const check of result.checks) {
      const status = check.passed ? `${c.green}[PASS]` : `${c.red}[FAIL]`;
      lines.push(`  ${status}${c.reset} ${check.name}${formatDetail(check)}`);
    }
    lines.push("");
  }

  lines.push("=".repeat(50));
  if (report.compliant) {
    lines.push(
      `${c.green}${c.bold}Result: ${report.summary.passed}/${report.summary.checked} branch(es) compliant${c.reset}`
    );
  } else {
    lines.push(
      `${c.red}${c.bold}Result: ${report.summary.passed}/${report.summary.checked} branch(es) compliant${c.reset}`
    );
  }

  return lines.join("\n");
}

async function verifyBranch({
  client: providedClient,
  owner,
  repo,
  branch,
  workflowChecks,
  fetchImpl,
  token,
} = {}) {
  const client = providedClient || createClient(token, fetchImpl);
  const params = { owner, repo };

  const branchInfo = await getJson(client, "GET /repos/{owner}/{repo}/branches/{branch}", {
    ...params,
    branch,
  }).catch((err) => {
    if (err && err.status === 404) return null;
    throw err;
  });

  if (!branchInfo) {
    const check = {
      id: "branch_exists",
      name: "Branch exists on remote",
      passed: false,
      detail: "branch not found",
    };
    return {
      branch,
      policy: getPolicy(branch),
      compliant: false,
      checks: [check],
      violations: [check],
      requiredChecks: [],
    };
  }

  const protection = await getJson(
    client,
    "GET /repos/{owner}/{repo}/branches/{branch}/protection",
    { ...params, branch },
    { allowNotFound: true }
  );

  let branchRules = await getJson(
    client,
    "GET /repos/{owner}/{repo}/rules/branches/{branch}",
    { ...params, branch },
    { allowNotFound: true }
  );
  if (!Array.isArray(branchRules)) branchRules = [];

  const rulesetIds = [
    ...new Set(branchRules.map((rule) => rule.ruleset_id).filter((id) => id !== undefined)),
  ];
  const rulesetDetails = [];
  for (const rulesetId of rulesetIds) {
    const detail = await getJson(
      client,
      "GET /repos/{owner}/{repo}/rulesets/{ruleset_id}",
      { ...params, ruleset_id: rulesetId },
      { allowNotFound: true }
    );
    if (detail) rulesetDetails.push(detail);
  }

  return evaluateBranch({ branch, protection, branchRules, rulesetDetails, workflowChecks });
}

async function verifyBranchProtection({
  owner,
  repo,
  branches = DEFAULT_BRANCHES,
  token,
  fetchImpl,
  workflowChecks,
  client: providedClient,
} = {}) {
  const client = providedClient || createClient(token, fetchImpl);
  const resolvedWorkflowChecks =
    workflowChecks instanceof Set ? workflowChecks : new Set(workflowChecks || []);
  const results = [];

  for (const branch of branches) {
    try {
      results.push(
        await verifyBranch({
          client,
          owner,
          repo,
          branch,
          workflowChecks: resolvedWorkflowChecks,
        })
      );
    } catch (err) {
      const check = {
        id: "api_error",
        name: "GitHub API request",
        passed: false,
        detail: err.message,
      };
      results.push({
        branch,
        policy: getPolicy(branch),
        compliant: false,
        checks: [check],
        violations: [check],
        requiredChecks: [],
      });
    }
  }

  const passed = results.filter((result) => result.compliant).length;
  return {
    repository: `${owner}/${repo}`,
    branches: results,
    compliant: results.length > 0 && passed === results.length,
    summary: {
      checked: results.length,
      passed,
      failed: results.length - passed,
    },
  };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv);

  const token = env.GITHUB_TOKEN;
  if (!token) {
    console.error(
      `${COLORS.red}Error: GITHUB_TOKEN environment variable is required.${COLORS.reset}`
    );
    console.error("  export GITHUB_TOKEN=ghp_xxxxxxxxxxxx");
    return 1;
  }

  const detected = detectRepoInfo();
  const owner = opts.owner || env.GITHUB_OWNER || (detected && detected.owner);
  const repo = opts.repo || env.GITHUB_REPO || (detected && detected.repo);

  if (!owner || !repo) {
    console.error(
      `${COLORS.red}Error: Could not detect repository. Use --repo owner/repo, set GITHUB_OWNER and GITHUB_REPO, or run from a git repository.${COLORS.reset}`
    );
    return 1;
  }

  const workflowChecks = collectWorkflowJobNames(opts.workflowsDir);
  const report = await verifyBranchProtection({
    owner,
    repo,
    branches: opts.branches,
    token,
    workflowChecks,
  });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReport(report));
  }

  return report.compliant ? 0 : 1;
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`${COLORS.red}${err.stack || err.message}${COLORS.reset}`);
      process.exitCode = 1;
    });
}

module.exports = {
  DEFAULT_BRANCHES,
  POLICY,
  parseArgs,
  detectRepoInfo,
  collectWorkflowJobNames,
  collectClassicRules,
  collectRulesetRules,
  evaluateBranch,
  formatReport,
  verifyBranch,
  verifyBranchProtection,
  main,
};
