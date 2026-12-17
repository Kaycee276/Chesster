let geoip;
try {
  geoip = require("geoip-lite");
} catch (e) {
  geoip = { lookup: () => null };
}
const proxyaddr = require("proxy-addr");
const gameModel = require("../models/gameModel");
const logger = require("../utils/logger");
const auditService = require("../services/auditService");
const metricsRoutes = require("../routes/metricsRoutes");
const {
  HIGH_RISK_ASNS,
  RESTRICTED_COUNTRIES,
  RESTRICTED_REGIONS,
  TRUSTED_PROXIES,
  VPN_ENFORCEMENT_MODE,
  normalizeAsn,
} = require("../config/compliance");

const trustProxy = proxyaddr.compile(TRUSTED_PROXIES);

function normalizeIp(ip) {
  const value = String(ip || "").trim();
  return value.startsWith("::ffff:") ? value.slice(7) : value;
}

function getClientIp(req) {
  const remoteAddress = normalizeIp(req.socket?.remoteAddress || req.connection?.remoteAddress || req.ip);
  const forwardedFor = req.headers?.["x-forwarded-for"];

  if (remoteAddress && forwardedFor && trustProxy(remoteAddress, 0)) {
    return normalizeIp(String(forwardedFor).split(",")[0]);
  }
  return remoteAddress;
}

function getClientAsn(req, location) {
  const candidates = [location?.asn, req.geoAsn, req.asn, req.clientAsn];
  const remoteAddress = normalizeIp(
    req.socket?.remoteAddress || req.connection?.remoteAddress || req.ip
  );
  // Only honour ASN headers supplied by a trusted proxy; direct clients cannot
  // spoof their own network metadata.
  if (remoteAddress && trustProxy(remoteAddress, 0)) {
    candidates.push(req.headers?.["x-client-asn"], req.headers?.["x-asn"]);
  }

  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null && String(candidate).trim() !== "") {
      return String(candidate).trim();
    }
  }
  return null;
}

function hasCode(collection, value) {
  if (!collection || !value) return false;
  if (typeof collection.has === "function") return collection.has(value);
  return Array.from(collection).includes(value);
}

function evaluateGeoRisk({ ip, country, region, asn, isTor } = {}, config = {}) {
  const restrictedCountries = config.RESTRICTED_COUNTRIES ?? RESTRICTED_COUNTRIES;
  const restrictedRegions = config.RESTRICTED_REGIONS ?? RESTRICTED_REGIONS;
  const highRiskAsns = config.HIGH_RISK_ASNS ?? HIGH_RISK_ASNS;
  const enforcementMode = config.VPN_ENFORCEMENT_MODE ?? VPN_ENFORCEMENT_MODE;

  const normalizedCountry = String(country || "").trim().toUpperCase();
  const rawRegion = String(region || "").trim().toUpperCase();
  const regionCode = rawRegion.includes("-")
    ? rawRegion
    : normalizedCountry && rawRegion
      ? `${normalizedCountry}-${rawRegion}`
      : rawRegion;

  if (normalizedCountry && hasCode(restrictedCountries, normalizedCountry)) {
    return { allowed: false, riskScore: 1.0, reason: "restricted_country" };
  }
  if (
    (regionCode && hasCode(restrictedRegions, regionCode)) ||
    (rawRegion && hasCode(restrictedRegions, rawRegion))
  ) {
    return { allowed: false, riskScore: 1.0, reason: "restricted_region" };
  }

  const blockAnonymizedNetworks = enforcementMode === "block_wagered";
  if (isTor) {
    return {
      allowed: !blockAnonymizedNetworks,
      riskScore: 0.85,
      reason: "tor_exit_node",
    };
  }

  const normalizedAsn = normalizeAsn(asn);
  if (normalizedAsn && hasCode(highRiskAsns, normalizedAsn)) {
    return {
      allowed: !blockAnonymizedNetworks,
      riskScore: 0.85,
      reason: "high_risk_asn",
    };
  }

  return { allowed: true, riskScore: 0.0, reason: "ok" };
}

function getCorrelationId(req) {
  return (
    req.correlationId ||
    req.id ||
    req.headers?.["x-correlation-id"] ||
    req.headers?.["x-request-id"] ||
    (typeof logger.getCorrelationId === "function" ? logger.getCorrelationId() : undefined)
  );
}

