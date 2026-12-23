const express = require("express");
const request = require("supertest");
const { sanitizeInput } = require("../middleware/sanitizeInput");

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(sanitizeInput);
  app.post("/", (req, res) => {
    const target = {};
    // A naive consumer merge must not be able to reach the prototype.
    Object.assign(target, req.body);
    res.json({
      body: req.body,
      prototypeReplaced: Object.getPrototypeOf(target) !== Object.prototype,
    });
  });
  return app;
}

// Sent as text so `__proto__` stays an own key, as it does on a real request.
const post = (json) => request(createApp()).post("/").set("Content-Type", "application/json").send(json);

describe("sanitizeInput middleware", () => {
  afterEach(() => {
    expect({}.polluted).toBeUndefined();
  });

  test.each([
    ["a top-level string", { note: "<script>alert(1)</script>" }],
    ["a nested object", { a: { b: { c: "<SCRIPT src=x></SCRIPT>" } } }],
    ["a nested array", { list: [["safe", { note: "</script>" }]] }],
  ])("rejects a script tag in %s", async (_label, payload) => {
    const response = await post(JSON.stringify(payload));

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  test("strips benign markup through nested arrays and objects", async () => {
    const response = await post(JSON.stringify({
      players: [{ name: " <b>Magnus</b> ", tags: ["<i>gm</i>"] }],
      count: 2,
      rated: true,
      note: null,
    }));

    expect(response.status).toBe(200);
    expect(response.body.body).toEqual({
      players: [{ name: "Magnus", tags: ["gm"] }],
      count: 2,
      rated: true,
      note: null,
    });
  });

  test.each(["__proto__", "constructor", "prototype"])("removes %s keys at any depth", async (key) => {
    const hostile = `"${key}":{"polluted":"yes"}`;
    const response = await post(`{${hostile},"nested":[{${hostile},"keep":1}]}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ body: { nested: [{ keep: 1 }] }, prototypeReplaced: false });
  });

  test("filters params and query objects too", () => {
    const req = {
      body: undefined,
      query: JSON.parse('{"__proto__":{"polluted":true},"page":"1"}'),
      params: { id: "<em>abc</em>" },
    };
    const next = jest.fn();

    sanitizeInput(req, {}, next);

    expect(Object.keys(req.query)).toEqual(["page"]);
    expect(req.params.id).toBe("abc");
    expect(next).toHaveBeenCalledWith();
  });

  test("forwards unexpected errors to the error handler", () => {
    const failure = new Error("getter failed");
    const body = {};
    Object.defineProperty(body, "value", { enumerable: true, get() { throw failure; } });
    const next = jest.fn();

    sanitizeInput({ body, query: {}, params: {} }, {}, next);

    expect(next).toHaveBeenCalledWith(failure);
  });
});
