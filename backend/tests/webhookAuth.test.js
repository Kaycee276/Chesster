const crypto = require("node:crypto");
const express = require("express");
const request = require("supertest");
const { webhookAuth, SIGNATURE_HEADER } = require("../middleware/webhookAuth");

const SECRET = "primary-test-secret";
const BODY = JSON.stringify({ event: "deposit.confirmed", amount: "100" });
const NOW_SECONDS = 1_800_000_000;
const ENV_KEYS = ["WEBHOOK_SECRET", "WEBHOOK_SECRET_PRIMARY", "WEBHOOK_SECRET_SECONDARY", "WEBHOOK_REPLAY_TOLERANCE_SECONDS"];

const hmac = (content, secret) => crypto.createHmac("sha256", secret).update(content).digest("hex");
const signBody = (body = BODY, secret = SECRET) => `sha256=${hmac(body, secret)}`;
const signAt = (timestamp, body = BODY, secret = SECRET) => `t=${timestamp},v1=${hmac(`${timestamp}.${body}`, secret)}`;

function send(signature, body = BODY, contentType = "application/json") {
  const app = express();
  app.post("/", webhookAuth, (req, res) => res.status(202).json({ body: req.body, raw: req.rawBody.toString("utf8") }));
  const pending = request(app).post("/").set("Content-Type", contentType);
  if (signature !== undefined) pending.set(SIGNATURE_HEADER, signature);
  return pending.send(body);
}

describe("webhookAuth middleware", () => {
  const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  let clock;

  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.WEBHOOK_SECRET = SECRET;
    clock = jest.spyOn(Date, "now").mockReturnValue(NOW_SECONDS * 1000);
  });

  afterEach(() => clock.mockRestore());

  afterAll(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function expectRejected(pending) {
    const response = await pending;
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ success: false, error: "Invalid webhook signature" });
  }

  test.each([
    ["body-only", () => signBody()],
    ["timestamped", () => signAt(NOW_SECONDS)],
  ])("accepts a valid %s HMAC and exposes the parsed payload", async (_label, signature) => {
    const response = await send(signature());

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ body: JSON.parse(BODY), raw: BODY });
  });

  test("rejects a missing signature header", () => expectRejected(send(undefined)));

  test("rejects a non-JSON content type", () => expectRejected(send(signBody(), BODY, "text/plain")));

  test.each([
    ["body-only", () => signBody()],
    ["timestamped", () => signAt(NOW_SECONDS)],
  ])("rejects a tampered body with a %s signature", (_label, signature) =>
    expectRejected(send(signature(), BODY.replace("100", "999"))));

  test("rejects a signature made with another secret", () => expectRejected(send(signAt(NOW_SECONDS, BODY, "other"))));

  test("rejects a timestamp that was altered after signing", () =>
    expectRejected(send(signAt(NOW_SECONDS - 10).replace(`t=${NOW_SECONDS - 10}`, `t=${NOW_SECONDS}`))));

  test.each([-300, 300])("accepts a timestamp %i seconds from now", async (offset) => {
    expect((await send(signAt(NOW_SECONDS + offset))).status).toBe(202);
  });

  test.each([-301, 301])("rejects a timestamp %i seconds from now", (offset) =>
    expectRejected(send(signAt(NOW_SECONDS + offset))));

  test("honours a configured replay window and ignores an invalid one", async () => {
    process.env.WEBHOOK_REPLAY_TOLERANCE_SECONDS = "30";
    await expectRejected(send(signAt(NOW_SECONDS - 31)));

    process.env.WEBHOOK_REPLAY_TOLERANCE_SECONDS = "-1";
    expect((await send(signAt(NOW_SECONDS - 31))).status).toBe(202);
  });

  test("accepts the secondary secret during key rotation", async () => {
    process.env.WEBHOOK_SECRET_SECONDARY = "next-secret";

    expect((await send(signAt(NOW_SECONDS, BODY, "next-secret"))).status).toBe(202);
  });

  test("fails closed when no secret is configured", async () => {
    delete process.env.WEBHOOK_SECRET;

    await expectRejected(send(signBody()));
  });

  test("returns 400 for an authentic but malformed payload", async () => {
    const response = await send(signBody("{oops"), "{oops");

    expect(response.status).toBe(400);
  });
});
