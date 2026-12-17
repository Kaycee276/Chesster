const express = require('express');
const router = express.Router();
const gameController = require('../controllers/gameController');
const { createRateLimiter } = require('../middleware/rateLimiter');
const {
	enforceGeoCompliance,
	enforceExistingGameGeoCompliance,
} = require('../middleware/geoIpMiddleware');
const { requireAuth } = require('../middleware/authMiddleware');
const { detectTorAndProxy } = require('../middlewares/proxyDetection');

/**
 * IP Rate limiter for match creation (Issue #151).
 * Restricts match creation to 5 matches per IP per hour to prevent lobby flooding
 * and denial-of-service through empty games.
 */
const matchCreationLimiter = createRateLimiter({
	windowMs: 60 * 60 * 1000,
	max: 5,
	message: 'Too many matches created from this IP, please try again after an hour.',
});

// Export limiter instance for unit test state resetting
router.matchCreationLimiter = matchCreationLimiter;

/**
 * @openapi
 * /api/games:
 *   post:
 *     summary: Create a new game match
 *     description: Creates a new chess match with optional crypto wager. Rate limited to 5 matches per IP per hour.
 *     tags: [Games]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreateGameRequest'
 *     responses:
 *       201:
 *         description: Game created successfully
 *       400:
 *         description: Invalid input or wager amount
 *       429:
 *         description: Rate limit exceeded
 */
router.post('/games', enforceGeoCompliance, detectTorAndProxy(), matchCreationLimiter, gameController.createGame);

/**
 * @openapi
 * /api/time-controls:
 *   get:
 *     summary: Get supported time controls
 *     tags: [Time Controls]
 *     responses:
 *       200:
 *         description: List of available time presets
 */
router.get('/time-controls', gameController.getTimeControls);

/**
 * @openapi
 * /api/leaderboard:
 *   get:
 *     summary: Get global player rankings
 *     tags: [Leaderboard]
 *     parameters:
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *           enum: [all, bullet, blitz, rapid]
 *         description: Filter leaderboard by time control
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           default: 0
 *     responses:
 *       200:
 *         description: Ranked list of players
 */
router.get('/leaderboard', gameController.getLeaderboard);

/**
 * @openapi
 * /api/analytics/volume-24h:
 *   get:
 *     summary: Rolling 24-hour wager volume by asset
 *     description: Returns match count, unique players, total and average wager per token asset for the trailing 24 hours. Cached for 5 minutes.
 *     tags: [Analytics]
 *     responses:
 *       200:
 *         description: Aggregated volume per asset
 *       500:
 *         description: Failed to compute volume
 */
router.get('/analytics/volume-24h', gameController.getRolling24HourVolume);

/**
 * @openapi
 * /api/games/pending:
 *   get:
 *     summary: Get pending open games in lobby
 *     tags: [Games]
 *     responses:
 *       200:
 *         description: List of pending games awaiting opponent
 */
router.get('/games/pending', gameController.getPendingGames);

/**
 * @openapi
 * /api/games/{gameCode}/cancel:
 *   post:
 *     summary: Cancel an open lobby challenge created by the player
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [playerAddress]
 *             properties:
 *               playerAddress:
 *                 type: string
 *     responses:
 *       200:
 *         description: Challenge cancelled
 *       403:
 *         description: Caller did not create the challenge
 *       404:
 *         description: Challenge not found
 *       409:
 *         description: Challenge is no longer waiting
 */
router.post('/games/:gameCode/cancel', detectTorAndProxy(), gameController.cancelPendingGame);

/**
 * @openapi
 * /api/games/h2h:
 *   get:
 *     summary: Get head-to-head rivalry statistics between two players
 *     tags: [Games]
 *     parameters:
 *       - in: query
 *         name: playerA
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: playerB
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 10
 *     responses:
 *       200:
 *         description: Head-to-head statistics and recent matches
 *       400:
 *         description: Invalid or identical player addresses
 */
router.get('/games/h2h', gameController.getHeadToHeadStats);

/**
 * @openapi
 * /api/games:
 *   get:
 *     summary: Query completed games history
 *     tags: [Games]
 *     parameters:
 *       - in: query
 *         name: player
 *         schema:
 *           type: string
 *         description: Filter games by player Stellar address
 *     responses:
 *       200:
 *         description: Historical game records
 */
router.get('/games', gameController.getGameHistory);

/**
 * @openapi
 * /api/games/{gameCode}/join:
 *   post:
 *     summary: Join an existing open game lobby
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [playerAddress]
 *             properties:
 *               playerColor:
 *                 type: string
 *                 enum: [white, black]
 *               playerAddress:
 *                 type: string
 *     responses:
 *       200:
 *         description: Joined game successfully
 *       400:
 *         description: Cannot join own game or game full
 */
router.post('/games/:gameCode/join', enforceExistingGameGeoCompliance, detectTorAndProxy(), gameController.joinGame);

/**
 * @openapi
 * /api/games/{gameCode}:
 *   get:
 *     summary: Get game state by code
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Game state data
 *       404:
 *         description: Game not found
 */
router.get('/games/:gameCode', gameController.getGame);

/**
 * @openapi
 * /api/games/{gameCode}/move:
 *   post:
 *     summary: Submit a chess move
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [from, to]
 *     responses:
 *       200:
 *         description: Move accepted
 *       400:
 *         description: Illegal move
 */
router.post('/games/:gameCode/move', gameController.makeMove);

/**
 * @openapi
 * /api/games/{gameCode}/moves:
 *   get:
 *     summary: Get move history for a game
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of move records
 */
