# Chesster Architecture

Chesster combines a React client, an Express/Socket.IO game service, Supabase persistence, and a Soroban escrow contract. Chess-rule evaluation and live game coordination are performed by the backend; token custody and settlement are performed by the contract.

## Components

```mermaid
flowchart LR
  P[Player / Freighter wallet] --> F[React + TypeScript frontend]
  F -->|REST| B[Express API]
  F <-->|Socket.IO| B
  B --> E[Chess, timer, matchmaking\nand anti-cheat services]
  B --> D[(Supabase)]
  F -->|signed Soroban transaction| S[ChessterEscrow contract]
  B -->|coordinator-authorized settlement| S
  S --> T[Stellar token contracts]
```

| Component                             | Responsibility                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------ |
| `frontend/`                           | Wallet-aware UI, board state, API requests, and Socket.IO subscriptions.                   |
| `backend/`                            | Game endpoints, chess validation, timers, WebSocket rooms, and persistence orchestration.  |
| `backend/services/escrowService.js`   | Server-side contract integration for configured coordinator actions.                       |
| `contracts/soroban/contracts/escrow/` | Wager custody, participant authorization, payouts, refunds, disputes, and contract events. |
| Supabase                              | Persistent games, move history, and chat messages.                                         |

## Match lifecycle

```mermaid
sequenceDiagram
  participant W as White client
  participant B as Backend
  participant C as Escrow contract
  participant K as Black client
  W->>B: Create game
  W->>C: create_match (wallet authorization)
  K->>B: Join game
  K->>C: join_match (wallet authorization)
  C-->>C: Match becomes Active, both wagers are locked
  loop Each move
    W->>B: Submit move
    B-->>W: Validated game state
    B-->>K: game-update via Socket.IO
    K->>B: Submit move
    B-->>W: game-update via Socket.IO
  end
  B->>C: resolve_match / forfeit_match as coordinator
  C-->>W: Winner payout, or refund on draw
  C-->>K: Draw refund when applicable
```

The backend should resolve a game only after it has determined a final game result. A client must not treat a backend game update as proof of an on-chain settlement; it should observe the submitted Soroban transaction result.

## Real-time move pipeline

A move reaches the backend by one of two paths. Both end in `gameModel.makeMove`, which validates the move with `chessEngine` and persists it to the Supabase (PostgreSQL) `games` and `moves` tables.

- **Socket.IO `make-move`** (hyphenated on the wire; the rate limiter budgets it as `make_move`). This is the server-authoritative path: `backend/socket/moveAuthority.js` checks the sender's seat, turn and timing, and queued premoves run here.
- **REST `POST /api/games/:gameCode/move`**, handled by `gameController.makeMove`. The web client currently uses this path. It does not call `moveAuthority` and does not run premoves; it applies the clock and emits `game-update` to the player room itself.

The diagram follows the Socket.IO path. The sender must already have joined with `join-game` using a JWT that matches the wallet registered for that colour.

```mermaid
sequenceDiagram
  participant Client
  participant SocketIO as Socket.IO (server.js)
  participant Authority as moveAuthority
  participant Model as gameModel
  participant Engine as chessEngine
  participant DB as Supabase (PostgreSQL)
  participant Timer as timerService

  Client->>SocketIO: make-move (gameCode, from, to, promotion, premove)
  Note over SocketIO: socketEventGuard applies the make_move budget
  SocketIO->>Model: getGame(gameCode)
  Model->>DB: select from games
  SocketIO->>Authority: authorizeMove(game, boundColor)
  SocketIO->>Authority: checkMoveTiming(gameCode, boundColor)
  alt Not allowed or too fast
    SocketIO-->>Client: move-rejected
  else Allowed
    SocketIO->>Authority: cancelPremove(mover)
    SocketIO->>Model: makeMove(gameCode, from, to, promotion)
    Model->>Engine: isValidVariantMove, then makeMove
    Model->>DB: update games
    Model->>DB: insert into moves
    Model->>DB: update games.move_count
    Model-->>SocketIO: updated game
    Note over SocketIO: commitMoveAndRunPremoves
    SocketIO->>Authority: recordMoveCompleted
    SocketIO->>Timer: applyMove(gameCode, moverColor)
    SocketIO-->>Client: game-update to players and spectators
    opt Game still active and opponent has a premove queued
      SocketIO->>Authority: tryExecutePremove
      Note over SocketIO,Authority: Runs commitMoveAndRunPremoves again, or emits premove_cancelled
    end
  end
```

A rejected or illegal move is answered with `move-rejected` and leaves the board unchanged. When the game ends, `commitMoveAndRunPremoves` clears timers and premoves, and `gameModel.makeMove` starts escrow settlement for wagered games without blocking the move.

`broadcastMoveWithPipeline` in `backend/services/socketService.js` is **not yet part of this pipeline**: no server code calls it. When called, it writes `game:{gameId}:state` and `game:{gameId}:last_move_at` in one Redis pipeline (plus `player:{playerId}:stats` and `player:{playerId}:presence` when a player ID is given). It emits no Socket.IO events despite its name.

