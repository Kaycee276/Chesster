const supabase = require("../config/supabase");

const ACHIEVEMENT_CATALOG = [
	{
		key: "FIRST_BLOOD",
		title: "First Blood",
		description: "Win your first rated match.",
		category: "combat",
		tier: "bronze",
		xpReward: 50,
		events: ["game:completed"],
		evaluate: ({ isWinner, totalWins }) => Boolean(isWinner && Number(totalWins || 1) >= 1),
	},
	{
		key: "SMOTHERED_MATE",
		title: "Knight's Whisper",
		description: "Deliver checkmate with a Knight.",
		category: "combat",
		tier: "gold",
		xpReward: 250,
		events: ["game:completed"],
		evaluate: ({ finalMove, isWinner }) =>
			Boolean(isWinner && finalMove?.is_checkmate && String(finalMove?.piece || "").toLowerCase() === "n"),
	},
	{
		key: "GIANT_SLAYER",
		title: "Giant Slayer",
		description: "Defeat an opponent rated 200+ Elo points higher.",
		category: "combat",
		tier: "gold",
		xpReward: 300,
		events: ["game:completed"],
		evaluate: ({ isWinner, playerRating, opponentRating }) =>
			Boolean(
				isWinner &&
					Number.isFinite(Number(playerRating)) &&
					Number.isFinite(Number(opponentRating)) &&
					Number(opponentRating) - Number(playerRating) >= 200,
			),
	},
	{
		key: "SPEED_DEMON",
		title: "Speed Demon",
		description: "Win a Bullet game with more than 30 seconds remaining.",
		category: "combat",
		tier: "silver",
		xpReward: 150,
		events: ["game:completed"],
		evaluate: ({ isWinner, timeControl, remainingSeconds }) =>
			Boolean(isWinner && timeControl === "bullet" && Number(remainingSeconds || 0) > 30),
	},
	{
		key: "CENTURION",
		title: "Centurion",
		description: "Complete 100 rated games.",
		category: "combat",
		tier: "platinum",
		xpReward: 500,
		events: ["game:completed"],
		evaluate: ({ gamesPlayed }) => Number(gamesPlayed || 0) >= 100,
	},
	{
		key: "UNDEFEATED_STREAK",
		title: "Unstoppable",
		description: "Reach a 5-game rated win streak.",
		category: "combat",
		tier: "silver",
		xpReward: 175,
		events: ["game:completed"],
		evaluate: ({ isWinner, winStreak }) => Boolean(isWinner && Number(winStreak || 0) >= 5),
	},
	{
		key: "TACTICIAN_STREAK",
		title: "Tactician Streak",
		description: "Reach a 7-day daily puzzle solve streak.",
		category: "tactics",
		tier: "silver",
		xpReward: 200,
		events: ["puzzle:solved"],
		evaluate: ({ puzzleSolveStreak }) => Number(puzzleSolveStreak || 0) >= 7,
	},
	{
		key: "PUZZLE_MASTER",
		title: "Grand Tactician",
		description: "Solve 50 tactical puzzles.",
		category: "tactics",
		tier: "gold",
		xpReward: 300,
		events: ["puzzle:solved"],
		evaluate: ({ puzzlesSolved }) => Number(puzzlesSolved || 0) >= 50,
	},
	{
		key: "ENDGAME_SURGEON",
		title: "Endgame Surgeon",
		description: "Win a game lasting 60 or more moves.",
		category: "tactics",
		tier: "silver",
		xpReward: 125,
		events: ["game:completed"],
		evaluate: ({ isWinner, moveCount }) => Boolean(isWinner && Number(moveCount || 0) >= 60),
	},
	{
		key: "HIGH_ROLLER",
		title: "High Roller",
		description: "Win a wagered escrow match of 100 XLM or more.",
		category: "wager",
		tier: "gold",
		xpReward: 350,
		events: ["game:completed"],
		evaluate: ({ isWinner, wagerAmount }) => Boolean(isWinner && Number(wagerAmount || 0) >= 100),
	},
	{
		key: "TOURNAMENT_VICTOR",
		title: "Tournament Champion",
		description: "Win first place in an official tournament.",
		category: "tournament",
		tier: "platinum",
		xpReward: 600,
		events: ["tournament:completed"],
		evaluate: ({ placement }) => Number(placement) === 1,
	},
	{
		key: "SOCIAL_AMBASSADOR",
		title: "Community Ambassador",
		description: "Refer at least 3 active players to Chesster.",
		category: "social",
		tier: "bronze",
		xpReward: 100,
		events: ["referral:completed", "game:completed"],
		evaluate: ({ referralCount }) => Number(referralCount || 0) >= 3,
	},
];

