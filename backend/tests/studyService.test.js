const express = require("express");
const request = require("supertest");
const {
	StudyService,
	sanitizeStudyText,
	MAX_CHAPTERS_PER_STUDY,
	MAX_PGN_BYTES,
} = require("../services/studyService");

function createInMemoryStudyDb() {
	const studies = new Map();
	const chapters = new Map();
	let seq = 1;

	return {
		studies,
		chapters,
		from(table) {
			const filters = {};
			let orderCol = null;
			let orderAsc = true;
			let rangeBounds = null;
			let pendingInsert = null;
			let pendingUpdate = null;
			let pendingDelete = false;

			const execute = async () => {
				if (table === "chess_studies") {
					if (pendingInsert) {
						const row = { id: `study-${seq++}`, ...pendingInsert };
						studies.set(row.id, row);
						return { data: row, error: null };
					}
					let rows = Array.from(studies.values()).filter((r) => {
						if (filters.id && r.id !== filters.id) return false;
						if (filters.visibility && r.visibility !== filters.visibility) return false;
						if (filters.owner_wallet && r.owner_wallet !== filters.owner_wallet) return false;
						return true;
					});
					if (pendingUpdate) {
						rows = rows.map((r) => {
							const updated = { ...r, ...pendingUpdate };
							studies.set(r.id, updated);
							return updated;
						});
						return { data: rows[0] || null, error: null };
					}
					if (pendingDelete) {
						for (const r of rows) studies.delete(r.id);
						return { data: null, error: null };
					}
					if (rangeBounds) rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
					return { data: rows, error: null };
				}

				if (table === "study_chapters") {
					if (pendingInsert) {
						const row = { id: `chap-${seq++}`, ...pendingInsert };
						chapters.set(row.id, row);
						return { data: row, error: null };
					}
					let rows = Array.from(chapters.values()).filter((r) => {
						if (filters.id && r.id !== filters.id) return false;
						if (filters.study_id && r.study_id !== filters.study_id) return false;
						return true;
					});
					if (pendingUpdate) {
						rows = rows.map((r) => {
							const updated = { ...r, ...pendingUpdate };
							chapters.set(r.id, updated);
							return updated;
						});
						return { data: rows[0] || null, error: null };
					}
					if (pendingDelete) {
						for (const r of rows) chapters.delete(r.id);
						return { data: null, error: null };
					}
					if (orderCol) {
						rows.sort((a, b) => (orderAsc ? a[orderCol] - b[orderCol] : b[orderCol] - a[orderCol]));
					}
					return { data: rows, error: null };
				}
				return { data: [], error: null };
			};

			const query = {
				select: () => query,
				insert: (payload) => {
					pendingInsert = payload;
					return query;
				},
				update: (patch) => {
					pendingUpdate = patch;
					return query;
				},
				delete: () => {
					pendingDelete = true;
					return query;
				},
				eq: (col, val) => {
					filters[col] = val;
					return query;
				},
				contains: () => query,
				order: (col, opts = {}) => {
					orderCol = col;
					orderAsc = opts.ascending !== false;
					return query;
				},
				range: (from, to) => {
					rangeBounds = [from, to];
					return query;
				},
				single: async () => {
					const res = await execute();
					return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
				},
				maybeSingle: async () => {
					const res = await execute();
					return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
				},
				then: (resolve, reject) => execute().then(resolve, reject),
			};
			return query;
		},
	};
}

describe("Chess Study & Chapter Service (#836)", () => {
	test("sanitizes XSS payloads from chapter notes and study titles", () => {
		const cleaned = sanitizeStudyText('<script>alert(1)</script><b>Good</b> move onclick=evil()');
		expect(cleaned).not.toContain("<script>");
		expect(cleaned).not.toContain("<b>");
		expect(cleaned).not.toContain("onclick=");
		expect(cleaned).toContain("Good move");
	});

	test("enforces private study isolation and owner-only write authorization", async () => {
		const db = createInMemoryStudyDb();
		const service = new StudyService({ db });

		const study = await service.createStudy("GALICE", {
			title: "Sicilian Najdorf",
			visibility: "private",
		});

		await expect(service.getStudyById(study.id, "GBOB")).rejects.toMatchObject({ statusCode: 403 });
		await expect(service.updateStudy(study.id, "GBOB", { title: "Hacked" })).rejects.toMatchObject({ statusCode: 403 });
		await expect(service.addChapter(study.id, "GBOB", { title: "Ch 1" })).rejects.toMatchObject({ statusCode: 403 });
		await expect(service.deleteStudy(study.id, "GBOB")).rejects.toMatchObject({ statusCode: 403 });

		const fetched = await service.getStudyById(study.id, "GALICE");
		expect(fetched.title).toBe("Sicilian Najdorf");
	});

	test("imports multi-game PGN into chapters and enforces 32-chapter cap and 256KB limit", async () => {
		const db = createInMemoryStudyDb();
		const service = new StudyService({ db });
		const study = await service.createStudy("GALICE", { title: "Repertoire", visibility: "public" });

		const multiPgn = [
			'[Event "Game 1"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
			'[Event "Game 2"]\n[White "Carol"]\n[Black "Dave"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 e6 0-1',
		].join("\n\n");

		const imported = await service.importPgnIntoStudy(study.id, "GALICE", multiPgn);
		expect(imported).toHaveLength(2);
		expect(imported[0].title).toBe("Game 1");
		expect(imported[1].title).toBe("Game 2");

		const oversized = "1. e4 e5 ".repeat(Math.ceil(MAX_PGN_BYTES / 8));
		await expect(service.importPgnIntoStudy(study.id, "GALICE", oversized)).rejects.toMatchObject({ statusCode: 413 });

		// Fill remaining 30 chapters up to cap 32, then 33rd must fail
		for (let i = 2; i < MAX_CHAPTERS_PER_STUDY; i++) {
			await service.addChapter(study.id, "GALICE", { title: `Chapter ${i + 1}` });
		}
		await expect(service.addChapter(study.id, "GALICE", { title: "Overflow" })).rejects.toMatchObject({
			statusCode: 400,
		});
	});

	test("lists a wallet's own studies while restricting other viewers to public ones", async () => {
		const db = createInMemoryStudyDb();
		const service = new StudyService({ db });

		await service.createStudy("GALICE", { title: "Private Repertoire", visibility: "private" });
		await service.createStudy("GALICE", { title: "Public Lesson", visibility: "public" });
		await service.createStudy("GBOB", { title: "Bob Public", visibility: "public" });
		await service.createStudy("GBOB", { title: "Bob Private", visibility: "private" });

		const own = await service.listPublicStudies({
			ownerWallet: "GALICE",
			viewerWallet: "GALICE",
		});
		expect(own.map((study) => study.title).sort()).toEqual(["Private Repertoire", "Public Lesson"]);

		const otherViewer = await service.listPublicStudies({
			ownerWallet: "GALICE",
			viewerWallet: "GBOB",
		});
		expect(otherViewer.map((study) => study.title)).toEqual(["Public Lesson"]);

		const anonymous = await service.listPublicStudies({ ownerWallet: "GALICE" });
		expect(anonymous.map((study) => study.title)).toEqual(["Public Lesson"]);
	});
});
