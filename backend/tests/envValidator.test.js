const { validateEnv, REQUIRED_ENV_VARS } = require("../config/envValidator");

describe("Backend Environment Validator (envValidator)", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("passes validation when all required environment variables are set", () => {
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
    process.env.SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";

    expect(() => validateEnv({ skipExit: true })).not.toThrow();
  });

  it("throws error when DATABASE_URL is missing", () => {
    delete process.env.DATABASE_URL;
    process.env.SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";

    expect(() => validateEnv({ skipExit: true })).toThrow(/DATABASE_URL/);
  });

  it("throws error when SOROBAN_RPC_URL is missing", () => {
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
    delete process.env.SOROBAN_RPC_URL;
    delete process.env.STELLAR_RPC_URL;

    expect(() => validateEnv({ skipExit: true })).toThrow(/SOROBAN_RPC_URL/);
  });

  it("lists all required environment variables in REQUIRED_ENV_VARS array", () => {
    const keys = REQUIRED_ENV_VARS.map((v) => v.key);
    expect(keys).toContain("DATABASE_URL");
    expect(keys).toContain("SOROBAN_RPC_URL");
  });

  describe("JWT_SECRET production validation", () => {
    beforeEach(() => {
      process.env.NODE_ENV = "production";
      process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
      process.env.SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
    });

    it("requires JWT_SECRET in production", () => {
      delete process.env.JWT_SECRET;

      expect(() => validateEnv({ skipExit: true })).toThrow(/JWT_SECRET/);
    });

    it("rejects a JWT_SECRET shorter than 32 characters in production", () => {
      process.env.JWT_SECRET = "too-short";

      expect(() => validateEnv({ skipExit: true })).toThrow(/JWT_SECRET/);
    });

    it("accepts a JWT_SECRET of at least 32 characters in production", () => {
      process.env.JWT_SECRET = "12345678901234567890123456789012";

      expect(() => validateEnv({ skipExit: true })).not.toThrow();
    });

    it("does not require JWT_SECRET outside production", () => {
      process.env.NODE_ENV = "test";
      delete process.env.JWT_SECRET;

      expect(() => validateEnv({ skipExit: true })).not.toThrow();
    });
  });

  describe("optional format validation", () => {
    beforeEach(() => {
      process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
      process.env.SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
    });

    it.each(["redis://localhost:6379", "rediss://cache.example.com:6380", "redis://user:pass@host:6379/0"])(
      "accepts the REDIS_URL %s",
      (redisUrl) => {
        process.env.REDIS_URL = redisUrl;

        expect(() => validateEnv({ skipExit: true })).not.toThrow();
      }
    );

    it.each(["http://localhost:6379", "localhost:6379", "redis:/localhost"])(
      "rejects the REDIS_URL %s",
      (redisUrl) => {
        process.env.REDIS_URL = redisUrl;

        expect(() => validateEnv({ skipExit: true })).toThrow(/REDIS_URL/);
      }
    );

    it("accepts a valid Soroban contract address and rejects malformed ones", () => {
      process.env.ESCROW_CONTRACT_ADDRESS = "CCO5ZQKTAUJ4JXZLVK3NWE5RNWAT2KZDNEDP4NLN7AU35KK4VE7XGO4Q";
      expect(() => validateEnv({ skipExit: true })).not.toThrow();

      process.env.ESCROW_CONTRACT_ADDRESS = "GCO5ZQKTAUJ4JXZLVK3NWE5RNWAT2KZDNEDP4NLN7AU35KK4VE7XGO4Q";
      expect(() => validateEnv({ skipExit: true })).toThrow(/ESCROW_CONTRACT_ADDRESS/);
    });

    it("allows REDIS_URL and ESCROW_CONTRACT_ADDRESS to be unset", () => {
      delete process.env.REDIS_URL;
      delete process.env.ESCROW_CONTRACT_ADDRESS;

      expect(() => validateEnv({ skipExit: true })).not.toThrow();
    });
  });
});
