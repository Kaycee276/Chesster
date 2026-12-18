import { describe, expect, it } from "vitest";
import { FIGURINES, formatMove, toFigurineNotation } from "../figurineNotation";

describe("toFigurineNotation", () => {
	it("converts all white and black piece letters to Unicode figurines", () => {
		expect(toFigurineNotation("Ke2", "w")).toBe(`${FIGURINES.w.K}e2`);
		expect(toFigurineNotation("Qxd4+", "w")).toBe(`${FIGURINES.w.Q}xd4+`);
		expect(toFigurineNotation("Rae1", "w")).toBe(`${FIGURINES.w.R}ae1`);
		expect(toFigurineNotation("Bxc6+", "w")).toBe(`${FIGURINES.w.B}xc6+`);
		expect(toFigurineNotation("Nf3", "w")).toBe(`${FIGURINES.w.N}f3`);

		expect(toFigurineNotation("Kf7", "b")).toBe(`${FIGURINES.b.K}f7`);
		expect(toFigurineNotation("Qh4#", "b")).toBe(`${FIGURINES.b.Q}h4#`);
		expect(toFigurineNotation("Rd8", "b")).toBe(`${FIGURINES.b.R}d8`);
		expect(toFigurineNotation("Bb4+", "b")).toBe(`${FIGURINES.b.B}b4+`);
		expect(toFigurineNotation("Nbd7", "b")).toBe(`${FIGURINES.b.N}bd7`);
	});

	it("leaves pawn moves, captures, promotions, and castling unchanged", () => {
		expect(toFigurineNotation("e4", "w")).toBe("e4");
		expect(toFigurineNotation("exd5", "w")).toBe("exd5");
		expect(toFigurineNotation("e8=Q#", "w")).toBe("e8=Q#");
		expect(toFigurineNotation("a8=N+", "w")).toBe("a8=N+");
		expect(toFigurineNotation("O-O", "w")).toBe("O-O");
		expect(toFigurineNotation("O-O-O", "b")).toBe("O-O-O");
	});

	it("returns empty or non-SAN strings unchanged", () => {
		expect(toFigurineNotation("", "w")).toBe("");
		expect(toFigurineNotation("123", "b")).toBe("123");
		expect(toFigurineNotation("n4", "w")).toBe("n4");
	});
});

describe("formatMove", () => {
	it("uses figurines only when useFigurine is true", () => {
		expect(formatMove("Nf3", "w", true)).toBe("♘f3");
		expect(formatMove("Nf3", "w", false)).toBe("Nf3");
		expect(formatMove("Qd5#", "b", true)).toBe("♛d5#");
		expect(formatMove("Qd5#", "b", false)).toBe("Qd5#");
	});
});
