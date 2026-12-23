const express = require("express");
const request = require("supertest");
const { asyncLocalStorage, correlationMiddleware } = require("../middleware/correlationId");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function createApp() {
  const app = express();
  app.use(correlationMiddleware);
  app.get("/", async (req, res) => {
    // Yield so the assertion covers propagation across an async boundary.
    await new Promise((resolve) => setImmediate(resolve));
    res.json({
      id: req.id,
      correlationId: req.correlationId,
      stored: asyncLocalStorage.getStore()?.correlationId,
    });
  });
  return app;
}

describe("correlationMiddleware", () => {
  test.each(["X-Request-Id", "X-Correlation-Id"])("preserves an incoming %s", async (header) => {
    const response = await request(createApp()).get("/").set(header, "client-id-123");

    expect(response.body).toEqual({ id: "client-id-123", correlationId: "client-id-123", stored: "client-id-123" });
    expect(response.headers["x-request-id"]).toBe("client-id-123");
  });

  test("prefers X-Request-Id when both headers are sent", async () => {
    const response = await request(createApp())
      .get("/")
      .set("X-Request-Id", "request-id")
      .set("X-Correlation-Id", "correlation-id");

    expect(response.body.correlationId).toBe("request-id");
    expect(response.headers["x-request-id"]).toBe("request-id");
  });

  test("generates a UUID when no header is present and echoes it", async () => {
    const response = await request(createApp()).get("/");

    expect(response.body.correlationId).toMatch(UUID);
    expect(response.body.stored).toBe(response.body.correlationId);
    expect(response.headers["x-request-id"]).toBe(response.body.correlationId);
  });

  test("keeps concurrent requests isolated", async () => {
    const app = createApp();
    const ids = ["first", "second", "third"];

    const responses = await Promise.all(ids.map((id) => request(app).get("/").set("X-Request-Id", id)));

    expect(responses.map((response) => response.body.stored)).toEqual(ids);
    expect(asyncLocalStorage.getStore()).toBeUndefined();
  });
});