router.get('/games/:gameCode/moves', gameController.getMoves);

router.get('/games/:gameCode/pgn', gameController.exportPgn);

/**
 * @openapi
 * /api/games/import-pgn:
 *   post:
 *     summary: Bulk import historical games or tournament archives from PGN text
 *     tags: [Games]
 *     requestBody:
 *       required: true
 *       content:
 *         text/plain:
 *           schema:
 *             type: string
 *     responses:
 *       200:
 *         description: Per-game import summary (imported/skipped counts and per-game errors)
 *       400:
 *         description: Missing or empty PGN body
 */
router.post(
	'/games/import-pgn',
	express.text({ type: () => true, limit: '20mb' }),
	gameController.importPgnHandler,
);

/**
 * @openapi
 * /api/games/{gameCode}/resign:
 *   post:
 *     summary: Resign an active game
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Resignation processed
 */
router.post('/games/:gameCode/resign', gameController.resignGame);

/**
 * @openapi
 * /api/games/{gameCode}/draw/offer:
 *   post:
 *     summary: Offer a draw
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Draw offer sent
 */
router.post('/games/:gameCode/draw/offer', gameController.offerDraw);

/**
 * @openapi
 * /api/games/{gameCode}/draw/accept:
 *   post:
 *     summary: Accept a pending draw offer
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Draw accepted
 */
router.post('/games/:gameCode/draw/accept', gameController.acceptDraw);

/**
 * @openapi
 * /api/games/{gameCode}/draw/claim:
 *   post:
 *     summary: Claim a draw under the threefold repetition or 50-move rule
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Draw claimed
 *       400:
 *         description: Draw cannot be claimed yet
 */
router.post('/games/:gameCode/draw/claim', gameController.claimDraw);

/**
 * @openapi
 * /api/games/{gameCode}/undo/request:
 *   post:
 *     summary: Request an undo move
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Undo requested
 */
router.post('/games/:gameCode/undo/request', gameController.requestUndoMove);

/**
 * @openapi
 * /api/games/{gameCode}/undo/accept:
 *   post:
 *     summary: Accept an undo move request
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Undo accepted
 */
router.post('/games/:gameCode/undo/accept', gameController.acceptUndoMove);

/**
 * @openapi
 * /api/games/{gameCode}/undo/reject:
 *   post:
 *     summary: Reject an undo move request
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Undo rejected
 */
router.post('/games/:gameCode/undo/reject', gameController.rejectUndoMove);
/**
 * @openapi
 * /api/games/{gameCode}/end:
 *   post:
 *     summary: End a game match and advance tournament bracket
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Game ended successfully
 */
router.post('/games/:gameCode/end', gameController.endGame);

/**
 * @openapi
 * /api/games/{gameCode}/chat:
 *   get:
 *     summary: Get chat messages for game
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: gameCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Array of chat messages
 */
router.get('/games/:gameCode/chat', gameController.getChatMessages);

/**
 * @openapi
 * /api/games/{id}/stream:
 *   get:
 *     summary: Stream a game replay move-by-move over Server-Sent Events
 *     description: >
 *       Emits a `start` event, one `move` event per move (paced by the
 *       original move duration divided by `speed`) and a final `end` event.
 *       Supports resuming via the Last-Event-ID header.
 *     tags: [Games]
 * /api/games/{id}/audit-export:
 *   get:
 *     summary: Export a match's forensic audit log for dispute resolution
 *     description: >
 *       Returns move timestamps, client latency, hashed client IPs, socket
 *       disconnect events, FEN snapshots and a signed outcome. Only the
 *       match's players and admins may access it.
 *     tags: [Games]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Game code
 *       - in: query
 *         name: speed
 *         schema:
 *           type: number
 *           minimum: 1
 *           maximum: 10
 *           default: 1
 *         description: Playback speed multiplier (e.g. 1, 2, 5)
 *     responses:
 *       200:
 *         description: text/event-stream of start, move and end events
 *       400:
 *         description: Invalid speed
 *       404:
 *         description: Game not found
 */
router.get('/games/:id/stream', gameController.streamGameReplay);

/**
 * @openapi
 * /api/games/{id}/audit-export:
 *   get:
 *     summary: Export full match audit package
 *     tags: [Games]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Game UUID or game code
 *       - in: query
 *         name: format
 *         schema:
 *           type: string
 *           enum: [json, csv]
 *       - in: query
 *         name: download
 *         schema:
 *           type: boolean
 *     responses:
 *       200:
 *         description: Audit package (JSON) or chronological timeline (CSV)
 *       401:
 *         description: Missing or invalid token
 *       403:
 *         description: Caller is neither a match player nor an admin
 *       404:
 *         description: Game not found
 */
router.get('/games/:id/audit-export', requireAuth, gameController.exportMatchAudit);

/**
 * @openapi
 * /api/games/{id}/verify-audit:
 *   get:
 *     summary: Verify SHA-256 match audit integrity
 *     tags: [Games]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Game UUID or game code
 *     responses:
 *       200:
 *         description: Audit verification result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 verified:
 *                   type: boolean
 *                   description: Whether the move chain hash matches
 *                 expectedHash:
 *                   type: string
 *                   description: SHA-256 hash stored in audit package
 *                 calculatedHash:
 *                   type: string
 *                   description: SHA-256 hash computed from moves
 *                 moveCount:
 *                   type: integer
 *                   description: Number of moves in the game
 *       404:
 *         description: Game not found
 */
router.get('/games/:id/verify-audit', gameController.verifyMatchAudit);

module.exports = router;
