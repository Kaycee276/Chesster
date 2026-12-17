const express = require("express");
const request = require("supertest");
const { Keypair } = require("@stellar/stellar-sdk");

jest.mock("../services/escrowService", () => ({
  init: jest.fn(),
  createMatch: jest.fn(),
  joinMatch: jest.fn(),
  getMatch: jest.fn(),
  getDispute: jest.fn(),
  resolveMatch: jest.fn(),
  claimRefund: jest.fn(),
  DRAW_ADDRESS: "GDRAW",
}));

jest.mock("../config/prisma", () => ({
  game: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock("../utils/logger", () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  getCorrelationId: jest.fn(() => "test-correlation-id"),
}));

const escrowService = require("../services/escrowService");
const escrowRoutes = require("../routes/escrowRoutes");
const { errorHandler } = require("../middleware/errorHandler");

const VALID_TOKEN_ADDRESS = "CCO5ZQKTAUJ4JXZLVK3NWE5RNWAT2KZDNEDP4NLN7AU35KK4VE7XGO4Q";
const keypair = Keypair.random();

function signedHeaders(method, path, payload) {
  const timestamp = Date.now();
  const message = `${method}:${path}:${timestamp}:${JSON.stringify(payload)}`;
  const signature = Buffer.from(keypair.sign(Buffer.from(message))).toString("base64");

  return {
    "x-signature": signature,
    "x-timestamp": String(timestamp),
    "x-public-key": keypair.publicKey(),
  };
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/escrow", escrowRoutes);
  app.use(errorHandler);
  return app;
}

describe("escrow route security", () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = buildApp();
  });

  test("rejects unauthenticated create requests with 401", async () => {
    const response = await request(app).post("/api/escrow/create").send({
      gameCode: "ABCD12",
      tokenAddress: VALID_TOKEN_ADDRESS,
      wagerAmount: 10,
    });

    expect(response.status).toBe(401);
    expect(response.body.error).toMatch(/Missing required signature/i);
    expect(escrowService.createMatch).not.toHaveBeenCalled();
  });

  test("rejects unauthenticated join requests with 401", async () => {
    const response = await request(app)
      .post("/api/escrow/join")
      .send({ gameCode: "ABCD12" });

    expect(response.status).toBe(401);
    expect(escrowService.joinMatch).not.toHaveBeenCalled();
  });

  test.each([-1, 0, "0", "0.0", -0.01, "not-a-number", "1.12345678", 1e13])(
    "rejects invalid wager amount %p with 400",
    async (wagerAmount) => {
      const payload = {
        gameCode: "ABCD12",
        tokenAddress: VALID_TOKEN_ADDRESS,
        wagerAmount,
      };
      const response = await request(app)
        .post("/api/escrow/create")
        .set(signedHeaders("POST", "/api/escrow/create", payload))
        .send(payload);

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(escrowService.createMatch).not.toHaveBeenCalled();
    }
  );

  test("rejects malformed Stellar token addresses with 400", async () => {
    const payload = {
      gameCode: "ABCD12",
      tokenAddress: "not-a-stellar-address",
      wagerAmount: 10,
    };
    const response = await request(app)
      .post("/api/escrow/create")
      .set(signedHeaders("POST", "/api/escrow/create", payload))
      .send(payload);

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/tokenAddress/i);
    expect(escrowService.createMatch).not.toHaveBeenCalled();
  });

  test.each(["AB", "A".repeat(33), "bad code", "bad/code"])(
    "rejects invalid join gameCode %p with 400",
    async (gameCode) => {
      const payload = { gameCode };
      const response = await request(app)
        .post("/api/escrow/join")
        .set(signedHeaders("POST", "/api/escrow/join", payload))
        .send(payload);

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(escrowService.joinMatch).not.toHaveBeenCalled();
    }
  );

  test("rejects invalid gameCode path parameters on GET with 400", async () => {
    const response = await request(app).get("/api/escrow/bad%20code");

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(escrowService.getMatch).not.toHaveBeenCalled();
  });

  test("allows a valid authenticated create request", async () => {
    escrowService.createMatch.mockResolvedValueOnce({
      hash: "tx-create",
      ledger: 42,
      status: "SUCCESS",
    });
    const payload = {
      gameCode: "GAME_12-a",
      tokenAddress: VALID_TOKEN_ADDRESS,
      wagerAmount: "12.5",
    };

    const response = await request(app)
      .post("/api/escrow/create")
      .set(signedHeaders("POST", "/api/escrow/create", payload))
      .send(payload);

    expect(response.status).toBe(200);
    expect(escrowService.createMatch).toHaveBeenCalledWith(
      "GAME_12-a",
      VALID_TOKEN_ADDRESS,
      "12.5"
    );
    expect(response.body).toEqual({
      success: true,
      txHash: "tx-create",
      ledger: 42,
      status: "SUCCESS",
    });
  });

  test("allows a valid authenticated join request", async () => {
    escrowService.joinMatch.mockResolvedValueOnce({ hash: "tx-join", ledger: 43 });
    const payload = { gameCode: "ABCD12" };

    const response = await request(app)
      .post("/api/escrow/join")
      .set(signedHeaders("POST", "/api/escrow/join", payload))
      .send(payload);

    expect(response.status).toBe(200);
    expect(escrowService.joinMatch).toHaveBeenCalledWith("ABCD12");
    expect(response.body).toEqual({
      success: true,
      txHash: "tx-join",
      ledger: 43,
    });
  });

  test("returns valid escrow match data for a valid gameCode", async () => {
    escrowService.getMatch.mockResolvedValueOnce({ gameCode: "ABCD12", status: 1 });

    const response = await request(app).get("/api/escrow/ABCD12");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: { gameCode: "ABCD12", status: 1 },
    });
  });

  test("hides internal RPC error details through the global error handler", async () => {
    escrowService.createMatch.mockRejectedValueOnce(
      new Error("RPC failed at https://secret-rpc.example/token-123")
    );
    const payload = {
      gameCode: "ABCD12",
      tokenAddress: VALID_TOKEN_ADDRESS,
      wagerAmount: 10,
    };

    const response = await request(app)
      .post("/api/escrow/create")
      .set(signedHeaders("POST", "/api/escrow/create", payload))
      .send(payload);

    expect(response.status).toBe(500);
    expect(response.body.error).toBe("Internal server error");
    expect(JSON.stringify(response.body)).not.toContain("secret-rpc.example");
    expect(JSON.stringify(response.body)).not.toContain("token-123");
  });
});
