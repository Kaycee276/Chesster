# Chesster Game Rules and Fair Play Guide

This guide explains how Chesster decides games, runs chess variants, manages
clocks and disconnects, ranks tournaments, updates ratings, and monitors fair
play. It also explains what telemetry is collected, what is not collected, and
how players can independently verify a match audit trail.

The rules below reflect the current code in this repository. Where a feature is
partially wired or a known gap exists, this guide says so rather than describing
an intended behavior that has not shipped yet. For the smart contract security
model see [SECURITY_MODEL.md](SECURITY_MODEL.md); for component boundaries and
escrow lifecycle diagrams see [ARCHITECTURE.md](ARCHITECTURE.md).

## Contents

1. [Core chess and draw rules](#core-chess-and-draw-rules)
2. [Chess variants](#chess-variants)
3. [Time controls and disconnect grace period](#time-controls-and-disconnect-grace-period)
4. [Tournament scoring and tiebreaks](#tournament-scoring-and-tiebreaks)
5. [Fair play signals and privacy guarantees](#fair-play-signals-and-privacy-guarantees)
6. [Verifying match audit trails](#verifying-match-audit-trails)

## Core chess and draw rules

The backend is authoritative for every move. The frontend sends a move request;
the server reloads the game state and validates the move through
[`chessEngine.isValidVariantMove`](../backend/services/chessEngine.js) before
persisting it in [`gameModel.makeMove`](../backend/models/gameModel.js).

### Move validation and game end

- **Piece movement.** `chessEngine.isValidMove` validates pawn single and double
  steps, captures, en passant, promotions, knight, bishop, rook, queen, and king
  movement, and rejects any move that leaves the mover's own king in check.
- **Checkmate.** If the side to move is in check and has no legal reply, the
  mover wins with `end_reason: "checkmate"`.
- **Stalemate.** If the side to move is not in check and has no legal reply, the
  game ends in a draw with `end_reason: "stalemate"`.
- **Resignation.** Either player may resign; the opponent wins.
- **Flag fall.** A player whose remaining clock reaches zero loses on time with
  `end_reason: "time"`.
- **Disconnect abandonment.** If a disconnected player does not reconnect inside
  the 60-second grace window, the match is forfeited and settled for the
  opponent. See [Time controls and disconnect grace period](#time-controls-and-disconnect-grace-period).

> **Current castling limitation.** `chessEngine.js` contains validation helpers
> for standard castling (`validateCastleMove`) and Chess960 castling
> (`isValidChess960Castle`), but the current end-to-end move path does not fully
> wire them. In `isValidMove`, the king case also requires the one-square
> `isValidKingMove` check, which rejects normal two-square castle moves, and
> `gameModel.makeMove` does not relocate the rook or apply Chess960 castling
> metadata. Treat castling as not yet available end to end in the backend even
> though the helper logic and unit tests exist.

### Draw conditions

Position repetition uses a simplified position key built from the first four
FEN fields: piece placement, active colour, castling rights, and the en passant
target. The halfmove clock and fullmove counter are deliberately excluded so
that the same position reached on different move numbers still compares equal.

The halfmove clock resets to zero on any pawn move or any capture, including en
passant. Otherwise it increases by one for each ply.

[`chessEngine.checkDrawConditions`](../backend/services/chessEngine.js)
implements the following thresholds:

| Condition | Threshold | Effect | `end_reason` |
| --- | --- | --- | --- |
| Stalemate | Side to move has no legal move and is not in check | Automatic draw | `stalemate` |
| Fivefold repetition | The same position key appears 5 or more times in `position_history` | Automatic draw | `fivefold_repetition` |
| 75-move rule | `halfmove_clock >= 150` plies (75 moves by each side) | Automatic draw | `75_move_rule` |
| Threefold repetition | The same position key appears 3 or more times in `position_history` | Claimable draw | `threefold_repetition` |
| 50-move rule | `halfmove_clock >= 100` plies (50 moves by each side) | Claimable draw | `50_move_rule` |
| Mutual agreement | A player offers a draw and the opponent accepts | Draw | `draw_agreed` |

When a position becomes claimable, `gameModel.makeMove` sets `draw_claimable`
and `draw_claim_reason`. Either player can claim the draw with
`POST /api/games/:gameCode/draw/claim`, which re-runs the same checks in
`gameModel.claimDraw` before ending the game. Automatic draws are applied at the
end of the move that triggers them. Mutual draw offers use
`POST /api/games/:gameCode/draw/offer` and
`POST /api/games/:gameCode/draw/accept`.

**Insufficient material is not currently implemented.** The engine does not
automatically draw positions such as king versus king or king and bishop versus
king. Those positions remain active until stalemate, repetition, the 50/75-move
rule, mutual agreement, or resignation.

## Chess variants

Game variants are stored on the `games` row and selected when a game is created.
The currently supported identifiers in
[`gameModel.createGame`](../backend/models/gameModel.js) are `standard`,
`blindfold`, `fog_of_war`, `chess960`, `king_of_the_hill`, and `three_check`.

| Variant | Identifier | Special rules |
| --- | --- | --- |
| Standard | `standard` | Normal chess rules and draw conditions. |
| Blindfold | `blindfold` | The server masks the board for each viewer and allows enemy king capture. |
| Fog of War | `fog_of_war` | The server masks the board for each viewer and allows enemy king capture. |
| Chess960 | `chess960` | Fischer Random back rank generated with the Scharnagl SP-ID algorithm (`0..959`; `518` is standard). Castling is encoded as king capturing its own rook. |
| King of the Hill | `king_of_the_hill` | A player wins immediately when their king occupies `d4`, `e4`, `d5`, or `e5` after a move. |
| Three Check | `three_check` | A player wins immediately when they deliver their third check. |

### Blindfold and Fog of War visibility

Both `blindfold` and `fog_of_war` are masked server-side by
`maskGameForViewer` in [`backend/server.js`](../backend/server.js), which replaces
the real board with `chessEngine.generateFogOfWarFen`. They share the same
masking and king-capture implementation; they remain separate variant
identifiers and UI modes.

`getVisibleSquares` exposes:

- every square containing one of the viewer's own pieces;
- squares attacked or seen by the viewer's pieces, traced outward until the
  first blocker (with knight and king moves handled as single jumps, and pawns
  seeing their two forward diagonal squares);
- the viewer's own piece locations, which stay visible even when another piece
  blocks a longer ray.

In both variants, `isValidVariantMove` marks a legal capture of the enemy king
with `kingCaptured: true`. `gameModel.makeMove` treats a captured king as an
immediate win for the mover with `end_reason: "checkmate"`. All other standard
moves and draw checks still apply.

### Chess960

- `generateChess960BackRank(positionId)` validates an integer ID from `0` to
  `959` and places bishops on opposite colours, then the queen, two knights, and
  finally rook-king-rook using the Scharnagl SP-ID scheme.
- `createChess960Board` builds the starting board and returns the king file,
  queenside/kingside rook files, and Shredder-FEN castling metadata.
- `isValidChess960Castle` validates a castling move encoded as the king
  capturing its own rook. The king finishes on the g-file (kingside) or c-file
  (queenside), and the rook finishes on the f-file or d-file. The path between
  the king and its destination and between the rook and its destination must be
  clear, castling rights must allow the side, and the king's origin, transit,
  and destination squares must not be attacked.

As noted above, the current `gameModel.makeMove` path does not yet pass stored
castling rights into the validator or relocate the rook after a Chess960 castle,
so the Chess960 castling helper is not fully wired end to end.

### King of the Hill

`evaluateVariantVictory` checks whether a king occupies any of the four central
squares (`d4`, `e4`, `d5`, `e5`, which are rows 3-4 and columns 3-4 in the
engine's zero-based array). The win is checked after each move. The mover must
still make a legal move, so a king cannot step onto an attacked hill square.
Checkmate and stalemate still terminate the game.

### Three Check

`gameModel.makeMove` increments `white_checks` or `black_checks` whenever a move
delivers check. `evaluateVariantVictory` awards the game to the first player
who reaches three checks. The engine also accepts a `moveHistory` array and
counts entries with `is_check`/`isCheck` for that mover. Checkmate and stalemate
still take precedence where applicable.

## Time controls and disconnect grace period

### Clock presets

[`backend/services/timerService.js`](../backend/services/timerService.js) defines
the following presets. Base time is the starting clock per player in seconds;
the increment is added to the mover's clock after each move that is played
before their flag falls.

| Preset | Label | Base seconds | Increment seconds |
| --- | --- | ---: | ---: |
| `bullet` | Bullet (1+0) | 60 | 0 |
| `bullet2` | Bullet (2+1) | 120 | 1 |
| `blitz` | Blitz (3+2) | 180 | 2 |
| `blitz5` | Blitz (5+0) | 300 | 0 |
| `rapid` | Rapid (10+0) | 600 | 0 |
| `rapid15` | Rapid (15+10) | 900 | 10 |

Custom games can supply a positive `baseSeconds` and a non-negative
`incrementSeconds`; if no valid preset or custom base is given, the default is
`rapid` (10+0).

The server uses a monotonic clock (`process.hrtime.bigint` by default). If a move
arrives after the active player's time has already expired, no increment is
granted and the flag falls immediately. When time expires, `endByFlag` ends the
game with `end_reason: "time"` and settles the match for the opponent.

### Disconnect grace and heartbeat

- **Grace period.** A player's socket disconnect starts a 60-second reconnect
  grace timer (`DISCONNECTION_GRACE_MS = 60 * 1000` in
  [`sessionService.js`](../backend/services/sessionService.js) and
  `RECONNECT_GRACE_SECONDS = 60` in `timerService.js`).
- **Room notifications.** The server emits `player_status` with
  `status: "disconnected"` and `graceMs: 60000`, plus `opponent_disconnected`
  with `graceTimeSeconds: 60`. Reconnecting before expiry cancels the grace and
  emits the corresponding reconnect events.
- **Frontend mirror.** [`useGraceCountdown.ts`](../frontend/src/hooks/useGraceCountdown.ts)
  counts the remaining seconds down once per second, and
  [`DisconnectBanner.tsx`](../frontend/src/components/DisconnectBanner.tsx)
  displays the countdown bar. When the count reaches zero it shows a "Claim Win"
  button; the authoritative forfeit is performed by the server's grace timer,
  not by the button click.
- **Heartbeat.** Every connected player socket is pinged every 15 seconds with
  `ping_heartbeat`. The server waits 10 seconds for `pong_heartbeat`; after 2
  consecutive missed pongs it force-disconnects the socket. These values can be
  overridden with `HEARTBEAT_INTERVAL_MS`, `HEARTBEAT_TIMEOUT_MS`, and
  `HEARTBEAT_MAX_MISSES`.
- **Auto-forfeit and escrow.** When the grace expires, the server calls
  `gameModel.forfeitByDisconnect`, which ends the game in favour of the
  connected opponent and settles the on-chain escrow through the contract's
  forfeit path. A late call cannot overwrite a game that is no longer active.

## Tournament scoring and tiebreaks

Scoring and ranking live in
[`backend/services/tournamentService.js`](../backend/services/tournamentService.js).

### Match points

| Result | Points |
| --- | ---: |
| Win | 1 |
| Bye | 1 |
| Draw | 0.5 |
| Loss | 0 |

A bye is stored as a bracket match with `status: "bye"`, a single player in
`player_one`, and that player also recorded as `winner`. It contributes 1 point
and 1 win, but it has no opponent, so it adds nothing to Buchholz or
Sonneborn-Berger.

### Tiebreak priority

`rankTournamentStandings` sorts players using this order, highest first:

1. **Points**
2. **Buchholz Cut 1** — sum of the final scores of every opponent faced,
   excluding the lowest-scoring opponent. If a player faced one or zero
   opponents, the value is `0`.
3. **Sonneborn-Berger** — sum of the final scores of opponents defeated, plus
   half the final score of each opponent drawn against. Losses contribute `0`.
4. **Direct Encounter** — total head-to-head score across all completed
   meetings between the tied players (`+1` per win, `+0.5` per draw, `0` per
   loss, difference between the two players).
5. **Cumulative Wins** — in the current implementation this is the player's
   total win count (`recordMap.wins`, including byes when no explicit wins are
   supplied).
6. **Full Buchholz** — sum of all opponents' final scores.
7. **Elo / rating** — higher rating first; defaults to `1200` when a rating is
   missing.
8. **Wallet address** — ascending `localeCompare` order for deterministic
   final placement.

The CSV export `generateTournamentCsv` uses a simpler legacy sort (points, wins,
fewer losses, stored `tie_break`, then wallet), while the standings endpoint
`GET /api/tournaments/:id/standings` uses the full priority chain above.

### Swiss and round-robin pairings

- **Swiss.** `pairSwissRound` sorts players by score descending, then rating
  descending, then wallet address ascending. An odd field gives the bye to the
  lowest-ranked player who has not already received one. The highest-ranked
  remaining player is paired with the first remaining player they have not
  previously faced; if no non-rematch opponent exists, pairing raises an error
  rather than silently repeating an opponent. Colors are assigned to the player
  with the lower previous color balance (white count minus black count); ties
  give white to the first player in the sorted pair.
- **Round robin.** `buildRoundRobinSchedule` uses the circle method so every
  player meets every other player once. Round 1 matches are `ready` and later
  rounds start as `pending`, becoming active one round at a time. Odd-field
  byes are stored as `bye` matches and count as a win and 1 point.

### Worked tiebreak example

Consider a four-player round robin with these results:

| Round | Pairing | Result |
| --- | --- | --- |
| 1 | A vs B | A wins |
| 1 | C vs D | C wins |
| 2 | A vs C | Draw |
| 2 | B vs D | Draw |
| 3 | A vs D | A wins |
| 3 | B vs C | B wins |

Final scores are A = 2.5, B = 1.5, C = 1.5, D = 0.5.

For B, the opponents' final scores are A = 2.5, C = 1.5, and D = 0.5. Buchholz
Cut 1 drops the lowest score (0.5) and sums the rest: `1.5 + 2.5 = 4.00`. For C,
the opponents are A = 2.5, B = 1.5, and D = 0.5, which also gives `4.00`. Their
Sonneborn-Berger scores also tie: B beat C (`1.5`), drew D (`0.5 * 0.5 = 0.25`),
and lost to A (`0`), for `1.75`; C beat D (`0.5`), drew A (`0.5 * 2.5 = 1.25`),
and lost to B (`0`), also for `1.75`. The next tiebreak is direct encounter, and
because B beat C, B ranks ahead.

| Rank | Player | Points | Buchholz Cut 1 | Sonneborn-Berger | Direct Encounter | Full Buchholz |
| ---: | --- | ---: | ---: | ---: | --- | ---: |
| 1 | A | 2.5 | 3.00 | 2.75 | n/a | 3.50 |
| 2 | B | 1.5 | 4.00 | 1.75 | +1 vs C | 4.50 |
| 3 | C | 1.5 | 4.00 | 1.75 | -1 vs B | 4.50 |
| 4 | D | 0.5 | 4.00 | 0.75 | n/a | 5.50 |

Notice that D's Buchholz Cut 1 (`4.00`) is higher than A's (`3.00`), but points
are the first and strongest criterion, so A remains first overall.

### Rating updates

Chesster ships both Elo and Glicko-2 calculations in
[`backend/services/eloService.js`](../backend/services/eloService.js). The
automatic game-end consumer currently calls **Elo** through
`updateEloRatings`; `updateGlicko2Ratings` and `calculateGlicko2Rating` are
available in the service and covered by tests, but are not yet wired into the
automatic `game.ended` path.

**Elo.**

- Expected score: `EA = 1 / (1 + 10^((RB - RA) / 400))`.
- New rating: `RA' = RA + K * (SA - EA)`, rounded to the nearest integer and
  floored at `400`.
- K-factor by experience and rating: `64` for fewer than 10 games, `40` for
  10-29 games, `16` when the current rating is at least `2100`, otherwise `24`.
  The helper falls back to `20` if `gamesPlayed` is not finite.
- Missing Elo ratings default to `1200` in the update path.

**Glicko-2.**

- Default rating `1500`, rating deviation `350` (clamped between `30` and `350`),
  volatility `0.06`, scale `173.7178`, and system constant `tau = 0.5`.
- A player is considered provisional when rating deviation is greater than
  `110`. Ratings are rounded and floored at `400`.
- `inflateRatingDeviation` increases rating deviation for inactivity (capped at
  `350`) and is used by the inactivity cron job.

## Fair play signals and privacy guarantees

Fair play analysis is implemented in
[`backend/services/antiCheatService.js`](../backend/services/antiCheatService.js)
and is scheduled asynchronously when a game ends. Analysis never blocks move
handling, and errors are logged without changing the game result.

### Telemetry collected

- **Move records and server timing.** Each accepted move is appended to
  `match_audit_logs` as a `move.submitted` event with the board before and after
  the move, the player, the move number, server receive time, and time since
  the turn started. The server also records Postgres move rows and clock state.
- **Engine analysis.** Post-game analysis evaluates positions with the configured
  engine (`botService.analyzeFen`) at depth `16`, recording the engine top move,
  eval before and after the move, and centipawn loss.
- **Optional focus-loss and cursor telemetry.** The backend accepts optional
  `focusLossEvents` and cursor trajectory points when provided. The current
  React client does not send cursor trajectories, and the only visibility
  listener in the frontend (`useStockfishEvaluation.ts`) pauses local engine
  evaluation when the tab is hidden.
- **Rejected move bursts.** The socket move gate rejects moves submitted less
  than `40ms` after the previous move unless a legitimate premove was registered
  before that previous move landed. Rejections are logged to `anti_cheat_logs`
  with the reason and timing delta.

### Signals and thresholds

| Signal | Flag | Trigger and sample requirements |
| --- | --- | --- |
| Move-time entropy (low) | `low_time_variance_entropy` | Per-player think times are binned into six logarithmic buckets (`<1s`, `1-2s`, `2-4s`, `4-8s`, `8-16s`, `>=16s`). The first 5 moves per player and forced moves (one legal reply) are excluded. At least 10 samples are required. Normalized Shannon entropy below `0.35` flags the player. |
| Move-time entropy (high + engine) | `high_time_variance_entropy_engine_correlation` | Same bins and sample rules. Normalized entropy above `0.95` together with an engine top-move correlation above `0.9` flags the player. |
| Timing homogeneity | `TIMING_HOMOGENEITY_FLAG` | Requires at least 15 durations, standard deviation below `400ms`, and no duration with an absolute Z-score of `1.0` or higher. This helper is calculated inside `computeTabSwitchCorrelation` as a score boost. It is not currently appended as a standalone flag by `buildPlayerAnalysis`. |
| Instant tactical refutations | `TACTICAL_BURST_FLAG` | A reply must be the engine's top move, take less than `300ms`, have more than `15` legal moves, and follow an opponent move that swung the eval by more than `200cp`. At least 2 such bursts in one game are required. Each burst adds 10 suspicion points, capped at 40. |
| Engine-level accuracy (ACPL) | `SUSPICIOUS_ENGINE_ACCURACY` | First 8 plies are treated as opening book and forced moves are excluded. Requires at least 20 valid non-book evaluated plies, mean centipawn loss below `12`, and a top-1 engine move match rate above `0.90`. |
| Tab-switch / focus-loss correlation | `TAB_SWITCH_CORRELATION` | At most 200 focus events are accepted and sanitized to ply `1..1000`, hidden duration `0..300000ms` (qualifying events must be at least `1500ms`), and non-negative timestamps. Requires at least 10 moves per player and at least 4 non-book, non-forced plies within `5s` of a blur or return. The score combines matched count (`0.55` weight), correlation ratio (`0.45` weight), and a `0.2` bonus for timing homogeneity or matched-move timing with mean `1800..4500ms` and standard deviation no more than `600ms`. It flags at score `0.5` or higher and adds `0.35 * score` to the anomaly score. |
| Cursor trajectory (helper) | `SYNTHETIC_INPUT_FLAG` | Requires at least 5 points. Flags when trajectory linearity (R-squared) is above `0.999`, micro-jitter is below `0.05`, and no step exceeds `5000 px/s`. Mobile touch input bypasses the cursor test. The helper is available on `AntiCheatService` but is not automatically invoked by the current post-game pipeline. |
| Rating-aware engine window | Part of `flagged` and reasons | If a player's rating is known and below `1500`, any rolling 10-move window with average centipawn loss below `5` and engine top-move match rate above `0.9` marks the player as flagged. Rating risk in the suspicion score is `clamp((2000 - rating) / 1200, 0, 1)`. |

### How the two scores combine

The anomaly score (`score`, 0 to 1) is:

```text
timingRegularity = 1 - min(1, stddev(thinkTimes) / mean(thinkTimes))  // 0 if fewer than 5 timed moves
engineCorrelation = matchingEngineTopMoves / evaluatedMoves
engineAccuracy = 1 - min(1, medianCentipawnLoss / 200)               // 0 if no evaluated moves

baseScore = min(1, 0.4 * timingRegularity + 0.5 * engineCorrelation + 0.1 * engineAccuracy)
score = min(1, baseScore + (0.35 * tabSwitchScore if at least 4 tab-switch plies matched))
```

The suspicion score (`suspicionScore`, 0 to 100) is:

```text
clamp(
  tacticalBoost + (30 * tabSwitchScore) + (35 * baseScore)
  + (40 * engineCorrelation) + (15 * clamp(1 - meanCentipawnLoss / 200, 0, 1))
  + (10 * ratingRisk),
  0,
  100
)
```

A player is marked `flagged` when any of these is true:

- anomaly score is greater than `0.85`;
- the rating-aware 10-move engine window triggers; or
- at least one anti-cheat flag is present.

### Persistence and human review

Post-game results are written to the `games` row (`white_cheat_suspicion`,
`black_cheat_suspicion`, `cheat_flagged`, `anti_cheat_flags`, and
`anti_cheat_analyzed_at`). Each flagged player also gets a `player_flags` row
(`status: "pending"`, unique per game and player) and an `anti_cheat_alerts`
row (`status: "pending"` with `suspicion_score` and `reasons`). Flags are also
recorded in the match audit log as `anti_cheat.time_entropy_flag` events.

No automatic ban, suspension, or escrow clawback is wired to these flags. They
are queued for human review, and games with pending `player_flags` are excluded
from automatic archival.

### Privacy guarantees and boundaries

**What Chesster does not collect or record:**

- no keystroke logging outside chessboard interaction (keyboard board navigation
  only produces a chess move);
- no screen recording, camera, microphone, or clipboard access;
- no client-side analysis of files or other applications.

**IP address handling:**

- Audit exports never emit raw client IPs. `auditService.buildEvent` removes raw
  IP keys (`ip`, `ip_address`, `ipAddress`, `client_ip`, `clientIp`,
  `remote_address`, `remoteAddress`) and replaces them with `clientIpHash`.
- `auditService.hashIp` computes `HMAC-SHA256(signingKey, "ip:" + ip)`. The key
  is `AUDIT_SIGNING_SECRET` when configured, otherwise an HMAC-derived key from
  `JWT_SECRET` with the context string `chesster-match-audit-v1`, so token
  signing keys are not reused directly.
- Match audit exports are restricted to the match's two players and platform
  admins by `canAccessAudit`; the endpoint requires authentication.

**Known telemetry gap:** rejected move-burst rows in `anti_cheat_logs` currently
store the raw handshake IP in `ip_address` (see
[`antiCheatService.logMoveBurst`](../backend/services/antiCheatService.js)).
Those rows are internal operational telemetry and are not included in the
player-facing audit export, but they are not yet HMAC-hashed at rest. Audit log
rows in `match_audit_logs` are hashed on export; any raw IP fields present in
their stored `event_data` are likewise hashed before leaving the server.

## Verifying match audit trails

Chesster provides two complementary audit mechanisms: a signed per-match audit
package and a Merkle-tree manifest for tournament matches.

### Match, anti-cheat review, and settlement flow

```mermaid
sequenceDiagram
    actor White
    actor Black
    participant API as Backend API and Socket.IO
    participant Audit as Audit Log Store
    participant AntiCheat as Anti-Cheat Service
    participant Review as Human Reviewer or Arbiter
    participant Escrow as Soroban Escrow

    White->>API: Submit move
    API->>Audit: Append move and server timing
    API-->>White: Game update
    API-->>Black: Game update
    Note over API: Match ends by checkmate, draw, resignation, flag fall, or grace expiry
    API->>Audit: Record final outcome and audit events
    API->>AntiCheat: Schedule post game analysis
    AntiCheat->>Audit: Read moves, timings, and flags
    AntiCheat->>Audit: Persist suspicion scores and anti_cheat_flags
    alt A signal crosses the review threshold
        AntiCheat->>Audit: Queue pending player flag and anti cheat alert
        Review->>Audit: Inspect evidence and audit export
    end
    Note over API,Escrow: Settlement is triggered independently and is not blocked by post game analysis
    alt Normal outcome
        API->>Escrow: Resolve match or forfeit match
        Escrow-->>White: Payout or refund
        Escrow-->>Black: Payout or refund
    else Disputed outcome
        White->>Escrow: Raise dispute within the dispute window
        Review->>Escrow: Propose and approve dispute resolution
        Escrow-->>White: Arbitration payout or refund
        Escrow-->>Black: Arbitration payout or refund
    end
```

### Signed match audit export

`GET /api/games/:id/audit-export?format=json|csv&download=true` is implemented
by [`gameController.exportMatchAudit`](../backend/controllers/gameController.js)
and [`auditService.buildAuditPackage`](../backend/services/auditService.js). It
requires a bearer token and allows only the two players of the match or a
platform admin (`canAccessAudit`). `:id` accepts either the game UUID or the
game code.

The JSON package contains:

- `match` metadata, `escrow` transaction hashes, and a `summary` of moves,
  events, disconnect events, and coordinator transactions;
- `moves` in move-number order, each with server receive time, client timestamp,
  latency, ping, think time, and the resulting FEN;
- `events` normalised from `match_audit_logs`, with raw IPs removed and replaced
  by `clientIpHash`, plus `coordinatorTxHash` where present;
- `integrity` with:
  - `algorithm: "HMAC-SHA256"`;
  - `outcome`, including `movesDigest = SHA-256(canonicalJson(moves))` and
    `eventsDigest = SHA-256(canonicalJson(events))`;
  - `outcomeHash = SHA-256(canonicalJson(outcome))`, using sorted object keys;
  - `signature = HMAC-SHA256(signingKey, outcomeHash)`;
  - `chainVerification`, the result of validating the `match_audit_logs`
    `prev_hash` / `record_hash` chain. Each log entry hashes the previous entry's
    record hash together with its own game ID, event type, payload, player,
    coordinator transaction hash, and timestamp; the first entry uses an
    all-zero previous hash.

The CSV format flattens moves and events into one chronological timeline, with
`client_ip_hash` in place of raw IPs and formula-leading cells neutralised with
a leading apostrophe. Integrity values travel in the `X-Audit-Outcome-Hash` and
`X-Audit-Signature` response headers.

To verify a JSON package offline, check that:

1. `SHA-256(canonicalJson(moves))` equals `integrity.outcome.movesDigest`;
2. `SHA-256(canonicalJson(events))` equals `integrity.outcome.eventsDigest`;
3. `SHA-256(canonicalJson(integrity.outcome))` equals `integrity.outcomeHash`;
4. the HMAC-SHA256 signature over `outcomeHash` matches `integrity.signature`
   using the configured signing key;
5. `integrity.chainVerification.valid` is `true`.

`auditService.verifyAuditPackage` performs these checks with a timing-safe HMAC
comparison. The public endpoint `GET /api/games/:id/verify-audit` recomputes
`SHA-256(canonicalJson(moves))` and compares it with the stored moves digest,
returning `verified`, `expectedHash`, `calculatedHash`, and `moveCount`. It is
useful for quick tamper checks but does not itself verify the HMAC signature or
the full audit chain.

### Tournament Merkle audit trail

`GET /api/tournaments/:tournamentId/matches/:matchId/audit-trail` returns a
Merkle manifest for a tournament match. The route is defined in
[`tournamentRoutes.js`](../backend/routes/tournamentRoutes.js) and currently has
no authentication middleware.

For each move, the manifest creates a leaf string:

```text
${idx}:${ply}:${uci}:${timestamp}:${whiteClock}:${blackClock}
```

`auditService.hashLeaf` hashes that string with SHA-256 to produce a hex leaf.
`computeMerkleRoot` repeatedly pairs adjacent leaves with
`SHA-256(left + right)` until one root remains; if a level has an odd number of
leaves, the final leaf is duplicated before hashing. The response contains
`matchId`, `tournamentId`, `merkleRoot`, `publicKey`, `signature`,
`leavesCount`, `moves`, and the same manifest under `manifest`.

The root is signed with a Stellar Ed25519 `Keypair`. If
`COORDINATOR_SECRET_KEY` is configured, that key signs the root; otherwise a
fresh random keypair is generated for that response and returned in `publicKey`.
For durable verification, configure a stable coordinator key so the public key
stays constant across requests.

To verify a manifest with `auditService.verifyAuditTrail` (or independently):

1. recompute each leaf with `hashLeaf` and each leaf's SHA-256 hex digest;
2. rebuild the Merkle tree using adjacent-pair SHA-256 hashing and duplicate
   the last leaf when a level has an odd count;
3. confirm the computed root equals `merkleRoot`;
4. verify the base64 `signature` over the raw root bytes using the Ed25519
   `publicKey` (or a trusted key supplied by the verifier).

For escrow disputes, the `raise_dispute` contract entrypoint locks the match
funds for `DISPUTE_TIMELOCK_SECS` (48 hours). Arbiters can propose and approve a
dispute resolution through the contract's multisig dispute path, or the
coordinator can arbitrate after the timelock expires. The signed audit package
and the tournament Merkle manifest are the evidence records used during that
review.