class AchievementService {
	constructor({ db = supabase, io = null } = {}) {
		this.db = db;
		this.io = io;
	}

	getCatalog() {
		return ACHIEVEMENT_CATALOG.map(({ evaluate: _evaluate, ...meta }) => meta);
	}

	async evaluateAndUnlock(eventType, payload = {}) {
		const walletAddress =
			payload.walletAddress || payload.winnerAddress || payload.playerAddress || null;
		if (!walletAddress) return [];

		const matching = ACHIEVEMENT_CATALOG.filter(
			(item) => item.events.includes(eventType) && item.evaluate(payload),
		);
		if (matching.length === 0) return [];

		const newlyUnlocked = [];
		for (const item of matching) {
			const row = {
				wallet_address: walletAddress,
				achievement_key: item.key,
				source_game_id: payload.gameId || payload.sourceGameId || payload.game_id || null,
				metadata: { event_type: eventType },
				unlocked_at: new Date().toISOString(),
			};

			const { data, error } = await this.db
				.from("player_achievements")
				.upsert(row, {
					onConflict: "wallet_address,achievement_key",
					ignoreDuplicates: true,
				})
				.select()
				.maybeSingle();

			if (error) throw error;
			if (data) {
				const unlocked = {
					...data,
					title: item.title,
					category: item.category,
					tier: item.tier,
					xp_reward: item.xpReward,
				};
				newlyUnlocked.push(unlocked);
				if (this.io && typeof this.io.to === "function") {
					this.io.to(`user:${walletAddress}`).emit("achievement:unlocked", {
						walletAddress,
						achievement: unlocked,
					});
				}
			}
		}

		return newlyUnlocked;
	}

	async getPlayerAchievements(walletAddress) {
		const { data, error } = await this.db
			.from("player_achievements")
			.select("*")
			.eq("wallet_address", walletAddress)
			.order("unlocked_at", { ascending: false });
		if (error) throw error;

		const unlocked = (data || []).map((row) => {
			const definition = ACHIEVEMENT_CATALOG.find((item) => item.key === row.achievement_key);
			if (!definition) return row;
			return {
				...row,
				title: row.title || definition.title,
				category: row.category || definition.category,
				tier: row.tier || definition.tier,
				xp_reward: row.xp_reward ?? definition.xpReward,
			};
		});
		const totalAvailable = ACHIEVEMENT_CATALOG.length;
		const completionPercentage =
			totalAvailable > 0 ? Math.round((unlocked.length / totalAvailable) * 1000) / 10 : 0;

		return {
			walletAddress,
			unlocked,
			totalAvailable,
			completionPercentage,
		};
	}

	registerEventHandlers(bus) {
		if (!bus || typeof bus.subscribe !== "function") return [];
		const events = ["game:completed", "puzzle:solved", "tournament:completed"];
		return events.map((eventType) =>
			bus.subscribe(eventType, async (envelope) => {
				const payload = envelope?.payload ?? envelope ?? {};
				await this.evaluateAndUnlock(eventType, payload);
			}),
		);
	}
}

module.exports = new AchievementService();
module.exports.AchievementService = AchievementService;
module.exports.ACHIEVEMENT_CATALOG = ACHIEVEMENT_CATALOG;
