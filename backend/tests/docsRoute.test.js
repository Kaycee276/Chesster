const fs = require("fs");
const path = require("path");
const request = require("supertest");
const YAML = require("js-yaml");
const { app } = require("../server");

const specPath = path.join(__dirname, "../docs/openapi.yaml");
const spec = YAML.load(fs.readFileSync(specPath, "utf8"));

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

function collectRefs(node, refs = new Set()) {
	if (Array.isArray(node)) {
		node.forEach((item) => collectRefs(item, refs));
	} else if (node && typeof node === "object") {
		for (const [key, value] of Object.entries(node)) {
			if (key === "$ref" && typeof value === "string") refs.add(value);
			else collectRefs(value, refs);
		}
	}
	return refs;
}

function resolveRef(ref) {
	return ref
		.replace(/^#\//, "")
		.split("/")
		.reduce((node, key) => (node === undefined ? undefined : node[key]), spec);
}

/** Lists "METHOD /path" entries registered on an Express router, in OpenAPI path syntax. */
function routerOperations(router, prefix) {
	const operations = [];
	for (const layer of router.stack) {
		if (!layer.route) continue;
		const openApiPath = `${prefix}${layer.route.path}`.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
		for (const method of Object.keys(layer.route.methods)) {
			if (HTTP_METHODS.includes(method)) operations.push(`${method.toUpperCase()} ${openApiPath}`);
		}
	}
	return operations;
}

function documentedOperations() {
	const documented = new Set();
	for (const [route, item] of Object.entries(spec.paths)) {
		for (const method of HTTP_METHODS) {
			if (item[method]) documented.add(`${method.toUpperCase()} ${route}`);
		}
	}
	return documented;
}

describe("API documentation route", () => {
	test("serves interactive Swagger UI from the OpenAPI specification", async () => {
		const response = await request(app).get("/api/docs/");

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
		expect(response.text).toContain("swagger-ui");
		expect(response.text).toContain("Chesster Platform REST API");
	});
});

describe("OpenAPI specification", () => {
	test("is an OpenAPI 3.1 document with required top-level sections", () => {
		expect(spec.openapi).toMatch(/^3\.1\./);
		expect(spec.info.title).toBe("Chesster Platform REST API");
		expect(spec.paths).toBeDefined();
		expect(spec.components).toBeDefined();
	});

	test("declares BearerAuth, StellarSignatureAuth and CoordinatorSignatureAuth security schemes", () => {
		const schemes = spec.components.securitySchemes;
		expect(schemes.BearerAuth).toMatchObject({ type: "http", scheme: "bearer", bearerFormat: "JWT" });
		expect(schemes.StellarSignatureAuth).toMatchObject({ type: "apiKey", in: "header", name: "X-Signature" });
		expect(schemes.CoordinatorSignatureAuth).toMatchObject({
			type: "apiKey",
			in: "header",
			name: "X-Chesster-Signature",
		});
	});

	test("every $ref resolves to a defined component", () => {
		const unresolved = [...collectRefs(spec)].filter((ref) => resolveRef(ref) === undefined);
		expect(unresolved).toEqual([]);
	});

	test("every referenced security scheme is defined", () => {
		const defined = Object.keys(spec.components.securitySchemes);
		const used = new Set();
		for (const item of Object.values(spec.paths)) {
			for (const method of HTTP_METHODS) {
				(item[method]?.security || []).forEach((req) => Object.keys(req).forEach((name) => used.add(name)));
			}
		}
		expect([...used].filter((name) => !defined.includes(name))).toEqual([]);
	});

	test("operationIds are unique", () => {
		const ids = [];
		for (const item of Object.values(spec.paths)) {
			for (const method of HTTP_METHODS) {
				if (item[method]?.operationId) ids.push(item[method].operationId);
			}
		}
		expect(new Set(ids).size).toBe(ids.length);
	});

	test("path template parameters are declared for every operation", () => {
		const missing = [];
		for (const [route, item] of Object.entries(spec.paths)) {
			const templated = [...route.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
			for (const method of HTTP_METHODS) {
				const operation = item[method];
				if (!operation) continue;
				const declared = [...(item.parameters || []), ...(operation.parameters || [])]
					.map((param) => (param.$ref ? resolveRef(param.$ref) : param))
					.filter((param) => param.in === "path")
					.map((param) => param.name);
				for (const name of templated) {
					if (!declared.includes(name)) missing.push(`${method.toUpperCase()} ${route} :${name}`);
				}
			}
		}
		expect(missing).toEqual([]);
	});

	test.each([
		["escrow", "../routes/escrowRoutes", "/escrow"],
		["tournament", "../routes/tournamentRoutes", ""],
		["puzzle", "../routes/puzzleRoutes", "/puzzles"],
	])("documents every %s route", (_name, routerModule, prefix) => {
		const router = require(routerModule);
		const documented = documentedOperations();
		const undocumented = routerOperations(router, prefix).filter((op) => !documented.has(op));
		expect(undocumented).toEqual([]);
	});

	test("documents 200, 400, 401 and 404 responses on the escrow mutation and lookup endpoints", () => {
		const refund = spec.paths["/escrow/refund"].post.responses;
		expect(Object.keys(refund)).toEqual(expect.arrayContaining(["200", "400", "401", "404"]));
		const lookup = spec.paths["/escrow/{gameCode}/dispute"].get.responses;
		expect(Object.keys(lookup)).toEqual(expect.arrayContaining(["200", "400", "404"]));
	});
});