function hashClientIp(ip) {
  if (!ip) return null;
  try {
    return auditService.hashIp(ip);
  } catch (_) {
    return null;
  }
}

function extractWalletAddress(req) {
  const candidates = [
    req.user?.address,
    req.user?.walletAddress,
    req.body?.walletAddress,
    req.body?.playerAddress,
    req.body?.ownerWallet,
    req.body?.address,
  ];
  const match = candidates.find((value) => typeof value === "string" && value.trim() !== "");
  return match ? match.trim() : null;
}

function serializeWagerAmount(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string") return value.trim();
  return String(value);
}

function logComplianceCheck(req, payload) {
  const entry = {
    event: "geo_compliance_wager_check",
    correlationId: getCorrelationId(req),
    ipHash: hashClientIp(payload.ip),
    country: payload.country || null,
    region: payload.region || null,
    regionCode: payload.regionCode || null,
    asn: payload.asn || null,
    reason: payload.risk.reason,
    riskScore: payload.risk.riskScore,
    allowed: payload.risk.allowed,
    enforcementMode: payload.enforcementMode,
    walletAddress: extractWalletAddress(req),
    wagerAmount: serializeWagerAmount(payload.wagerAmount),
    gameCode: req.params?.gameCode || req.body?.gameCode || null,
    method: req.method || null,
    path: req.originalUrl || req.path || null,
  };

  logger.warn("Geo compliance wager check", entry);
}

function buildBlockedResponse(risk) {
  if (risk.reason === "restricted_country" || risk.reason === "restricted_region") {
    return {
      success: false,
      error: "Wagered games are restricted in your region.",
      code: "RESTRICTED_JURISDICTION",
      reason: risk.reason,
    };
  }

  return {
    success: false,
    error: "Wagered games are unavailable from anonymized or high risk networks.",
    code: risk.reason === "tor_exit_node" ? "TOR_EXIT_NODE_BLOCKED" : "HIGH_RISK_ASN_BLOCKED",
    reason: risk.reason,
  };
}

function isWagered(value) {
  if (value === undefined || value === null || value === "") return false;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim();
    if (/^[+-]?\d+$/.test(normalized)) return BigInt(normalized) !== 0n;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return Number(normalized) !== 0;
  }
  return true;
}

function applyGeoCheck(req, res, next, wagerAmount, config = {}) {
  if (!isWagered(wagerAmount)) return next();

  const ip = getClientIp(req);
  const location = ip ? geoip.lookup(ip) : null;
  const country = String(location?.country || "").toUpperCase();
  const region = String(location?.region || "").toUpperCase();
  const regionCode = country && region ? `${country}-${region}` : "";
  const asn = getClientAsn(req, location);
  const isTor = Boolean(req.isTor || req.isTorExitNode);
  const risk = evaluateGeoRisk({ ip, country, region, asn, isTor }, config);

  req.geoLocation = location || null;
  req.geoRisk = risk;

  if (risk.reason !== "ok") {
    logComplianceCheck(req, {
      ip,
      country,
      region,
      regionCode,
      asn: normalizeAsn(asn) || null,
      wagerAmount,
      risk,
      enforcementMode: config.VPN_ENFORCEMENT_MODE ?? VPN_ENFORCEMENT_MODE,
    });
  }

  if (!risk.allowed) {
    if (typeof metricsRoutes.recordGeoComplianceBlock === "function") {
      metricsRoutes.recordGeoComplianceBlock(country || "UNKNOWN", risk.reason);
    }
    return res.status(451).json(buildBlockedResponse(risk));
  }
  return next();
}

function enforceGeoCompliance(req, res, next) {
  return applyGeoCheck(req, res, next, req.body?.wagerAmount ?? req.body?.wager_amount);
}

async function enforceExistingGameGeoCompliance(req, res, next) {
  try {
    const game = await gameModel.getGame(req.params.gameCode);
    return applyGeoCheck(req, res, next, game?.wager_amount ?? game?.wagerAmount);
  } catch (error) {
    return res.status(503).json({
      success: false,
      error: "Unable to verify wager jurisdiction.",
      code: "COMPLIANCE_CHECK_UNAVAILABLE",
    });
  }
}

module.exports = {
  applyGeoCheck,
  buildBlockedResponse,
  evaluateGeoRisk,
  enforceGeoCompliance,
  enforceExistingGameGeoCompliance,
  getClientAsn,
  getClientIp,
  isWagered,
};
