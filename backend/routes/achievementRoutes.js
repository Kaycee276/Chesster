const express = require("express");
const router = express.Router();
const achievementService = require("../services/achievementService");

router.get("/achievements", (_req, res) => {
	return res.json({
		success: true,
		data: achievementService.getCatalog(),
	});
});

router.get("/users/:address/achievements", async (req, res) => {
	try {
		const address = String(req.params.address || "").trim();
		if (!address) {
			return res.status(400).json({ success: false, error: "address is required" });
		}
		const result = await achievementService.getPlayerAchievements(address);
		return res.json({ success: true, data: result });
	} catch (error) {
		return res.status(500).json({ success: false, error: error.message });
	}
});

module.exports = router;
