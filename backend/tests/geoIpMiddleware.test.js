jest.mock("geoip-lite", () => ({ lookup: jest.fn() }));
jest.mock("../models/gameModel", () => ({ getGame: jest.fn() }));
jest.mock("../utils/logger", () => ({
  warn: jest.fn(),
  getCorrelationId: jest.fn(() => "generated-corr-id"),
}));
jest.mock("../services/auditService", () => {
  const crypto = require("crypto");
  return {
    hashIp: jest.fn((ip) =>
      crypto.createHmac("sha256", "geo-compliance-test-key").update(`ip:${ip}`).digest("hex")
    ),
  };
});

const geoip = require("geoip-lite");
const gameModel = require("../models/gameModel");
const logger = require("../utils/logger");
const auditService = require("../services/auditService");
const metricsRoutes = require("../routes/metricsRoutes");
const complianceConfig = require("../config/compliance");
const {
  applyGeoCheck,
  enforceGeoCompliance,
  enforceExistingGameGeoCompliance,
  evaluateGeoRisk,
  getClientAsn,
  getClientIp,
} = require("../middleware/geoIpMiddleware");

function response() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

function request({
  wagerAmount = "10",
  remoteAddress = "127.0.0.1",
  forwardedFor,
  asnHeader,
  walletAddress = "GACOMPLIANCEWALLET123",
  correlationId,
} = {}) {
  return {
    body: { wagerAmount, walletAddress },
    headers: {
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
      ...(asnHeader ? { "x-client-asn": asnHeader } : {}),
      ...(correlationId ? { "x-correlation-id": correlationId } : {}),
    },
    socket: { remoteAddress },
    params: { gameCode: "GAME01" },
    method: "POST",
    path: "/api/games",
  };
}

async function blockCount() {
  const metric = await metricsRoutes.geoComplianceBlocks.get();
  return metric.values.reduce((sum, entry) => sum + entry.value, 0);
}

