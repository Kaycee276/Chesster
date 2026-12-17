const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");

const {
  parseArgs,
  collectWorkflowJobNames,
  verifyBranchProtection,
  formatReport,
} = require("./verify-branch-protection.js");

const OWNER = "Kaycee276";
const REPO = "Chesster";

const WORKFLOW_CHECKS = new Set([
  "Soroban Contracts CI & Coverage",
  "Validate PR Title (Conventional Commits)",
  "contracts-ci",
  "Backend CI & Coverage",
]);

function classicProtection(overrides = {}) {
  return {
    enforce_admins: { enabled: true },
    required_pull_request_reviews: { required_approving_review_count: 1 },
    required_status_checks: {
      strict: true,
      checks: [
        { context: "Soroban Contracts CI & Coverage" },
        { context: "Validate PR Title (Conventional Commits)" },
      ],
    },
    allow_force_pushes: { enabled: false },
    required_conversation_resolution: { enabled: false },
    ...overrides,
  };
}

function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = (options.method || "GET").toUpperCase();
    const key = `${method} ${parsed.pathname}`;
    calls.push(key);
    const entry = routes[key];
    if (entry === undefined) {
      return new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    const resolved = typeof entry === "function" ? entry(parsed, options) : entry;
    const status = resolved.status || 200;
    return new Response(JSON.stringify(resolved.body ?? {}), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function branchRoute(branch) {
  return { [`GET /repos/${OWNER}/${REPO}/branches/${branch}`]: { body: { name: branch } } };
}

function protectionRoute(branch, payload) {
  return {
    [`GET /repos/${OWNER}/${REPO}/branches/${branch}/protection`]:
      payload === null ? undefined : { body: payload },
  };
}

function rulesRoute(branch, rules) {
  return {
    [`GET /repos/${OWNER}/${REPO}/rules/branches/${branch}`]: { body: rules },
  };
}

test("parseArgs supports --branches and legacy --branch alias with dev/main default", () => {
  assert.deepEqual(parseArgs([]).branches, ["dev", "main"]);
  assert.deepEqual(parseArgs(["--branches", "dev,main"]).branches, ["dev", "main"]);
  assert.deepEqual(parseArgs(["--branch", "dev"]).branches, ["dev"]);
  const parsed = parseArgs(["--repo", "acme/repo", "--json"]);
  assert.equal(parsed.owner, "acme");
  assert.equal(parsed.repo, "repo");
  assert.equal(parsed.json, true);
});

test("collectWorkflowJobNames discovers job ids and display names from workflow files", () => {
  const workflowDir = path.resolve(__dirname, "..", ".github", "workflows");
  const names = collectWorkflowJobNames(workflowDir);
  assert.ok(names.has("Soroban Contracts CI & Coverage"), "contracts display name missing");
  assert.ok(names.has("Backend CI & Coverage"), "backend display name missing");
  assert.ok(names.has("contracts-ci"), "job id missing");
  assert.ok(names.has("Validate PR Title (Conventional Commits)"), "PR lint job missing");
});

test("compliant classic branch protection passes for dev and main", async () => {
  const fetchImpl = mockFetch({
    ...branchRoute("dev"),
    ...protectionRoute("dev", classicProtection()),
    ...rulesRoute("dev", []),
    ...branchRoute("main"),
    ...protectionRoute(
      "main",
      classicProtection({
        required_pull_request_reviews: { required_approving_review_count: 2 },
        required_conversation_resolution: { enabled: true },
      })
    ),
    ...rulesRoute("main", []),
  });

  const report = await verifyBranchProtection({
    owner: OWNER,
    repo: REPO,
    branches: ["dev", "main"],
    fetchImpl,
    workflowChecks: WORKFLOW_CHECKS,
  });

  assert.equal(report.compliant, true);
  assert.equal(report.summary.passed, 2);
  assert.equal(report.summary.failed, 0);
  for (const result of report.branches) {
    assert.deepEqual(result.violations, []);
  }
  assert.ok(fetchImpl.calls.includes(`GET /repos/${OWNER}/${REPO}/rules/branches/dev`));
});

test("drifted classic protection reports each violation for dev and main", async () => {
  const fetchImpl = mockFetch({
    ...branchRoute("dev"),
    ...protectionRoute(
      "dev",
      classicProtection({
        required_pull_request_reviews: { required_approving_review_count: 0 },
        required_status_checks: {
          strict: false,
          checks: [{ context: "Contracts CI" }],
        },
        allow_force_pushes: { enabled: true },
        enforce_admins: { enabled: false },
      })
    ),
    ...rulesRoute("dev", []),
    ...branchRoute("main"),
    ...protectionRoute(
      "main",
      classicProtection({
        required_pull_request_reviews: { required_approving_review_count: 1 },
        required_conversation_resolution: { enabled: false },
      })
    ),
    ...rulesRoute("main", []),
  });

  const report = await verifyBranchProtection({
    owner: OWNER,
    repo: REPO,
    branches: ["dev", "main"],
    fetchImpl,
    workflowChecks: WORKFLOW_CHECKS,
  });

  assert.equal(report.compliant, false);
  assert.equal(report.summary.failed, 2);

  const devIds = report.branches[0].violations.map((v) => v.id);
  assert.ok(devIds.includes("required_approvals"));
  assert.ok(devIds.includes("required_checks_match_workflows"));
  assert.ok(devIds.includes("branch_up_to_date"));
  assert.ok(devIds.includes("force_pushes_disabled"));
  assert.ok(devIds.includes("enforce_admins"));

  const mainIds = report.branches[1].violations.map((v) => v.id);
  assert.ok(mainIds.includes("required_approvals"));
  assert.ok(mainIds.includes("conversation_resolution"));

  const text = formatReport(report, { color: false });
  assert.match(text, /\[FAIL\] dev/);
  assert.match(text, /unknown context\(s\): Contracts CI/);
});

test("rulesets satisfy policy when classic protection is absent", async () => {
  const rules = [
    {
      type: "pull_request",
      ruleset_id: 7,
      parameters: {
        required_approving_review_count: 2,
        required_review_thread_resolution: true,
      },
    },
    {
      type: "required_status_checks",
      ruleset_id: 7,
      parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{ context: "Soroban Contracts CI & Coverage" }],
      },
    },
    { type: "non_fast_forward", ruleset_id: 7, parameters: {} },
  ];

  const fetchImpl = mockFetch({
    ...branchRoute("main"),
    ...protectionRoute("main", null),
    ...rulesRoute("main", rules),
    [`GET /repos/${OWNER}/${REPO}/rulesets/7`]: {
      body: { id: 7, enforcement: "active", bypass_actors: [] },
    },
  });

  const report = await verifyBranchProtection({
    owner: OWNER,
    repo: REPO,
    branches: ["main"],
    fetchImpl,
    workflowChecks: WORKFLOW_CHECKS,
  });

  assert.equal(report.compliant, true);
  assert.deepEqual(report.branches[0].requiredChecks, ["Soroban Contracts CI & Coverage"]);
});