| Module                             | Responsibility in a move                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `backend/server.js`                | Socket handlers, `commitMoveAndRunPremoves`, and `game-update` fan-out with board masking.     |
| `backend/socket/moveAuthority.js`  | Seat and turn checks, burst timing, and the premove queue (`game:{gameCode}:premove:{color}`). |
| `backend/models/gameModel.js`      | Applies the move, decides the result, and persists it.                                         |
| `backend/services/chessEngine.js`  | Move legality, board updates, check, mate, and draw detection.                                 |
| `backend/services/timerService.js` | Server clocks and `timer_sync`.                                                                |

## Distributed matchmaking

`backend/services/matchmakingService.js` contains a Redis Streams queue that lets several replicas share one matchmaking pool. It is **not yet wired into the running server**: `server.js` and the routes do not load it, so the flow below describes the service's methods as a caller would drive them (`enqueueTicket`, then `startStreamWorker`).

```mermaid
sequenceDiagram
  participant Caller
  participant Worker as MatchmakingService worker
  participant Redis

  Caller->>Worker: enqueueTicket(ticket)
  Worker->>Redis: XADD stream:matchmaking:queue

  loop startStreamWorker tick
    Worker->>Redis: XGROUP CREATE group:matchmakers (ignores BUSYGROUP)
    Worker->>Redis: XREADGROUP new tickets
    Note over Worker,Redis: Invalid tickets are dead-lettered
    Worker->>Redis: XPENDING and XRANGE to load the waiting pool
    Note over Worker: Pair compatible tickets, closest rating gap first
    Worker->>Redis: SET lock:matchmaking:wallet:{wallet} NX PX 10000 (both wallets)
    alt Both claims taken and both tickets still pending
      Worker->>Redis: XACK both stream IDs in one call
      alt Both acknowledged
        Worker-->>Caller: onMatch(match)
      else Partial acknowledgement
        Worker->>Redis: DEL claims, XADD both tickets again
      end
    else Claim refused or ticket gone
      Worker->>Redis: DEL any claim taken
    end
    Worker->>Redis: XPENDING, then XCLAIM tickets idle for 60 s
    Worker->>Redis: XADD stream:matchmaking:dead-letter, then XACK
    Worker-->>Caller: onExpired(ticket, reason)
  end
```

Tickets stay in the group's pending list while they wait, so `XACK` marks the moment a ticket leaves the pool. Two tickets pair only when wager tier, wager asset, wager amount and time control match and the rating gap fits both players' windows (±50, widening to ±400 at 45 s). After a successful match the wallet claims are left to expire, which blocks a duplicate ticket from the same wallet for up to 10 seconds. A worker only starts pairs that include at least one ticket it consumed.

| Redis key or group                 | Purpose                                                 |
| ---------------------------------- | ------------------------------------------------------- |
| `stream:matchmaking:queue`         | Waiting tickets, written with `XADD`.                   |
| `group:matchmakers`                | Consumer group that delivers each ticket to one worker. |
| `lock:matchmaking:wallet:{wallet}` | 10-second `SET NX` claim that prevents double booking.  |
| `stream:matchmaking:dead-letter`   | Invalid tickets and tickets that expired unmatched.     |

The same module also keeps a single-process in-memory queue (`addToQueue`, `processQueue`, `startQueueWorker`) that applies the same pairing rules except the wager amount match.

## Escrow state transitions

```mermaid
stateDiagram-v2
  [*] --> Pending: create_match
  Pending --> Active: join_match
  Pending --> Refunded: cancel_pending_match or claim_refund
  Active --> Resolved: resolve_match or forfeit_match
  Active --> Refunded: agreed draw or timeout refund
  Active --> EmergencyRefunded: emergency_refund after 72h coordinator inactivity
  Active --> Disputed: raise_dispute
  Disputed --> Resolved: resolve_dispute after timelock
  Resolved --> [*]
  Refunded --> [*]
  EmergencyRefunded --> [*]
```

`Pending`, `Active`, `Resolved`, `Refunded`, and `EmergencyRefunded` are stored `MatchStatus` values. A dispute is stored separately and temporarily blocks ordinary settlement until its timelock has elapsed and the coordinator resolves it. `EmergencyRefunded` is a player-triggered escape hatch: either participant may split the locked wager evenly if an `Active` match sees no coordinator resolution for 72 hours, protecting funds from coordinator infrastructure failure. For contract storage layout, the full error code catalog, and local Soroban sandbox setup, see the [Soroban integration guide](./SOROBAN_INTEGRATION.md).

## Trust boundaries

- Player wallet addresses must authorize contract deposits.
- The contract coordinator is authorized for configuration and final settlement actions; protect this key and use a controlled operational process.
- The API is authoritative for off-chain chess state, but it cannot move player funds without the contract’s authorization rules.
- Socket.IO events improve responsiveness; REST reads and contract transaction results are the recovery path after missed events or reconnection.
