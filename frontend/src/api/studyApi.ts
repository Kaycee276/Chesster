import { API_URL, fetchCsrfToken, getCsrfToken } from "./gameApi";
import { getAccessToken, refreshAccessToken } from "../services/walletService";
import type { AnnotationArrow, SquareHighlight } from "../types/chess";

export type StudyVisibility = "private" | "unlisted" | "public";
export type ChapterOrientation = "white" | "black";

/** Persisted notes and drawings for one ply, keyed by ply index ("-1" is the start). */
export interface PlyAnnotation {
	comment?: string;
	highlights?: SquareHighlight[];
	arrows?: AnnotationArrow[];
}

export type ChapterAnnotations = Record<string, PlyAnnotation>;

/** A study row as returned by the backend `chess_studies` table. */
export interface Study {
	id: string;
	owner_wallet: string;
	title: string;
	description: string;
	visibility: StudyVisibility;
	tags: string[];
	created_at: string;
	updated_at: string;
}

/** A chapter row as returned by the backend `study_chapters` table. */
export interface StudyChapter {
	id: string;
	study_id: string;
	title: string;
	initial_fen: string;
	pgn: string;
	notes: string;
	orientation: ChapterOrientation;
	annotations: ChapterAnnotations | null;
	order_index: number;
	created_at: string;
	updated_at: string;
}

export interface StudyDetail extends Study {
	chapters: StudyChapter[];
}

export interface ListStudiesParams {
	tag?: string;
	/** Restricts results to a wallet's studies; private rows only appear for that wallet. */
	owner?: string;
	limit?: number;
	offset?: number;
}

export interface CreateStudyInput {
	title: string;
	description?: string;
	visibility?: StudyVisibility;
	tags?: string[];
}

export type UpdateStudyInput = Partial<CreateStudyInput>;

export interface ChapterInput {
	title?: string;
	initialFen?: string;
	pgn?: string;
	notes?: string;
	orientation?: ChapterOrientation;
	annotations?: ChapterAnnotations;
}

interface ApiEnvelope<T> {
	success?: boolean;
	data?: T;
	error?: string;
}

function decodeCsrfToken(token: string): string {
	try {
		return decodeURIComponent(token);
	} catch {
		return token;
	}
}

async function buildHeaders(
	init: RequestInit,
	csrf: boolean,
	forceFreshCsrf = false,
): Promise<Headers> {
	const headers = new Headers(init.headers);
	if (init.body !== undefined && !headers.has("Content-Type")) {
		headers.set("Content-Type", "application/json");
	}
	const accessToken = getAccessToken();
	if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
	if (csrf) {
		const token = forceFreshCsrf ? await fetchCsrfToken() : await getCsrfToken();
		if (token) headers.set("X-XSRF-TOKEN", decodeCsrfToken(token));
	}
	return headers;
}

async function request<T>(path: string, init: RequestInit = {}, csrf = false): Promise<T> {
	const url = `${API_URL}${path}`;
	let response = await fetch(url, {
		...init,
		headers: await buildHeaders(init, csrf),
		credentials: "include",
	});

	if (response.status === 401 && getAccessToken() && (await refreshAccessToken())) {
		response = await fetch(url, {
			...init,
			headers: await buildHeaders(init, csrf),
			credentials: "include",
		});
	}

	// A stale double-submit token returns 403; retry once with a fresh token.
	if (csrf && response.status === 403) {
		response = await fetch(url, {
			...init,
			headers: await buildHeaders(init, csrf, true),
			credentials: "include",
		});
	}

	let payload: ApiEnvelope<T> | null = null;
	try {
		payload = (await response.json()) as ApiEnvelope<T>;
	} catch {
		payload = null;
	}

	if (!response.ok) {
		throw new Error(payload?.error || `Request failed with status ${response.status}`);
	}
	if (!payload || payload.success === false) {
		throw new Error(payload?.error || "Request failed");
	}
	return payload.data as T;
}

export function listStudies(params: ListStudiesParams = {}): Promise<Study[]> {
	const query = new URLSearchParams();
	if (params.tag) query.set("tag", params.tag);
	if (params.owner) query.set("owner", params.owner);
	if (params.limit !== undefined) query.set("limit", String(params.limit));
	if (params.offset !== undefined) query.set("offset", String(params.offset));
	const suffix = query.toString() ? `?${query.toString()}` : "";
	return request<Study[]>(`/studies${suffix}`);
}

export function getStudy(studyId: string): Promise<StudyDetail> {
	return request<StudyDetail>(`/studies/${encodeURIComponent(studyId)}`);
}

export function createStudy(input: CreateStudyInput): Promise<Study> {
	return request<Study>(
		"/studies",
		{ method: "POST", body: JSON.stringify(input) },
		true,
	);
}

export function updateStudy(studyId: string, input: UpdateStudyInput): Promise<Study> {
	return request<Study>(
		`/studies/${encodeURIComponent(studyId)}`,
		{ method: "PATCH", body: JSON.stringify(input) },
		true,
	);
}

export function deleteStudy(studyId: string): Promise<{ deleted: boolean; id: string }> {
	return request<{ deleted: boolean; id: string }>(
		`/studies/${encodeURIComponent(studyId)}`,
		{ method: "DELETE" },
		true,
	);
}

export function addChapter(studyId: string, input: ChapterInput): Promise<StudyChapter> {
	return request<StudyChapter>(
		`/studies/${encodeURIComponent(studyId)}/chapters`,
		{ method: "POST", body: JSON.stringify(input) },
		true,
	);
}

export function updateChapter(
	studyId: string,
	chapterId: string,
	input: ChapterInput,
): Promise<StudyChapter> {
	return request<StudyChapter>(
		`/studies/${encodeURIComponent(studyId)}/chapters/${encodeURIComponent(chapterId)}`,
		{ method: "PATCH", body: JSON.stringify(input) },
		true,
	);
}

export function deleteChapter(
	studyId: string,
	chapterId: string,
): Promise<{ deleted: boolean; id: string }> {
	return request<{ deleted: boolean; id: string }>(
		`/studies/${encodeURIComponent(studyId)}/chapters/${encodeURIComponent(chapterId)}`,
		{ method: "DELETE" },
		true,
	);
}

export function reorderChapters(studyId: string, orderedIds: string[]): Promise<StudyChapter[]> {
	return request<StudyChapter[]>(
		`/studies/${encodeURIComponent(studyId)}/chapters/reorder`,
		{ method: "PUT", body: JSON.stringify({ orderedIds }) },
		true,
	);
}

export function importPgn(studyId: string, pgn: string): Promise<StudyChapter[]> {
	return request<StudyChapter[]>(
		`/studies/${encodeURIComponent(studyId)}/import-pgn`,
		{ method: "POST", body: JSON.stringify({ pgn }) },
		true,
	);
}
