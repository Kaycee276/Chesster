const supabase = require("../config/supabase");
const chessEngine = require("./chessEngine");
const pgnService = require("./pgnService");

const MAX_CHAPTERS_PER_STUDY = 32;
const MAX_PGN_BYTES = 256 * 1024; // 256 KB
const ALLOWED_VISIBILITIES = new Set(["private", "unlisted", "public"]);
const DEFAULT_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function sanitizeStudyText(value) {
	return String(value ?? "")
		.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
		.replace(/<[^>]*>/g, "")
		.replace(/\bon\w+\s*=/gi, "")
		.trim();
}

function makeError(message, statusCode) {
	const err = new Error(message);
	err.statusCode = statusCode;
	return err;
}

class StudyService {
	constructor({ db = supabase } = {}) {
		this.db = db;
	}

	async _getStudyRow(studyId) {
		const { data, error } = await this.db
			.from("chess_studies")
			.select("*")
			.eq("id", studyId)
			.maybeSingle();
		if (error) throw error;
		if (!data) throw makeError("Study not found", 404);
		return data;
	}

	_assertOwner(study, ownerWallet) {
		if (!ownerWallet || study.owner_wallet !== ownerWallet) {
			throw makeError("Forbidden: only the study owner can modify this study", 403);
		}
	}

	async createStudy(ownerWallet, { title, description = "", visibility = "private", tags = [] } = {}) {
		if (!ownerWallet) throw makeError("Owner wallet is required", 400);
		const cleanTitle = sanitizeStudyText(title);
		if (!cleanTitle) throw makeError("Study title is required", 400);

		const safeVisibility = ALLOWED_VISIBILITIES.has(visibility) ? visibility : "private";
		const cleanTags = Array.isArray(tags)
			? tags.map((t) => sanitizeStudyText(t)).filter(Boolean).slice(0, 10)
			: [];

		const payload = {
			owner_wallet: ownerWallet,
			title: cleanTitle,
			description: sanitizeStudyText(description),
			visibility: safeVisibility,
			tags: cleanTags,
			created_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
		};

		const { data, error } = await this.db
			.from("chess_studies")
			.insert(payload)
			.select()
			.single();
		if (error) throw error;
		return data;
	}

