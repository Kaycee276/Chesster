const { z } = require("zod");
const studyService = require("../services/studyService");

const createStudySchema = z.object({
	title: z.string().min(1).max(120),
	description: z.string().max(2000).optional(),
	visibility: z.enum(["private", "unlisted", "public"]).optional(),
	tags: z.array(z.string().max(32)).max(10).optional(),
});

const updateStudySchema = createStudySchema.partial();

const chapterSchema = z.object({
	title: z.string().min(1).max(120).optional(),
	initialFen: z.string().max(120).optional(),
	pgn: z.string().max(50000).optional(),
	notes: z.string().max(5000).optional(),
	orientation: z.enum(["white", "black"]).optional(),
	annotations: z.record(z.any()).optional(),
});

class StudyController {
	async searchStudies(req, res) {
		try { return res.json({ success: true, data: await studyService.searchPublicStudies(req.query) }); }
		catch (err) { return res.status(err.statusCode || 500).json({ success: false, error: err.message }); }
	}

	async cloneStudy(req, res) {
		try { return res.status(201).json({ success: true, data: await studyService.cloneStudy(req.params.id, req.user.address) }); }
		catch (err) { return res.status(err.statusCode || 500).json({ success: false, error: err.message }); }
	}
	async listStudies(req, res) {
		try {
			const { limit, offset, tag, owner } = req.query;
			const studies = await studyService.listPublicStudies({
				limit,
				offset,
				tag,
				ownerWallet: owner,
				viewerWallet: req.user?.address || null,
			});
			return res.json({ success: true, data: studies });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async createStudy(req, res) {
		try {
			const parsed = createStudySchema.safeParse(req.body);
			if (!parsed.success) {
				return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message || "Invalid study payload" });
			}
			const study = await studyService.createStudy(req.user.address, parsed.data);
			return res.status(201).json({ success: true, data: study });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async getStudy(req, res) {
		try {
			const study = await studyService.getStudyById(req.params.id, req.user?.address || null);
			return res.json({ success: true, data: study });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async updateStudy(req, res) {
		try {
			const parsed = updateStudySchema.safeParse(req.body);
			if (!parsed.success) {
				return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message || "Invalid update payload" });
			}
			const study = await studyService.updateStudy(req.params.id, req.user.address, parsed.data);
			return res.json({ success: true, data: study });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async deleteStudy(req, res) {
		try {
			const result = await studyService.deleteStudy(req.params.id, req.user.address);
			return res.json({ success: true, data: result });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async addChapter(req, res) {
		try {
			const parsed = chapterSchema.safeParse(req.body);
			if (!parsed.success) {
				return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message || "Invalid chapter payload" });
			}
			const chapter = await studyService.addChapter(req.params.id, req.user.address, parsed.data);
			return res.status(201).json({ success: true, data: chapter });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async updateChapter(req, res) {
		try {
			const parsed = chapterSchema.safeParse(req.body);
			if (!parsed.success) {
				return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message || "Invalid chapter update" });
			}
			const chapter = await studyService.updateChapter(
				req.params.id,
				req.params.chapterId,
				req.user.address,
				parsed.data,
			);
			return res.json({ success: true, data: chapter });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async reorderChapters(req, res) {
		try {
			const chapters = await studyService.reorderChapters(
				req.params.id,
				req.user.address,
				req.body?.orderedIds,
			);
			return res.json({ success: true, data: chapters });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async deleteChapter(req, res) {
		try {
			const result = await studyService.deleteChapter(
				req.params.id,
				req.params.chapterId,
				req.user.address,
			);
			return res.json({ success: true, data: result });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}

	async importPgn(req, res) {
		try {
			const rawPgn = typeof req.body === "string" ? req.body : req.body?.pgn;
			const chapters = await studyService.importPgnIntoStudy(req.params.id, req.user.address, rawPgn);
			return res.status(201).json({ success: true, data: chapters });
		} catch (err) {
			return res.status(err.statusCode || 500).json({ success: false, error: err.message });
		}
	}
}

module.exports = new StudyController();
