// Keep route tests independent of the SDK's ESM-only transitive hash module.
jest.mock("@stellar/stellar-sdk", () => ({
  Networks: { TESTNET: "Test SDF Network ; September 2015" },
  rpc: { Server: jest.fn(() => ({ getLatestLedger: jest.fn().mockResolvedValue({ sequence: 1 }) })) },
  Keypair: { random: jest.fn(), fromPublicKey: jest.fn() },
  Contract: jest.fn(),
  TransactionBuilder: jest.fn(),
  xdr: {},
  scValToNative: jest.fn(),
  nativeToScVal: jest.fn(),
  BASE_FEE: "100",
}));

const request = require("supertest");
const { app } = require("../server");

describe("Content Security Policy & Strict Headers (Issue #325 & Issue #444)", () => {
  test("serves Content-Security-Policy header on / with restricted origins and WASM support", async () => {
    const res = await request(app).get("/");

    expect(res.status).toBe(200);
    const csp = res.headers["content-security-policy"];
    expect(csp).toBeDefined();

    // Default source must be 'self'
    expect(csp).toContain("default-src 'self'");
    // Object source must be 'none'
    expect(csp).toContain("object-src 'none'");
    // Scripts must include 'self' and 'wasm-unsafe-eval' for Stockfish engine
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    // Frame ancestors must be 'none' to prevent clickjacking
    expect(csp).toContain("frame-ancestors 'none'");
    // Connect sources must support Stellar Horizon and RPC nodes
    expect(csp).toContain("https://horizon.stellar.org");
    expect(csp).toContain("https://*.stellar.org");
    expect(csp).toContain("wss:");
    expect(csp).toContain("ws:");
  });

  test("serves Content-Security-Policy header on /api/health", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    const csp = res.headers["content-security-policy"];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("'wasm-unsafe-eval'");
  });

  test("disallows unauthorized external scripts in CSP header", async () => {
    const res = await request(app).get("/health");
    const csp = res.headers["content-security-policy"];

    // Ensure external unverified CDNs (like cdnjs or unpkg) are not whitelisted
    expect(csp).not.toContain("https://cdnjs.cloudflare.com");
    expect(csp).not.toContain("https://unpkg.com");
  });
});

describe("Strict JSON Content-Type and body limits (Issue #911)", () => {
  const oversized = (kilobytes) => JSON.stringify({ filler: "a".repeat(kilobytes * 1024) });

  test.each([
    ["/api/escrow/create", "text/plain"],
    ["/api/escrow/create", "application/x-www-form-urlencoded"],
    ["/api/escrow/resolve", "text/plain"],
    ["/api/webhooks/ingress", "text/plain"],
    ["/api/webhooks/ingress", "application/x-www-form-urlencoded"],
    ["/api/webhooks/unknown", "text/plain"],
  ])("returns 415 for POST %s sent as %s", async (path, contentType) => {
    const res = await request(app).post(path).set("Content-Type", contentType).send("gameCode=ABCD12");

    expect(res.status).toBe(415);
    expect(res.body).toEqual({ success: false, error: "Content-Type must be application/json" });
  });

  test.each(["put", "patch"])("returns 415 for a non-JSON %s", async (method) => {
    const res = await request(app)[method]("/api/escrow/create").set("Content-Type", "text/plain").send("x");

    expect(res.status).toBe(415);
  });

  test("returns 415 for a POST without a body", async () => {
    const res = await request(app).post("/api/escrow/join");

    expect(res.status).toBe(415);
  });

  test.each([
    ["/api/escrow/create", 65],
    ["/api/webhooks/ingress", 257],
  ])("returns 413 for an oversized body on %s", async (path, kilobytes) => {
    const res = await request(app).post(path).set("Content-Type", "application/json").send(oversized(kilobytes));

    expect(res.status).toBe(413);
  });

  test("lets a JSON body with a charset through to the CSRF check", async () => {
    const res = await request(app)
      .post("/api/escrow/create")
      .set("Content-Type", "application/json; charset=utf-8")
      .send(oversized(32));

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/CSRF/);
  });

  test("does not require a Content-Type on safe methods", async () => {
    const res = await request(app).get("/api/escrow/info");

    expect(res.status).toBe(200);
  });
});