	async listPublicStudies({
		limit = 20,
		offset = 0,
		tag = null,
		ownerWallet = null,
		viewerWallet = null,
	} = {}) {
		const safeLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 20));
		const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
		const safeOwner =
			typeof ownerWallet === "string" && ownerWallet.trim() ? ownerWallet.trim() : null;

		let query = this.db
			.from("chess_studies")
			.select("*")
			.order("updated_at", { ascending: false })
			.range(safeOffset, safeOffset + safeLimit - 1);

		if (safeOwner) {
			query = query.eq("owner_wallet", safeOwner);
			if (safeOwner !== viewerWallet) {
				query = query.eq("visibility", "public");
			}
		} else {
			query = query.eq("visibility", "public");
		}

		if (tag) {
			query = query.contains("tags", [sanitizeStudyText(tag)]);
		}

		const { data, error } = await query;
		if (error) throw error;
		return data || [];
	}

	async searchPublicStudies({ q = "", tag = null, sort = "relevance", page = 1, limit = 20 } = {}) {
		const queryText = sanitizeStudyText(q).slice(0, 100);
		const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
		const safeLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 20));
		let query = this.db.from("chess_studies").select("*", { count: "exact" }).eq("visibility", "public");
		if (queryText) query = query.textSearch("search_vector", queryText, { type: "websearch" });
		if (tag) query = query.contains("tags", [sanitizeStudyText(tag)]);
		query = query.order(sort === "popular" ? "views_count" : "updated_at", { ascending: false })
			.range((safePage - 1) * safeLimit, safePage * safeLimit - 1);
		const { data, count, error } = await query;
		if (error) throw error;
		return { items: data || [], total: count || 0, page: safePage, limit: safeLimit };
	}

	async cloneStudy(studyId, requesterWallet) {
		if (!requesterWallet) throw makeError("Authentication required", 401);
		const source = await this._getStudyRow(studyId);
		if (source.visibility === "private" && source.owner_wallet !== requesterWallet) throw makeError("Study not found", 404);
		const chapters = await this._listChapters(studyId);
		const clone = await this.createStudy(requesterWallet, {
			title: `${source.title} (Fork)`, description: source.description || "", visibility: "private", tags: source.tags || [],
		});
		await this.db.from("chess_studies").update({ forked_from_id: source.id }).eq("id", clone.id);
		for (const chapter of chapters) {
			await this.addChapter(clone.id, requesterWallet, { title: chapter.title, initialFen: chapter.initial_fen, pgn: chapter.pgn, notes: chapter.notes, orientation: chapter.orientation, annotations: chapter.annotations });
		}
		return this.getStudyById(clone.id, requesterWallet);
	}

	async getStudyById(studyId, viewerWallet = null) {
		const study = await this._getStudyRow(studyId);
		if (study.visibility === "private" && study.owner_wallet !== viewerWallet) {
			throw makeError("Forbidden: this study is private", 403);
		}

		const { data: chapters, error } = await this.db
			.from("study_chapters")
			.select("*")
			.eq("study_id", studyId)
			.order("position", { ascending: true });
		if (error) throw error;

		return { ...study, chapters: chapters || [] };
	}

	async updateStudy(studyId, ownerWallet, patch = {}) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		const updates = { updated_at: new Date().toISOString() };
		if (patch.title !== undefined) {
			const cleanTitle = sanitizeStudyText(patch.title);
			if (!cleanTitle) throw makeError("Study title cannot be empty", 400);
			updates.title = cleanTitle;
		}
		if (patch.description !== undefined) {
			updates.description = sanitizeStudyText(patch.description);
		}
		if (patch.visibility !== undefined) {
			if (!ALLOWED_VISIBILITIES.has(patch.visibility)) {
				throw makeError("Invalid visibility value", 400);
			}
			updates.visibility = patch.visibility;
		}
		if (patch.tags !== undefined && Array.isArray(patch.tags)) {
			updates.tags = patch.tags.map((t) => sanitizeStudyText(t)).filter(Boolean).slice(0, 10);
		}

		const { data, error } = await this.db
			.from("chess_studies")
			.update(updates)
			.eq("id", studyId)
			.select()
			.single();
		if (error) throw error;
		return data;
	}

	async deleteStudy(studyId, ownerWallet) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		const { error } = await this.db
			.from("chess_studies")
			.delete()
			.eq("id", studyId);
		if (error) throw error;
		return { deleted: true, id: studyId };
	}

	async _listChapters(studyId) {
		const { data, error } = await this.db
			.from("study_chapters")
			.select("*")
			.eq("study_id", studyId)
			.order("position", { ascending: true });
		if (error) throw error;
		return data || [];
	}

	async addChapter(studyId, ownerWallet, chapterInput = {}) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		const existing = await this._listChapters(studyId);
		if (existing.length >= MAX_CHAPTERS_PER_STUDY) {
			throw makeError(`Study cannot exceed ${MAX_CHAPTERS_PER_STUDY} chapters`, 400);
		}
		const nextPosition =
			existing.reduce(
				(maxPosition, chapter) => Math.max(maxPosition, Number(chapter.position) || 0),
				-1,
			) + 1;

		const initialFen = chapterInput.initialFen || chapterInput.initial_fen || DEFAULT_FEN;
		if (!chessEngine.isValidFenStructure(initialFen)) {
			throw makeError("Invalid initial FEN for chapter", 400);
		}

		const payload = {
			study_id: studyId,
			title: sanitizeStudyText(chapterInput.title) || `Chapter ${existing.length + 1}`,
			initial_fen: initialFen,
			pgn: sanitizeStudyText(chapterInput.pgn || ""),
			notes: sanitizeStudyText(chapterInput.notes || ""),
			orientation: chapterInput.orientation === "black" ? "black" : "white",
			annotations: chapterInput.annotations || {},
			position: nextPosition,
			created_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
		};

		const { data, error } = await this.db
			.from("study_chapters")
			.insert(payload)
			.select()
			.single();
		if (error) throw error;
		return data;
	}

	async updateChapter(studyId, chapterId, ownerWallet, patch = {}) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		const updates = { updated_at: new Date().toISOString() };
		if (patch.title !== undefined) updates.title = sanitizeStudyText(patch.title);
		if (patch.notes !== undefined) updates.notes = sanitizeStudyText(patch.notes);
		if (patch.pgn !== undefined) updates.pgn = sanitizeStudyText(patch.pgn);
		if (patch.orientation !== undefined) {
			updates.orientation = patch.orientation === "black" ? "black" : "white";
		}
		if (patch.annotations !== undefined) updates.annotations = patch.annotations;
		if (patch.initialFen !== undefined || patch.initial_fen !== undefined) {
			const nextFen = patch.initialFen ?? patch.initial_fen;
			if (!chessEngine.isValidFenStructure(nextFen)) {
				throw makeError("Invalid initial FEN for chapter", 400);
			}
			updates.initial_fen = nextFen;
		}

		const { data, error } = await this.db
			.from("study_chapters")
			.update(updates)
			.eq("id", chapterId)
			.eq("study_id", studyId)
			.select()
			.maybeSingle();
		if (error) throw error;
		if (!data) throw makeError("Chapter not found", 404);
		return data;
	}

	async reorderChapters(studyId, ownerWallet, orderedIds = []) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
			throw makeError("orderedIds array is required", 400);
		}

		const existing = await this._listChapters(studyId);
		const temporaryOffset =
			existing.reduce(
				(maxPosition, chapter) => Math.max(maxPosition, Number(chapter.position) || 0),
				-1,
			) + 1;

		for (let i = 0; i < orderedIds.length; i++) {
			const { error } = await this.db
				.from("study_chapters")
				.update({ position: temporaryOffset + i, updated_at: new Date().toISOString() })
				.eq("id", orderedIds[i])
				.eq("study_id", studyId);
			if (error) throw error;
		}

		for (let i = 0; i < orderedIds.length; i++) {
			const { error } = await this.db
				.from("study_chapters")
				.update({ position: i, updated_at: new Date().toISOString() })
				.eq("id", orderedIds[i])
				.eq("study_id", studyId);
			if (error) throw error;
		}

		return await this._listChapters(studyId);
	}

	async deleteChapter(studyId, chapterId, ownerWallet) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		const { error } = await this.db
			.from("study_chapters")
			.delete()
			.eq("id", chapterId)
			.eq("study_id", studyId);
		if (error) throw error;
		return { deleted: true, id: chapterId };
	}

	async importPgnIntoStudy(studyId, ownerWallet, rawPgn) {
		const study = await this._getStudyRow(studyId);
		this._assertOwner(study, ownerWallet);

		if (!rawPgn || typeof rawPgn !== "string" || !rawPgn.trim()) {
			throw makeError("PGN text is required", 400);
		}
		if (Buffer.byteLength(rawPgn, "utf8") > MAX_PGN_BYTES) {
			throw makeError(`PGN import exceeds maximum size of ${MAX_PGN_BYTES} bytes`, 413);
		}

		const existing = await this._listChapters(studyId);
		const remainingSlots = MAX_CHAPTERS_PER_STUDY - existing.length;
		if (remainingSlots <= 0) {
			throw makeError(`Study cannot exceed ${MAX_CHAPTERS_PER_STUDY} chapters`, 400);
		}

		const parsedGames = [];
		for await (const game of pgnService.parsePgnStream(rawPgn)) {
			parsedGames.push(game);
			if (parsedGames.length > remainingSlots) {
				throw makeError(
					`Import would exceed maximum of ${MAX_CHAPTERS_PER_STUDY} chapters per study`,
					400,
				);
			}
		}

		if (parsedGames.length === 0) {
			throw makeError("No valid PGN games found in upload", 400);
		}

		const createdChapters = [];
		for (let i = 0; i < parsedGames.length; i++) {
			const g = parsedGames[i];
			const white = sanitizeStudyText(g.headers?.White || "White");
			const black = sanitizeStudyText(g.headers?.Black || "Black");
			const title = sanitizeStudyText(g.headers?.Event) || `${white} vs ${black}`;
			const pgnMoves = (g.moves || []).map((m) => m.san).join(" ");

			const chapter = await this.addChapter(studyId, ownerWallet, {
				title,
				initialFen: DEFAULT_FEN,
				pgn: pgnMoves,
				notes: sanitizeStudyText(g.headers?.Result ? `Result: ${g.headers.Result}` : ""),
			});
			createdChapters.push(chapter);
		}

		return createdChapters;
	}
}

module.exports = new StudyService();
module.exports.StudyService = StudyService;
module.exports.sanitizeStudyText = sanitizeStudyText;
module.exports.MAX_CHAPTERS_PER_STUDY = MAX_CHAPTERS_PER_STUDY;
module.exports.MAX_PGN_BYTES = MAX_PGN_BYTES;