describe("GeoIP wager compliance", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    logger.getCorrelationId.mockReturnValue("generated-corr-id");
  });

  test("allows free matches in a restricted country without logging", () => {
    geoip.lookup.mockReturnValue({ country: "CU", region: "03" });
    const req = request({ wagerAmount: "0", forwardedFor: "152.206.0.1" });
    const res = response();
    const next = jest.fn();

    enforceGeoCompliance(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(geoip.lookup).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("blocks wager creation in a restricted country with 451 and hashed audit log", async () => {
    geoip.lookup.mockReturnValue({ country: "IR", region: "07" });
    const rawIp = "5.160.0.1";
    const req = request({ forwardedFor: rawIp, correlationId: "corr-123" });
    const res = response();
    const next = jest.fn();
    const before = await blockCount();

    enforceGeoCompliance(req, res, next);

    expect(geoip.lookup).toHaveBeenCalledWith(rawIp);
    expect(res.status).toHaveBeenCalledWith(451);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: "RESTRICTED_JURISDICTION",
      reason: "restricted_country",
    }));
    expect(next).not.toHaveBeenCalled();
    expect(await blockCount()).toBe(before + 1);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, entry] = logger.warn.mock.calls[0];
    expect(message).toBe("Geo compliance wager check");
    expect(entry).toEqual(expect.objectContaining({
      correlationId: "corr-123",
      ipHash: auditService.hashIp(rawIp),
      country: "IR",
      region: "07",
      regionCode: "IR-07",
      reason: "restricted_country",
      allowed: false,
      riskScore: 1,
      walletAddress: "GACOMPLIANCEWALLET123",
      wagerAmount: "10",
    }));
    expect(entry).not.toHaveProperty("ip");
    expect(JSON.stringify(logger.warn.mock.calls[0])).not.toContain(rawIp);

    const metricsText = await metricsRoutes.register.metrics();
    expect(metricsText).toMatch(
      /chesster_geo_compliance_blocks_total\{country="IR",reason="restricted_country"\} [1-9]/
    );
  });

  test("blocks wager creation in a restricted US state", () => {
    geoip.lookup.mockReturnValue({ country: "US", region: "WA" });
    const res = response();
    const next = jest.fn();

    enforceGeoCompliance(request({ forwardedFor: "71.227.0.1" }), res, next);

    expect(res.status).toHaveBeenCalledWith(451);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: "RESTRICTED_JURISDICTION",
      reason: "restricted_region",
    }));
    expect(next).not.toHaveBeenCalled();
  });

  test("ignores spoofed forwarded headers from untrusted peers", () => {
    const req = request({ remoteAddress: "203.0.113.10", forwardedFor: "5.160.0.1" });
    expect(getClientIp(req)).toBe("203.0.113.10");
    expect(req.headers["x-forwarded-for"]).toBe("5.160.0.1");
    req.headers["x-client-asn"] = "16509";
    expect(getClientAsn(req, null)).toBeNull();
  });

  test("checks the stored wager when joining an existing game", async () => {
    gameModel.getGame.mockResolvedValue({ wager_amount: "25" });
    geoip.lookup.mockReturnValue({ country: "KP", region: "00" });
    const res = response();
    const next = jest.fn();

    await enforceExistingGameGeoCompliance(
      request({ wagerAmount: undefined, forwardedFor: "175.45.176.1" }),
      res,
      next,
    );

    expect(gameModel.getGame).toHaveBeenCalledWith("GAME01");
    expect(res.status).toHaveBeenCalledWith(451);
    expect(next).not.toHaveBeenCalled();
  });

  test("logs high-risk ASNs in log_only mode without blocking the wager", async () => {
    geoip.lookup.mockReturnValue({ country: "DE", region: "BE" });
    const rawIp = "203.0.113.77";
    const req = request({ forwardedFor: rawIp, asnHeader: "AS16509" });
    const res = response();
    const next = jest.fn();
    const before = await blockCount();

    enforceGeoCompliance(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(await blockCount()).toBe(before);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [, entry] = logger.warn.mock.calls[0];
    expect(entry).toEqual(expect.objectContaining({
      reason: "high_risk_asn",
      allowed: true,
      riskScore: 0.85,
      asn: "16509",
      ipHash: auditService.hashIp(rawIp),
    }));
    expect(JSON.stringify(logger.warn.mock.calls[0])).not.toContain(rawIp);
  });

  test("blocks high-risk ASNs with 451 when VPN_ENFORCEMENT_MODE is block_wagered", async () => {
    geoip.lookup.mockReturnValue({ country: "DE", region: "BE" });
    const req = request({ forwardedFor: "203.0.113.77", asnHeader: "16509" });
    const res = response();
    const next = jest.fn();
    const before = await blockCount();

    applyGeoCheck(req, res, next, "10", { VPN_ENFORCEMENT_MODE: "block_wagered" });

    expect(res.status).toHaveBeenCalledWith(451);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: "HIGH_RISK_ASN_BLOCKED",
      reason: "high_risk_asn",
    }));
    expect(next).not.toHaveBeenCalled();
    expect(await blockCount()).toBe(before + 1);
  });

  test("evaluates restricted jurisdictions, Tor, and ASN risk scores", () => {
    expect(evaluateGeoRisk({ country: "KP" })).toEqual({
      allowed: false,
      riskScore: 1.0,
      reason: "restricted_country",
    });
    expect(evaluateGeoRisk({ country: "US", region: "WA" })).toEqual({
      allowed: false,
      riskScore: 1.0,
      reason: "restricted_region",
    });
    expect(evaluateGeoRisk({ country: "DE", region: "BE" })).toEqual({
      allowed: true,
      riskScore: 0.0,
      reason: "ok",
    });

    const logOnlyConfig = { ...complianceConfig, VPN_ENFORCEMENT_MODE: "log_only" };
    const blockConfig = { ...complianceConfig, VPN_ENFORCEMENT_MODE: "block_wagered" };

    expect(evaluateGeoRisk({ isTor: true }, logOnlyConfig)).toEqual({
      allowed: true,
      riskScore: 0.85,
      reason: "tor_exit_node",
    });
    expect(evaluateGeoRisk({ isTor: true }, blockConfig)).toEqual({
      allowed: false,
      riskScore: 0.85,
      reason: "tor_exit_node",
    });
    expect(evaluateGeoRisk({ asn: "AS14061" }, logOnlyConfig)).toEqual({
      allowed: true,
      riskScore: 0.85,
      reason: "high_risk_asn",
    });
    expect(evaluateGeoRisk({ asn: "AS14061" }, blockConfig)).toEqual({
      allowed: false,
      riskScore: 0.85,
      reason: "high_risk_asn",
    });
  });

  test("Tor risk blocks with 451 in block_wagered mode and records the metric", async () => {
    geoip.lookup.mockReturnValue({ country: "DE", region: "BE" });
    const req = request({ forwardedFor: "203.0.113.88" });
    req.isTor = true;
    const res = response();
    const next = jest.fn();
    const before = await blockCount();

    applyGeoCheck(req, res, next, "50", { VPN_ENFORCEMENT_MODE: "block_wagered" });

    expect(res.status).toHaveBeenCalledWith(451);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: "TOR_EXIT_NODE_BLOCKED",
      reason: "tor_exit_node",
    }));
    expect(next).not.toHaveBeenCalled();
    expect(await blockCount()).toBe(before + 1);

    const metricsText = await metricsRoutes.register.metrics();
    expect(metricsText).toMatch(
      /chesster_geo_compliance_blocks_total\{country="DE",reason="tor_exit_node"\} [1-9]/
    );
  });
});
