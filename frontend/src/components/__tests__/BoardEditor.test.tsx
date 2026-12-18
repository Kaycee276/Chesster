import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import BoardEditor from "../BoardEditor";
import { POSITION_PRESETS } from "../../utils/boardPresets";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function fenValue(): string {
	return (screen.getByLabelText("FEN position") as HTMLInputElement).value;
}

function place(pieceTestId: string, row: number, col: number) {
	fireEvent.click(screen.getByTestId(pieceTestId));
	fireEvent.click(screen.getByTestId(`editor-square-${row}-${col}`));
}

describe("BoardEditor (#757)", () => {
	it("opens on the starting position and renders both palettes", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);

		expect(screen.getByRole("dialog", { name: "Board Editor" })).toBeInTheDocument();
		expect(fenValue()).toBe(START_FEN);
		expect(screen.getByTestId("editor-piece-K")).toBeInTheDocument();
		expect(screen.getByTestId("editor-piece-k")).toBeInTheDocument();
		expect(screen.getByText("Position is valid")).toBeInTheDocument();
	});

	it("places a palette piece on a square and updates the FEN", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);

		place("editor-piece-Q", 4, 4);

		expect(fenValue()).toContain("4Q3");
	});

	it("moves a piece by drag-and-drop", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);
		const data = new Map<string, string>();
		const dataTransfer = {
			setData: (key: string, value: string) => data.set(key, value),
			getData: (key: string) => data.get(key) ?? "",
			effectAllowed: "",
		};

		fireEvent.dragStart(screen.getByTestId("editor-piece-N"), { dataTransfer });
		fireEvent.drop(screen.getByTestId("editor-square-4-4"), { dataTransfer });

		expect(fenValue()).toContain("4N3");
	});

	it("updates turn, castling, en passant and halfmove fields", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);

		fireEvent.change(screen.getByLabelText("Side to move"), { target: { value: "black" } });
		fireEvent.click(screen.getByLabelText("White O-O"));
		fireEvent.change(screen.getByLabelText("En passant target square"), {
			target: { value: "e3" },
		});
		fireEvent.change(screen.getByLabelText("Halfmove clock"), { target: { value: "12" } });

		expect(fenValue()).toBe(
			"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b Qkq e3 12 1",
		);
	});

	it("validates an empty board and enables Apply for a legal custom position", () => {
		const onApply = vi.fn();
		render(<BoardEditor onApply={onApply} onClose={vi.fn()} />);

		fireEvent.click(screen.getByText("Clear Board"));
		expect(screen.getByRole("alert")).toHaveTextContent(/king/i);
		expect(screen.getByText("Apply Position")).toBeDisabled();

		place("editor-piece-K", 7, 4);
		place("editor-piece-k", 0, 4);

		expect(screen.getByText("Position is valid")).toBeInTheDocument();
		fireEvent.click(screen.getByText("Apply Position"));
		expect(onApply).toHaveBeenCalledWith("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
	});

	it("rejects pawns on the back ranks", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);

		place("editor-piece-P", 0, 0);

		expect(screen.getByRole("alert")).toHaveTextContent(/edge rows|rank 8/i);
		expect(screen.getByText("Apply Position")).toBeDisabled();
	});

	it("erases pieces with the eraser tool and the context menu", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);

		fireEvent.click(screen.getByLabelText("Eraser"));
		fireEvent.click(screen.getByTestId("editor-square-7-4"));
		expect(fenValue()).toContain("RNBQ1BNR");

		fireEvent.contextMenu(screen.getByTestId("editor-square-0-4"));
		expect(fenValue()).toMatch(/^rnbq1bnr\//);
	});

	it("resets back to the starting position", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);

		fireEvent.click(screen.getByText("Clear Board"));
		fireEvent.click(screen.getByText("Reset"));

		expect(fenValue()).toBe(START_FEN);
	});

	it("closes on Escape and backdrop click", () => {
		const onClose = vi.fn();
		const { rerender } = render(<BoardEditor onApply={vi.fn()} onClose={onClose} />);

		fireEvent.keyDown(window, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("presentation"));
		expect(onClose).toHaveBeenCalledTimes(2);

		rerender(<BoardEditor onApply={vi.fn()} onClose={onClose} />);
		expect(screen.getByRole("dialog", { name: "Board Editor" })).toBeInTheDocument();
	});
});

describe("BoardEditor presets and validation banner (#892)", () => {
	it("renders a preset chip for every standard position", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);
		for (const preset of POSITION_PRESETS) {
			expect(screen.getByTestId(`editor-preset-${preset.id}`)).toHaveTextContent(preset.label);
		}
		expect(screen.getByTestId("editor-preset-start")).toHaveAttribute("aria-pressed", "true");
	});

	it("loads the Sicilian Defense with its side to move and castling rights", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("editor-preset-sicilian"));

		expect(fenValue()).toBe("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1");
		expect(screen.getByTestId("editor-preset-sicilian")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByLabelText("White O-O")).toBeChecked();
		expect(screen.getByText("Position is valid")).toBeInTheDocument();
	});

	it("clears castling rights and switches side to move for endgame presets", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("editor-preset-philidor"));

		expect(fenValue().startsWith("3k4/7R/r7/3PK3/8/8/8/8 b - -")).toBe(true);
		expect(screen.getByLabelText("White O-O")).not.toBeChecked();
		expect(screen.getByLabelText("Black O-O-O")).not.toBeChecked();
		expect((screen.getByLabelText("Side to move") as HTMLSelectElement).value).toBe("black");
	});

	it("applies a preset position", () => {
		const onApply = vi.fn();
		render(<BoardEditor onApply={onApply} onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("editor-preset-lucena"));
		fireEvent.click(screen.getByText("Apply Position"));
		expect(onApply).toHaveBeenCalledWith(expect.stringMatching(/^1K1k4\/1P6\/8\/8\/8\/8\/r7\/4R3 w - -/));
	});

	it("every preset is a legal position", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);
		for (const preset of POSITION_PRESETS) {
			fireEvent.click(screen.getByTestId(`editor-preset-${preset.id}`));
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.getByText("Apply Position")).toBeEnabled();
		}
	});

	it("shows the exact validation reason in an alert banner and blocks Apply", () => {
		const onApply = vi.fn();
		render(<BoardEditor onApply={onApply} onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("editor-preset-king-pawn"));
		// Remove the black king: the position becomes illegal.
		fireEvent.contextMenu(screen.getByTestId("editor-square-3-4"));

		const banner = screen.getByTestId("board-editor-validation-banner");
		expect(banner).toHaveAttribute("role", "alert");
		expect(banner).toHaveTextContent(/king/i);
		const apply = screen.getByText("Apply Position");
		expect(apply).toBeDisabled();
		expect(apply).toHaveAttribute("aria-describedby", "board-editor-validation-error");
		fireEvent.click(apply);
		expect(onApply).not.toHaveBeenCalled();
		expect(screen.getByTestId("editor-preset-king-pawn")).toHaveAttribute("aria-pressed", "false");
	});

	it("flags pawns on the back rank", () => {
		render(<BoardEditor onApply={vi.fn()} onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("editor-preset-king-pawn"));
		place("editor-piece-P", 0, 0);
		expect(screen.getByRole("alert")).toHaveTextContent(/edge rows|rank 8|rank/i);
		expect(screen.getByText("Apply Position")).toBeDisabled();
	});
});