test("ruleset drift fails when bypass actors exist or a context is unknown", async () => {
  const rules = [
    {
      type: "pull_request",
      ruleset_id: 9,
      parameters: {
        required_approving_review_count: 2,
        required_review_thread_resolution: false,
      },
    },
    {
      type: "required_status_checks",
      ruleset_id: 9,
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [{ context: "Unknown Check" }],
      },
    },
  ];

  const fetchImpl = mockFetch({
    ...branchRoute("main"),
    ...protectionRoute("main", null),
    ...rulesRoute("main", rules),
    [`GET /repos/${OWNER}/${REPO}/rulesets/9`]: {
      body: {
        id: 9,
        enforcement: "active",
        bypass_actors: [{ actor_id: 1, bypass_mode: "always" }],
      },
    },
  });

  const report = await verifyBranchProtection({
    owner: OWNER,
    repo: REPO,
    branches: ["main"],
    fetchImpl,
    workflowChecks: WORKFLOW_CHECKS,
  });

  assert.equal(report.compliant, false);
  const ids = report.branches[0].violations.map((v) => v.id);
  assert.ok(ids.includes("conversation_resolution"));
  assert.ok(ids.includes("required_checks_match_workflows"));
  assert.ok(ids.includes("branch_up_to_date"));
  assert.ok(ids.includes("force_pushes_disabled"));
  assert.ok(ids.includes("enforce_admins"));
});

test("missing branch is reported as a violation", async () => {
  const fetchImpl = mockFetch({});
  const report = await verifyBranchProtection({
    owner: OWNER,
    repo: REPO,
    branches: ["dev"],
    fetchImpl,
    workflowChecks: WORKFLOW_CHECKS,
  });

  assert.equal(report.compliant, false);
  assert.equal(report.branches[0].violations[0].id, "branch_exists");
});
