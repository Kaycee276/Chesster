import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import StudyViewerPage from "../StudyViewerPage";
import { useWalletStore } from "../../store/walletStore";
import { useToastStore } from "../../store/toastStore";
import * as studyApi from "../../api/studyApi";
import type { StudyChapter, StudyDetail } from "../../api/studyApi";

vi.mock("../../api/studyApi", () => ({
	getStudy: vi.fn(),
	updateChapter: vi.fn(),
	updateStudy: vi.fn(),
	deleteStudy: vi.fn(),
	deleteChapter: vi.fn(),
	reorderChapters: vi.fn(),
	addChapter: vi.fn(),
	createStudy: vi.fn(),
	importPgn: vi.fn(),
	listStudies: vi.fn(),
}));

vi.mock("../../hooks/useStockfishEvaluation", () => ({
	useStockfishEvaluation: vi.fn(() => ({
		status: "ready",
		evaluation: null,
		variations: [],
	})),
}));

const DEFAULT_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const OWNER = "GOWNERADDRESS";
const VIEWER = "GVIEWERADDRESS";

const chapterOne: StudyChapter = {
	id: "chap-1",
	study_id: "study-1",
	title: "Main line",
	initial_fen: DEFAULT_FEN,
	pgn: "e4 e5 Nf3 Nc6",
	notes: "Chapter one notes",
	orientation: "white",
	annotations: { "-1": { comment: "Start comment" } },
	order_index: 0,
	created_at: "2026-01-01T00:00:00.000Z",
	updated_at: "2026-01-01T00:00:00.000Z",
};

const chapterTwo: StudyChapter = {
	id: "chap-2",
	study_id: "study-1",
	title: "Dragon",
	initial_fen: DEFAULT_FEN,
	pgn: "d4 d5 c4 e6",
	notes: "Chapter two notes",
	orientation: "white",
	annotations: {},
	order_index: 1,
	created_at: "2026-01-01T00:00:00.000Z",
	updated_at: "2026-01-01T00:00:00.000Z",
};

const study: StudyDetail = {
	id: "study-1",
	owner_wallet: OWNER,
	title: "Sicilian Najdorf",
	description: "Najdorf repertoire",
	visibility: "public",
	tags: ["opening"],
	created_at: "2026-01-01T00:00:00.000Z",
	updated_at: "2026-01-02T00:00:00.000Z",
	chapters: [chapterOne, chapterTwo],
};

function renderViewer() {
	return render(
		<MemoryRouter initialEntries={["/studies/study-1"]}>
			<Routes>
				<Route path="/studies/:studyId" element={<StudyViewerPage />} />
				<Route path="/studies" element={<div>Studies directory</div>} />
			</Routes>
		</MemoryRouter>,
	);
}

async function renderLoadedViewer() {
	const result = renderViewer();
	await screen.findByRole("heading", { name: "Sicilian Najdorf" });
	return result;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(studyApi.getStudy).mockResolvedValue(study);
	vi.mocked(studyApi.updateChapter).mockImplementation(async (_studyId, chapterId) =>
		chapterId === chapterOne.id ? chapterOne : chapterTwo,
	);
	useWalletStore.setState({ address: OWNER, isConnected: true });
	useToastStore.setState({ toasts: [] });
});

afterEach(() => {
	vi.useRealTimers();
	cleanup();
});

describe("StudyViewerPage (#849)", () => {
	it("switches between chapters and loads that chapter's moves and notes", async () => {
		await renderLoadedViewer();

		expect(screen.getByText("e4")).toBeInTheDocument();
		expect(screen.queryByText("d4")).not.toBeInTheDocument();
		expect(screen.getByLabelText("Chapter notes")).toHaveValue("Chapter one notes");

		fireEvent.click(screen.getByText("Dragon"));

		await waitFor(() => expect(screen.getByText("d4")).toBeInTheDocument());
		expect(screen.queryByText("e4")).not.toBeInTheDocument();
		expect(screen.getByLabelText("Chapter notes")).toHaveValue("Chapter two notes");
	});

	it("debounces move comment edits and autosaves them to the chapter", async () => {
		await renderLoadedViewer();
		vi.useFakeTimers();

		const commentBox = screen.getByLabelText("Comment for Starting position");
		fireEvent.change(commentBox, { target: { value: "Control d5" } });

		expect(screen.getByTestId("save-status")).toHaveTextContent("Unsaved changes");
		expect(studyApi.updateChapter).not.toHaveBeenCalled();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000);
		});

		expect(studyApi.updateChapter).toHaveBeenCalledTimes(1);
		expect(studyApi.updateChapter).toHaveBeenCalledWith(
			"study-1",
			"chap-1",
			expect.objectContaining({
				annotations: expect.objectContaining({
					"-1": expect.objectContaining({ comment: "Control d5" }),
				}),
			}),
		);
		expect(screen.getByTestId("save-status")).toHaveTextContent("All changes saved");
	});

	it("persists right-click board arrows for the current ply", async () => {
		await renderLoadedViewer();
		vi.useFakeTimers();
		const rectSpy = vi
			.spyOn(HTMLElement.prototype, "getBoundingClientRect")
			.mockReturnValue({
				x: 0,
				y: 0,
				left: 0,
				top: 0,
				right: 480,
				bottom: 480,
				width: 480,
				height: 480,
				toJSON: () => ({}),
			} as DOMRect);

		try {
			const e2 = screen.getByRole("button", { name: "e2" });
			const boardGrid = e2.parentElement;
			expect(boardGrid).not.toBeNull();

			fireEvent.mouseDown(e2, { button: 2, clientX: 270, clientY: 390 });
			fireEvent.mouseUp(boardGrid!, { button: 2, clientX: 270, clientY: 270 });

			expect(screen.getByTestId("arrow-6-4-4-4")).toBeInTheDocument();

			await act(async () => {
				await vi.advanceTimersByTimeAsync(1000);
			});

			expect(studyApi.updateChapter).toHaveBeenCalledWith(
				"study-1",
				"chap-1",
				expect.objectContaining({
					annotations: expect.objectContaining({
						"-1": expect.objectContaining({
							arrows: [{ from: [6, 4], to: [4, 4], color: "blue" }],
						}),
					}),
				}),
			);
		} finally {
			rectSpy.mockRestore();
		}
	});

	it("renders a clean read-only workspace for non-owners while allowing exploration", async () => {
		useWalletStore.setState({ address: VIEWER, isConnected: true });
		await renderLoadedViewer();

		expect(screen.getByText("Read only")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /add chapter/i })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /delete study/i })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /study settings/i })).not.toBeInTheDocument();
		expect(screen.queryByLabelText(/comment for/i)).not.toBeInTheDocument();
		expect(screen.queryByLabelText("Chapter notes")).not.toBeInTheDocument();
		expect(screen.getByText("Start comment")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /clone study/i })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /share/i })).toBeInTheDocument();

		const e2 = screen.getByRole("button", { name: "e2" });
		const e4 = screen.getByRole("button", { name: "e4" });
		expect(e2.textContent).toBe("♙");
		expect(e4.textContent).toBe("");

		fireEvent.click(e2);
		fireEvent.click(e4);

		expect(screen.getByRole("button", { name: "e4" }).textContent).toBe("♙");
		expect(screen.getByRole("button", { name: "e2" }).textContent).toBe("");
		expect(studyApi.updateChapter).not.toHaveBeenCalled();
	});
});
