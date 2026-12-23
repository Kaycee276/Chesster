const express = require("express");
const router = express.Router();
const studyController = require("../controllers/studyController");
const { requireAuth, optionalAuth } = require("../middleware/authMiddleware");
const { createRateLimiter } = require("../middleware/rateLimiter");

const studyWriteLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	max: 30,
	message: "Too many study write requests, please slow down.",
});

router.get("/", optionalAuth, studyController.listStudies);
router.get("/search", optionalAuth, studyController.searchStudies);
router.post("/", requireAuth, studyWriteLimiter, studyController.createStudy);
router.get("/:id", optionalAuth, studyController.getStudy);
router.post("/:id/clone", requireAuth, studyWriteLimiter, studyController.cloneStudy);
router.patch("/:id", requireAuth, studyWriteLimiter, studyController.updateStudy);
router.delete("/:id", requireAuth, studyWriteLimiter, studyController.deleteStudy);
router.post("/:id/chapters", requireAuth, studyWriteLimiter, studyController.addChapter);
router.patch("/:id/chapters/:chapterId", requireAuth, studyWriteLimiter, studyController.updateChapter);
router.put("/:id/chapters/reorder", requireAuth, studyWriteLimiter, studyController.reorderChapters);
router.delete("/:id/chapters/:chapterId", requireAuth, studyWriteLimiter, studyController.deleteChapter);
router.post("/:id/import-pgn", requireAuth, studyWriteLimiter, studyController.importPgn);

module.exports = router;
