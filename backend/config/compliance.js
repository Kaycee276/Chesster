function parseCodes(value, defaults) {
  const source = value === undefined ? defaults : String(value).split(",");
  return new Set(source.map((code) => code.trim().toUpperCase()).filter(Boolean));
}

function normalizeAsn(value) {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/^AS/, "");
  return /^\d+$/.test(normalized) ? normalized : "";
}

function parseAsns(value, defaults) {
  const source = value === undefined ? defaults : String(value).split(",");
  return new Set(source.map(normalizeAsn).filter(Boolean));
}

const RESTRICTED_COUNTRIES = parseCodes(process.env.RESTRICTED_WAGER_COUNTRIES, [
  "CU",
  "IR",
  "KP",
  "SY",
]);

const RESTRICTED_REGIONS = parseCodes(process.env.RESTRICTED_WAGER_REGIONS, [
  "US-HI",
  "US-ID",
  "US-LA",
  "US-MI",
  "US-MT",
  "US-NV",
  "US-WA",
]);

const DEFAULT_HIGH_RISK_ASNS = [16509, 14618, 14061, 20465, 212238, 9009];
const HIGH_RISK_ASNS = parseAsns(process.env.HIGH_RISK_ASNS, DEFAULT_HIGH_RISK_ASNS);

const VALID_VPN_ENFORCEMENT_MODES = new Set(["log_only", "block_wagered"]);

function resolveVpnEnforcementMode(value, nodeEnv = process.env.NODE_ENV) {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  if (VALID_VPN_ENFORCEMENT_MODES.has(normalized)) return normalized;
  return nodeEnv === "production" ? "block_wagered" : "log_only";
}

const VPN_ENFORCEMENT_MODE = resolveVpnEnforcementMode(process.env.VPN_ENFORCEMENT_MODE);

const TRUSTED_PROXIES = String(process.env.TRUSTED_PROXIES || "loopback")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

module.exports = {
  DEFAULT_HIGH_RISK_ASNS,
  HIGH_RISK_ASNS,
  RESTRICTED_COUNTRIES,
  RESTRICTED_REGIONS,
  TRUSTED_PROXIES,
  VALID_VPN_ENFORCEMENT_MODES,
  VPN_ENFORCEMENT_MODE,
  normalizeAsn,
  resolveVpnEnforcementMode,
};
