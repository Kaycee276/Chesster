import { describe, expect, it } from "vitest";
import { parseOverlayOptions } from "../overlayOptions";

describe("parseOverlayOptions", () => {
	it("returns safe defaults for empty query strings", () => {
		expect(parseOverlayOptions("")).toEqual({
			transparent: false,
			showEvaluation: false,
			showClocks: true,
			theme: "neon",
			color: null,
		});
		expect(parseOverlayOptions("?")).toEqual({
			transparent: false,
			showEvaluation: false,
			showClocks: true,
			theme: "neon",
			color: null,
		});
	});

	it("falls back to safe defaults for invalid theme and color params", () => {
		expect(parseOverlayOptions("?theme=invalid&color=green")).toEqual({
			transparent: false,
			showEvaluation: false,
			showClocks: true,
			theme: "neon",
			color: null,
		});
	});

	it("parses valid wood and glass themes and white/black colors", () => {
		expect(parseOverlayOptions("?theme=wood&color=white")).toEqual({
			transparent: false,
			showEvaluation: false,
			showClocks: true,
			theme: "wood",
			color: "white",
		});
		expect(parseOverlayOptions("?theme=glass&color=black")).toEqual({
			transparent: false,
			showEvaluation: false,
			showClocks: true,
			theme: "glass",
			color: "black",
		});
	});

	it("parses chroma=transparent, eval=true, and clocks=false", () => {
		expect(parseOverlayOptions("?chroma=transparent&eval=true&clocks=false")).toEqual({
			transparent: true,
			showEvaluation: true,
			showClocks: false,
			theme: "neon",
			color: null,
		});
	});

	it("treats non-matching boolean-like values conservatively", () => {
		expect(parseOverlayOptions("?chroma=opaque&eval=1&clocks=true")).toEqual({
			transparent: false,
			showEvaluation: false,
			showClocks: true,
			theme: "neon",
			color: null,
		});
	});
});
