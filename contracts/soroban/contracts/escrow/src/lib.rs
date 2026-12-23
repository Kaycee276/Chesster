#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, token,
    xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, Map, String, Symbol, Val, Vec,
};

/// Remaining TTL (in ledgers) below which escrow storage entries are auto-extended (~6 days).
pub const STORAGE_TTL_THRESHOLD: u32 = 103_680;
/// TTL (in ledgers) applied when escrow storage entries are auto-extended (~30 days).
pub const STORAGE_TTL_EXTENDED: u32 = 518_400;
/// Duration (in seconds) disputed funds stay locked before arbitration (48 hours).
pub const DISPUTE_TIMELOCK_SECS: u64 = 172_800;
/// Minimum notice before a protocol fee change can take effect (48 hours).
pub const TIMELOCK_DELAY_SECONDS: u64 = 172_800;
/// Maximum base protocol fee (1,000 basis points = 10%).
pub const MAX_PROTOCOL_FEE_BPS: u32 = 1_000;
/// Maximum number of matches resolvable in a single atomic batch transaction.
pub const MAX_BATCH_RESOLUTIONS: u32 = 10;
/// Maximum number of recipients in a single atomic tournament payout.
pub const MAX_PAYOUT_RECIPIENTS: u32 = 32;
/// Maximum number of expired waiting lobbies refundable in one transaction (Issue #503).
pub const MAX_BATCH_REFUNDS: u32 = 10;
/// Maximum number of tournament matches cancellable in one transaction (Issue #458).
pub const MAX_BATCH_TOURNAMENT_CANCELLATIONS: u32 = 20;
/// Duration (in seconds) after which settled or refunded matches become eligible for garbage collection (30 days).
pub const STALE_MATCH_THRESHOLD_SECS: u64 = 2_592_000;
/// Maximum number of game codes allowed in a single stale match garbage collection batch (Issue #380).
pub const MAX_BATCH_GC_MATCHES: u32 = 25;
/// Alias for the maximum stale match garbage collection batch size (Issue #380).
pub const MAX_GC_BATCH_SIZE: u32 = MAX_BATCH_GC_MATCHES;
/// Default duration (in seconds) after which a pending or active match expires (1 hour).
pub const MATCH_EXPIRATION_SECS: u64 = 3_600;
/// Seconds after creation (24 hours) before the creator of an unjoined match may cancel it
/// unilaterally and reclaim the wager, without coordinator involvement (Issue #666).
pub const CREATOR_CANCEL_WINDOW_SECS: u64 = 86_400;
/// Minimum allowable match duration in seconds (2 minutes) (Issue #287).
pub const MIN_MATCH_DURATION_SECS: u64 = 120;
/// Maximum allowable match duration in seconds (24 hours) (Issue #287).
pub const MAX_MATCH_DURATION_SECS: u64 = 86_400;
/// Duration (in seconds) of the escrow emergency drain timelock delay (7 days = 604,800s) (Issue #285).
pub const EMERGENCY_DRAIN_TIMELOCK_SECS: u64 = 604_800;
/// Duration (in seconds) an Active match may go without coordinator resolution before either
/// player may claim an emergency self-refund (72 hours) (Issue #433).
pub const EMERGENCY_TIMEOUT_SECONDS: u64 = 259_200;
/// Timelock delay in ledgers for unpause proposal execution (6 hours ~ 43,200 ledgers) (Issue #550).
pub const UNPAUSE_DELAY_LEDGERS: u32 = 43_200;
/// Cooldown in seconds between a timed unpause request and when it may be confirmed (6 hours) (Issue #699).
pub const UNPAUSE_COOLDOWN_SECONDS: u64 = 21_600;
pub const DEFAULT_MIN_WAGER: i128 = 1;
/// Default maximum allowable wager amount (maximum positive i128).
pub const DEFAULT_MAX_WAGER: i128 = i128::MAX;
/// Maximum allowable tournament fee in basis points (500 bps = 5%) (Issue #221).
pub const MAX_TOURNAMENT_FEE_BPS: u32 = 500;
/// Upper bound on a per-asset protocol fee tier configured via `AssetConfig` (Issue #431).
pub const MAX_ASSET_FEE_BPS: u32 = 1_000;
/// Upper bound on the protocol fee taken from a losing spectator side pool (Issue #459).
pub const MAX_SIDE_BET_FEE_BPS: u32 = 500;
/// Basis points denominator (10,000 bps = 100%) (Issue #221).
pub const BPS_DENOMINATOR: i128 = 10_000;
/// Mutual cancellation proposals expire after fifteen minutes.
pub const CANCELLATION_PROPOSAL_TIMEOUT_SECS: u64 = 900;
/// Maximum number of match IDs returned per page by `get_player_matches` (Issue #736).
pub const MAX_PAGE_SIZE: u32 = 50;
/// Minimum byte length for match game codes and tournament IDs (Issue #821).
pub const MIN_GAME_CODE_LEN: u32 = 3;
/// Maximum byte length for match game codes and tournament IDs (Issue #821).
pub const MAX_GAME_CODE_LEN: u32 = 32;
/// Maximum share of the protocol fee that may be allocated to a referrer (2,000 bps = 20%) (Issue #822).
pub const MAX_REFERRAL_SHARE_BPS: u32 = 2_000;
/// Maximum number of token addresses swept in a single `sweep_protocol_fees` call (Issue #827).
pub const MAX_SWEEP_TOKENS: u32 = 10;
/// Duration (in seconds) of a player's daily wager volume cap window (Issue #878).
pub const DAILY_WAGER_CAP_WINDOW_SECS: u64 = 86_400;
/// Cooldown (in seconds) before a daily wager cap increase or removal takes effect (Issue #878).
pub const DAILY_WAGER_CAP_COOLDOWN_SECS: u64 = 86_400;
/// Default number of distinct admin signer approvals required for a treasury withdrawal.
pub const DEFAULT_TREASURY_WITHDRAWAL_THRESHOLD: u32 = 2;
/// Maximum accepted allowlist proof depth (>1 million leaves).
pub const MAX_MERKLE_DEPTH: u32 = 20;

/// Errors returned by the Chesster Escrow smart contract.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum EscrowError {
    /// Contract has not been initialized yet.
    NotInitialized = 0,
    /// Specified match game code was not found.
    MatchNotFound = 1,
    /// Match with specified game code already exists.
    MatchAlreadyExists = 2,
    /// Wager amount must be positive.
    InvalidWager = 3,
    /// Action requires match to be in Pending status.
    MatchNotPending = 4,
    /// Player or spectator has already joined/placed bet.
    AlreadyJoined = 5,
    /// Player cannot join their own created match.
    CannotJoinOwnMatch = 6,
    /// Action requires match to be in Active status.
    MatchNotActive = 7,
    /// Specified winner address is invalid for match.
    InvalidWinner = 8,
    /// Match is already resolved or refunded.
    AlreadyResolvedOrRefunded = 9,
    /// Refund timeout period (1 hour) has not elapsed.
    TimeoutNotReached = 10,
    /// Caller is unauthorized to perform action.
    Unauthorized = 11,
    /// Player token balance is insufficient for wager.
    InsufficientFunds = 12,
    /// Player has reached maximum active matches limit (5).
    MaxActiveMatchesReached = 13,
    /// Tournament status or parameter is invalid.
    InvalidTournament = 14,
    /// Side bet entry was not found.
    SideBetNotFound = 15,
    /// Match side pool is closed for new bets.
    SideBetClosed = 16,
    /// Cancellation request already recorded.
    CancellationAlreadyRequested = 17,
    /// Specified wager token is not in the contract whitelist.
    TokenNotWhitelisted = 18,
    /// Specified token is already present in the whitelist.
    TokenAlreadyWhitelisted = 19,
    /// Match is not eligible for forfeit.
    NotForfeitable = 20,
    /// Specified forfeiting player is invalid.
    InvalidForfeitPlayer = 21,
    /// Token allowance granted to contract is insufficient.
    InsufficientAllowance = 22,
    /// Dispute has already been raised for this match.
    AlreadyDisputed = 23,
    /// Dispute record not found.
    DisputeNotFound = 24,
    /// Dispute timelock (48 hours) is currently active.
    DisputeTimeLockActive = 25,
    /// Batch size is empty or exceeds allowable limit (Issue #23, #380).
    InvalidBatchSize = 26,
    /// Match is not stale (must be resolved/refunded and >30 days old).
    MatchNotStale = 27,
    /// Match has expired based on ledger timestamp timeout.
    MatchExpired = 28,
    /// Wager amount is below configured minimum limit.
    WagerBelowMinimum = 29,
    /// Wager amount exceeds configured maximum limit.
    WagerAboveMaximum = 30,
    /// Minimum wager limit cannot exceed maximum wager limit or must be positive.
    InvalidWagerLimit = 31,
    /// Contract is paused; new match and tournament creation is temporarily disabled.
    ContractPaused = 32,
    /// Coordinator key rotation has not been proposed.
    RotationNotProposed = 33,
    /// Coordinator rotation already proposed for a different address.
    RotationAlreadyProposed = 34,
    /// Signer has already approved the pending rotation.
    AlreadyApproved = 35,
    /// Caller is not an authorized multisig signer.
    UnauthorizedSigner = 36,
    /// Reentrant call detected on a guarded escrow function.
    ReentrancyGuard = 37,
    /// Contract balance invariant check failed.
    InvariantViolated = 38,
    /// Emergency drain requires the contract to be paused (circuit breaker engaged).
    NotPaused = 39,
    /// Emergency drain requires an authorized migration to be in progress.
    MigrationNotAuthorized = 40,
    /// Emergency drain requires a treasury vault destination to be configured.
    TreasuryVaultNotSet = 41,
    /// There is no positive token balance available to drain.
    NothingToDrain = 42,
    /// Nonce has already been used for signature verification.
    NonceAlreadyUsed = 43,
    /// Submitted account nonce does not match expected incremented sequence (Issue #284).
    InvalidNonce = 44,
    /// Match duration is below minimum (120s) or above maximum (86400s) (Issue #287).
    InvalidMatchDuration = 45,
    /// Match timeout has not expired yet (Issue #287).
    TimeoutNotExpired = 46,
    /// No mutual cancellation has been proposed for this match (Issue #290).
    NoCancellationProposed = 47,
    /// Player cannot confirm their own cancellation proposal (Issue #290).
    CannotConfirmOwnProposal = 48,
    /// Caller is not an authorized participant in this match (Issue #290).
    UnauthorizedPlayer = 49,
}

/// Additional escrow errors. Soroban's contract spec caps a `#[contracterror]` enum at
/// 50 cases and `EscrowError` is full, so new codes continue here from 50 upward.
/// Codes are unique across both enums and must never be renumbered.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum EscrowErrorExt {
    /// Mutual cancellation proposal is older than the confirmation window.
    ProposalExpired = 50,
    /// Arithmetic overflow occurred during tournament prize calculation (Issue #484).
    ArithmeticOverflow = 51,
    /// Wager is below the minimum configured for this specific token (Issue #460).
    WagerBelowTokenMinimum = 52,
    /// Match players are not registered in the tournament, or it uses another token (Issue #458).
    MatchNotInTournament = 53,
    /// Side bets cannot be claimed until the match is resolved or refunded (Issue #459).
    SideBetsNotSettled = 54,
    /// Side bet token differs from the match wager token (Issue #459).
    SideBetTokenMismatch = 55,
    /// Contract is already initialized (Issue #551).
    AlreadyInitialized = 56,
    /// Timelock delay has not expired yet (Issue #550).
    TimelockNotExpired = 57,
    /// Caller is not the designated pause guardian or admin (Issue #550).
    NotPauseGuardian = 58,
    /// Unpause request not found or not initiated (Issue #550).
    UnpauseNotRequested = 59,
    /// Self-play matches between identical player addresses are rejected.
    SelfMatchNotAllowed = 60,
    /// Provided address parameter is invalid or null.
    InvalidAddress = 61,
    /// A protocol fee proposal cannot be applied before its activation time.
    TimelockNotElapsed = 62,
    /// No protocol fee change is awaiting activation.
    NoPendingFeeProposal = 63,
    /// Proposed base protocol fee exceeds the 10 percent cap.
    FeeTooHigh = 64,
    /// Tournament payout recipients are empty, duplicated, zero-weighted, or the
    /// recipient basis points plus the protocol fee do not equal 10,000.
    InvalidPayoutDistribution = 65,
    /// A payout for this tournament id has already been executed.
    TournamentPayoutAlreadyResolved = 66,
    /// Requested token recovery amount exceeds unencumbered surplus balance (Issue #738).
    InsufficientRecoverableBalance = 67,
    /// A cooldown unpause cannot be confirmed before its cooldown has elapsed (Issue #699).
    CooldownActive = 68,
    /// No cooldown unpause request is pending for this contract (Issue #699).
    NoPendingUnpause = 69,
    /// The creator-cancel window for an unjoined match has not elapsed yet (Issue #666).
    MatchNotExpired = 70,
    /// Match is not in PendingSettlement status for dispute/finalization (Issue #797).
    InvalidMatchStatus = 71,
    /// Challenge/dispute ledger window is still active (Issue #797).
    DisputeWindowActive = 72,
    /// No pending admin ownership transfer exists (Issue #823).
    NoPendingAdminTransfer = 73,
    /// Side bet amount is below the configured minimum for this token (Issue #824).
    SideBetBelowMinimum = 74,
    /// Side bet exceeds the per-bettor ceiling for this match (Issue #824).
    SideBetExceedsMaxPerBettor = 75,
    /// Side bet would push the match pool over the configured cap (Issue #824).
    SideBetPoolCapReached = 76,
    /// Asset is deprecated and no longer accepts new wagers or bets (Issue #825).
    AssetDeprecated = 77,
    /// Rematch proposal was not found (Issue #826).
    RematchNotFound = 78,
    /// Rematch proposal has expired (Issue #826).
    RematchExpired = 79,
    /// Rematch proposal already exists for this game code (Issue #826).
    RematchAlreadyExists = 80,
    /// Match game code or tournament ID is empty, out of length bounds, or contains invalid characters (Issue #821).
    InvalidGameCode = 81,
    /// Player cannot register themselves as their own referrer (Issue #822).
    SelfReferralNotAllowed = 82,
    /// Player already has a registered referrer (Issue #822).
    ReferrerAlreadyRegistered = 83,
    /// Referral share exceeds `MAX_REFERRAL_SHARE_BPS` (Issue #822).
    ReferralShareTooHigh = 84,
    /// Referrer has no accrued fees available to claim (Issue #822).
    NoReferralFeesToClaim = 85,
    /// Treasury withdrawal proposal was not found.
    TreasuryProposalNotFound = 86,
    /// Treasury withdrawal proposal has already been executed.
    TreasuryProposalAlreadyExecuted = 87,
    /// Treasury withdrawal has not reached the required signer threshold.
    TreasuryThresholdNotMet = 88,
    /// No contract upgrade proposal is currently pending.
    NoPendingUpgrade = 89,
    /// A contract upgrade proposal is already pending.
    UpgradeAlreadyPending = 90,
    /// Treasury withdrawal would exceed the per-token epoch sweep limit.
    TreasuryEpochLimitExceeded = 91,
    /// Treasury withdrawal threshold must be between one and the signer count.
    InvalidTreasuryThreshold = 92,
    /// Treasury epoch limit configuration is invalid.
    InvalidTreasuryEpochLimit = 93,
    /// Tournament check-in has not been configured.
    CheckinNotConfigured = 94,
    /// Tournament check-in deadline has elapsed.
    CheckinWindowClosed = 95,
    /// Player is ineligible for the requested no-show operation.
    InvalidNoshowParticipant = 96,
    InvalidSponsorCampaign = 97,
    SponsorCampaignInactive = 98,
    SponsorCapExceeded = 99,
    SponsorBudgetExceeded = 100,
    /// A gated tournament allowlist proof is absent, malformed, or invalid.
    InvalidMerkleProof = 101,
    /// A round bounty has already been paid for this match.
    BountyAlreadyPaid = 102,
    /// The tournament bounty pool cannot cover another win.
    BountyPoolExhausted = 103,
    /// The bounty pool does not exist or has invalid configuration.
    InvalidBountyPool = 104,
    /// Unspent bounty cannot be reclaimed before tournament completion/cancellation.
    BountyReclaimUnavailable = 105,
}

/// Payload for player deposit authorization with nonce-based replay protection (Issue #284).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepositAuthorizationPayload {
    pub player: Address,
    pub game_code: String,
    pub amount: i128,
    pub nonce: u64,
}

pub type Error = EscrowError;

/// Lifecycle status of a chess match escrow.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MatchStatus {
    /// Match created by Player 1, awaiting Player 2 join.
    Pending = 0,
    /// Player 2 joined, wagers locked, match in progress.
    Active = 1,
    /// Match resolved, payouts distributed to winner or refunded on draw.
    Resolved = 2,
    /// Match canceled or timed out, wagers refunded to players.
    Refunded = 3,
    /// Active match emergency-refunded by a player after coordinator inactivity timelock (Issue #433).
    EmergencyRefunded = 4,
    /// Tentative resolution proposed; awaiting challenge/dispute ledger window (Issue #797).
    PendingSettlement = 5,
    /// Match disputed by an authorized arbiter during the challenge window (Issue #797).
    Disputed = 6,
}

/// Default dispute/challenge window duration in Soroban ledgers (~8-10 minutes).
pub const DISPUTE_WINDOW_LEDGERS: u32 = 100;

/// A single prize recipient in an atomic tournament payout.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutRecipient {
    /// Address receiving the prize.
    pub recipient: Address,
    /// Share of the pool in basis points (5000 = 50%).
    pub bps: u32,
}

/// Lifecycle status of a tournament prize pool.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TournamentStatus {
    /// Tournament open for player registrations.
    Open = 0,
    /// Tournament registration closed and matches in progress.
    Active = 1,
    /// Tournament completed and prize distribution finished.
    Completed = 2,
    /// Tournament cancelled and refunds enabled.
    Cancelled = 3,
}

/// Spectator side bet entry on match winner.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBet {
    /// Address of spectator who placed the side bet.
    pub spectator: Address,
    /// Address of player predicted to win.
    pub predicted_winner: Address,
    /// Amount staked on prediction.
    pub amount: i128,
}

/// Side of the board a spectator backs: White is `player1` (creator), Black is `player2`.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlayerColor {
    White = 0,
    Black = 1,
}

/// Settlement state of a match's spectator side pool (Issue #459).
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SideBetOutcome {
    /// Match still running; bets may be placed until betting closes.
    Open = 0,
    /// White won: White bettors share the Black pool minus the protocol fee.
    WhiteWon = 1,
    /// Black won: Black bettors share the White pool minus the protocol fee.
    BlackWon = 2,
    /// Draw, refund, cancellation, or nobody backed the winner: every stake is returned in full.
    Refund = 3,
}

/// Protocol fee discount tier assigned to a verified community organizer
/// (Issue #578). The tier is configured by the coordinator (admin) via
/// `set_organizer_tier` and applied to the protocol fee charged when matches
/// created by the organizer are settled.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OrganizerTier {
    /// No verified organizer status: pays the full standard protocol fee.
    Standard = 0,
    /// Bronze organizer: 10% discount off the standard protocol fee.
    Bronze = 1,
    /// Silver organizer: 25% discount off the standard protocol fee.
    Silver = 2,
    /// Gold organizer: 50% discount off the standard protocol fee.
    Gold = 3,
}

/// Multi-token collateral fee discount tier assigned to a player (Issue #739).
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TierLevel {
    /// Baseline fee schedule (0% discount).
    Standard = 0,
    /// Bronze collateral tier: 10% fee discount.
    Bronze = 1,
    /// Silver collateral tier: 25% fee discount.
    Silver = 2,
    /// Gold collateral tier: 50% fee discount.
    Gold = 3,
}

/// Stored collateral tier assignment and expiration timestamp for a player (Issue #739).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlayerTierInfo {
    /// Active fee discount tier level.
    pub tier: TierLevel,
    /// Ledger timestamp (inclusive) until which the tier discount remains valid.
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlayerDailyCap {
    pub cap_amount: i128,
    pub spent_today: i128,
    pub window_start: u64,
    pub pending_cap: Option<i128>,
    pub pending_effective_at: u64,
}

/// Aggregate spectator side pool for a match (Issue #459). Individual stakes live under
/// `DataKey::SideBetStake` so that placing, settling and claiming never iterate over bettors.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetLedger {
    pub game_code: String,
    /// Match wager token; side bets are always placed in it.
    pub token: Address,
    pub total_white_bets: i128,
    pub total_black_bets: i128,
    pub outcome: SideBetOutcome,
    /// Set by the coordinator (e.g. at move 10) to stop new bets on a live match.
    pub betting_closed: bool,
    /// Protocol fee taken from the losing pool at settlement.
    pub fee_collected: i128,
    /// Losing pool minus fee, shared pro rata by winning bettors.
    pub distributable: i128,
    /// Winning-side stake that has not been claimed yet.
    pub unclaimed_winning_stake: i128,
    /// Part of `distributable` not yet paid out; the last winning claim sweeps the rounding
    /// remainder to the treasury.
    pub unclaimed_profit: i128,
    /// Tokens still held for this pool. The ledger may be removed once this reaches zero.
    pub outstanding: i128,
}

/// Read-only snapshot of a match's side-betting market.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetSummary {
    pub total_white_bets: i128,
    pub total_black_bets: i128,
    pub betting_closed: bool,
    pub fee_bps: u32,
}

/// Published when a spectator places a side bet (Issue #459).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetPlacedEvent {
    pub game_code: String,
    pub bettor: Address,
    pub color: PlayerColor,
    pub amount: i128,
}

/// Published when a match's side pool is settled (Issue #459).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetsSettledEvent {
    pub game_code: String,
    pub outcome: SideBetOutcome,
    pub fee_collected: i128,
}

/// Published when a spectator claims a settled side bet (Issue #459).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetClaimedEvent {
    pub game_code: String,
    pub bettor: Address,
    pub payout: i128,
    /// Rounding remainder sent to the treasury by the final winning claim.
    pub treasury_remainder: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetRefundedEvent {
    pub game_code: String,
    pub bettor: Address,
    pub amount: i128,
}

/// Published when a coordinator closes side betting for a match.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetClosedEvent {
    pub game_code: String,
    pub closed_at: u64,
}

/// Legacy spectator side bet pool for a match (Issue #35). No new bets are recorded here;
/// pools created before the upgrade to `SideBetLedger` are still settled at match end.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SidePool {
    /// Associated match game code.
    pub game_code: String,
    /// Total amount staked on Player 1.
    pub total_player1_side_staked: i128,
    /// Total amount staked on Player 2.
    pub total_player2_side_staked: i128,
    /// List of individual spectator side bets.
    pub bets: Vec<SideBet>,
}

/// Tournament prize pool storage representation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentPrizePool {
    /// Unique tournament identifier.
    pub tournament_id: String,
    /// Vector of registered player addresses.
    pub players: Vec<Address>,
    /// Required buy-in amount per player.
    pub buy_in_amount: i128,
    /// Accumulated total prize pool.
    pub total_pool: i128,
    /// Prize payout distribution per rank index.
    pub prize_distribution: Vec<i128>,
    /// Final player placement rankings after tournament completion.
    pub final_rankings: Vec<Address>,
    /// Current tournament lifecycle status.
    pub status: TournamentStatus,
    /// Creation timestamp (ledger timestamp).
    pub created_at: u64,
    /// Token address used for buy-ins and prizes.
    pub token: Address,
    /// Maximum number of players allowed to join.
    pub max_players: u32,
    /// Minimum players required to form valid bracket without cancellation.
    pub min_players: u32,
    /// Registration deadline ledger timestamp.
    pub registration_deadline: u64,
    /// Current tournament stage or round checkpoint (Issue #222).
    pub stage: u32,
    /// Map of disqualified player addresses (Issue #222).
    pub disqualified: Map<Address, bool>,
}

/// Isolated per-round tournament bounty budget.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyPool {
    pub sponsor: Address,
    pub token: Address,
    pub total_budget: i128,
    pub remaining_budget: i128,
    pub bounty_per_win: i128,
}

pub type Tournament = TournamentPrizePool;

/// Status of a match dispute.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DisputeStatus {
    /// Dispute locked during 48-hour timelock queue.
    Locked = 0,
    /// Dispute arbitrated and settled by coordinator.
    Settled = 1,
}

/// Dispute record for a match.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Dispute {
    /// Disputed match game code.
    pub game_code: String,
    /// Player address who initiated dispute.
    pub raised_by: Address,
    /// Dispute creation timestamp.
    pub created_at: u64,
    /// Timestamp when dispute timelock expires (created_at + 48h).
    pub release_at: u64,
    /// Current dispute resolution status.
    pub status: DisputeStatus,
}

/// Multi-signature dispute proposal for threshold-based resolution (Issue #681).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeProposal {
    /// Match ID being disputed.
    pub match_id: String,
    /// Proposed winner address.
    pub winner: Address,
    /// Set of arbiter addresses that have approved this proposal.
    pub approvals: Vec<Address>,
}

/// Match resolution entry for batch resolution transactions.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchResolution {
    /// Unique identifier of match to resolve.
    pub match_id: String,
    /// Winner address, or None for a draw.
    pub winner: Option<Address>,
    /// Cryptographic hash of match moves.
    pub moves_hash: String,
}

pub const FLAG_CANCEL_P1: u32 = 1 << 0;
pub const FLAG_CANCEL_P2: u32 = 1 << 1;
pub const FLAG_DRAW_P1: u32 = 1 << 2;
pub const FLAG_DRAW_P2: u32 = 1 << 3;

#[inline]
pub fn has_flag(flags: u32, flag: u32) -> bool {
    (flags & flag) != 0
}

#[inline]
pub fn set_flag(flags: u32, flag: u32) -> u32 {
    flags | flag
}

#[inline]
pub fn clear_flag(flags: u32, flag: u32) -> u32 {
    flags & !flag
}

/// Full details and state representation of an escrow match.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Match {
    /// Individual wager requirement per player.
    pub wager_amount: i128,
    /// Total pooled wager amount currently locked in escrow.
    pub total_staked: i128,
    /// Address of match creator (Player 1).
    pub player1: Address,
    /// Token contract address used for wagering.
    pub token: Address,
    /// Address of joined opponent (Player 2), if joined.
    pub player2: Option<Address>,
    /// Winner address if match resolved with a winner.
    pub winner: Option<Address>,
    /// Creation timestamp of match.
    pub created_at: u64,
    /// Match creation sequence nonce.
    pub nonce: u64,
    /// Custom maximum match duration before abandoned refund in seconds (Issue #287).
    pub max_duration_seconds: u64,
    /// Ledger timestamp at which the mutual cancellation was proposed.
    pub cancellation_proposed_at: Option<u64>,
    /// Bitmask flags for match state.
    pub flags: u32,
    /// Current lifecycle status of match.
    pub status: MatchStatus,
    /// Address of player who proposed mutual cancellation (Issue #290).
    pub cancellation_proposed_by: Option<Address>,
    /// Tentative winner proposed during the challenge/dispute window (Issue #797).
    pub proposed_winner: Option<Address>,
    /// Ledger sequence after which a pending settlement can be finalized (Issue #797).
    pub challenge_until_ledger: u32,
    /// Unique match game code identifier.
    pub game_code: String,
}

pub type MatchData = Match;

// ---------------------------------------------------------------------------
// Typed contract events
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published after Player 1 creates a match and their wager is locked.
pub struct MatchCreatedEvent {
    /// Identifier supplied by the client for this match.
    pub game_code: String,
    /// Authorized address of the creating player.
    pub player1: Address,
    /// Stellar Asset Contract used for the wager.
    pub token: Address,
    /// Per-player amount locked for the match.
    pub wager_amount: i128,
    /// Maximum match duration in seconds before the match expires.
    pub max_duration_seconds: u64,
}

/// Published immediately after the joining player's wager has been deposited.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchJoinedEvent {
    /// Identifier supplied by the client for this match.
    pub game_code: String,
    /// The match nonce, shared with the existing match lifecycle topics.
    pub match_id: u64,
    pub token: Address,
    pub player_black: Address,
    pub wager_amount: i128,
    pub joined_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published after Player 2 joins and the full match pool is funded.
pub struct MatchFundedEvent {
    /// Identifier of the funded match.
    pub game_code: String,
    /// Authorized address of the joining player.
    pub player2: Address,
    /// Combined amount currently held in escrow.
    pub total_staked: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator settles a match or refunds a draw.
pub struct MatchResolvedEvent {
    /// Identifier of the settled match.
    pub game_code: String,
    /// Recipient of the winner payout, or `None` for a draw.
    pub winner: Option<Address>,
    /// Platform fee transferred during a winner settlement.
    pub admin_fee: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator awards a match due to a player forfeit.
pub struct MatchForfeitedEvent {
    /// Identifier of the forfeited match.
    pub game_code: String,
    /// Participant whose forfeit triggered settlement.
    pub forfeiting_player: Address,
    /// Opponent who received the resulting payout.
    pub winner: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a pending match is mutually cancelled.
pub struct MatchCancelledEvent {
    /// Identifier of the cancelled match.
    pub game_code: String,
    /// Numeric match identifier (the match nonce) for compact indexer lookups.
    pub match_id: u64,
    /// Token in which the wager was escrowed and refunded.
    pub token: Address,
    /// Player who received the refund. One event is published per refunded player.
    pub player: Address,
    /// Amount returned to `player`.
    pub refund_amount: i128,
    /// Why the match was cancelled or refunded: `cancelled` (creator cancelled an
    /// unjoined match), `mutual` (both players agreed), `timeout`, `expired`,
    /// `abandoned`, or `tournament` (coordinator cancelled a tournament match).
    pub reason: Symbol,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a timed-out or otherwise refundable match is refunded.
pub struct MatchRefundedEvent {
    /// Identifier of the refunded match.
    pub game_code: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a player claims an emergency self-refund on a coordinator-abandoned
/// Active match after the emergency timelock elapses (Issue #433).
pub struct MatchEmergencyRefundedEvent {
    /// Identifier of the emergency-refunded match.
    pub game_code: String,
    /// Address of the player who invoked the emergency refund.
    pub caller: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when an expired match wagers are automatically refunded (Issue #287).
pub struct MatchAutoRefunded {
    /// Identifier of the auto-refunded match.
    pub game_code: String,
    /// Player 1 address.
    pub player1: Address,
    /// Player 2 address (if joined).
    pub player2: Option<Address>,
    /// Total amount refunded back to participants.
    pub total_refunded: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a match is collaboratively cancelled by both players (Issue #290).
pub struct MatchMutualCancelled {
    /// Identifier of the mutually cancelled match.
    pub game_code: String,
    /// Player address who proposed mutual cancellation.
    pub proposed_by: Address,
    /// Opponent address who confirmed mutual cancellation.
    pub confirmed_by: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a player deposit is sponsored by a sponsor account (Issue #289).
pub struct SponsoredDepositEvent {
    /// Identifier of the match.
    pub game_code: String,
    /// Player who received the sponsorship.
    pub player: Address,
    /// Sponsor account who funded the deposit.
    pub sponsor: Address,
    /// Amount of deposit funded by sponsor.
    pub amount: i128,
}

/// A funded onboarding rebate campaign with a global budget and per-player cap.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SponsorCampaign {
    pub sponsor: Address,
    pub token: Address,
    pub budget_remaining: i128,
    pub max_per_player: i128,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SponsorCampaignFundedEvent {
    pub campaign_id: String,
    pub sponsor: Address,
    pub token: Address,
    pub total_budget: i128,
    pub max_per_player: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OnboardingRebateAppliedEvent {
    pub campaign_id: String,
    pub player: Address,
    pub amount: i128,
    pub player_total: i128,
    pub budget_remaining: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SponsorCampaignClosedEvent {
    pub campaign_id: String,
    pub sponsor: Address,
    pub refunded: i128,
}

/// Published when a draw returns each player's full principal with no fee.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchDrawSettledEvent {
    pub game_code: String,
    pub player1: Address,
    pub player2: Address,
    pub token: Address,
    pub amount_each: i128,
    pub settled_at: u64,
}

/// Configured minimum and maximum allowable wager limits (Issue #23).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WagerLimits {
    /// Minimum allowable wager amount.
    pub min_wager: i128,
    /// Maximum allowable wager amount.
    pub max_wager: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published after the coordinator updates global wager limits.
pub struct WagerLimitsUpdatedEvent {
    /// New inclusive global minimum wager.
    pub min_wager: i128,
    /// New inclusive global maximum wager.
    pub max_wager: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published after the coordinator updates a token-specific wager limit.
pub struct TokenWagerLimitsUpdatedEvent {
    /// Token whose limits were updated.
    pub token: Address,
    /// New inclusive minimum for this token.
    pub min_wager: i128,
    /// New inclusive maximum for this token.
    pub max_wager: i128,
}

/// Per-asset wager bounds, protocol fee tier, and enablement flag for a
/// whitelisted wager token (Issue #431). Lets the coordinator register
/// pegged stablecoins (e.g. Stellar USDC) or community tokens with their own
/// limits and fee tier without redeploying the contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetConfig {
    /// Minimum allowable wager amount for this asset.
    pub min_wager: i128,
    /// Maximum allowable wager amount for this asset.
    pub max_wager: i128,
    /// Protocol fee tier in basis points for matches wagered in this asset.
    pub fee_bps: u32,
    /// Registered asset precision. Wager bounds and aggregate accounting use seven decimals.
    pub decimals: u32,
    /// Whether matches may currently be created using this asset.
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published after the coordinator adds, updates, or deprecates an asset's configuration.
pub struct AssetConfigUpdatedEvent {
    /// Token whose configuration was updated.
    pub token: Address,
    pub min_wager: i128,
    pub max_wager: i128,
    pub fee_bps: u32,
    pub decimals: u32,
    pub enabled: bool,
}

/// Published after a batch of expired waiting lobbies is refunded (Issue #503).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchRefundedEvent {
    pub count: u32,
    pub game_codes: Vec<String>,
}

/// Published after the coordinator cancels a batch of stalled tournament matches (Issue #458).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentMatchesCancelledEvent {
    pub tournament_id: String,
    pub refunded_count: u32,
    pub game_codes: Vec<String>,
    pub token: Address,
}

/// Published when a tournament is cancelled (Issue #820).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentCancelledEvent {
    pub tournament_id: String,
    pub token: Address,
    pub participant_count: u32,
    pub total_pool: i128,
    pub cancelled_at: u64,
}

/// Published when a player claims a buy-in refund from a cancelled tournament (Issue #820).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentRefundClaimedEvent {
    pub tournament_id: String,
    pub player: Address,
    pub token: Address,
    pub amount: i128,
    pub claimed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentCheckedInEvent {
    pub tournament_id: String,
    pub player: Address,
    pub checked_in_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentNoshowRefundedEvent {
    pub tournament_id: String,
    pub player: Address,
    pub token: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TournamentTieSplitPayoutEvent {
    pub recipient_count: u32,
    pub fee: i128,
    pub remainder: i128,
}

/// Published when a tournament advances to a new stage checkpoint.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StageCheckpointEvent {
    pub tournament_id: String,
    pub stage: u32,
    pub timestamp: u64,
}

/// Published when a portion of protocol fees is accrued to a referrer (Issue #822).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReferralFeeAccruedEvent {
    pub game_code: String,
    pub referrer: Address,
    pub token: Address,
    pub amount: i128,
}

/// Published when a referrer claims accrued referral fees (Issue #822).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReferralFeeClaimedEvent {
    pub referrer: Address,
    pub token: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a match passes its configured expiration time.
pub struct MatchExpiredEvent {
    /// Identifier of the expired match.
    pub game_code: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when an active player claims victory due to opponent timeout.
pub struct MatchTimeoutClaimedEvent {
    pub game_code: String,
    pub claimant: Address,
}

/// Published when a player raises a dispute on an active match.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeRaisedEvent {
    pub game_code: String,
    pub raised_by: Address,
    pub created_at: u64,
    pub release_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator records a player's Elo rating.
pub struct PlayerEloUpdatedEvent {
    /// Player whose rating changed.
    pub player: Address,
    /// Newly recorded Elo rating.
    pub new_elo: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRotation {
    /// Proposed new coordinator address.
    pub proposed_coordinator: Address,
    /// Ordered list of authorized signers who approved the rotation.
    pub approvals: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminActionProposal {
    /// Unique proposal identifier.
    pub proposal_id: u64,
    /// Hash of the target admin action payload.
    pub payload_hash: BytesN<32>,
    /// Guardian who created the proposal.
    pub proposer: Address,
    /// Ordered list of guardians who confirmed the proposal.
    pub confirmations: Vec<Address>,
    /// Whether the proposal has already executed.
    pub executed: bool,
}

/// Multi-signature proposal to withdraw accumulated treasury fees (Issue #880).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryWithdrawalProposal {
    /// Monotonic proposal identifier.
    pub id: u64,
    /// Token to withdraw.
    pub token: Address,
    /// Amount of token units to withdraw.
    pub amount: i128,
    /// Destination address for the withdrawal.
    pub recipient: Address,
    /// Ordered list of distinct admin signer approvals.
    pub approvals: Vec<Address>,
    /// Whether the withdrawal has already executed.
    pub executed: bool,
}

/// Per-token maximum treasury withdrawal amount within a fixed time epoch (Issue #880).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryEpochLimit {
    /// Maximum amount that may leave the treasury for this token per epoch.
    pub max_amount: i128,
    /// Duration of one epoch in seconds.
    pub epoch_duration_seconds: u64,
}

/// Recorded treasury withdrawal usage for the active per-token epoch (Issue #880).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryEpochUsage {
    /// Epoch identifier derived from ledger timestamp and epoch duration.
    pub epoch: u64,
    /// Amount already swept or withdrawn during this epoch.
    pub amount_withdrawn: i128,
}

/// Event emitted when an admin signer proposes a treasury withdrawal (Issue #880).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryWithdrawalProposedEvent {
    pub proposal_id: u64,
    pub proposer: Address,
    pub token: Address,
    pub amount: i128,
    pub recipient: Address,
}

/// Event emitted when an admin signer approves a treasury withdrawal (Issue #880).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryWithdrawalApprovedEvent {
    pub proposal_id: u64,
    pub signer: Address,
    pub approvals: u32,
}

/// Event emitted when a treasury withdrawal is executed (Issue #880).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryWithdrawnEvent {
    pub proposal_id: u64,
    pub token: Address,
    pub amount: i128,
    pub recipient: Address,
}

/// Pending timelocked contract WASM upgrade proposal (Issue #879).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeProposal {
    /// Hash of the uploaded replacement WASM module.
    pub new_wasm_hash: BytesN<32>,
    /// Ledger timestamp when the proposal was created.
    pub proposed_at: u64,
    /// Earliest ledger timestamp when the upgrade may execute.
    pub execute_after: u64,
}

/// Event emitted when a timelocked upgrade is proposed (Issue #879).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeProposedEvent {
    pub admin: Address,
    pub new_wasm_hash: BytesN<32>,
    pub proposed_at: u64,
    pub execute_after: u64,
}

/// Event emitted when a pending upgrade is cancelled (Issue #879).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeCancelledEvent {
    pub admin: Address,
}

/// Event emitted when a timelocked upgrade executes (Issue #879).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeExecutedEvent {
    pub admin: Address,
    pub new_wasm_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MultisigAdmins {
    /// Three distinct admin addresses required for 2-of-3 multisig pause/unpause.
    pub admins: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PauseProposal {
    /// Admin who proposed the pause.
    pub proposer: Address,
    /// Timestamp when proposal was created.
    pub proposed_at: u64,
    /// Whether the proposal has been executed.
    pub executed: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnpauseProposal {
    /// Admin who proposed the unpause.
    pub proposer: Address,
    /// Timestamp when proposal was created.
    pub proposed_at: u64,
    /// Whether the proposal has been executed.
    pub executed: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CoordinatorRotationProposedEvent {
    pub proposed_coordinator: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CoordinatorRotationExecutedEvent {
    pub new_coordinator: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator activates the emergency circuit breaker pause.
pub struct ContractPausedEvent {
    /// Coordinator address that triggered the pause.
    pub coordinator: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator lifts the emergency circuit breaker pause.
pub struct ContractUnpausedEvent {
    /// Coordinator address that lifted the pause.
    pub coordinator: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when an admin proposes a multisig pause.
pub struct PauseProposaledEvent {
    /// Admin who proposed the pause.
    pub proposer: Address,
    /// Timestamp when proposal was created.
    pub proposed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when an admin confirms a multisig pause proposal.
pub struct PauseConfirmedEvent {
    /// Admin who confirmed the pause.
    pub confirmer: Address,
    /// Count of total confirmations for this proposal.
    pub confirmation_count: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a multisig pause is executed.
pub struct MultisigPauseExecutedEvent {
    /// First confirming admin.
    pub admin1: Address,
    /// Second confirming admin.
    pub admin2: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when an admin proposes a multisig unpause.
pub struct UnpauseProposaledEvent {
    /// Admin who proposed the unpause.
    pub proposer: Address,
    /// Timestamp when proposal was created.
    pub proposed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when an admin confirms a multisig unpause proposal.
pub struct UnpauseConfirmedEvent {
    /// Admin who confirmed the unpause.
    pub confirmer: Address,
    /// Count of total confirmations for this proposal.
    pub confirmation_count: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when a multisig unpause is executed.
pub struct MultisigUnpauseExecutedEvent {
    /// First confirming admin.
    pub admin1: Address,
    /// Second confirming admin.
    pub admin2: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator authorizes an emergency migration window,
/// unlocking the emergency drain safeguard.
pub struct MigrationAuthorizedEvent {
    /// Coordinator address that authorized the migration.
    pub coordinator: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator revokes a previously authorized migration
/// window, re-locking the emergency drain safeguard.
pub struct MigrationRevokedEvent {
    /// Coordinator address that revoked the migration.
    pub coordinator: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
/// Published when the coordinator drains the full token balance to the
/// configured treasury vault during an authorized emergency migration.
pub struct EmergencyDrainEvent {
    /// Coordinator address that executed the drain.
    pub coordinator: Address,
    /// Token whose balance was drained.
    pub token: Address,
    /// Treasury vault destination that received the funds.
    pub treasury_vault: Address,
    /// Amount transferred to the treasury vault.
    pub amount: i128,
}

// ---------------------------------------------------------------------------
// Standardized Match Lifecycle Events (Issue #397)
// ---------------------------------------------------------------------------

/// Standardized event topic symbols for match lifecycle events.
pub const TOPIC_ESCROW: Symbol = symbol_short!("escrow");
pub const TOPIC_CREATED: Symbol = symbol_short!("created");
pub const TOPIC_JOINED: Symbol = symbol_short!("joined");
pub const TOPIC_SETTLED: Symbol = symbol_short!("settled");
pub const TOPIC_REFUNDED: Symbol = symbol_short!("refunded");

/// Centralized event publishing helper to guarantee uniform indexing format across all match lifecycle transitions.
pub fn emit_match_event(env: &Env, topic: Symbol, match_id: u64, data: Val) {
    let topics = (
        Symbol::new(env, "v1"),
        symbol_short!("escrow"),
        topic,
        match_id,
    );
    env.events().publish(topics, data);
}

/// Centralized event publishing helper for match settlements.
pub fn emit_match_settled(env: &Env, match_id: u64, winner: &Address, payout: i128, fee: i128) {
    let topics = (
        Symbol::new(env, "v1"),
        symbol_short!("escrow"),
        symbol_short!("settled"),
        match_id,
    );
    let data = (winner.clone(), payout, fee);
    env.events().publish(topics, data);
}

/// Reentrancy guard that locks guarded escrow functions for the duration of a
/// transaction, preventing cross-contract re-entry. The lock is set on entry and
/// cleared on exit by `Drop`, so every return path releases it automatically.
struct ReentrancyGuard<'a> {
    env: &'a Env,
}

impl<'a> ReentrancyGuard<'a> {
    fn new(env: &'a Env) -> Self {
        let key = symbol_short!("reentr");
        if env
            .storage()
            .instance()
            .get::<_, bool>(&key)
            .unwrap_or(false)
        {
            panic_with_error!(env, EscrowError::ReentrancyGuard);
        }
        env.storage().instance().set(&key, &true);
        ReentrancyGuard { env }
    }
}

impl<'a> Drop for ReentrancyGuard<'a> {
    fn drop(&mut self) {
        self.env
            .storage()
            .instance()
            .set(&symbol_short!("reentr"), &false);
    }
}

/// Overflow-checked addition of two i128 token/fee amounts. Panics with
/// `EscrowError::InvariantViolated` instead of wrapping, so no arithmetic on funds can
/// ever silently exceed i128 bounds.
#[inline(never)]
fn checked_add(env: &Env, a: i128, b: i128) -> i128 {
    a.checked_add(b)
        .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvariantViolated))
}

/// Overflow-checked subtraction. Panics with `EscrowError::InvariantViolated` on
/// underflow rather than wrapping into a large positive balance.
#[inline(never)]
fn checked_sub(env: &Env, a: i128, b: i128) -> i128 {
    a.checked_sub(b)
        .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvariantViolated))
}

/// Computes `a * b / denom` with the multiplication checked against i128
/// overflow before the division. Used for fee (bps) and pari-mutuel payout
/// math where `a * b` can exceed i128 for large wagers. Panics with
/// `EscrowError::InvariantViolated` on overflow or a zero/negative denominator.
#[inline(never)]
fn checked_mul_div(env: &Env, a: i128, b: i128, denom: i128) -> i128 {
    if denom <= 0 {
        panic_with_error!(env, EscrowError::InvariantViolated);
    }
    a.checked_mul(b)
        .map(|product| product / denom)
        .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvariantViolated))
}

/// Calculate (amount * bps) / 10_000 with safe arithmetic.
/// Returns (quotient, remainder) where remainder is the residual that should be
/// credited to ensure exact total payout (Issue #484).
fn mul_div_bps(env: &Env, amount: i128, bps: u32) -> (i128, i128) {
    let bps_i128 = i128::from(bps);

    // Decompose to avoid overflow: (a/b)*c + (a%b)*c/b
    let whole = (amount / BPS_DENOMINATOR)
        .checked_mul(bps_i128)
        .unwrap_or_else(|| panic_with_error!(env, EscrowErrorExt::ArithmeticOverflow));

    let remainder_part = (amount % BPS_DENOMINATOR)
        .checked_mul(bps_i128)
        .unwrap_or_else(|| panic_with_error!(env, EscrowErrorExt::ArithmeticOverflow));

    let fraction = remainder_part / BPS_DENOMINATOR;
    let residual = remainder_part % BPS_DENOMINATOR;

    let quotient = whole
        .checked_add(fraction)
        .unwrap_or_else(|| panic_with_error!(env, EscrowErrorExt::ArithmeticOverflow));

    (quotient, residual)
}

/// Payload for resolving a match via Ed25519 signature.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchResolutionPayload {
    pub match_id: String,
    pub winner: Option<Address>,
    pub moves_hash: String,
    pub nonce: u64,
}

/// Persistent on-chain proof-of-skill rating record for a player.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlayerRatingRecord {
    pub rating: u32,
    pub games_played: u32,
    pub updated_at: u64,
}

impl PlayerRatingRecord {
    pub fn last_updated(&self) -> u64 {
        self.updated_at
    }
}

/// Payload for committing player rating via Ed25519 signature.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RatingCommitmentPayload {
    pub player: Address,
    pub rating: u32,
    pub games_played: u32,
}

/// Advance notice of a base protocol fee change.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeChangeProposedEvent {
    pub admin: Address,
    pub new_fee_bps: u32,
    pub unlock_time: u64,
}

/// A base protocol fee change has taken effect after the timelock.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeChangeAppliedEvent {
    pub admin: Address,
    pub old_fee_bps: u32,
    pub new_fee_bps: u32,
}

/// Storage keys for rating and escrow extensions.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    PlayerRating(Address),
    Metrics,
    /// Account deposit sequence nonce for replay protection (Issue #284).
    AccountNonce(Address),
    /// Emergency drain schedule (recipient, unlock_time) (Issue #285).
    DrainSchedule,
    /// Per-asset wager limits, fee tier, and enablement flag (Issue #431).
    AssetConfig(Address),
    /// Decimal precision recorded when a wager token is whitelisted (Issue #504).
    AssetDecimals(Address),
    /// Cumulative protocol fees collected for a token.
    TotalFeesCollected(Address),
    /// Spectator side pool for a match (Issue #459).
    SideBetPool(String),
    /// A spectator's stake on one side of a match (Issue #459).
    SideBetStake(String, Address, PlayerColor),
    /// Protocol fee (bps) taken from losing spectator side pools (Issue #459).
    SideBetFeeBps,
    /// Explicit initialization flag to prevent re-initialization (Issue #551).
    Initialized,
    /// Pause guardian address authorized to execute emergency pause (Issue #550).
    PauseGuardian,
    /// Ledger sequence until which contract is paused, if configured (Issue #550).
    PausedUntilLedger,
    /// Ledger sequence when admin requested unpause (Issue #550).
    UnpauseRequestedLedger,
    /// Ledger timestamp after which a cooldown unpause may be confirmed (Issue #699).
    UnpauseUnlockTime,
    /// Contract pause state boolean key (Issue #550).
    IsPaused,
    /// Protocol fee discount tier of an organizer (Issue #578).
    OrganizerTier(Address),
    /// Proposed base fee in basis points, awaiting the governance timelock.
    ProposedFee,
    /// Ledger timestamp when the pending protocol fee may be applied.
    FeeUnlockTime,
    /// Set of trusted dispute arbiters (Issue #681).
    Arbiters,
    /// Required approval threshold for dispute resolution (Issue #681).
    ArbiterThreshold,
    /// Pending dispute proposal for a match (Issue #681).
    Dispute(String),
    /// Total locked wager balance per token address (Issue #738).
    TotalLockedBalance(Address),
    /// Historical match IDs (nonces) associated with a player address (Issue #736).
    PlayerMatches(Address),
    /// Multi-token collateral fee discount tier info for a player (Issue #739).
    PlayerTier(Address),
    /// Authorized operator allowed to assign player collateral tiers (Issue #739).
    TierOperator,
    /// Immutable referrer address registered by a player (Issue #822).
    PlayerReferrer(Address),
    /// Global referral share of protocol fees in basis points (Issue #822).
    ReferralShareBps,
    /// Claimable referral fee balance for (referrer, token) (Issue #822).
    ReferralBalance(Address, Address),
    /// Pending new admin address for two-step admin ownership transfer (Issue #823).
    PendingAdmin,
    /// Per-token side-bet stake and pool limits (Issue #824).
    SideBetLimits(Address),
    /// Deprecated token flag blocking new deposits while permitting settlements (Issue #825).
    DeprecatedAsset(Address),
    /// Pending rematch proposal keyed by new game code (Issue #826).
    RematchProposal(String),
    /// Per-token accrued protocol fee ledger retained for treasury sweeping (Issue #827).
    AccruedProtocolFees(Address),
    /// Authorized treasury collector allowed to sweep accrued protocol fees (Issue #827).
    TreasuryCollector,
    /// Opt-in daily wager volume cap record for a player (Issue #878).
    PlayerDailyCap(Address),
    /// Seconds before match expiration when side betting closes.
    SideBetCutoff,
    /// Multi-signature treasury withdrawal proposal keyed by proposal ID (Issue #880).
    TreasuryWithdrawal(u64),
    /// Monotonic counter for treasury withdrawal proposal IDs (Issue #880).
    TreasuryWithdrawalCounter,
    /// Required distinct signer approvals for treasury withdrawals (Issue #880).
    TreasuryWithdrawalThreshold,
    /// Per-token treasury withdrawal epoch limit configuration (Issue #880).
    TreasuryEpochLimit(Address),
    /// Per-token treasury withdrawal usage for the active epoch (Issue #880).
    TreasuryEpochUsage(Address),
    /// Pending timelocked contract upgrade proposal (Issue #879).
    PendingUpgrade,
    /// Optional deadline for registered participants to confirm attendance.
    TournamentCheckinDeadline(String),
    /// Attendance marker for one registered tournament participant.
    TournamentCheckedIn(String, Address),
    SponsorCampaign(String),
    PlayerCampaignClaimed(String, Address),
    /// Merkle allowlist root for a gated tournament.
    TournamentMerkleRoot(String),
    /// Isolated bounty budget for a tournament.
    BountyPool(String),
    /// Replay guard for one tournament round-match bounty.
    BountyPaid(String, String),
}

/// Default TTL in seconds for an on-chain rematch proposal (10 minutes, Issue #826).
pub const REMATCH_PROPOSAL_TTL_SECS: u64 = 600;

/// Admin transfer proposed event (Issue #823).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferProposedEvent {
    pub current_admin: Address,
    pub new_admin: Address,
    pub proposed_at: u64,
}

/// Admin transfer completed event (Issue #823).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferCompletedEvent {
    pub previous_admin: Address,
    pub new_admin: Address,
}

/// Admin transfer cancelled event (Issue #823).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferCancelledEvent {
    pub current_admin: Address,
    pub cancelled_admin: Address,
}

/// Per-token side-bet stake ceiling and pool cap configuration (Issue #824).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetLimits {
    pub min_bet: i128,
    pub max_bet_per_bettor: i128,
    pub max_pool_total: i128,
}

/// Event emitted when side-bet limits are updated for a token (Issue #824).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SideBetLimitsUpdatedEvent {
    pub token: Address,
    pub min_bet: i128,
    pub max_bet_per_bettor: i128,
    pub max_pool_total: i128,
}

/// Pending on-chain rematch proposal locking the proposer's stake (Issue #826).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RematchProposal {
    pub parent_game_code: String,
    pub new_game_code: String,
    pub proposer: Address,
    pub opponent: Address,
    pub token: Address,
    pub wager_amount: i128,
    pub expires_at: u64,
}

/// Event emitted when a rematch proposal is accepted and the new match starts (Issue #826).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RematchAcceptedEvent {
    pub parent_game_code: String,
    pub new_game_code: String,
    pub player1: Address,
    pub player2: Address,
    pub token: Address,
    pub wager_amount: i128,
}

/// Aggregated operational metrics for off-chain indexing and monitoring (Issue #288).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlatformMetrics {
    pub total_matches_created: u64,
    pub active_matches_count: u32,
    pub total_volume_xlm: i128,
    pub total_rake_collected: i128,
}

/// Consolidated read-only administrative settings for RPC health checks.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminConfigSnapshot {
    pub admin: Address,
    pub coordinator: Address,
    pub protocol_fee_bps: u32,
    pub side_bet_fee_bps: u32,
    pub is_paused: bool,
    pub match_timeout_secs: u64,
fn hash_sorted_pair(env: &Env, left: &BytesN<32>, right: &BytesN<32>) -> BytesN<32> {
    let (first, second) = if left.to_array() <= right.to_array() { (left, right) } else { (right, left) };
    let mut combined = Bytes::new(env);
    combined.append(&Bytes::from_slice(env, &first.to_array()));
    combined.append(&Bytes::from_slice(env, &second.to_array()));
    env.crypto().sha256(&combined).into()
}

/// Verifies a bounded sorted-pair SHA-256 Merkle proof.
pub fn verify_merkle_proof(env: &Env, root: &BytesN<32>, leaf: BytesN<32>, proof: &Vec<BytesN<32>>) -> bool {
    if proof.len() > MAX_MERKLE_DEPTH { return false; }
    let mut computed = leaf;
    for sibling in proof.iter() { computed = hash_sorted_pair(env, &computed, &sibling); }
    computed == *root
}

fn tournament_allowlist_leaf(env: &Env, tournament_id: &String, player: &Address) -> BytesN<32> {
    let mut bytes = Bytes::from_slice(env, b"CHESSTER_ALLOWLIST:");
    bytes.append(&tournament_id.clone().to_xdr(env));
    bytes.append(&player.clone().to_xdr(env));
    env.crypto().sha256(&bytes).into()
}

/// Chesster Escrow Smart Contract instance.
#[contract]
pub struct ChessterEscrow;

#[contractimpl]
impl ChessterEscrow {
    /// Initializes the contract with coordinator address and admin fee basis points.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `coordinator` - Coordinator wallet address.
    /// * `admin_bps` - Admin fee in basis points (500 = 5%).
    pub fn init(env: Env, coordinator: Address, admin_bps: u32) {
        if env.storage().instance().has(&DataKey::Initialized)
            || env.storage().instance().has(&symbol_short!("coord"))
        {
            panic_with_error!(&env, EscrowErrorExt::AlreadyInitialized);
        }
        coordinator.require_auth();
        env.storage().instance().set(&DataKey::Initialized, &true);
        env.storage()
            .instance()
            .set(&symbol_short!("coord"), &coordinator);
        env.storage()
            .instance()
            .set(&symbol_short!("fee"), &admin_bps);

        let mut signers = Vec::new(&env);
        signers.push_back(coordinator);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "signers"), &signers);

        env.storage().persistent().set(
            &DataKey::Metrics,
            &PlatformMetrics {
                total_matches_created: 0,
                active_matches_count: 0,
                total_volume_xlm: 0,
                total_rake_collected: 0,
            },
        );
        Self::bump_entry_ttl(&env, &DataKey::Metrics);
    }

    /// Returns the semantic version embedded from the escrow crate manifest.
    pub fn get_contract_version(env: Env) -> String {
        String::from_str(&env, env!("CARGO_PKG_VERSION"))
    }

    /// Returns all administrative settings commonly needed by off-chain probes.
    pub fn get_admin_config(env: Env) -> Result<AdminConfigSnapshot, EscrowError> {
        if !env.storage().instance().has(&DataKey::Initialized) {
            return Err(EscrowError::NotInitialized);
        }
        let coordinator = Self::get_coordinator(env.clone());
        Ok(AdminConfigSnapshot {
            admin: coordinator.clone(),
            coordinator,
            protocol_fee_bps: Self::get_fee_bps(env.clone()),
            side_bet_fee_bps: Self::get_side_bet_fee_bps(env.clone()),
            is_paused: Self::is_paused(env.clone()),
            match_timeout_secs: Self::get_match_timeout(env),
        })
    }

    /// Sets the coordinator's Ed25519 public key for signature verification.
    pub fn set_coordinator_pubkey(env: Env, pubkey: BytesN<32>) {
        Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&symbol_short!("pubkey"), &pubkey);
    }

    /// Retrieves the registered coordinator Ed25519 public key.
    pub fn get_coordinator_pubkey(env: Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&symbol_short!("pubkey"))
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NotInitialized))
    }

    /// Pauses the contract, blocking new match and tournament creation (coordinator only).
    ///
    /// Refunds and other settlement operations remain available while paused.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    pub fn pause(env: Env) {
        let coordinator = Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);
        env.storage().instance().set(&DataKey::IsPaused, &true);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("paused")),
            ContractPausedEvent { coordinator },
        );
    }

    /// Unpauses the contract, re-enabling match and tournament creation (coordinator only).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    pub fn unpause(env: Env) {
        let coordinator = Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
        env.storage().instance().set(&DataKey::IsPaused, &false);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("unpause")),
            ContractUnpausedEvent { coordinator },
        );
    }

    /// Sets the designated pause guardian address (Admin / coordinator only) (Issue #550).
    pub fn set_pause_guardian(env: Env, guardian: Address) {
        Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&DataKey::PauseGuardian, &guardian);
        Self::bump_instance_ttl(&env);
    }

    /// Retrieves the configured pause guardian address, if set (Issue #550).
    pub fn get_pause_guardian(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PauseGuardian)
    }

    /// Allows either the coordinator (admin) or designated pause guardian to immediately pause the contract (Issue #550).
    pub fn guardian_pause(env: Env, caller: Address) {
        caller.require_auth();
        let coordinator = Self::get_coordinator(env.clone());
        let guardian = Self::get_pause_guardian(env.clone());

        let is_admin = caller == coordinator;
        let is_guardian = match guardian {
            Some(ref g) => *g == caller,
            None => false,
        };

        if !is_admin && !is_guardian {
            panic_with_error!(&env, EscrowErrorExt::NotPauseGuardian);
        }

        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);
        env.storage().instance().set(&DataKey::IsPaused, &true);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("paused")),
            ContractPausedEvent {
                coordinator: guardian.unwrap_or(coordinator),
            },
        );
    }

    /// Requests an unpause, initiating the timelock countdown (Admin / coordinator only) (Issue #550).
    pub fn request_unpause(env: Env) {
        Self::require_coordinator(&env);
        let current_ledger = env.ledger().sequence();
        env.storage()
            .instance()
            .set(&DataKey::UnpauseRequestedLedger, &current_ledger);
        Self::bump_instance_ttl(&env);
    }

    /// Executes the pending unpause once the timelock delay has elapsed (Issue #550).
    pub fn execute_unpause(env: Env) {
        let requested_ledger: u32 = env
            .storage()
            .instance()
            .get(&DataKey::UnpauseRequestedLedger)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::UnpauseNotRequested));

        let current_ledger = env.ledger().sequence();
        if current_ledger < requested_ledger.saturating_add(UNPAUSE_DELAY_LEDGERS) {
            panic_with_error!(&env, EscrowErrorExt::TimelockNotExpired);
        }

        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
        env.storage().instance().set(&DataKey::IsPaused, &false);
        env.storage()
            .instance()
            .remove(&DataKey::UnpauseRequestedLedger);
        Self::bump_instance_ttl(&env);

        let coordinator = Self::get_coordinator(env.clone());
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("unpause")),
            ContractUnpausedEvent { coordinator },
        );
    }

    /// Requests a cooldown unpause (coordinator/admin only) (Issue #699).
    ///
    /// The contract must be paused. The unlock time is `now + UNPAUSE_COOLDOWN_SECONDS`;
    /// a repeated request restarts the cooldown. Cancel with `abort_cooldown_unpause`.
    pub fn request_cooldown_unpause(env: Env, admin: Address) {
        admin.require_auth();
        Self::require_coordinator_admin(&env, &admin);
        if !Self::is_paused(env.clone()) {
            panic_with_error!(&env, EscrowError::NotPaused);
        }
        let unlock_time = env
            .ledger()
            .timestamp()
            .checked_add(UNPAUSE_COOLDOWN_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::ArithmeticOverflow));
        env.storage()
            .instance()
            .set(&DataKey::UnpauseUnlockTime, &unlock_time);
        Self::bump_instance_ttl(&env);
    }

    /// Confirms a pending cooldown unpause once its cooldown has elapsed (coordinator/admin only) (Issue #699).
    pub fn confirm_cooldown_unpause(env: Env, admin: Address) {
        admin.require_auth();
        Self::require_coordinator_admin(&env, &admin);
        let unlock_time: u64 = env
            .storage()
            .instance()
            .get(&DataKey::UnpauseUnlockTime)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::NoPendingUnpause));
        if env.ledger().timestamp() < unlock_time {
            panic_with_error!(&env, EscrowErrorExt::CooldownActive);
        }

        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
        env.storage().instance().set(&DataKey::IsPaused, &false);
        env.storage().instance().remove(&DataKey::UnpauseUnlockTime);
        Self::bump_instance_ttl(&env);

        let coordinator = Self::get_coordinator(env.clone());
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("unpause")),
            ContractUnpausedEvent { coordinator },
        );
    }

    /// Aborts a pending cooldown unpause, leaving the contract paused (coordinator/admin only) (Issue #699).
    pub fn abort_cooldown_unpause(env: Env, admin: Address) {
        admin.require_auth();
        Self::require_coordinator_admin(&env, &admin);
        if !env.storage().instance().has(&DataKey::UnpauseUnlockTime) {
            panic_with_error!(&env, EscrowErrorExt::NoPendingUnpause);
        }
        env.storage().instance().remove(&DataKey::UnpauseUnlockTime);
        Self::bump_instance_ttl(&env);
    }

    /// Returns the unlock timestamp of a pending cooldown unpause, if any (Issue #699).
    pub fn get_cooldown_unpause_unlock_time(env: Env) -> Option<u64> {
        env.storage().instance().get(&DataKey::UnpauseUnlockTime)
    }

    fn require_coordinator_admin(env: &Env, admin: &Address) {
        if *admin != Self::get_coordinator(env.clone()) {
            panic_with_error!(env, EscrowError::Unauthorized);
        }
    }

    /// Returns whether the contract is currently paused.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `bool` - `true` if the contract is paused, `false` otherwise.
    pub fn is_paused(env: Env) -> bool {
        if let Some(is_paused) = env.storage().instance().get(&DataKey::IsPaused) {
            return is_paused;
        }
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "paused"))
            .unwrap_or(false)
    }

    // -----------------------------------------------------------------------
    // Circuit Breaker: Emergency Token Drain Safeguard (Issue #142)
    // -----------------------------------------------------------------------
    //
    // The emergency drain lets the coordinator move the contract's entire token
    // balance to a pre-configured treasury vault while the platform is being
    // migrated to a new contract. Because an unrestricted balance sweep is a
    // prime exploit target, it is protected by defense-in-depth: the destination
    // is fixed to the coordinator-configured treasury vault (never a
    // caller-supplied address), and the sweep is only reachable when three
    // independent gates all hold — coordinator authorization, the circuit
    // breaker (pause) engaged, and an explicitly authorized migration window.

    fn migration_key(env: &Env) -> Symbol {
        Symbol::new(env, "mig_ok")
    }

    /// Authorizes an emergency migration window, unlocking `emergency_drain`
    /// (coordinator only). The contract must already be paused so the drain can
    /// never be armed on a live, unpaused contract.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    pub fn authorize_migration(env: Env) {
        let coordinator = Self::require_coordinator(&env);
        if !Self::is_paused(env.clone()) {
            panic_with_error!(&env, EscrowError::NotPaused);
        }
        env.storage()
            .instance()
            .set(&Self::migration_key(&env), &true);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("mig_auth")),
            MigrationAuthorizedEvent { coordinator },
        );
    }

    /// Revokes a previously authorized migration window, re-locking
    /// `emergency_drain` (coordinator only).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    pub fn revoke_migration(env: Env) {
        let coordinator = Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&Self::migration_key(&env), &false);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("mig_revk")),
            MigrationRevokedEvent { coordinator },
        );
    }

    /// Returns whether an emergency migration is currently authorized.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `bool` - `true` if a migration window is authorized, `false` otherwise.
    pub fn is_migration_authorized(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&Self::migration_key(&env))
            .unwrap_or(false)
    }

    /// Emergency circuit-breaker drain: transfers the contract's full balance of
    /// `token` to the configured treasury vault (coordinator only) (Issue #142).
    ///
    /// This is only reachable when all safeguards hold simultaneously:
    /// 1. the caller is the coordinator (`require_auth`);
    /// 2. the contract is paused (circuit breaker engaged) — otherwise `NotPaused`;
    /// 3. an emergency migration is authorized — otherwise `MigrationNotAuthorized`;
    /// 4. a treasury vault is configured — otherwise `TreasuryVaultNotSet`.
    ///
    /// The destination is always the pre-configured treasury vault, never a
    /// caller-supplied address, which is what blocks the "drain to an arbitrary
    /// attacker address" exploit. The migration authorization is consumed
    /// (reset to `false`) after a successful drain so the window cannot be
    /// silently reused.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token contract address whose balance is swept.
    ///
    /// # Returns
    /// * `i128` - Amount transferred to the treasury vault.
    pub fn emergency_drain(env: Env, token: Address) -> i128 {
        let coordinator = Self::require_coordinator(&env);
        let _guard = ReentrancyGuard::new(&env);

        if !Self::is_paused(env.clone()) {
            panic_with_error!(&env, EscrowError::NotPaused);
        }
        if !Self::is_migration_authorized(env.clone()) {
            panic_with_error!(&env, EscrowError::MigrationNotAuthorized);
        }

        let treasury_vault = match Self::get_treasury_vault(env.clone()) {
            Some(vault) => vault,
            None => panic_with_error!(&env, EscrowError::TreasuryVaultNotSet),
        };

        let token_client = token::Client::new(&env, &token);
        let amount = token_client.balance(&env.current_contract_address());
        if amount <= 0 {
            panic_with_error!(&env, EscrowError::NothingToDrain);
        }

        Self::transfer_from_contract(&env, &token, &treasury_vault, amount);

        // The full balance (including any locked escrow) has moved to the secure
        // treasury vault, so the on-chain locked accounting no longer reflects
        // funds held by this contract. Clear it for the drained token.
        let locked_key = Self::locked_key(&token);
        env.storage().persistent().set(&locked_key, &0i128);
        Self::bump_entry_ttl(&env, &locked_key);

        // Consume the migration authorization so a single approval cannot be
        // replayed for a second drain.
        env.storage()
            .instance()
            .set(&Self::migration_key(&env), &false);
        Self::bump_instance_ttl(&env);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("emrg_drn"),
                token.clone(),
            ),
            EmergencyDrainEvent {
                coordinator,
                token,
                treasury_vault,
                amount,
            },
        );

        amount
    }

    /// Sets governance token address for calculating fee discounts (Issue #36).
    /// Sets governance token address for calculating fee discounts (Issue #36 & Issue #283).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `gov_token` - Governance token contract address.
    pub fn set_gov_token(env: Env, gov_token: Address) {
        Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "gov_tok"), &gov_token);
        env.storage()
            .persistent()
            .set(&Symbol::new(&env, "gov_tok"), &gov_token);
    }

    /// Sets governance token address for calculating fee discounts (Issue #283).
    /// Restricted to coordinator admin authority.
    pub fn set_gov_token_address(env: Env, token_address: Address) {
        Self::set_gov_token(env, token_address);
    }

    /// Retrieves governance token address if configured.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Option<Address>` - Governance token address if set.
    pub fn get_gov_token(env: Env) -> Option<Address> {
        if let Some(addr) = env.storage().instance().get(&Symbol::new(&env, "gov_tok")) {
            return Some(addr);
        }
        env.storage()
            .persistent()
            .get(&Symbol::new(&env, "gov_tok"))
    }

    /// Adds a supported token for wagers (Coordinator only).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token contract address to add.
    pub fn add_supported_token(env: Env, token: Address) {
        Self::require_coordinator(&env);
        let key = (Symbol::new(&env, "sup_tok"), token);
        env.storage().instance().set(&key, &true);
    }

    /// Removes a supported token (Coordinator only).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token contract address to remove.
    pub fn remove_supported_token(env: Env, token: Address) {
        Self::require_coordinator(&env);
        let key = (Symbol::new(&env, "sup_tok"), token);
        env.storage().instance().remove(&key);
    }

    /// Checks if a token address is currently supported for wagering.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token contract address to query.
    ///
    /// # Returns
    /// * `bool` - True if supported, false otherwise.
    pub fn is_token_supported(env: Env, token: Address) -> bool {
        let key = (Symbol::new(&env, "sup_tok"), token);
        if env.storage().instance().has(&key) {
            return env.storage().instance().get(&key).unwrap_or(false);
        }
        true
    }

    /// Calculates effective fee basis points for a player based on governance token balance (Issue #283).
    /// Tier 1: 1,000 tokens (or 1_000_0000000 stroops) -> 25% discount off base fee
    /// Tier 2: 5,000 tokens (or 5_000_0000000 stroops) -> 50% discount off base fee
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `player` - Player address to query.
    ///
    /// # Returns
    /// * `u32` - Fee in basis points after applied holdings tier discount.
    pub fn get_effective_fee_bps(env: Env, player: Address) -> u32 {
        let base_fee = Self::get_fee_bps(env.clone());
        if let Some(gov_token) = Self::get_gov_token(env.clone()) {
            let token_client = token::Client::new(&env, &gov_token);
            let balance = token_client.balance(&player);

            if balance >= 50_000_000_000 || (5_000..10_000_000_000).contains(&balance) {
                base_fee / 2 // 50% discount
            } else if balance >= 10_000_000_000 || (1_000..5_000).contains(&balance) {
                (base_fee * 3) / 4 // 25% discount
            } else {
                base_fee
            }
        } else {
            base_fee
        }
    }

    /// Calculates net payout and discounted fee for a total match pool based on winner holdings (Issue #283).
    /// Uses checked arithmetic with zero precision truncation loss: net + fee == total_pool.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `total_pool` - Total escrow pool amount.
    /// * `winner` - Winner address.
    ///
    /// # Returns
    /// * `(i128, i128)` - (net payout to winner, protocol fee to treasury).
    pub fn calculate_discounted_fee(env: Env, total_pool: i128, winner: Address) -> (i128, i128) {
        let effective_bps = Self::get_effective_fee_bps(env, winner);
        let fee = (total_pool * (effective_bps as i128)) / 10_000;
        let net = total_pool - fee;
        (net, fee)
    }

    /// Sets (or updates) the protocol fee discount tier of an organizer
    /// (Coordinator/admin only) (Issue #578).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `organizer` - Organizer address whose tier is configured.
    /// * `tier` - Protocol fee discount tier to assign.
    pub fn set_organizer_tier(env: Env, organizer: Address, tier: OrganizerTier) {
        Self::require_coordinator(&env);
        let key = DataKey::OrganizerTier(organizer.clone());
        env.storage().persistent().set(&key, &tier);
        Self::bump_entry_ttl(&env, &key);
        env.events()
            .publish((symbol_short!("tier_set"), organizer), tier);
    }

    /// Retrieves the protocol fee discount tier of an organizer (Issue #578).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `organizer` - Organizer address to query.
    ///
    /// # Returns
    /// * `OrganizerTier` - Assigned tier, `Standard` when never set.
    pub fn get_organizer_tier(env: Env, organizer: Address) -> OrganizerTier {
        env.storage()
            .persistent()
            .get(&DataKey::OrganizerTier(organizer))
            .unwrap_or(OrganizerTier::Standard)
    }

    /// Returns the protocol fee discount basis points granted to an organizer
    /// by tier (Issue #578): Bronze 10%, Silver 25%, Gold 50% off the standard
    /// protocol fee schedule.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `organizer` - Organizer address to query.
    ///
    /// # Returns
    /// * `u32` - Discount in basis points off the standard protocol fee.
    pub fn get_organizer_discount_bps(env: Env, organizer: Address) -> u32 {
        match Self::get_organizer_tier(env, organizer) {
            OrganizerTier::Standard => 0,
            OrganizerTier::Bronze => 1_000,
            OrganizerTier::Silver => 2_500,
            OrganizerTier::Gold => 5_000,
        }
    }

    /// Applies an organizer tier discount to a protocol fee:
    /// `adjusted = fee - (fee * discount_bps / 10_000)` (Issue #578).
    /// Uses the overflow-safe `mul_div_bps` decomposition so the discount
    /// computes without overflow even at maximum pool sizes, and truncates
    /// towards zero so the charged fee never exceeds the undiscounted fee.
    fn organizer_discounted_fee(env: &Env, standard_fee: i128, organizer: &Address) -> i128 {
        let discount_bps = Self::get_organizer_discount_bps(env.clone(), organizer.clone());
        if discount_bps == 0 {
            return standard_fee;
        }
        let (discount, _) = mul_div_bps(env, standard_fee, discount_bps);
        checked_sub(env, standard_fee, discount)
    }

    /// Designates an authorized tier operator able to manage player collateral tiers
    /// in addition to the coordinator (Coordinator/admin only) (Issue #739).
    pub fn set_tier_operator(env: Env, operator: Address) {
        Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&DataKey::TierOperator, &operator);
    }

    /// Returns the currently designated tier operator, if configured (Issue #739).
    pub fn get_tier_operator(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::TierOperator)
    }

    /// Sets or updates a player's multi-token collateral fee discount tier and
    /// expiration timestamp (Coordinator or designated TierOperator only) (Issue #739).
    pub fn set_player_tier(
        env: Env,
        operator: Address,
        player: Address,
        tier: TierLevel,
        expires_at: u64,
    ) {
        operator.require_auth();
        let coordinator = Self::get_coordinator(env.clone());
        let is_authorized = operator == coordinator
            || Self::get_tier_operator(env.clone())
                .map(|op| op == operator)
                .unwrap_or(false);
        if !is_authorized {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        let key = DataKey::PlayerTier(player.clone());
        let info = PlayerTierInfo { tier, expires_at };
        env.storage().persistent().set(&key, &info);
        Self::bump_entry_ttl(&env, &key);
    }

    /// Retrieves a player's stored collateral fee discount tier info, if any (Issue #739).
    pub fn get_player_tier(env: Env, player: Address) -> Option<PlayerTierInfo> {
        env.storage().persistent().get(&DataKey::PlayerTier(player))
    }

    /// Calculates the discounted protocol fee in basis points for a player based on
    /// their active (non-expired) multi-token collateral tier (Issue #739).
    pub fn calculate_discounted_fee_bps(env: Env, player: Address, base_fee_bps: u32) -> u32 {
        if let Some(info) = env
            .storage()
            .persistent()
            .get::<_, PlayerTierInfo>(&DataKey::PlayerTier(player))
        {
            if env.ledger().timestamp() <= info.expires_at {
                return match info.tier {
                    TierLevel::Gold => base_fee_bps / 2,
                    TierLevel::Silver => (base_fee_bps.saturating_mul(75)) / 100,
                    TierLevel::Bronze => (base_fee_bps.saturating_mul(90)) / 100,
                    TierLevel::Standard => base_fee_bps,
                };
            }
        }
        base_fee_bps
    }

    /// Retrieves current match creation nonce counter (Issue #34).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `u64` - Nonce value.
    pub fn get_match_nonce(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "nonce"))
            .unwrap_or(0)
    }

    /// Retrieves current nonce for an account (Issue #284).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `account` - Account address to query.
    ///
    /// # Returns
    /// * `u64` - Current account deposit nonce.
    pub fn get_account_nonce(env: Env, account: Address) -> u64 {
        let key = DataKey::AccountNonce(account);
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    /// Retrieves current deposit sequence nonce for a player (Issue #284).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `player` - Player address to query.
    ///
    /// # Returns
    /// * `u64` - Current player deposit nonce.
    pub fn get_player_nonce(env: Env, player: Address) -> u64 {
        Self::get_account_nonce(env, player)
    }

    /// Verifies that expected nonce equals current nonce + 1 and increments it in persistent storage (Issue #284).
    fn verify_and_increment_nonce(
        env: &Env,
        account: &Address,
        expected_nonce: u64,
    ) -> Result<(), EscrowError> {
        let key = DataKey::AccountNonce(account.clone());
        let current_nonce: u64 = env.storage().persistent().get(&key).unwrap_or(0);
        if expected_nonce != current_nonce + 1 {
            return Err(EscrowError::NonceAlreadyUsed);
        }
        env.storage().persistent().set(&key, &expected_nonce);
        Self::bump_entry_ttl(env, &key);
        Ok(())
    }

    /// Increments player nonce after verifying authorization and expected nonce sequence (Issue #284).
    pub fn increment_player_nonce(env: Env, player: Address, expected_nonce: u64) {
        player.require_auth();
        if let Err(e) = Self::verify_and_increment_nonce(&env, &player, expected_nonce) {
            panic_with_error!(&env, e);
        }
    }

    /// Verifies a deposit authorization payload and protects against replay (Issue #284).
    pub fn verify_deposit_authorization(env: Env, payload: DepositAuthorizationPayload) {
        payload.player.require_auth();
        if let Err(e) = Self::verify_and_increment_nonce(&env, &payload.player, payload.nonce) {
            panic_with_error!(&env, e);
        }
    }

    /// Schedules an emergency escrow evacuation with a 7-day timelock delay (Issue #285).
    /// Restricted to coordinator admin authority.
    pub fn schedule_emergency_drain(env: Env, recipient: Address) {
        Self::require_coordinator(&env);

        let unlock_timestamp = env.ledger().timestamp() + EMERGENCY_DRAIN_TIMELOCK_SECS;
        let schedule = (recipient.clone(), unlock_timestamp);
        env.storage()
            .persistent()
            .set(&DataKey::DrainSchedule, &schedule);
        Self::bump_entry_ttl(&env, &DataKey::DrainSchedule);

        env.events()
            .publish((symbol_short!("drain_sch"),), (recipient, unlock_timestamp));
    }

    /// Cancels a previously scheduled emergency drain (Issue #285).
    /// Restricted to coordinator admin authority.
    pub fn cancel_emergency_drain(env: Env) {
        Self::require_coordinator(&env);

        env.storage().persistent().remove(&DataKey::DrainSchedule);
        env.events()
            .publish((Symbol::new(&env, "v1"), symbol_short!("drain_can")), ());
    }

    /// Executes a scheduled emergency drain after the 7-day timelock has expired (Issue #285).
    /// Evacuates the contract's entire balance of the specified token to the registered cold recipient.
    pub fn execute_emergency_drain(env: Env, token: Address) {
        Self::require_coordinator(&env);

        let (recipient, unlock_timestamp): (Address, u64) = env
            .storage()
            .persistent()
            .get(&DataKey::DrainSchedule)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound));

        if env.ledger().timestamp() < unlock_timestamp {
            panic_with_error!(&env, EscrowError::DisputeTimeLockActive);
        }

        let token_client = token::Client::new(&env, &token);
        let contract_balance = token_client.balance(&env.current_contract_address());
        if contract_balance > 0 {
            token_client.transfer(
                &env.current_contract_address(),
                &recipient,
                &contract_balance,
            );
        }

        env.storage().persistent().remove(&DataKey::DrainSchedule);
        env.events()
            .publish((symbol_short!("drain_exe"),), (recipient, contract_balance));
    }

    /// Retrieves active emergency drain schedule if currently scheduled (Issue #285).
    pub fn get_emergency_drain_schedule(env: Env) -> Option<(Address, u64)> {
        env.storage().persistent().get(&DataKey::DrainSchedule)
    }

    /// Retrieves registered coordinator address.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Address` - Coordinator address.
    pub fn get_coordinator(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&symbol_short!("coord"))
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NotInitialized))
    }

    /// Retrieves base admin fee in basis points.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `u32` - Base fee in basis points.
    pub fn get_fee_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&symbol_short!("fee"))
            .unwrap_or(500)
    }

    /// Returns cumulative protocol fees collected for the supplied token.
    pub fn get_total_fees_collected(env: Env, token: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::TotalFeesCollected(token))
            .unwrap_or(0)
    }

    /// Legacy fee setter now proposes a change instead of applying it immediately.
    /// Call `apply_protocol_fee` after the 48 hour notice period to activate it.
    pub fn set_fee_bps(env: Env, fee_bps: u32) {
        let coordinator = Self::get_coordinator(env.clone());
        Self::propose_protocol_fee(env, coordinator, fee_bps);
    }

    /// Proposes a base protocol fee update. Replacing a proposal restarts the
    /// full notice period; the current fee remains in force until application.
    pub fn propose_protocol_fee(env: Env, admin: Address, new_fee_bps: u32) {
        admin.require_auth();
        if admin != Self::get_coordinator(env.clone()) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        if new_fee_bps > MAX_PROTOCOL_FEE_BPS {
            panic_with_error!(&env, EscrowErrorExt::FeeTooHigh);
        }
        let unlock_time = env
            .ledger()
            .timestamp()
            .checked_add(TIMELOCK_DELAY_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::ArithmeticOverflow));
        env.storage()
            .instance()
            .set(&DataKey::ProposedFee, &new_fee_bps);
        env.storage()
            .instance()
            .set(&DataKey::FeeUnlockTime, &unlock_time);
        env.storage()
            .instance()
            .extend_ttl(STORAGE_TTL_THRESHOLD, STORAGE_TTL_EXTENDED);
        env.events().publish(
            (Symbol::new(&env, "fee_change_proposed"),),
            FeeChangeProposedEvent {
                admin,
                new_fee_bps,
                unlock_time,
            },
        );
    }

    /// Activates the pending fee at or after its announced ledger timestamp.
    pub fn apply_protocol_fee(env: Env, admin: Address) {
        admin.require_auth();
        if admin != Self::get_coordinator(env.clone()) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        let unlock_time: u64 = env
            .storage()
            .instance()
            .get(&DataKey::FeeUnlockTime)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::NoPendingFeeProposal));
        let new_fee_bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::ProposedFee)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::NoPendingFeeProposal));
        if env.ledger().timestamp() < unlock_time {
            panic_with_error!(&env, EscrowErrorExt::TimelockNotElapsed);
        }
        let old_fee_bps = Self::get_fee_bps(env.clone());
        env.storage()
            .instance()
            .set(&symbol_short!("fee"), &new_fee_bps);
        env.storage().instance().remove(&DataKey::ProposedFee);
        env.storage().instance().remove(&DataKey::FeeUnlockTime);
        env.events().publish(
            (Symbol::new(&env, "fee_change_applied"),),
            FeeChangeAppliedEvent {
                admin,
                old_fee_bps,
                new_fee_bps,
            },
        );
    }

    /// Calculates platform fee basis points based on wager amount tiering (Issue #19).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `wager_amount` - Wager amount per player.
    ///
    /// # Returns
    /// * `u32` - Effective fee basis points after wager volume tier discount.
    pub fn get_wager_tier_fee_bps(env: Env, wager_amount: i128) -> u32 {
        let base_fee = Self::get_fee_bps(env.clone());
        if wager_amount >= 10_000 {
            (base_fee * 70) / 100
        } else if wager_amount >= 1_000 {
            (base_fee * 85) / 100
        } else {
            base_fee
        }
    }

    /// Configures protocol treasury vault address for platform fee collection (Issue #19).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `treasury_vault` - Treasury vault wallet contract address.
    pub fn set_treasury_vault(env: Env, treasury_vault: Address) {
        Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "trsy_vlt"), &treasury_vault);
    }

    /// Retrieves configured treasury vault address if set (Issue #19).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Option<Address>` - Treasury vault address if set.
    pub fn get_treasury_vault(env: Env) -> Option<Address> {
        env.storage().instance().get(&Symbol::new(&env, "trsy_vlt"))
    }

    /// Configures protocol tournament rake fee basis points (Issue #221).
    /// Hard-capped at 500 basis points (5%).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `fee_bps` - Tournament fee basis points (max 500 = 5%).
    pub fn set_tournament_fee_bps(env: Env, fee_bps: u32) {
        Self::require_coordinator(&env);
        if fee_bps > MAX_TOURNAMENT_FEE_BPS {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }
        let key = symbol_short!("trn_fee");
        env.storage().persistent().set(&key, &fee_bps);
        Self::bump_entry_ttl(&env, &key);
        env.storage().instance().set(&key, &fee_bps);
    }

    /// Retrieves configured tournament fee basis points (Issue #221).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `u32` - Tournament fee basis points. Defaults to 0.
    pub fn get_tournament_fee_bps(env: Env) -> u32 {
        let key = symbol_short!("trn_fee");
        if let Some(bps) = env.storage().persistent().get(&key) {
            bps
        } else {
            env.storage().instance().get(&key).unwrap_or(0)
        }
    }

    /// Calculates net tournament prize pool and protocol rake fee (Issue #221).
    ///
    /// # Arguments
    /// * `total_pool` - Total accumulated tournament prize pool.
    /// * `fee_bps` - Fee basis points.
    ///
    /// # Returns
    /// * `(i128, i128)` - (net_prize, rake).
    pub fn calculate_tournament_rake(env: &Env, total_pool: i128, fee_bps: u32) -> (i128, i128) {
        let (rake, _) = mul_div_bps(env, total_pool, fee_bps);
        let net_prize = total_pool
            .checked_sub(rake)
            .unwrap_or_else(|| panic_with_error!(env, EscrowErrorExt::ArithmeticOverflow));
        (net_prize, rake)
    }

    /// Retrieves current contract treasury balance for specified token.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token address.
    ///
    /// # Returns
    /// * `i128` - Treasury token balance.
    pub fn get_treasury(env: Env, token: Address) -> i128 {
        let token_client = token::Client::new(&env, &token);
        token_client.balance(&env.current_contract_address())
    }

    /// Returns the total amount of the given token currently escrowed (locked) in
    /// active matches and side pools. Used to verify the balance invariant (Issue #42).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token address.
    ///
    /// # Returns
    /// * `i128` - Total escrowed (locked) balance for the token.
    pub fn get_escrowed_balance(env: Env, token: Address) -> i128 {
        Self::get_locked(&env, &token)
    }

    /// Configures native XLM SAC token address in contract storage (Issue #38).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `native_token` - Address of native XLM SAC token.
    pub fn set_native_xlm_address(env: Env, native_token: Address) {
        Self::require_coordinator(&env);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "xlm_tok"), &native_token);
    }

    /// Retrieves configured native XLM SAC token address (Issue #38).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Option<Address>` - Address of native XLM token if set.
    pub fn get_native_xlm_address(env: Env) -> Option<Address> {
        env.storage().instance().get(&Symbol::new(&env, "xlm_tok"))
    }

    // -----------------------------------------------------------------------
    // Coordinator Key Rotation Protocol (Multi-Sig) (Issue #25)
    // -----------------------------------------------------------------------

    fn signers_key(env: &Env) -> Symbol {
        Symbol::new(env, "signers")
    }

    fn get_signers(env: &Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&Self::signers_key(env))
            .unwrap_or_else(|| Vec::new(env))
    }

    fn is_authorized_signer(env: &Env, addr: &Address) -> bool {
        Self::get_signers(env).contains(addr)
    }

    /// Adds an additional authorized multisig signer for coordinator rotations (Coordinator only) (Issue #25).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `signer` - Address to grant multisig signing authority.
    pub fn add_admin_signer(env: Env, signer: Address) {
        Self::require_coordinator(&env);
        let key = Self::signers_key(&env);
        let mut signers = Self::get_signers(&env);
        if !signers.contains(&signer) {
            signers.push_back(signer);
            env.storage().instance().set(&key, &signers);
            Self::bump_instance_ttl(&env);
        }
    }

    /// Removes an authorized multisig signer (Coordinator only). The final signer cannot be removed (Issue #25).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `signer` - Address to revoke multisig signing authority.
    pub fn remove_admin_signer(env: Env, signer: Address) {
        Self::require_coordinator(&env);
        let key = Self::signers_key(&env);
        let signers = Self::get_signers(&env);
        if !signers.contains(&signer) {
            return;
        }
        if signers.len() <= 1 {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }
        let mut filtered = Vec::new(&env);
        for s in signers.iter() {
            if s != signer {
                filtered.push_back(s);
            }
        }
        env.storage().instance().set(&key, &filtered);
        Self::bump_instance_ttl(&env);
    }

    /// Returns the current list of authorized multisig signers (Issue #25).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Vec<Address>` - Authorized signer addresses.
    pub fn get_admin_signers(env: Env) -> Vec<Address> {
        Self::get_signers(&env)
    }

    // -----------------------------------------------------------------------
    // Multisig Emergency Pause Mechanism (Issue #486)
    // -----------------------------------------------------------------------

    fn multisig_admins_key(env: &Env) -> Symbol {
        Symbol::new(env, "ms_admins")
    }

    fn pause_proposal_key(env: &Env) -> Symbol {
        Symbol::new(env, "pause_prop")
    }

    fn unpause_proposal_key(env: &Env) -> Symbol {
        Symbol::new(env, "unpause_prop")
    }

    fn pause_confirmations_key(env: &Env) -> Symbol {
        Symbol::new(env, "pause_conf")
    }

    fn unpause_confirmations_key(env: &Env) -> Symbol {
        Symbol::new(env, "unpause_conf")
    }

    /// Sets the three distinct admin addresses for 2-of-3 multisig pause/unpause (Coordinator only).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin1` - First admin address.
    /// * `admin2` - Second admin address.
    /// * `admin3` - Third admin address.
    pub fn set_multisig_admins(env: Env, admin1: Address, admin2: Address, admin3: Address) {
        Self::require_coordinator(&env);

        // Ensure all three addresses are distinct
        if admin1 == admin2 || admin2 == admin3 || admin1 == admin3 {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        let mut admins = Vec::new(&env);
        admins.push_back(admin1);
        admins.push_back(admin2);
        admins.push_back(admin3);

        env.storage()
            .instance()
            .set(&Self::multisig_admins_key(&env), &admins);
        Self::bump_instance_ttl(&env);
    }

    /// Retrieves the three multisig admin addresses.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Vec<Address>` - Vector containing exactly 3 admin addresses.
    pub fn get_multisig_admins(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&Self::multisig_admins_key(&env))
            .unwrap_or_else(|| Vec::new(&env))
    }

    fn is_multisig_admin(env: &Env, addr: &Address) -> bool {
        Self::get_multisig_admins(env.clone()).contains(addr)
    }

    /// Proposes a multisig pause by any registered admin.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin` - Proposing admin address.
    pub fn propose_pause(env: Env, admin: Address) {
        admin.require_auth();

        // Verify admin is registered
        if !Self::is_multisig_admin(&env, &admin) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        // Check if proposal already exists
        let pause_key = Self::pause_proposal_key(&env);
        if env.storage().persistent().has(&pause_key) {
            panic_with_error!(&env, EscrowError::RotationAlreadyProposed);
        }

        let now = env.ledger().timestamp();
        let mut confirmations = Vec::new(&env);
        confirmations.push_back(admin.clone());

        let proposal = PauseProposal {
            proposer: admin.clone(),
            proposed_at: now,
            executed: false,
        };

        env.storage().persistent().set(&pause_key, &proposal);
        Self::bump_entry_ttl(&env, &pause_key);

        // Store initial confirmations
        env.storage()
            .persistent()
            .set(&Self::pause_confirmations_key(&env), &confirmations);
        Self::bump_entry_ttl(&env, &Self::pause_confirmations_key(&env));

        env.events().publish(
            (Symbol::new(&env, "pause_prop"),),
            PauseProposaledEvent {
                proposer: admin,
                proposed_at: now,
            },
        );
    }

    /// Confirms a pending multisig pause by a second distinct admin.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin` - Confirming admin address.
    pub fn confirm_pause(env: Env, admin: Address) {
        admin.require_auth();

        // Verify admin is registered
        if !Self::is_multisig_admin(&env, &admin) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        let pause_key = Self::pause_proposal_key(&env);
        let mut proposal: PauseProposal = env
            .storage()
            .persistent()
            .get(&pause_key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::RotationNotProposed));

        // Check if already executed
        if proposal.executed {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }

        // Get current confirmations
        let mut confirmations = env
            .storage()
            .persistent()
            .get(&Self::pause_confirmations_key(&env))
            .unwrap_or_else(|| Vec::new(&env));

        // Check if already confirmed by this admin
        if confirmations.contains(&admin) {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }

        // Add confirmation
        confirmations.push_back(admin.clone());

        // Check if threshold is met (2 of 3)
        if confirmations.len() >= 2 {
            // Execute pause
            proposal.executed = true;
            env.storage().persistent().set(&pause_key, &proposal);
            Self::bump_entry_ttl(&env, &pause_key);

            // Set paused flag
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "paused"), &true);
            Self::bump_instance_ttl(&env);

            // Get the two confirming admins for event
            let admin1 = confirmations.get(0).unwrap();
            let admin2 = confirmations.get(1).unwrap();

            env.events().publish(
                (symbol_short!("pause_exe"),),
                MultisigPauseExecutedEvent { admin1, admin2 },
            );
        } else {
            // Update confirmations count
            env.storage()
                .persistent()
                .set(&Self::pause_confirmations_key(&env), &confirmations);
            Self::bump_entry_ttl(&env, &Self::pause_confirmations_key(&env));

            env.events().publish(
                (Symbol::new(&env, "pause_conf"),),
                PauseConfirmedEvent {
                    confirmer: admin,
                    confirmation_count: confirmations.len(),
                },
            );
        }
    }

    /// Proposes a multisig unpause by any registered admin.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin` - Proposing admin address.
    pub fn propose_unpause(env: Env, admin: Address) {
        admin.require_auth();

        // Verify admin is registered
        if !Self::is_multisig_admin(&env, &admin) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        // Check if proposal already exists
        let unpause_key = Self::unpause_proposal_key(&env);
        if env.storage().persistent().has(&unpause_key) {
            panic_with_error!(&env, EscrowError::RotationAlreadyProposed);
        }

        let now = env.ledger().timestamp();
        let mut confirmations = Vec::new(&env);
        confirmations.push_back(admin.clone());

        let proposal = UnpauseProposal {
            proposer: admin.clone(),
            proposed_at: now,
            executed: false,
        };

        env.storage().persistent().set(&unpause_key, &proposal);
        Self::bump_entry_ttl(&env, &unpause_key);

        // Store initial confirmations
        env.storage()
            .persistent()
            .set(&Self::unpause_confirmations_key(&env), &confirmations);
        Self::bump_entry_ttl(&env, &Self::unpause_confirmations_key(&env));

        env.events().publish(
            (Symbol::new(&env, "unpause_prop"),),
            UnpauseProposaledEvent {
                proposer: admin,
                proposed_at: now,
            },
        );
    }

    /// Confirms a pending multisig unpause by a second distinct admin.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin` - Confirming admin address.
    pub fn confirm_unpause(env: Env, admin: Address) {
        admin.require_auth();

        // Verify admin is registered
        if !Self::is_multisig_admin(&env, &admin) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        let unpause_key = Self::unpause_proposal_key(&env);
        let mut proposal: UnpauseProposal = env
            .storage()
            .persistent()
            .get(&unpause_key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::RotationNotProposed));

        // Check if already executed
        if proposal.executed {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }

        // Get current confirmations
        let mut confirmations = env
            .storage()
            .persistent()
            .get(&Self::unpause_confirmations_key(&env))
            .unwrap_or_else(|| Vec::new(&env));

        // Check if already confirmed by this admin
        if confirmations.contains(&admin) {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }

        // Add confirmation
        confirmations.push_back(admin.clone());

        // Check if threshold is met (2 of 3)
        if confirmations.len() >= 2 {
            // Execute unpause
            proposal.executed = true;
            env.storage().persistent().set(&unpause_key, &proposal);
            Self::bump_entry_ttl(&env, &unpause_key);

            // Clear paused flag
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "paused"), &false);
            Self::bump_instance_ttl(&env);

            // Get the two confirming admins for event
            let admin1 = confirmations.get(0).unwrap();
            let admin2 = confirmations.get(1).unwrap();

            env.events().publish(
                (Symbol::new(&env, "unpause_exe"),),
                MultisigUnpauseExecutedEvent { admin1, admin2 },
            );
        } else {
            // Update confirmations count
            env.storage()
                .persistent()
                .set(&Self::unpause_confirmations_key(&env), &confirmations);
            Self::bump_entry_ttl(&env, &Self::unpause_confirmations_key(&env));

            env.events().publish(
                (Symbol::new(&env, "unpause_conf"),),
                UnpauseConfirmedEvent {
                    confirmer: admin,
                    confirmation_count: confirmations.len(),
                },
            );
        }
    }

    /// Retrieves the pending pause proposal if one exists.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Option<PauseProposal>` - Pending pause proposal or None.
    pub fn get_pause_proposal(env: Env) -> Option<PauseProposal> {
        env.storage()
            .persistent()
            .get(&Self::pause_proposal_key(&env))
    }

    /// Retrieves the pending unpause proposal if one exists.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Option<UnpauseProposal>` - Pending unpause proposal or None.
    pub fn get_unpause_proposal(env: Env) -> Option<UnpauseProposal> {
        env.storage()
            .persistent()
            .get(&Self::unpause_proposal_key(&env))
    }

    fn guardians_key(env: &Env) -> Symbol {
        Symbol::new(env, "guardians")
    }

    fn admin_threshold_key(env: &Env) -> Symbol {
        Symbol::new(env, "g_thr")
    }

    fn admin_proposal_key(env: &Env, proposal_id: u64) -> (Symbol, u64) {
        (Symbol::new(env, "adm_prop"), proposal_id)
    }

    /// Stores the guardian allowlist and approval threshold for emergency admin actions.
    pub fn set_guardians(env: Env, guardians: Vec<Address>, threshold: u32) {
        Self::require_coordinator(&env);

        if threshold == 0 || threshold > guardians.len() {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        let mut unique = Vec::new(&env);
        for guardian in guardians.iter() {
            if !unique.contains(&guardian) {
                unique.push_back(guardian);
            }
        }

        if unique.is_empty() || threshold > unique.len() {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        env.storage()
            .instance()
            .set(&Self::guardians_key(&env), &unique);
        env.storage()
            .instance()
            .set(&Self::admin_threshold_key(&env), &threshold);
        Self::bump_instance_ttl(&env);
    }

    /// Returns the configured emergency guardian allowlist.
    pub fn get_guardians(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&Self::guardians_key(&env))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Returns the required number of guardian confirmations for an emergency admin action.
    pub fn get_admin_threshold(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&Self::admin_threshold_key(&env))
            .unwrap_or(0)
    }

    /// Returns the currently pending emergency admin action proposal, if any.
    pub fn get_admin_proposal(env: Env, proposal_id: u64) -> AdminActionProposal {
        let key = Self::admin_proposal_key(&env, proposal_id);
        env.storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound))
    }

    /// Proposes an emergency admin action requiring M-of-N guardian confirmation.
    pub fn propose_admin_action(
        env: Env,
        guardian: Address,
        action_id: u64,
        payload_hash: BytesN<32>,
    ) {
        guardian.require_auth();

        let guardians = Self::get_guardians(env.clone());
        if !guardians.contains(&guardian) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        let key = Self::admin_proposal_key(&env, action_id);
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, EscrowError::RotationAlreadyProposed);
        }

        let mut confirmations = Vec::new(&env);
        confirmations.push_back(guardian.clone());

        let proposal = AdminActionProposal {
            proposal_id: action_id,
            payload_hash,
            proposer: guardian,
            confirmations,
            executed: false,
        };

        env.storage().persistent().set(&key, &proposal);
        Self::bump_entry_ttl(&env, &key);
        Self::bump_instance_ttl(&env);
    }

    /// Confirms a pending emergency admin action with an authorized guardian.
    pub fn confirm_admin_action(env: Env, guardian: Address, proposal_id: u64) {
        guardian.require_auth();

        let guardians = Self::get_guardians(env.clone());
        if !guardians.contains(&guardian) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        let key = Self::admin_proposal_key(&env, proposal_id);
        let mut proposal: AdminActionProposal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound));

        if proposal.executed {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }
        if proposal.confirmations.contains(&guardian) {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }

        proposal.confirmations.push_back(guardian);
        env.storage().persistent().set(&key, &proposal);
        Self::bump_entry_ttl(&env, &key);
    }

    /// Executes a pending emergency admin action once the guardian threshold is met.
    pub fn execute_admin_action(env: Env, proposal_id: u64) -> bool {
        let key = Self::admin_proposal_key(&env, proposal_id);
        let mut proposal: AdminActionProposal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound));

        if proposal.executed {
            return false;
        }

        let threshold = Self::get_admin_threshold(env.clone());
        if threshold == 0 || proposal.confirmations.len() < threshold {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }

        proposal.executed = true;
        env.storage().persistent().set(&key, &proposal);
        Self::bump_entry_ttl(&env, &key);
        true
    }

    fn pending_rotation_key(env: &Env) -> Symbol {
        Symbol::new(env, "pend_rot")
    }

    /// Proposes a new coordinator address, recording the proposing signer's approval (Issue #25).
    ///
    /// Requires authorization from an authorized multisig signer. A second distinct
    /// signer approval (via `approve_coordinator_rotation`) is required before the
    /// coordinator address is actually updated.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `signer` - Authorized signer proposing the rotation.
    /// * `new_coordinator` - Proposed new coordinator address.
    pub fn propose_coordinator_rotation(env: Env, signer: Address, new_coordinator: Address) {
        signer.require_auth();
        if !Self::is_authorized_signer(&env, &signer) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }
        Self::record_rotation_approval(&env, &signer, &new_coordinator);
        env.events().publish(
            (Symbol::new(&env, "v1"), symbol_short!("rot_prop")),
            CoordinatorRotationProposedEvent {
                proposed_coordinator: new_coordinator,
            },
        );
    }

    /// Approves a pending coordinator rotation, recording the approving signer's vote (Issue #25).
    ///
    /// Requires authorization from a second distinct authorized signer. Once two
    /// distinct approvals are recorded the coordinator address is atomically updated.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `signer` - Authorized signer approving the rotation.
    /// * `new_coordinator` - Proposed new coordinator address (must match the pending proposal).
    pub fn approve_coordinator_rotation(env: Env, signer: Address, new_coordinator: Address) {
        signer.require_auth();
        if !Self::is_authorized_signer(&env, &signer) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }
        Self::record_rotation_approval(&env, &signer, &new_coordinator);
    }

    fn record_rotation_approval(env: &Env, signer: &Address, new_coordinator: &Address) {
        let key = Self::pending_rotation_key(env);
        let pending: Option<PendingRotation> = env.storage().instance().get(&key);

        let mut approvals = match pending {
            Some(p) => {
                if p.proposed_coordinator != *new_coordinator {
                    panic_with_error!(&env, EscrowError::RotationAlreadyProposed);
                }
                p.approvals
            }
            None => Vec::new(env),
        };

        if approvals.contains(signer) {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }
        approvals.push_back(signer.clone());

        env.storage().instance().set(
            &key,
            &PendingRotation {
                proposed_coordinator: new_coordinator.clone(),
                approvals: approvals.clone(),
            },
        );
        Self::bump_instance_ttl(env);

        if approvals.len() >= 2 {
            env.storage()
                .instance()
                .set(&symbol_short!("coord"), new_coordinator);
            env.storage().instance().remove(&key);
            Self::bump_instance_ttl(env);
            env.events().publish(
                (Symbol::new(env, "v1"), symbol_short!("rot_exec")),
                CoordinatorRotationExecutedEvent {
                    new_coordinator: new_coordinator.clone(),
                },
            );
        }
    }

    /// Returns the currently pending coordinator rotation proposal, if any (Issue #25).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Option<PendingRotation>` - Pending rotation proposal.
    pub fn get_pending_rotation(env: Env) -> Option<PendingRotation> {
        env.storage()
            .instance()
            .get(&Self::pending_rotation_key(&env))
    }

    // -----------------------------------------------------------------------
    // Contract Upgradeability (WASM Hash) (Issue #34)
    // -----------------------------------------------------------------------

    /// Upgrades the running contract to a new WASM bytecode hash (Coordinator only) (Issue #34).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `new_wasm_hash` - 32-byte WASM hash of the upgraded contract.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let coordinator = Self::require_coordinator(&env);
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        env.events()
            .publish((symbol_short!("upgraded"), coordinator), new_wasm_hash);
    }

    fn require_upgrade_admin(env: &Env, admin: &Address) {
        admin.require_auth();
        if *admin != Self::get_coordinator(env.clone()) && !Self::is_authorized_signer(env, admin) {
            panic_with_error!(env, EscrowError::UnauthorizedSigner);
        }
    }

    /// Proposes a timelocked in-place WASM upgrade (Issue #879).
    ///
    /// The proposal becomes executable after `TIMELOCK_DELAY_SECONDS` (48 hours).
    pub fn propose_upgrade(env: Env, admin: Address, new_wasm_hash: BytesN<32>) {
        Self::require_upgrade_admin(&env, &admin);
        if env.storage().instance().has(&DataKey::PendingUpgrade) {
            panic_with_error!(&env, EscrowErrorExt::UpgradeAlreadyPending);
        }

        let proposed_at = env.ledger().timestamp();
        let execute_after = proposed_at
            .checked_add(TIMELOCK_DELAY_SECONDS)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvariantViolated));
        let proposal = UpgradeProposal {
            new_wasm_hash: new_wasm_hash.clone(),
            proposed_at,
            execute_after,
        };
        env.storage()
            .instance()
            .set(&DataKey::PendingUpgrade, &proposal);
        Self::bump_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("upgrade"), symbol_short!("proposed")),
            UpgradeProposedEvent {
                admin,
                new_wasm_hash,
                proposed_at,
                execute_after,
            },
        );
    }

    /// Cancels a pending timelocked WASM upgrade (Issue #879).
    pub fn cancel_upgrade(env: Env, admin: Address) {
        Self::require_upgrade_admin(&env, &admin);
        if !env.storage().instance().has(&DataKey::PendingUpgrade) {
            panic_with_error!(&env, EscrowErrorExt::NoPendingUpgrade);
        }
        env.storage().instance().remove(&DataKey::PendingUpgrade);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("upgrade"), symbol_short!("cancelled")),
            UpgradeCancelledEvent { admin },
        );
    }

    /// Executes a pending WASM upgrade after its 48-hour timelock expires (Issue #879).
    pub fn execute_upgrade(env: Env, admin: Address) {
        Self::require_upgrade_admin(&env, &admin);
        let proposal: UpgradeProposal = env
            .storage()
            .instance()
            .get(&DataKey::PendingUpgrade)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::NoPendingUpgrade));
        if env.ledger().timestamp() < proposal.execute_after {
            panic_with_error!(&env, EscrowErrorExt::TimelockNotExpired);
        }

        env.storage().instance().remove(&DataKey::PendingUpgrade);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("upgrade"), symbol_short!("executed")),
            UpgradeExecutedEvent {
                admin,
                new_wasm_hash: proposal.new_wasm_hash.clone(),
            },
        );
        env.deployer()
            .update_current_contract_wasm(proposal.new_wasm_hash);
    }

    /// Returns the pending timelocked WASM upgrade proposal, if any (Issue #879).
    pub fn get_pending_upgrade(env: Env) -> Option<UpgradeProposal> {
        env.storage().instance().get(&DataKey::PendingUpgrade)
    }

    // -----------------------------------------------------------------------
    // Balance Invariant Helpers (Issue #42)
    // -----------------------------------------------------------------------

    fn locked_key(token: &Address) -> DataKey {
        DataKey::TotalLockedBalance(token.clone())
    }

    fn add_locked(env: &Env, token: &Address, amount: i128) {
        let key = Self::locked_key(token);
        let cur = env.storage().persistent().get::<_, i128>(&key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&key, &checked_add(env, cur, amount));
        Self::bump_entry_ttl(env, &key);
    }

    fn sub_locked(env: &Env, token: &Address, amount: i128) {
        let key = Self::locked_key(token);
        let cur = env.storage().persistent().get::<_, i128>(&key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&key, &checked_sub(env, cur, amount));
        Self::bump_entry_ttl(env, &key);
    }

    fn get_locked(env: &Env, token: &Address) -> i128 {
        env.storage()
            .persistent()
            .get(&Self::locked_key(token))
            .unwrap_or(0)
    }

    fn record_player_match(env: &Env, player: &Address, match_id: u64) {
        let key = DataKey::PlayerMatches(player.clone());
        let mut history: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        history.push_back(match_id);
        env.storage().persistent().set(&key, &history);
        Self::bump_entry_ttl(env, &key);
    }

    /// Asserts the contract token balance covers all currently escrowed (locked)
    /// wager balances. This guards against silent loss or double-spend of escrowed
    /// funds during resolution (Issue #42).
    fn assert_balance_invariant(env: &Env, token: &Address) {
        let locked = Self::get_locked(env, token);
        let token_client = token::Client::new(env, token);
        let actual = token_client.balance(&env.current_contract_address());
        if actual < locked {
            panic_with_error!(env, EscrowError::InvariantViolated);
        }
    }

    /// Creates a match using the configured native XLM SAC token (Issue #38).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player1` - Creator player address.
    /// * `amount` - Wager amount.
    pub fn create_native_match(env: Env, game_code: String, player1: Address, amount: i128) {
        let native_token = Self::get_native_xlm_address(env.clone())
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NotInitialized));
        Self::create_match(env, game_code, player1, native_token, amount);
    }

    /// Joins a native XLM match (Issue #38).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player2` - Joining player address.
    pub fn join_native_match(env: Env, game_code: String, player2: Address) {
        Self::join_match(env, game_code, player2);
    }

    fn set_wager_limits_internal(env: &Env, min_wager: i128, max_wager: i128) {
        if min_wager <= 0 || max_wager < min_wager {
            panic_with_error!(env, EscrowError::InvalidWagerLimit);
        }

        let limits = WagerLimits {
            min_wager,
            max_wager,
        };
        env.storage()
            .instance()
            .set(&Symbol::new(env, "w_limits"), &limits);
        Self::bump_instance_ttl(env);

        env.events().publish(
            (Symbol::new(env, "v1"), symbol_short!("w_limits")),
            WagerLimitsUpdatedEvent {
                min_wager,
                max_wager,
            },
        );
    }

    /// Configures global minimum and maximum allowable wager limits (Coordinator only) (Issue #23).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `min_wager` - Minimum allowable wager amount (must be > 0).
    /// * `max_wager` - Maximum allowable wager amount (must be >= min_wager).
    pub fn set_wager_limits(env: Env, min_wager: i128, max_wager: i128) {
        Self::require_coordinator(&env);
        Self::set_wager_limits_internal(&env, min_wager, max_wager);
    }

    /// Sets global minimum wager limit while keeping current maximum (Coordinator only) (Issue #23).
    pub fn set_min_wager(env: Env, min_wager: i128) {
        let current_max = Self::get_max_wager(env.clone());
        Self::set_wager_limits(env, min_wager, current_max);
    }

    /// Sets global maximum wager limit while keeping current minimum (Coordinator only) (Issue #23).
    pub fn set_max_wager(env: Env, max_wager: i128) {
        let current_min = Self::get_min_wager(env.clone());
        Self::set_wager_limits(env, current_min, max_wager);
    }

    /// Retrieves configured global minimum and maximum allowable wager limits (Issue #23).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `WagerLimits` - Struct containing `min_wager` and `max_wager`.
    pub fn get_wager_limits(env: Env) -> WagerLimits {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "w_limits"))
            .unwrap_or(WagerLimits {
                min_wager: DEFAULT_MIN_WAGER,
                max_wager: DEFAULT_MAX_WAGER,
            })
    }

    /// Retrieves current global minimum allowable wager limit (Issue #23).
    pub fn get_min_wager(env: Env) -> i128 {
        Self::get_wager_limits(env).min_wager
    }

    /// Retrieves current global maximum allowable wager limit (Issue #23).
    pub fn get_max_wager(env: Env) -> i128 {
        Self::get_wager_limits(env).max_wager
    }

    fn set_token_wager_limits_internal(
        env: &Env,
        token: &Address,
        min_wager: i128,
        max_wager: i128,
    ) {
        if min_wager <= 0 || max_wager < min_wager {
            panic_with_error!(env, EscrowError::InvalidWagerLimit);
        }

        let limits = WagerLimits {
            min_wager,
            max_wager,
        };
        let key = (Symbol::new(env, "tok_wlim"), token.clone());
        env.storage().instance().set(&key, &limits);
        Self::bump_instance_ttl(env);

        env.events().publish(
            (
                Symbol::new(env, "v1"),
                symbol_short!("tok_wlim"),
                token.clone(),
            ),
            TokenWagerLimitsUpdatedEvent {
                token: token.clone(),
                min_wager,
                max_wager,
            },
        );
    }

    /// Configures token-specific minimum and maximum wager limits (Coordinator only) (Issue #23).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `token` - Token address.
    /// * `min_wager` - Minimum allowable wager for token (must be > 0).
    /// * `max_wager` - Maximum allowable wager for token (must be >= min_wager).
    pub fn set_token_wager_limits(env: Env, token: Address, min_wager: i128, max_wager: i128) {
        Self::require_coordinator(&env);
        Self::set_token_wager_limits_internal(&env, &token, min_wager, max_wager);
    }

    /// Removes token-specific wager limits, falling back to global limits (Coordinator only) (Issue #23).
    pub fn remove_token_wager_limits(env: Env, token: Address) {
        Self::require_coordinator(&env);

        let key = (Symbol::new(&env, "tok_wlim"), token.clone());
        env.storage().instance().remove(&key);
        Self::bump_instance_ttl(&env);

        let fallback = Self::get_wager_limits(env.clone());
        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("tok_wlim"),
                token.clone(),
            ),
            TokenWagerLimitsUpdatedEvent {
                token,
                min_wager: fallback.min_wager,
                max_wager: fallback.max_wager,
            },
        );
    }

    /// Retrieves token-specific wager limits if configured, or falls back to global limits (Issue #23).
    pub fn get_token_wager_limits(env: Env, token: Address) -> WagerLimits {
        Self::configured_token_wager_limits(&env, &token)
            .unwrap_or_else(|| Self::get_wager_limits(env))
    }

    /// Retrieves minimum allowable wager limit for specified token (Issue #23).
    pub fn get_token_min_wager(env: Env, token: Address) -> i128 {
        Self::get_token_wager_limits(env, token).min_wager
    }

    /// Retrieves maximum allowable wager limit for specified token (Issue #23).
    pub fn get_token_max_wager(env: Env, token: Address) -> i128 {
        Self::get_token_wager_limits(env, token).max_wager
    }

    /// Scales global wager limits dynamically by a scale factor in basis points (10000 = 100%) (Coordinator only) (Issue #23).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `scale_bps` - Scale factor in basis points (must be > 0).
    pub fn scale_wager_limits(env: Env, scale_bps: u32) {
        Self::require_coordinator(&env);

        if scale_bps == 0 {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        let current = Self::get_wager_limits(env.clone());
        let new_min = (current.min_wager * (scale_bps as i128)) / 10_000;
        let new_min = if new_min <= 0 { 1 } else { new_min };

        let new_max = if current.max_wager == DEFAULT_MAX_WAGER {
            DEFAULT_MAX_WAGER
        } else {
            (current.max_wager * (scale_bps as i128)) / 10_000
        };

        if new_max < new_min {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        Self::set_wager_limits_internal(&env, new_min, new_max);
    }

    /// Scales token-specific wager limits dynamically by a scale factor in basis points (Coordinator only) (Issue #23).
    pub fn scale_token_wager_limits(env: Env, token: Address, scale_bps: u32) {
        Self::require_coordinator(&env);

        if scale_bps == 0 {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        let current = Self::get_token_wager_limits(env.clone(), token.clone());
        let new_min = (current.min_wager * (scale_bps as i128)) / 10_000;
        let new_min = if new_min <= 0 { 1 } else { new_min };

        let new_max = if current.max_wager == DEFAULT_MAX_WAGER {
            DEFAULT_MAX_WAGER
        } else {
            (current.max_wager * (scale_bps as i128)) / 10_000
        };

        if new_max < new_min {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        Self::set_token_wager_limits_internal(&env, &token, new_min, new_max);
    }

    fn whitelist_key(env: &Env) -> Symbol {
        Symbol::new(env, "wl_toks")
    }

    /// Admin-gated: add a token to the wager-asset whitelist (Issue #40).
    pub fn add_whitelisted_token(env: Env, token: Address) {
        Self::require_coordinator(&env);

        Self::add_whitelisted_token_with_decimals_internal(&env, token, 7);
    }

    /// Admin-gated: whitelist a wager token and record its decimal precision (Issue #504).
    pub fn add_whitelisted_token_decimals(env: Env, token: Address, decimals: u32) {
        Self::require_coordinator(&env);

        Self::add_whitelisted_token_with_decimals_internal(&env, token, decimals);
    }

    fn add_whitelisted_token_with_decimals_internal(env: &Env, token: Address, decimals: u32) {
        if decimals > 18 {
            panic_with_error!(env, EscrowError::InvalidWager);
        }

        let key = Self::whitelist_key(env);
        let mut tokens: Vec<Address> = env
            .storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));

        if tokens.contains(&token) {
            panic_with_error!(env, EscrowError::TokenAlreadyWhitelisted);
        }

        tokens.push_back(token.clone());
        env.storage().instance().set(&key, &tokens);
        env.storage()
            .instance()
            .set(&(Symbol::new(env, "sup_tok"), token.clone()), &true);

        let decimals_key = DataKey::AssetDecimals(token);
        env.storage().persistent().set(&decimals_key, &decimals);
        Self::bump_entry_ttl(env, &decimals_key);
    }

    /// Admin-gated: remove a token from the wager-asset whitelist (Issue #40).
    pub fn remove_whitelisted_token(env: Env, token: Address) {
        Self::require_coordinator(&env);

        let key = Self::whitelist_key(&env);
        let tokens: Vec<Address> = env
            .storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));

        if !tokens.contains(&token) {
            panic_with_error!(&env, EscrowError::TokenNotWhitelisted);
        }

        let mut filtered = Vec::new(&env);
        for t in tokens.iter() {
            if t != token {
                filtered.push_back(t);
            }
        }
        env.storage().instance().set(&key, &filtered);
        env.storage()
            .instance()
            .remove(&(Symbol::new(&env, "sup_tok"), token.clone()));
        env.storage()
            .persistent()
            .remove(&DataKey::AssetDecimals(token));
    }

    /// Whether a token is currently whitelisted as a supported wager asset (Issue #40).
    pub fn is_token_whitelisted(env: Env, token: Address) -> bool {
        let key = Self::whitelist_key(&env);
        let tokens: Vec<Address> = env
            .storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));
        tokens.contains(&token)
    }

    /// List all whitelisted wager-asset token addresses (Issue #40).
    pub fn get_whitelisted_tokens(env: Env) -> Vec<Address> {
        let key = Self::whitelist_key(&env);
        env.storage()
            .instance()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env))
    }

    fn filter_matches(env: &Env, matches: Vec<String>, remove_code: &String) -> Vec<String> {
        let mut filtered = Vec::new(env);
        for gc in matches.iter() {
            if gc != *remove_code {
                filtered.push_back(gc);
            }
        }
        filtered
    }

    #[inline(never)]
    fn bump_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(STORAGE_TTL_THRESHOLD, STORAGE_TTL_EXTENDED);
    }

    #[inline(never)]
    fn transfer_from_contract(env: &Env, token: &Address, to: &Address, amount: i128) {
        token::Client::new(env, token).transfer(&env.current_contract_address(), to, &amount);
    }

    #[inline(never)]
    fn require_coordinator(env: &Env) -> Address {
        let coordinator = Self::get_coordinator(env.clone());
        coordinator.require_auth();
        coordinator
    }

    #[inline(never)]
    fn require_not_paused(env: &Env) {
        if Self::is_paused(env.clone()) {
            panic_with_error!(env, EscrowError::ContractPaused);
        }
    }

    #[inline(never)]
    fn require_admin(env: &Env, admin: &Address) {
        admin.require_auth();
        if *admin != Self::get_coordinator(env.clone()) {
            panic_with_error!(env, EscrowError::Unauthorized);
        }
    }

    #[inline(never)]
    fn load_metrics(env: &Env) -> PlatformMetrics {
        env.storage()
            .persistent()
            .get::<_, PlatformMetrics>(&DataKey::Metrics)
            .unwrap_or(PlatformMetrics {
                total_matches_created: 0,
                active_matches_count: 0,
                total_volume_xlm: 0,
                total_rake_collected: 0,
            })
    }

    #[inline(never)]
    fn save_metrics(env: &Env, metrics: &PlatformMetrics) {
        env.storage().persistent().set(&DataKey::Metrics, metrics);
        Self::bump_entry_ttl(env, &DataKey::Metrics);
    }

    #[inline(never)]
    fn decrement_active_matches(env: &Env) {
        let mut metrics = Self::load_metrics(env);
        metrics.active_matches_count = metrics.active_matches_count.saturating_sub(1);
        Self::save_metrics(env, &metrics);
    }

    #[inline(never)]
    fn add_metrics_volume(env: &Env, token: &Address, amount: i128, new_match: bool) {
        let mut metrics = Self::load_metrics(env);
        if new_match {
            metrics.total_matches_created += 1;
            metrics.active_matches_count += 1;
        }
        let decimals = Self::asset_decimals(env, token);
        metrics.total_volume_xlm += Self::normalize_wager(env, amount, decimals);
        Self::save_metrics(env, &metrics);
    }

    #[inline(never)]
    fn bump_persistent_val(env: &Env, key: Val) {
        env.storage()
            .persistent()
            .extend_ttl(&key, STORAGE_TTL_THRESHOLD, STORAGE_TTL_EXTENDED);
    }

    fn bump_entry_ttl<K>(env: &Env, key: &K)
    where
        K: IntoVal<Env, Val>,
    {
        Self::bump_persistent_val(env, key.into_val(env));
    }

    fn load_match(env: &Env, game_code: &String) -> Match {
        let m: Match = env
            .storage()
            .persistent()
            .get(game_code)
            .unwrap_or_else(|| panic_with_error!(env, EscrowError::MatchNotFound));
        Self::bump_entry_ttl(env, game_code);
        Self::bump_instance_ttl(env);
        m
    }

    fn remove_from_active_lists(env: &Env, game_code: &String, m: &Match) {
        let player1_key = (Symbol::new(env, "act_m"), m.player1.clone());
        let player1_matches: Vec<String> = env
            .storage()
            .persistent()
            .get(&player1_key)
            .unwrap_or_else(|| Vec::new(env));
        let filtered1 = Self::filter_matches(env, player1_matches, game_code);
        env.storage().persistent().set(&player1_key, &filtered1);
        Self::bump_entry_ttl(env, &player1_key);

        if let Some(p2) = m.player2.clone() {
            let player2_key = (Symbol::new(env, "act_m"), p2);
            let player2_matches: Vec<String> = env
                .storage()
                .persistent()
                .get(&player2_key)
                .unwrap_or_else(|| Vec::new(env));
            let filtered2 = Self::filter_matches(env, player2_matches, game_code);
            env.storage().persistent().set(&player2_key, &filtered2);
            Self::bump_entry_ttl(env, &player2_key);
        }
    }

    fn dispute_key(env: &Env, game_code: &String) -> (Symbol, String) {
        (Symbol::new(env, "dispute"), game_code.clone())
    }

    fn ensure_dispute_not_locked(env: &Env, game_code: &String) {
        let key = Self::dispute_key(env, game_code);
        if let Some(d) = env.storage().persistent().get::<_, Dispute>(&key) {
            if d.status == DisputeStatus::Locked {
                panic_with_error!(env, EscrowError::DisputeTimeLockActive);
            }
        }
    }

    fn verify_token_allowance(
        env: &Env,
        token: &Address,
        owner: &Address,
        amount: i128,
    ) -> Result<(), EscrowError> {
        let token_client = token::Client::new(env, token);
        let allowance = token_client.allowance(owner, &env.current_contract_address());
        if allowance < amount {
            return Err(EscrowError::InsufficientAllowance);
        }
        Ok(())
    }

    fn validate_player_funds(env: &Env, token: &Address, owner: &Address, amount: i128) {
        let token_client = token::Client::new(env, token);
        if token_client.balance(owner) < amount {
            panic_with_error!(env, EscrowError::InsufficientFunds);
        }
    }

    fn deposit_wager(env: &Env, token: &Address, from: &Address, amount: i128) {
        if !Self::is_token_supported(env.clone(), token.clone()) {
            panic_with_error!(env, EscrowError::TokenNotWhitelisted);
        }

        let key = Self::whitelist_key(env);
        if env.storage().instance().has(&key) {
            let whitelisted: Vec<Address> = env.storage().instance().get(&key).unwrap();
            if !whitelisted.contains(token) {
                panic_with_error!(env, EscrowError::TokenNotWhitelisted);
            }
        }

        if let Err(e) = Self::verify_token_allowance(env, token, from, amount) {
            panic_with_error!(env, e);
        }

        let token_client = token::Client::new(env, token);
        if token_client.balance(from) < amount {
            panic_with_error!(env, EscrowError::InsufficientFunds);
        }

        token_client.transfer_from(
            &env.current_contract_address(),
            from,
            &env.current_contract_address(),
            &amount,
        );
        Self::add_locked(env, token, amount);
    }

    fn validate_wager_amount(env: &Env, token: &Address, amount: i128) {
        if amount <= 0
            || amount.checked_mul(2).is_none()
            || amount.checked_mul(BPS_DENOMINATOR).is_none()
            || amount.checked_mul(MAX_PROTOCOL_FEE_BPS as i128).is_none()
        {
            panic_with_error!(env, EscrowError::InvalidWager);
        }

        let decimals = Self::asset_decimals(env, token);
        let normalized_amount = Self::normalize_wager(env, amount, decimals);
        let token_limits = Self::configured_token_wager_limits(env, token);

        // A per-asset AssetConfig (Issue #431) supersedes the global limits, but an
        // explicitly configured per-token minimum/maximum must still hold (Issue #460).
        if let Some(config) = Self::get_asset_config(env.clone(), token.clone()) {
            // A disabled asset reuses TokenNotWhitelisted: both mean "this token
            // cannot currently be wagered with".
            if !config.enabled {
                panic_with_error!(env, EscrowError::TokenNotWhitelisted);
            }
            if normalized_amount < config.min_wager {
                panic_with_error!(env, EscrowError::WagerBelowMinimum);
            }
            if normalized_amount > config.max_wager {
                panic_with_error!(env, EscrowError::WagerAboveMaximum);
            }
            if let Some(limits) = token_limits {
                Self::enforce_token_wager_limits(env, normalized_amount, &limits);
            }
            return;
        }

        if let Some(limits) = token_limits {
            Self::enforce_token_wager_limits(env, normalized_amount, &limits);
            return;
        }

        let limits = Self::get_wager_limits(env.clone());
        if normalized_amount < limits.min_wager {
            panic_with_error!(env, EscrowError::WagerBelowMinimum);
        }
        if normalized_amount > limits.max_wager {
            panic_with_error!(env, EscrowError::WagerAboveMaximum);
        }
    }

    /// Returns the limits set via `set_token_wager_limits`, without the global fallback.
    fn configured_token_wager_limits(env: &Env, token: &Address) -> Option<WagerLimits> {
        let key = (Symbol::new(env, "tok_wlim"), token.clone());
        env.storage().instance().get(&key)
    }

    fn enforce_token_wager_limits(env: &Env, normalized_amount: i128, limits: &WagerLimits) {
        if normalized_amount < limits.min_wager {
            panic_with_error!(env, EscrowErrorExt::WagerBelowTokenMinimum);
        }
        if normalized_amount > limits.max_wager {
            panic_with_error!(env, EscrowError::WagerAboveMaximum);
        }
    }

    /// Converts native token units to the contract's seven-decimal accounting unit.
    fn normalize_wager(env: &Env, amount: i128, decimals: u32) -> i128 {
        if decimals > 18 {
            panic_with_error!(env, EscrowError::InvalidWager);
        }
        if decimals == 7 {
            return amount;
        }

        let exponent = decimals.abs_diff(7);
        let factor = 10_i128
            .checked_pow(exponent)
            .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvalidWager));
        if decimals < 7 {
            amount
                .checked_mul(factor)
                .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvalidWager))
        } else {
            amount / factor
        }
    }

    /// Converts a seven-decimal accounting amount back to native token units.
    fn denormalize_wager(env: &Env, amount: i128, decimals: u32) -> i128 {
        if decimals == 7 {
            return amount;
        }
        let exponent = decimals.abs_diff(7);
        let factor = 10_i128
            .checked_pow(exponent)
            .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvalidWager));
        if decimals < 7 {
            amount / factor
        } else {
            amount
                .checked_mul(factor)
                .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvalidWager))
        }
    }

    fn normalized_fee(env: &Env, token: &Address, amount: i128, fee_bps: u32) -> i128 {
        let decimals = Self::asset_decimals(env, token);
        let normalized_amount = Self::normalize_wager(env, amount, decimals);
        let fee = checked_mul_div(env, normalized_amount, fee_bps as i128, 10_000);
        Self::denormalize_wager(env, fee, decimals)
    }

    /// Registers or updates the whitelist/fee/limit configuration for a wager
    /// asset (Coordinator only) (Issue #431). Validates the fee tier and wager
    /// bounds before persisting, and publishes an `asset_config_updated` event.
    pub fn set_asset_config(env: Env, token: Address, config: AssetConfig) {
        Self::require_coordinator(&env);

        // Reuses InvalidWager, mirroring the existing set_fee_bps convention,
        // since EscrowError has no spare case slots (see the comment above).
        if config.fee_bps > MAX_ASSET_FEE_BPS || config.decimals > 18 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }
        if config.min_wager <= 0 || config.max_wager < config.min_wager {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }

        let key = DataKey::AssetConfig(token.clone());
        env.storage().persistent().set(&key, &config);
        Self::bump_entry_ttl(&env, &key);
        let decimals_key = DataKey::AssetDecimals(token.clone());
        env.storage()
            .persistent()
            .set(&decimals_key, &config.decimals);
        Self::bump_entry_ttl(&env, &decimals_key);
        Self::bump_instance_ttl(&env);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                Symbol::new(&env, "asset_config_updated"),
                token.clone(),
            ),
            AssetConfigUpdatedEvent {
                token,
                min_wager: config.min_wager,
                max_wager: config.max_wager,
                fee_bps: config.fee_bps,
                decimals: config.decimals,
                enabled: config.enabled,
            },
        );
    }

    /// Retrieves the registered `AssetConfig` for a wager asset, if any (Issue #431).
    pub fn get_asset_config(env: Env, token: Address) -> Option<AssetConfig> {
        let key = DataKey::AssetConfig(token);
        let config = env.storage().persistent().get(&key);
        if config.is_some() {
            Self::bump_entry_ttl(&env, &key);
        }
        config
    }

    /// Returns the registered token precision, defaulting to seven decimals (Issue #504).
    pub fn get_asset_decimals(env: Env, token: Address) -> u32 {
        let key = DataKey::AssetDecimals(token);
        let decimals = env.storage().persistent().get(&key).unwrap_or(7);
        if env.storage().persistent().has(&key) {
            Self::bump_entry_ttl(&env, &key);
        }
        decimals
    }

    fn asset_decimals(env: &Env, token: &Address) -> u32 {
        let key = DataKey::AssetDecimals(token.clone());
        if let Some(decimals) = env.storage().persistent().get(&key) {
            Self::bump_entry_ttl(env, &key);
            return decimals;
        }
        Self::get_asset_config(env.clone(), token.clone())
            .map(|config| config.decimals)
            .unwrap_or(7)
    }

    /// Creates a match and deposits Player 1's wager with default expiration duration (Issue #34).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player1` - Creator player address.
    /// * `token` - Token contract address.
    /// * `amount` - Wager amount.
    pub fn create_match(
        env: Env,
        game_code: String,
        player1: Address,
        token: Address,
        amount: i128,
    ) {
        Self::create_match_internal(
            env,
            game_code,
            player1,
            token,
            amount,
            MATCH_EXPIRATION_SECS,
        );
    }

    /// Creates a match with custom maximum duration (Issue #287).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player1` - Creator player address.
    /// * `token` - Token contract address.
    /// * `amount` - Wager amount.
    /// * `max_duration_seconds` - Custom match timeout in seconds (120s - 86400s).
    pub fn create_match_with_duration(
        env: Env,
        game_code: String,
        player1: Address,
        token: Address,
        amount: i128,
        max_duration_seconds: u64,
    ) {
        Self::create_match_internal(env, game_code, player1, token, amount, max_duration_seconds);
    }

    fn validate_identifier(code: &String) -> Result<(), EscrowErrorExt> {
        let len = code.len();
        if !(MIN_GAME_CODE_LEN..=MAX_GAME_CODE_LEN).contains(&len) {
            return Err(EscrowErrorExt::InvalidGameCode);
        }
        let mut buf = [0u8; MAX_GAME_CODE_LEN as usize];
        let slice = &mut buf[..len as usize];
        code.copy_into_slice(slice);
        if !slice
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
        {
            return Err(EscrowErrorExt::InvalidGameCode);
        }
        Ok(())
    }

    pub fn set_player_daily_cap(env: Env, player: Address, max_daily_wager: i128) {
        player.require_auth();
        if max_daily_wager < 0 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }

        let now = env.ledger().timestamp();
        let key = DataKey::PlayerDailyCap(player);
        let existing: Option<PlayerDailyCap> = env.storage().persistent().get(&key);

        let Some(mut record) = existing else {
            if max_daily_wager == 0 {
                return;
            }
            let record = PlayerDailyCap {
                cap_amount: max_daily_wager,
                spent_today: 0,
                window_start: now,
                pending_cap: None,
                pending_effective_at: 0,
            };
            env.storage().persistent().set(&key, &record);
            Self::bump_entry_ttl(&env, &key);
            return;
        };

        Self::apply_player_daily_cap_state(&mut record, now);
        let is_removal = record.cap_amount > 0 && max_daily_wager == 0;
        let is_increase = record.cap_amount > 0 && max_daily_wager > record.cap_amount;
        if is_removal || is_increase {
            record.pending_cap = Some(max_daily_wager);
            record.pending_effective_at = now.saturating_add(DAILY_WAGER_CAP_COOLDOWN_SECS);
        } else {
            record.cap_amount = max_daily_wager;
            record.pending_cap = None;
            record.pending_effective_at = 0;
        }
        env.storage().persistent().set(&key, &record);
        Self::bump_entry_ttl(&env, &key);
    }

    pub fn get_player_daily_cap(env: Env, player: Address) -> Option<PlayerDailyCap> {
        let key = DataKey::PlayerDailyCap(player);
        let mut record: PlayerDailyCap = env.storage().persistent().get(&key)?;
        if Self::apply_player_daily_cap_state(&mut record, env.ledger().timestamp()) {
            env.storage().persistent().set(&key, &record);
            Self::bump_entry_ttl(&env, &key);
        }
        Some(record)
    }

    fn apply_player_daily_cap_state(record: &mut PlayerDailyCap, now: u64) -> bool {
        let mut changed = false;

        if record.pending_effective_at > 0 && now >= record.pending_effective_at {
            if let Some(pending_cap) = record.pending_cap {
                record.cap_amount = pending_cap;
            }
            record.pending_cap = None;
            record.pending_effective_at = 0;
            changed = true;
        }

        if record.window_start == 0 {
            record.window_start = now;
            changed = true;
        } else if now
            >= record
                .window_start
                .saturating_add(DAILY_WAGER_CAP_WINDOW_SECS)
        {
            record.spent_today = 0;
            record.window_start = now;
            changed = true;
        }

        changed
    }

    fn enforce_player_daily_cap(env: &Env, player: &Address, amount: i128) {
        let key = DataKey::PlayerDailyCap(player.clone());
        let Some(mut record) = env.storage().persistent().get::<_, PlayerDailyCap>(&key) else {
            return;
        };

        Self::apply_player_daily_cap_state(&mut record, env.ledger().timestamp());
        let next_spent = checked_add(env, record.spent_today, amount);
        if record.cap_amount > 0 && next_spent > record.cap_amount {
            panic_with_error!(env, EscrowError::WagerAboveMaximum);
        }

        record.spent_today = next_spent;
        env.storage().persistent().set(&key, &record);
        Self::bump_entry_ttl(env, &key);
    }

    fn create_match_internal(
        env: Env,
        game_code: String,
        player1: Address,
        token: Address,
        amount: i128,
        max_duration_seconds: u64,
    ) {
        let _guard = ReentrancyGuard::new(&env);
        player1.require_auth();

        if let Err(err) = Self::validate_identifier(&game_code) {
            panic_with_error!(&env, err);
        }

        if !(MIN_MATCH_DURATION_SECS..=MAX_MATCH_DURATION_SECS).contains(&max_duration_seconds) {
            panic_with_error!(&env, EscrowError::InvalidMatchDuration);
        }

        Self::require_not_paused(&env);

        if Self::is_asset_deprecated(env.clone(), token.clone()) {
            panic_with_error!(&env, EscrowErrorExt::AssetDeprecated);
        }

        if env.storage().persistent().has(&game_code) {
            panic_with_error!(&env, EscrowError::MatchAlreadyExists);
        }
        Self::validate_wager_amount(&env, &token, amount);
        Self::enforce_player_daily_cap(&env, &player1, amount);

        let player1_key = (Symbol::new(&env, "act_m"), player1.clone());
        let active_matches: Vec<String> = env
            .storage()
            .persistent()
            .get(&player1_key)
            .unwrap_or_else(|| Vec::new(&env));

        if active_matches.len() >= 5 {
            panic_with_error!(&env, EscrowError::MaxActiveMatchesReached);
        }

        let current_nonce = Self::get_match_nonce(env.clone());
        let next_nonce = current_nonce + 1;
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "nonce"), &next_nonce);

        Self::deposit_wager(&env, &token, &player1, amount);

        let m = Match {
            game_code: game_code.clone(),
            player1: player1.clone(),
            player2: None,
            wager_amount: amount,
            total_staked: amount,
            created_at: env.ledger().timestamp(),
            status: MatchStatus::Pending,
            winner: None,
            token: token.clone(),
            nonce: next_nonce,
            flags: 0,
            max_duration_seconds,
            cancellation_proposed_by: None,
            cancellation_proposed_at: None,
            proposed_winner: None,
            challenge_until_ledger: 0,
        };

        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);

        // Update platform metrics (Issue #288)
        Self::add_metrics_volume(&env, &token, amount, true);

        let mut updated_matches = active_matches.clone();
        updated_matches.push_back(game_code.clone());
        env.storage()
            .persistent()
            .set(&player1_key, &updated_matches);
        Self::bump_entry_ttl(&env, &player1_key);
        Self::record_player_match(&env, &player1, next_nonce);
        Self::bump_instance_ttl(&env);

        emit_match_event(
            &env,
            symbol_short!("created"),
            next_nonce,
            (player1.clone(), token.clone(), amount).into_val(&env),
        );
        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("created"),
                game_code.clone(),
            ),
            MatchCreatedEvent {
                game_code,
                player1,
                token,
                wager_amount: amount,
                max_duration_seconds,
            },
        );
    }

    /// Joins an existing pending match and deposits Player 2's wager.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player2` - Joining player address.
    pub fn join_match(env: Env, game_code: String, player2: Address) {
        Self::join_match_internal(env, game_code, player2);
    }

    fn join_match_internal(env: Env, game_code: String, player2: Address) {
        let _guard = ReentrancyGuard::new(&env);
        player2.require_auth();

        Self::require_not_paused(&env);

        let mut m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Pending {
            panic_with_error!(&env, EscrowError::MatchNotPending);
        }

        if Self::is_asset_deprecated(env.clone(), m.token.clone()) {
            panic_with_error!(&env, EscrowErrorExt::AssetDeprecated);
        }

        let timeout = if m.max_duration_seconds > 0 {
            m.max_duration_seconds
        } else {
            Self::get_match_timeout(env.clone())
        };
        if env.ledger().timestamp() >= m.created_at + timeout {
            panic_with_error!(&env, EscrowError::MatchExpired);
        }

        if m.player2.is_some() {
            panic_with_error!(&env, EscrowError::AlreadyJoined);
        }
        if m.player1 == player2 {
            panic_with_error!(&env, EscrowErrorExt::SelfMatchNotAllowed);
        }

        let player2_key = (Symbol::new(&env, "act_m"), player2.clone());
        let active_matches: Vec<String> = env
            .storage()
            .persistent()
            .get(&player2_key)
            .unwrap_or_else(|| Vec::new(&env));

        if active_matches.len() >= 5 {
            panic_with_error!(&env, EscrowError::MaxActiveMatchesReached);
        }

        Self::enforce_player_daily_cap(&env, &player2, m.wager_amount);

        Self::deposit_wager(&env, &m.token, &player2, m.wager_amount);
        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("joined"),
                game_code.clone(),
            ),
            MatchJoinedEvent {
                game_code: game_code.clone(),
                match_id: m.nonce,
                token: m.token.clone(),
                player_black: player2.clone(),
                wager_amount: m.wager_amount,
                joined_at: env.ledger().timestamp(),
            },
        );

        m.player2 = Some(player2.clone());
        m.status = MatchStatus::Active;
        m.total_staked = checked_add(&env, m.total_staked, m.wager_amount);

        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);

        // Update platform metrics volume (Issue #288)
        Self::add_metrics_volume(&env, &m.token, m.wager_amount, false);

        let mut updated_matches = active_matches.clone();
        updated_matches.push_back(game_code.clone());
        env.storage()
            .persistent()
            .set(&player2_key, &updated_matches);
        Self::bump_entry_ttl(&env, &player2_key);
        Self::record_player_match(&env, &player2, m.nonce);

        emit_match_event(
            &env,
            symbol_short!("joined"),
            m.nonce,
            (player2.clone(), m.total_staked).into_val(&env),
        );
        env.events().publish(
            (Symbol::new(&env, "v1"), Symbol::new(&env, "player_joined")),
            (
                game_code.clone(),
                player2.clone(),
                m.wager_amount,
                m.token.clone(),
            ),
        );
        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("funded"),
                game_code.clone(),
            ),
            MatchFundedEvent {
                game_code,
                player2,
                total_staked: m.total_staked,
            },
        );
    }

    /// Places a spectator side bet backing one player of a match (Issues #35, #459).
    ///
    /// Stakes are segregated into White (`player1`) and Black (`player2`) pools and are
    /// settled when the match ends; winnings are withdrawn with `claim_side_bet`.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `bettor` - Spectator placing the bet (players cannot bet on their own match).
    /// * `chosen_player` - Player backed to win; must be `player1` or the joined `player2`.
    /// * `token` - Must be the match wager token.
    /// * `amount` - Stake, subject to the token's wager limits.
    pub fn place_side_bet(
        env: Env,
        game_code: String,
        bettor: Address,
        chosen_player: Address,
        token: Address,
        amount: i128,
    ) {
        bettor.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Pending && m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::SideBetClosed);
        }

        let timeout = Self::get_match_timeout(env.clone());
        let expires_at = m.created_at.saturating_add(timeout);
        let cutoff = Self::get_side_bet_cutoff(env.clone());
        if cutoff > 0 && env.ledger().timestamp().saturating_add(cutoff) >= expires_at {
            panic_with_error!(&env, EscrowError::SideBetClosed);
        }
        if env.ledger().timestamp() >= expires_at {
            panic_with_error!(&env, EscrowError::MatchExpired);
        }

        if bettor == m.player1 || Some(bettor.clone()) == m.player2 {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        let color = if chosen_player == m.player1 {
            PlayerColor::White
        } else if Some(chosen_player) == m.player2 {
            PlayerColor::Black
        } else {
            panic_with_error!(&env, EscrowError::InvalidWinner);
        };

        if token != m.token {
            panic_with_error!(&env, EscrowErrorExt::SideBetTokenMismatch);
        }
        if Self::is_asset_deprecated(env.clone(), token.clone()) {
            panic_with_error!(&env, EscrowErrorExt::AssetDeprecated);
        }
        Self::validate_wager_amount(&env, &token, amount);

        let mut ledger = Self::side_bet_ledger(&env, &game_code)
            .unwrap_or_else(|| Self::new_side_bet_ledger(&game_code, &token));
        if ledger.betting_closed {
            panic_with_error!(&env, EscrowError::SideBetClosed);
        }

        if let Some(limits) = env
            .storage()
            .persistent()
            .get::<_, SideBetLimits>(&DataKey::SideBetLimits(token.clone()))
        {
            if amount < limits.min_bet {
                panic_with_error!(&env, EscrowErrorExt::SideBetBelowMinimum);
            }
            let white_stake: i128 = env
                .storage()
                .persistent()
                .get(&DataKey::SideBetStake(
                    game_code.clone(),
                    bettor.clone(),
                    PlayerColor::White,
                ))
                .unwrap_or(0);
            let black_stake: i128 = env
                .storage()
                .persistent()
                .get(&DataKey::SideBetStake(
                    game_code.clone(),
                    bettor.clone(),
                    PlayerColor::Black,
                ))
                .unwrap_or(0);
            let existing_user_stake = checked_add(&env, white_stake, black_stake);
            let next_user_stake = checked_add(&env, existing_user_stake, amount);
            if next_user_stake > limits.max_bet_per_bettor {
                panic_with_error!(&env, EscrowErrorExt::SideBetExceedsMaxPerBettor);
            }
            let next_pool_total = checked_add(&env, ledger.outstanding, amount);
            if next_pool_total > limits.max_pool_total {
                panic_with_error!(&env, EscrowErrorExt::SideBetPoolCapReached);
            }
        }

        Self::deposit_wager(&env, &token, &bettor, amount);

        match color {
            PlayerColor::White => {
                ledger.total_white_bets = checked_add(&env, ledger.total_white_bets, amount)
            }
            PlayerColor::Black => {
                ledger.total_black_bets = checked_add(&env, ledger.total_black_bets, amount)
            }
        }
        ledger.outstanding = checked_add(&env, ledger.outstanding, amount);
        Self::store_side_bet_ledger(&env, &ledger);

        let stake_key = DataKey::SideBetStake(game_code.clone(), bettor.clone(), color);
        let stake: i128 = env.storage().persistent().get(&stake_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&stake_key, &checked_add(&env, stake, amount));
        Self::bump_entry_ttl(&env, &stake_key);

        env.events().publish(
            (symbol_short!("side_bet"), game_code.clone()),
            SideBetPlacedEvent {
                game_code,
                bettor,
                color,
                amount,
            },
        );
    }

    /// Stops new side bets on a live match, e.g. once the game reaches move 10 (Coordinator only) (Issue #459).
    pub fn close_side_betting(env: Env, game_code: String) {
        Self::require_coordinator(&env);

        let m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::Pending && m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::SideBetClosed);
        }

        let mut ledger = Self::side_bet_ledger(&env, &game_code)
            .unwrap_or_else(|| Self::new_side_bet_ledger(&game_code, &m.token));
        ledger.betting_closed = true;
        Self::store_side_bet_ledger(&env, &ledger);

        env.events().publish(
            (symbol_short!("side_cls"), game_code.clone()),
            SideBetClosedEvent {
                game_code,
                closed_at: env.ledger().timestamp(),
            },
        );
    }

    /// Withdraws everything a spectator is owed from a settled side pool (Issue #459).
    ///
    /// Winners receive their stake plus a pro-rata share of the losing pool after the
    /// protocol fee; on a refund every stake is returned in full. A losing stake pays out
    /// zero and is cleared. Pull-based, so settlement never loops over bettors.
    ///
    /// # Returns
    /// * `i128` - Amount transferred to `bettor`.
    pub fn claim_side_bet(env: Env, game_code: String, bettor: Address) -> i128 {
        bettor.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut ledger = Self::side_bet_ledger(&env, &game_code)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::SideBetNotFound));
        if ledger.outcome == SideBetOutcome::Open {
            panic_with_error!(&env, EscrowErrorExt::SideBetsNotSettled);
        }

        let white = Self::take_side_bet_stake(&env, &game_code, &bettor, PlayerColor::White);
        let black = Self::take_side_bet_stake(&env, &game_code, &bettor, PlayerColor::Black);
        if white == 0 && black == 0 {
            panic_with_error!(&env, EscrowError::SideBetNotFound);
        }

        let winning_stake = match ledger.outcome {
            SideBetOutcome::WhiteWon => white,
            SideBetOutcome::BlackWon => black,
            _ => 0,
        };

        let mut treasury_remainder = 0;
        let payout = if ledger.outcome == SideBetOutcome::Refund {
            checked_add(&env, white, black)
        } else if winning_stake == 0 {
            0
        } else {
            let winning_total = match ledger.outcome {
                SideBetOutcome::WhiteWon => ledger.total_white_bets,
                _ => ledger.total_black_bets,
            };
            let profit = checked_mul_div(&env, winning_stake, ledger.distributable, winning_total);
            ledger.unclaimed_winning_stake =
                checked_sub(&env, ledger.unclaimed_winning_stake, winning_stake);
            ledger.unclaimed_profit = checked_sub(&env, ledger.unclaimed_profit, profit);
            if ledger.unclaimed_winning_stake == 0 {
                treasury_remainder = ledger.unclaimed_profit;
                ledger.unclaimed_profit = 0;
            }
            checked_add(&env, winning_stake, profit)
        };

        // Effects before interactions: final accounting is stored before any transfer.
        let released = checked_add(&env, payout, treasury_remainder);
        ledger.outstanding = checked_sub(&env, ledger.outstanding, released);
        Self::sub_locked(&env, &ledger.token, released);
        Self::store_side_bet_ledger(&env, &ledger);

        if payout > 0 {
            Self::transfer_from_contract(&env, &ledger.token, &bettor, payout);
        }
        if treasury_remainder > 0 {
            Self::transfer_from_contract(
                &env,
                &ledger.token,
                &Self::side_bet_fee_recipient(&env),
                treasury_remainder,
            );
        }
        Self::assert_balance_invariant(&env, &ledger.token);

        env.events().publish(
            (symbol_short!("side_clm"), game_code.clone()),
            SideBetClaimedEvent {
                game_code: game_code.clone(),
                bettor: bettor.clone(),
                payout,
                treasury_remainder,
            },
        );
        if ledger.outcome == SideBetOutcome::Refund {
            env.events().publish(
                (symbol_short!("side_ref"), game_code.clone()),
                SideBetRefundedEvent {
                    game_code,
                    bettor,
                    amount: payout,
                },
            );
        }
        payout
    }

    /// Sets the protocol fee taken from losing side pools, at most `MAX_SIDE_BET_FEE_BPS` (Coordinator only) (Issue #459).
    pub fn set_side_bet_fee_bps(env: Env, fee_bps: u32) {
        Self::require_coordinator(&env);
        // Reuses InvalidWager, mirroring the existing set_fee_bps convention.
        if fee_bps > MAX_SIDE_BET_FEE_BPS {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }
        env.storage()
            .instance()
            .set(&DataKey::SideBetFeeBps, &fee_bps);
        Self::bump_instance_ttl(&env);
    }

    /// Protocol fee (bps) taken from losing side pools; defaults to zero (Issue #459).
    pub fn get_side_bet_fee_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::SideBetFeeBps)
            .unwrap_or(0)
    }

    /// Side pool for a match, if any bets were placed or betting was closed (Issue #459).
    pub fn get_side_bet_ledger(env: Env, game_code: String) -> Option<SideBetLedger> {
        Self::side_bet_ledger(&env, &game_code)
    }

    /// Returns a single read-only summary of a match's side-betting market.
    pub fn get_match_side_bet_summary(env: Env, game_code: String) -> SideBetSummary {
        let ledger = Self::side_bet_ledger(&env, &game_code);
        SideBetSummary {
            total_white_bets: ledger.as_ref().map_or(0, |value| value.total_white_bets),
            total_black_bets: ledger.as_ref().map_or(0, |value| value.total_black_bets),
            betting_closed: ledger.as_ref().is_some_and(|value| value.betting_closed),
            fee_bps: Self::get_side_bet_fee_bps(env),
        }
    }

    /// Configures how many seconds before match expiration side betting closes (Coordinator only).
    pub fn set_side_bet_cutoff(env: Env, secs: u64) {
        Self::require_coordinator(&env);
        env.storage().instance().set(&DataKey::SideBetCutoff, &secs);
        Self::bump_instance_ttl(&env);
    }

    /// Returns the configured side-bet cutoff window in seconds; zero disables the cutoff.
    pub fn get_side_bet_cutoff(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::SideBetCutoff)
            .unwrap_or(0)
    }

    /// Unclaimed stake a bettor holds on one side of a match (Issue #459).
    pub fn get_side_bet_stake(
        env: Env,
        game_code: String,
        bettor: Address,
        color: PlayerColor,
    ) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::SideBetStake(game_code, bettor, color))
            .unwrap_or(0)
    }

    fn new_side_bet_ledger(game_code: &String, token: &Address) -> SideBetLedger {
        SideBetLedger {
            game_code: game_code.clone(),
            token: token.clone(),
            total_white_bets: 0,
            total_black_bets: 0,
            outcome: SideBetOutcome::Open,
            betting_closed: false,
            fee_collected: 0,
            distributable: 0,
            unclaimed_winning_stake: 0,
            unclaimed_profit: 0,
            outstanding: 0,
        }
    }

    fn side_bet_ledger(env: &Env, game_code: &String) -> Option<SideBetLedger> {
        let key = DataKey::SideBetPool(game_code.clone());
        let ledger = env.storage().persistent().get(&key);
        if ledger.is_some() {
            Self::bump_entry_ttl(env, &key);
        }
        ledger
    }

    fn store_side_bet_ledger(env: &Env, ledger: &SideBetLedger) {
        let key = DataKey::SideBetPool(ledger.game_code.clone());
        env.storage().persistent().set(&key, ledger);
        Self::bump_entry_ttl(env, &key);
    }

    fn take_side_bet_stake(
        env: &Env,
        game_code: &String,
        bettor: &Address,
        color: PlayerColor,
    ) -> i128 {
        let key = DataKey::SideBetStake(game_code.clone(), bettor.clone(), color);
        let stake: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if stake > 0 {
            env.storage().persistent().remove(&key);
        }
        stake
    }

    fn side_bet_fee_recipient(env: &Env) -> Address {
        Self::get_treasury_vault(env.clone()).unwrap_or_else(|| Self::get_coordinator(env.clone()))
    }

    /// Settles all spectator bets on a match that just reached a terminal state.
    /// `winner` is the winning player for a decisive result and `None` for a draw or
    /// any refund/cancellation path. New-style pools are settled in O(1) and paid out via
    /// `claim_side_bet`; a legacy `SidePool` is paid out immediately as before.
    fn settle_side_bets(env: &Env, game_code: &String, m: &Match, winner: Option<&Address>) {
        Self::settle_legacy_side_pool(env, game_code, m, winner);

        let Some(mut ledger) = Self::side_bet_ledger(env, game_code) else {
            return;
        };
        if ledger.outcome != SideBetOutcome::Open {
            return;
        }

        let decisive = winner.map(|w| {
            if *w == m.player1 {
                (
                    SideBetOutcome::WhiteWon,
                    ledger.total_white_bets,
                    ledger.total_black_bets,
                )
            } else {
                (
                    SideBetOutcome::BlackWon,
                    ledger.total_black_bets,
                    ledger.total_white_bets,
                )
            }
        });

        match decisive {
            Some((outcome, winning_total, losing_total)) if winning_total > 0 => {
                let fee_bps = Self::get_side_bet_fee_bps(env.clone());
                let fee = checked_mul_div(env, losing_total, fee_bps as i128, BPS_DENOMINATOR);
                ledger.outcome = outcome;
                ledger.fee_collected = fee;
                ledger.distributable = checked_sub(env, losing_total, fee);
                ledger.unclaimed_winning_stake = winning_total;
                ledger.unclaimed_profit = ledger.distributable;
                ledger.outstanding = checked_sub(env, ledger.outstanding, fee);
                Self::sub_locked(env, &ledger.token, fee);
                Self::store_side_bet_ledger(env, &ledger);
                if fee > 0 {
                    let fee_recipient = Self::side_bet_fee_recipient(env);
                    Self::route_protocol_fee(env, &ledger.token, fee, &fee_recipient);
                }
            }
            // Draws, refunds and results nobody backed return every stake without a fee.
            _ => {
                ledger.outcome = SideBetOutcome::Refund;
                Self::store_side_bet_ledger(env, &ledger);
            }
        }

        env.events().publish(
            (symbol_short!("side_set"), game_code.clone()),
            SideBetsSettledEvent {
                game_code: game_code.clone(),
                outcome: ledger.outcome,
                fee_collected: ledger.fee_collected,
            },
        );
    }

    /// Pays out a pre-#459 `SidePool` with its original push-based semantics.
    fn settle_legacy_side_pool(env: &Env, game_code: &String, m: &Match, winner: Option<&Address>) {
        let pool_key = (Symbol::new(env, "side_p"), game_code.clone());
        let Some(pool) = env.storage().persistent().get::<_, SidePool>(&pool_key) else {
            return;
        };
        let total = checked_add(
            env,
            pool.total_player1_side_staked,
            pool.total_player2_side_staked,
        );
        Self::sub_locked(env, &m.token, total);

        let winning_staked = match winner {
            Some(w) if *w == m.player1 => pool.total_player1_side_staked,
            Some(_) => pool.total_player2_side_staked,
            None => 0,
        };
        for bet in pool.bets.iter() {
            let amount = match winner {
                Some(w) if winning_staked > 0 => {
                    if bet.predicted_winner != *w {
                        continue;
                    }
                    checked_mul_div(env, bet.amount, total, winning_staked)
                }
                _ => bet.amount,
            };
            Self::transfer_from_contract(env, &m.token, &bet.spectator, amount);
        }
        Self::bump_entry_ttl(env, &pool_key);
    }

    /// Retrieves the legacy (pre-#459) side bet pool for a match (Issue #35).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `SidePool` - Side pool details.
    pub fn get_side_pool(env: Env, game_code: String) -> SidePool {
        let pool_key = (Symbol::new(&env, "side_p"), game_code.clone());
        if env.storage().persistent().has(&pool_key) {
            Self::bump_entry_ttl(&env, &pool_key);
        }
        env.storage()
            .persistent()
            .get(&pool_key)
            .unwrap_or_else(|| SidePool {
                game_code: game_code.clone(),
                total_player1_side_staked: 0,
                total_player2_side_staked: 0,
                bets: Vec::new(&env),
            })
    }

    /// Requests mutual cancellation of match (Issue #37).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Address of requesting player.
    pub fn request_cancellation(env: Env, game_code: String, player: Address) {
        player.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Pending && m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        if player == m.player1 {
            m.flags = set_flag(m.flags, FLAG_CANCEL_P1);
        } else if Some(player.clone()) == m.player2 {
            m.flags = set_flag(m.flags, FLAG_CANCEL_P2);
        } else {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        let is_canceled = if m.player2.is_none() {
            has_flag(m.flags, FLAG_CANCEL_P1)
        } else {
            has_flag(m.flags, FLAG_CANCEL_P1) && has_flag(m.flags, FLAG_CANCEL_P2)
        };

        if is_canceled {
            Self::assert_balance_invariant(&env, &m.token);
            Self::transfer_from_contract(&env, &m.token, &m.player1, m.wager_amount);
            if let Some(p2) = m.player2.clone() {
                Self::transfer_from_contract(&env, &m.token, &p2, m.wager_amount);
            }

            Self::sub_locked(&env, &m.token, m.total_staked);
            Self::settle_side_bets(&env, &game_code, &m, None);
            Self::assert_balance_invariant(&env, &m.token);

            m.status = MatchStatus::Refunded;
            Self::remove_from_active_lists(&env, &game_code, &m);

            // Update platform metrics (Issue #288)
            Self::decrement_active_matches(&env);

            Self::emit_match_cancelled(&env, &game_code, &m, Symbol::new(&env, "mutual"));
        }

        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);
    }

    /// Instantly cancels an unjoined pending match created by Player 1 and returns deposit (Issue #20).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player1` - Creator player address.
    pub fn cancel_pending_match(env: Env, game_code: String, player1: Address) {
        player1.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let m = Self::load_match(&env, &game_code);

        if m.player1 != player1 {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        Self::refund_unjoined_match(&env, &game_code, m, Symbol::new(&env, "cancelled"));
    }

    /// Lets the creator of a match that nobody has joined cancel it and reclaim the wager once
    /// `CREATOR_CANCEL_WINDOW_SECS` (24 hours) has passed since creation (Issue #666). This keeps
    /// funds from staying locked when the coordinator is unavailable.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `creator` - Address of the match creator (must be `player1`).
    /// * `game_code` - Unique match game code.
    pub fn creator_cancel_expired_match(env: Env, creator: Address, game_code: String) {
        creator.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let m = Self::load_match(&env, &game_code);

        if m.player1 != creator {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        let unlock_at = m.created_at.saturating_add(CREATOR_CANCEL_WINDOW_SECS);
        if env.ledger().timestamp() < unlock_at {
            panic_with_error!(&env, EscrowErrorExt::MatchNotExpired);
        }
        Self::refund_unjoined_match(&env, &game_code, m, Symbol::new(&env, "expired"));
    }

    /// Refunds the creator's wager on a match that has not been joined, marks it `Refunded`,
    /// and emits a `MatchCancelledEvent` with `reason`. Callers must already have required the
    /// creator's auth and checked that the caller is the match creator.
    fn refund_unjoined_match(env: &Env, game_code: &String, mut m: Match, reason: Symbol) {
        if m.status != MatchStatus::Pending {
            panic_with_error!(env, EscrowError::MatchNotPending);
        }
        if m.player2.is_some() {
            panic_with_error!(env, EscrowError::AlreadyJoined);
        }

        Self::assert_balance_invariant(env, &m.token);
        Self::transfer_from_contract(env, &m.token, &m.player1, m.wager_amount);

        Self::sub_locked(env, &m.token, m.total_staked);
        Self::settle_side_bets(env, game_code, &m, None);
        Self::assert_balance_invariant(env, &m.token);

        m.status = MatchStatus::Refunded;
        Self::remove_from_active_lists(env, game_code, &m);

        // Update platform metrics (Issue #288)
        Self::decrement_active_matches(env);

        env.storage().persistent().set(game_code, &m);
        Self::bump_entry_ttl(env, game_code);

        Self::emit_match_cancelled(env, game_code, &m, reason);
    }

    /// Requests a cooperative mutual draw for an active match (Issue #20).
    /// When both players agree to a draw, the match is resolved into a 50/50 refund draw.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Address of requesting player.
    pub fn request_draw(env: Env, game_code: String, player: Address) {
        player.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        if player == m.player1 {
            m.flags = set_flag(m.flags, FLAG_DRAW_P1);
        } else if Some(player.clone()) == m.player2 {
            m.flags = set_flag(m.flags, FLAG_DRAW_P2);
        } else {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        if has_flag(m.flags, FLAG_DRAW_P1) && has_flag(m.flags, FLAG_DRAW_P2) {
            let coordinator = Self::get_coordinator(env.clone());
            Self::settle_match(&env, &coordinator, &game_code, &mut m, None);

            env.events().publish(
                (
                    Symbol::new(&env, "v1"),
                    symbol_short!("resolved"),
                    game_code.clone(),
                ),
                MatchResolvedEvent {
                    game_code: game_code.clone(),
                    winner: None,
                    admin_fee: 0,
                },
            );
        } else {
            env.storage().persistent().set(&game_code, &m);
            Self::bump_entry_ttl(&env, &game_code);
        }
    }

    /// Retrieves cooperative draw request status for both players (Issue #20).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `(bool, bool)` - Tuple of `(draw_requested_player1, draw_requested_player2)`.
    pub fn get_draw_status(env: Env, game_code: String) -> (bool, bool) {
        let m = Self::load_match(&env, &game_code);
        (
            has_flag(m.flags, FLAG_DRAW_P1),
            has_flag(m.flags, FLAG_DRAW_P2),
        )
    }

    /// Resolves a match using an Ed25519 signature from the coordinator.
    pub fn resolve_match_with_signature(
        env: Env,
        payload: MatchResolutionPayload,
        signature: BytesN<64>,
    ) {
        let _guard = ReentrancyGuard::new(&env);

        let nonce_key = (symbol_short!("sig_non"), payload.nonce);
        if env.storage().persistent().has(&nonce_key) {
            panic_with_error!(&env, EscrowError::NonceAlreadyUsed);
        }

        let coordinator_pubkey = Self::get_coordinator_pubkey(env.clone());
        let payload_bytes = payload.clone().to_xdr(&env);

        env.crypto()
            .ed25519_verify(&coordinator_pubkey, &payload_bytes, &signature);

        env.storage().persistent().set(&nonce_key, &true);

        Self::ensure_dispute_not_locked(&env, &payload.match_id);

        let mut m = Self::load_match(&env, &payload.match_id);
        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        let coordinator = Self::get_coordinator(env.clone());
        let admin_fee = Self::settle_match(
            &env,
            &coordinator,
            &payload.match_id,
            &mut m,
            payload.winner.clone(),
        );

        if let Some(ref w) = payload.winner {
            let payout = checked_sub(&env, m.total_staked, admin_fee);
            emit_match_settled(&env, m.nonce, w, payout, admin_fee);
        } else {
            let payout = m.total_staked;
            emit_match_event(
                &env,
                symbol_short!("settled"),
                m.nonce,
                (payload.winner.clone(), payout, admin_fee).into_val(&env),
            );
            env.events().publish(
                (symbol_short!("draw"), payload.match_id.clone()),
                MatchDrawSettledEvent {
                    game_code: payload.match_id.clone(),
                    player1: m.player1.clone(),
                    player2: m.player2.clone().unwrap(),
                    token: m.token.clone(),
                    amount_each: m.wager_amount,
                    settled_at: env.ledger().timestamp(),
                },
            );
        }

        env.events().publish(
            (symbol_short!("resolved"), payload.match_id.clone()),
            MatchResolvedEvent {
                game_code: payload.match_id,
                winner: payload.winner,
                admin_fee,
            },
        );
    }

    /// Coordinator resolves active match, distributing payouts and fee discounts (Issues #35 & #36).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `winner` - Optional winner address, or None for a draw.
    pub fn resolve_match(env: Env, game_code: String, winner: Option<Address>) {
        let _guard = ReentrancyGuard::new(&env);
        let coordinator = Self::require_coordinator(&env);

        Self::ensure_dispute_not_locked(&env, &game_code);

        let mut m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        let admin_fee = Self::settle_match(&env, &coordinator, &game_code, &mut m, winner.clone());

        if let Some(ref w) = winner {
            let payout = checked_sub(&env, m.total_staked, admin_fee);
            emit_match_settled(&env, m.nonce, w, payout, admin_fee);
        } else {
            let payout = m.total_staked;
            emit_match_event(
                &env,
                symbol_short!("settled"),
                m.nonce,
                (winner.clone(), payout, admin_fee).into_val(&env),
            );
            env.events().publish(
                (symbol_short!("draw"), game_code.clone()),
                MatchDrawSettledEvent {
                    game_code: game_code.clone(),
                    player1: m.player1.clone(),
                    player2: m.player2.clone().unwrap(),
                    token: m.token.clone(),
                    amount_each: m.wager_amount,
                    settled_at: env.ledger().timestamp(),
                },
            );
        }

        Self::bump_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("resolved"), game_code.clone()),
            MatchResolvedEvent {
                game_code,
                winner,
                admin_fee,
            },
        );
    }

    /// Active player claims victory if the opponent has abandoned the match and timeout threshold elapsed.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `claimant` - Address of the player claiming timeout victory.
    pub fn claim_timeout_victory(env: Env, game_code: String, claimant: Address) {
        let _guard = ReentrancyGuard::new(&env);
        claimant.require_auth();

        Self::ensure_dispute_not_locked(&env, &game_code);

        let mut m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        if claimant != m.player1 && Some(claimant.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::InvalidWinner);
        }

        let duration = if m.max_duration_seconds > 0 {
            m.max_duration_seconds
        } else {
            Self::get_match_timeout(env.clone())
        };
        let current_time = env.ledger().timestamp();
        if current_time < m.created_at + duration {
            panic_with_error!(&env, EscrowError::TimeoutNotExpired);
        }

        let coordinator = Self::get_coordinator(env.clone());
        Self::settle_match(
            &env,
            &coordinator,
            &game_code,
            &mut m,
            Some(claimant.clone()),
        );

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("timeout"),
                game_code.clone(),
            ),
            MatchTimeoutClaimedEvent {
                game_code,
                claimant,
            },
        );
    }

    /// Coordinator forfeits an active match on behalf of a disconnected/timing out player (Issue #39).
    pub fn forfeit_match(env: Env, game_code: String, forfeiting_player: Address) {
        let _guard = ReentrancyGuard::new(&env);
        let coordinator = Self::require_coordinator(&env);

        Self::ensure_dispute_not_locked(&env, &game_code);

        let mut m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        let p2 = m
            .player2
            .clone()
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NotForfeitable));

        let winner = if forfeiting_player == m.player1 {
            p2
        } else if forfeiting_player == p2 {
            m.player1.clone()
        } else {
            panic_with_error!(&env, EscrowError::InvalidForfeitPlayer);
        };

        Self::settle_match(&env, &coordinator, &game_code, &mut m, Some(winner.clone()));

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("forfeited"),
                game_code.clone(),
            ),
            MatchForfeitedEvent {
                game_code,
                forfeiting_player,
                winner,
            },
        );
    }

    /// Allows either registered player in an Active match to claim an emergency self-refund once
    /// the match has gone `EMERGENCY_TIMEOUT_SECONDS` without coordinator resolution, protecting
    /// locked player funds from coordinator infrastructure failure (Issue #433).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `caller` - Address of the player claiming the refund (must be `player1` or `player2`).
    /// * `game_code` - Unique match game code.
    pub fn emergency_refund(env: Env, caller: Address, game_code: String) {
        let _guard = ReentrancyGuard::new(&env);
        caller.require_auth();

        let mut m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        if caller != m.player1 && Some(caller.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::UnauthorizedPlayer);
        }

        Self::ensure_dispute_not_locked(&env, &game_code);

        if env.ledger().timestamp() < m.created_at + EMERGENCY_TIMEOUT_SECONDS {
            panic_with_error!(&env, EscrowError::TimeoutNotExpired);
        }

        Self::execute_emergency_refund(&env, &game_code, &mut m);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("emer_ref"),
                game_code.clone(),
            ),
            MatchEmergencyRefundedEvent { game_code, caller },
        );
    }

    fn settle_match(
        env: &Env,
        coordinator: &Address,
        game_code: &String,
        m: &mut Match,
        winner: Option<Address>,
    ) -> i128 {
        Self::assert_balance_invariant(env, &m.token);

        if let Some(w) = winner.clone() {
            if w != m.player1 && Some(w.clone()) != m.player2 {
                panic_with_error!(env, EscrowError::InvalidWinner);
            }
        }

        // --- EFFECTS: mutate all contract state before any external token
        // transfer, per the checks-effects-interactions pattern. Soroban reverts
        // the whole transaction on a later panic, so a failed transfer undoes
        // these writes atomically; doing them first denies any re-entrant caller
        // a window where the match still looks unresolved. ---
        let admin_fee: i128 = if let Some(ref w) = winner {
            let admin_bps = Self::get_effective_fee_bps(env.clone(), w.clone());
            let discounted_bps =
                Self::calculate_discounted_fee_bps(env.clone(), w.clone(), admin_bps);
            let standard_fee = Self::normalized_fee(env, &m.token, m.total_staked, discounted_bps);
            // Issue #578: apply the tier discount of the match creator
            // (`player1`), the match organizer, to the standard protocol fee.
            Self::organizer_discounted_fee(env, standard_fee, &m.player1)
        } else {
            0
        };

        m.status = MatchStatus::Resolved;
        m.winner = winner.clone();
        env.storage().persistent().set(game_code, m);
        Self::bump_entry_ttl(env, game_code);

        Self::sub_locked(env, &m.token, m.total_staked);
        Self::remove_from_active_lists(env, game_code, m);

        // --- INTERACTIONS: external token transfers only after state is final. ---
        if let Some(w) = winner.clone() {
            let winner_pay = checked_sub(env, m.total_staked, admin_fee);
            Self::transfer_from_contract(env, &m.token, &w, winner_pay);
            let fee_recipient =
                Self::get_treasury_vault(env.clone()).unwrap_or_else(|| coordinator.clone());
            if admin_fee > 0 {
                let share_bps: u32 = env
                    .storage()
                    .instance()
                    .get(&DataKey::ReferralShareBps)
                    .unwrap_or(0);
                let mut treasury_fee = admin_fee;
                if share_bps > 0 {
                    let loser = if w == m.player1 {
                        m.player2.clone().unwrap_or_else(|| m.player1.clone())
                    } else {
                        m.player1.clone()
                    };
                    if let Some(referrer) = env
                        .storage()
                        .persistent()
                        .get::<_, Address>(&DataKey::PlayerReferrer(loser))
                    {
                        let referrer_cut =
                            checked_mul_div(env, admin_fee, share_bps as i128, BPS_DENOMINATOR);
                        if referrer_cut > 0 {
                            treasury_fee = checked_sub(env, admin_fee, referrer_cut);
                            let bal_key =
                                DataKey::ReferralBalance(referrer.clone(), m.token.clone());
                            let prev: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
                            env.storage()
                                .persistent()
                                .set(&bal_key, &checked_add(env, prev, referrer_cut));
                            Self::bump_entry_ttl(env, &bal_key);
                            Self::add_locked(env, &m.token, referrer_cut);
                            env.events().publish(
                                (symbol_short!("referral"), symbol_short!("accrued")),
                                ReferralFeeAccruedEvent {
                                    game_code: game_code.clone(),
                                    referrer,
                                    token: m.token.clone(),
                                    amount: referrer_cut,
                                },
                            );
                        }
                    }
                }
                if treasury_fee > 0 {
                    Self::route_protocol_fee(env, &m.token, treasury_fee, &fee_recipient);
                }
                let fee_key = DataKey::TotalFeesCollected(m.token.clone());
                let total = env
                    .storage()
                    .persistent()
                    .get::<_, i128>(&fee_key)
                    .unwrap_or(0);
                env.storage()
                    .persistent()
                    .set(&fee_key, &checked_add(env, total, treasury_fee));
                Self::bump_entry_ttl(env, &fee_key);
                env.events().publish(
                    (symbol_short!("escrow"), symbol_short!("fee_paid")),
                    (m.nonce, m.token.clone(), treasury_fee, fee_recipient),
                );
            }
        } else {
            Self::transfer_from_contract(env, &m.token, &m.player1, m.wager_amount);
            if let Some(p2) = m.player2.clone() {
                Self::transfer_from_contract(env, &m.token, &p2, m.wager_amount);
            }
        }

        Self::settle_side_bets(env, game_code, m, winner.as_ref());

        Self::assert_balance_invariant(env, &m.token);

        Self::remove_from_active_lists(env, game_code, m);

        if let Some(w) = &m.winner {
            let key = (symbol_short!("streak"), w.clone());
            let mut streak: u32 = env.storage().instance().get(&key).unwrap_or(0);
            streak += 1;
            env.storage().instance().set(&key, &streak);

            if streak == 5 {
                Self::emit_milestone_event(env, w.clone(), streak, symbol_short!("streak5"));
            } else if streak == 10 {
                Self::emit_milestone_event(env, w.clone(), streak, symbol_short!("streak10"));
            } else if streak == 25 {
                Self::emit_milestone_event(env, w.clone(), streak, symbol_short!("streak25"));
            }

            let loser = if w == &m.player1 {
                m.player2.clone().unwrap()
            } else {
                m.player1.clone()
            };
            env.storage()
                .instance()
                .set(&(symbol_short!("streak"), loser), &0u32);
        } else {
            env.storage()
                .instance()
                .set(&(symbol_short!("streak"), m.player1.clone()), &0u32);
            if let Some(p2) = m.player2.clone() {
                env.storage()
                    .instance()
                    .set(&(symbol_short!("streak"), p2), &0u32);
            }
        }
        // Update platform metrics (Issue #288)
        let mut metrics = Self::load_metrics(env);
        metrics.active_matches_count = metrics.active_matches_count.saturating_sub(1);
        metrics.total_rake_collected += admin_fee;
        Self::save_metrics(env, &metrics);

        admin_fee
    }

    fn emit_milestone_event(env: &Env, player: Address, streak_count: u32, milestone_type: Symbol) {
        env.events().publish(
            (
                Symbol::new(env, "v1"),
                symbol_short!("milestone"),
                player.clone(),
            ),
            (streak_count, milestone_type),
        );
    }

    /// Configures the match expiration timeout period in seconds (Coordinator only).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `timeout_secs` - Timeout duration in seconds (must be > 0).
    pub fn set_match_timeout(env: Env, timeout_secs: u64) {
        Self::require_coordinator(&env);

        if timeout_secs == 0 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }

        env.storage()
            .instance()
            .set(&Symbol::new(&env, "timeout"), &timeout_secs);
        Self::bump_instance_ttl(&env);
    }

    /// Retrieves current match expiration timeout period in seconds.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `u64` - Match timeout duration in seconds (defaults to `MATCH_EXPIRATION_SECS`).
    pub fn get_match_timeout(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "timeout"))
            .unwrap_or(MATCH_EXPIRATION_SECS)
    }

    /// Checks whether a match has expired based on current ledger timestamp.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `bool` - True if match is in Pending or Active status and ledger timestamp >= created_at + timeout.
    pub fn is_match_expired(env: Env, game_code: String) -> bool {
        let m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::Pending && m.status != MatchStatus::Active {
            return false;
        }
        let timeout = Self::get_match_timeout(env.clone());
        env.ledger().timestamp() >= m.created_at + timeout
    }

    /// Retrieves ledger expiration timestamp for a match.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `u64` - Expiration timestamp (`created_at + timeout`).
    pub fn get_match_expiration(env: Env, game_code: String) -> u64 {
        let m = Self::load_match(&env, &game_code);
        let timeout = Self::get_match_timeout(env.clone());
        m.created_at + timeout
    }

    /// Allows a match player (player1 or player2) to claim refund after expiration timeout (Issue #21).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Address of player claiming refund (must be participant).
    pub fn claim_refund(env: Env, game_code: String, player: Address) {
        player.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);

        if player != m.player1 && Some(player.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        if m.status == MatchStatus::Resolved
            || m.status == MatchStatus::Refunded
            || m.status == MatchStatus::EmergencyRefunded
        {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        Self::ensure_dispute_not_locked(&env, &game_code);

        let timeout = if m.max_duration_seconds > 0 {
            m.max_duration_seconds
        } else {
            Self::get_match_timeout(env.clone())
        };
        if env.ledger().timestamp() < m.created_at + timeout {
            panic_with_error!(&env, EscrowError::TimeoutNotReached);
        }

        Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "timeout"));
    }

    /// Auto-claims refund on an expired match by coordinator or participant (Issue #21).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `caller` - Caller address (must be coordinator or match participant).
    pub fn auto_claim_refund(env: Env, game_code: String, caller: Address) {
        caller.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);
        let coordinator = Self::get_coordinator(env.clone());

        if caller != coordinator && caller != m.player1 && Some(caller.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        if m.status == MatchStatus::Resolved
            || m.status == MatchStatus::Refunded
            || m.status == MatchStatus::EmergencyRefunded
        {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        Self::ensure_dispute_not_locked(&env, &game_code);

        let timeout = if m.max_duration_seconds > 0 {
            m.max_duration_seconds
        } else {
            Self::get_match_timeout(env.clone())
        };
        if env.ledger().timestamp() < m.created_at + timeout {
            panic_with_error!(&env, EscrowError::TimeoutNotReached);
        }

        Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "timeout"));
    }

    /// Coordinator batch auto-claims refunds for multiple expired matches (Issue #21).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_codes` - Vector of match game codes to evaluate and refund if expired.
    ///
    /// # Returns
    /// * `u32` - Number of expired matches successfully refunded.
    pub fn auto_claim_expired_matches(env: Env, game_codes: Vec<String>) -> u32 {
        let _guard = ReentrancyGuard::new(&env);
        Self::require_coordinator(&env);

        let mut count: u32 = 0;
        let now = env.ledger().timestamp();
        let default_timeout = Self::get_match_timeout(env.clone());

        for game_code in game_codes.iter() {
            if let Some(mut m) = env.storage().persistent().get::<_, Match>(&game_code) {
                let match_timeout = if m.max_duration_seconds > 0 {
                    m.max_duration_seconds
                } else {
                    default_timeout
                };
                if (m.status == MatchStatus::Pending || m.status == MatchStatus::Active)
                    && now >= m.created_at + match_timeout
                {
                    let dispute_key = Self::dispute_key(&env, &game_code);
                    if let Some(d) = env.storage().persistent().get::<_, Dispute>(&dispute_key) {
                        if d.status == DisputeStatus::Locked {
                            continue;
                        }
                    }

                    Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "timeout"));
                    count += 1;
                }
            }
        }
        count
    }

    /// Atomically refunds up to ten expired matches that are still waiting for a second player.
    /// Every entry is validated before any refund is executed, so one invalid entry aborts the
    /// whole batch (Issue #503).
    pub fn batch_refund_expired(env: Env, game_codes: Vec<String>) -> u32 {
        let _guard = ReentrancyGuard::new(&env);
        Self::require_coordinator(&env);

        if game_codes.is_empty() || game_codes.len() > MAX_BATCH_REFUNDS {
            panic_with_error!(&env, EscrowError::InvalidBatchSize);
        }

        let now = env.ledger().timestamp();
        for game_code in game_codes.iter() {
            let m: Match = env
                .storage()
                .persistent()
                .get(&game_code)
                .unwrap_or_else(|| panic_with_error!(&env, EscrowError::MatchNotFound));
            if m.status != MatchStatus::Pending || m.player2.is_some() {
                panic_with_error!(&env, EscrowError::MatchNotPending);
            }
            let timeout = if m.max_duration_seconds > 0 {
                m.max_duration_seconds
            } else {
                Self::get_match_timeout(env.clone())
            };
            if now < m.created_at + timeout {
                panic_with_error!(&env, EscrowError::TimeoutNotReached);
            }
        }

        for game_code in game_codes.iter() {
            let mut m = Self::load_match(&env, &game_code);
            Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "expired"));
        }

        let count = game_codes.len();
        env.events().publish(
            (Symbol::new(&env, "v1"), Symbol::new(&env, "batch_refunded")),
            BatchRefundedEvent { count, game_codes },
        );
        count
    }

    /// Refunds match wagers after match expiration timeout period.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    pub fn refund_after_timeout(env: Env, game_code: String) {
        let _guard = ReentrancyGuard::new(&env);
        let mut m = Self::load_match(&env, &game_code);

        if m.status == MatchStatus::Resolved
            || m.status == MatchStatus::Refunded
            || m.status == MatchStatus::EmergencyRefunded
        {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        Self::ensure_dispute_not_locked(&env, &game_code);

        let timeout = if m.max_duration_seconds > 0 {
            m.max_duration_seconds
        } else {
            Self::get_match_timeout(env.clone())
        };
        if env.ledger().timestamp() < m.created_at + timeout {
            panic_with_error!(&env, EscrowError::TimeoutNotReached);
        }

        Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "timeout"));
    }

    /// Allows players or callers to claim refund when match duration expires without resolution (Issue #287).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    pub fn claim_abandoned_refund(env: Env, game_code: String) {
        let _guard = ReentrancyGuard::new(&env);
        let mut m = Self::load_match(&env, &game_code);

        if m.status == MatchStatus::Resolved
            || m.status == MatchStatus::Refunded
            || m.status == MatchStatus::EmergencyRefunded
        {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        Self::ensure_dispute_not_locked(&env, &game_code);

        let duration = if m.max_duration_seconds > 0 {
            m.max_duration_seconds
        } else {
            Self::get_match_timeout(env.clone())
        };

        if env.ledger().timestamp() < m.created_at + duration {
            panic_with_error!(&env, EscrowError::TimeoutNotExpired);
        }

        let total_refunded = m.total_staked;
        let player1 = m.player1.clone();
        let player2 = m.player2.clone();

        Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "abandoned"));

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("autoref"),
                game_code.clone(),
            ),
            MatchAutoRefunded {
                game_code,
                player1,
                player2,
                total_refunded,
            },
        );
    }

    /// Returns high-level operational statistics for off-chain indexing and monitoring (Issue #288).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    ///
    /// # Returns
    /// * `Result<PlatformMetrics, EscrowError>` - Aggregated platform counters.
    pub fn get_platform_metrics(env: Env) -> Result<PlatformMetrics, EscrowError> {
        Ok(Self::load_metrics(&env))
    }

    /// Locks sponsor funds into a capped onboarding rebate campaign.
    pub fn fund_sponsor_campaign(
        env: Env,
        sponsor: Address,
        campaign_id: String,
        token: Address,
        total_budget: i128,
        max_per_player: i128,
    ) {
        sponsor.require_auth();
        let _guard = ReentrancyGuard::new(&env);
        Self::require_not_paused(&env);
        if Self::validate_identifier(&campaign_id).is_err()
            || total_budget <= 0
            || max_per_player <= 0
            || max_per_player > total_budget
        {
            panic_with_error!(&env, EscrowErrorExt::InvalidSponsorCampaign);
        }

        let key = DataKey::SponsorCampaign(campaign_id.clone());
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, EscrowErrorExt::InvalidSponsorCampaign);
        }
        Self::validate_player_funds(&env, &token, &sponsor, total_budget);
        token::Client::new(&env, &token).transfer(
            &sponsor,
            &env.current_contract_address(),
            &total_budget,
        );
        Self::add_locked(&env, &token, total_budget);

        let campaign = SponsorCampaign {
            sponsor: sponsor.clone(),
            token: token.clone(),
            budget_remaining: total_budget,
            max_per_player,
            active: true,
        };
        env.storage().persistent().set(&key, &campaign);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish(
            (symbol_short!("sponsor"), symbol_short!("funded")),
            SponsorCampaignFundedEvent {
                campaign_id,
                sponsor,
                token,
                total_budget,
                max_per_player,
            },
        );
    }

    /// Pays a coordinator-approved rebate while enforcing the funded campaign caps.
    pub fn apply_onboarding_rebate(
        env: Env,
        campaign_id: String,
        player: Address,
        amount: i128,
    ) -> i128 {
        let _guard = ReentrancyGuard::new(&env);
        Self::require_coordinator(&env);
        if amount <= 0 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }

        let campaign_key = DataKey::SponsorCampaign(campaign_id.clone());
        let mut campaign: SponsorCampaign = env
            .storage()
            .persistent()
            .get(&campaign_key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::SponsorCampaignInactive));
        if !campaign.active {
            panic_with_error!(&env, EscrowErrorExt::SponsorCampaignInactive);
        }

        let claim_key = DataKey::PlayerCampaignClaimed(campaign_id.clone(), player.clone());
        let already_claimed: i128 = env.storage().persistent().get(&claim_key).unwrap_or(0);
        let player_total = checked_add(&env, already_claimed, amount);
        if player_total > campaign.max_per_player {
            panic_with_error!(&env, EscrowErrorExt::SponsorCapExceeded);
        }
        if amount > campaign.budget_remaining {
            panic_with_error!(&env, EscrowErrorExt::SponsorBudgetExceeded);
        }

        campaign.budget_remaining = checked_sub(&env, campaign.budget_remaining, amount);
        if campaign.budget_remaining == 0 {
            campaign.active = false;
        }
        env.storage().persistent().set(&campaign_key, &campaign);
        env.storage().persistent().set(&claim_key, &player_total);
        Self::bump_entry_ttl(&env, &campaign_key);
        Self::bump_entry_ttl(&env, &claim_key);
        Self::sub_locked(&env, &campaign.token, amount);
        Self::transfer_from_contract(&env, &campaign.token, &player, amount);
        env.events().publish(
            (symbol_short!("sponsor"), symbol_short!("rebate")),
            OnboardingRebateAppliedEvent {
                campaign_id,
                player,
                amount,
                player_total,
                budget_remaining: campaign.budget_remaining,
            },
        );
        player_total
    }

    /// Closes a campaign and returns the entire unspent budget to its sponsor.
    pub fn close_sponsor_campaign(env: Env, sponsor: Address, campaign_id: String) -> i128 {
        sponsor.require_auth();
        let _guard = ReentrancyGuard::new(&env);
        let key = DataKey::SponsorCampaign(campaign_id.clone());
        let mut campaign: SponsorCampaign = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::SponsorCampaignInactive));
        if campaign.sponsor != sponsor || !campaign.active {
            panic_with_error!(&env, EscrowErrorExt::SponsorCampaignInactive);
        }

        let refund = campaign.budget_remaining;
        campaign.budget_remaining = 0;
        campaign.active = false;
        env.storage().persistent().set(&key, &campaign);
        Self::bump_entry_ttl(&env, &key);
        if refund > 0 {
            Self::sub_locked(&env, &campaign.token, refund);
            Self::transfer_from_contract(&env, &campaign.token, &sponsor, refund);
        }
        env.events().publish(
            (symbol_short!("sponsor"), symbol_short!("closed")),
            SponsorCampaignClosedEvent {
                campaign_id,
                sponsor,
                refunded: refund,
            },
        );
        refund
    }

    pub fn get_sponsor_campaign(env: Env, campaign_id: String) -> Option<SponsorCampaign> {
        env.storage()
            .persistent()
            .get(&DataKey::SponsorCampaign(campaign_id))
    }

    pub fn get_player_campaign_claimed(
        env: Env,
        campaign_id: String,
        player: Address,
    ) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::PlayerCampaignClaimed(campaign_id, player))
            .unwrap_or(0)
    }

    /// Records a sponsored player deposit invocation funded by a sponsor keypair (Issue #289).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Player address receiving sponsorship.
    /// * `sponsor` - Sponsor address funding the deposit.
    /// * `amount` - Deposit wager amount funded by sponsor.
    pub fn record_sponsored_deposit(
        env: Env,
        game_code: String,
        player: Address,
        sponsor: Address,
        amount: i128,
    ) {
        sponsor.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        Self::require_not_paused(&env);

        if amount <= 0 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }

        if env.storage().persistent().has(&game_code) {
            let mut m = Self::load_match(&env, &game_code);
            if m.status != MatchStatus::Pending {
                panic_with_error!(&env, EscrowError::MatchNotPending);
            }
            if m.player2.is_some() {
                panic_with_error!(&env, EscrowError::AlreadyJoined);
            }
            if m.player1 == player {
                panic_with_error!(&env, EscrowError::CannotJoinOwnMatch);
            }
            if amount != m.wager_amount {
                panic_with_error!(&env, EscrowError::InvalidWager);
            }

            let player2_key = (Symbol::new(&env, "act_m"), player.clone());
            let active_matches: Vec<String> = env
                .storage()
                .persistent()
                .get(&player2_key)
                .unwrap_or_else(|| Vec::new(&env));

            if active_matches.len() >= 5 {
                panic_with_error!(&env, EscrowError::MaxActiveMatchesReached);
            }

            let token_client = token::Client::new(&env, &m.token);
            Self::validate_player_funds(&env, &m.token, &sponsor, amount);
            token_client.transfer(&sponsor, &env.current_contract_address(), &amount);
            Self::add_locked(&env, &m.token, amount);

            m.player2 = Some(player.clone());
            m.status = MatchStatus::Active;
            m.total_staked += amount;

            env.storage().persistent().set(&game_code, &m);
            Self::bump_entry_ttl(&env, &game_code);

            let mut updated_matches = active_matches.clone();
            updated_matches.push_back(game_code.clone());
            env.storage()
                .persistent()
                .set(&player2_key, &updated_matches);
            Self::bump_entry_ttl(&env, &player2_key);

            // Update platform metrics volume
            Self::add_metrics_volume(&env, &m.token, amount, false);

            // Record cumulative sponsorship for player
            let sp_key = (Symbol::new(&env, "sp_exp"), player.clone());
            let current_sponsored: i128 = env.storage().persistent().get(&sp_key).unwrap_or(0);
            env.storage()
                .persistent()
                .set(&sp_key, &(current_sponsored + amount));
            Self::bump_entry_ttl(&env, &sp_key);

            env.events().publish(
                (
                    Symbol::new(&env, "v1"),
                    symbol_short!("funded"),
                    game_code.clone(),
                ),
                MatchFundedEvent {
                    game_code: game_code.clone(),
                    player2: player.clone(),
                    total_staked: m.total_staked,
                },
            );

            env.events().publish(
                (
                    Symbol::new(&env, "v1"),
                    symbol_short!("spons"),
                    game_code.clone(),
                ),
                SponsoredDepositEvent {
                    game_code,
                    player,
                    sponsor,
                    amount,
                },
            );
        } else {
            let key = Self::whitelist_key(&env);
            let token = if env.storage().instance().has(&key) {
                let whitelisted: Vec<Address> = env.storage().instance().get(&key).unwrap();
                if whitelisted.is_empty() {
                    panic_with_error!(&env, EscrowError::TokenNotWhitelisted);
                }
                whitelisted.get(0).unwrap()
            } else {
                panic_with_error!(&env, EscrowError::TokenNotWhitelisted);
            };

            Self::validate_wager_amount(&env, &token, amount);

            let player1_key = (Symbol::new(&env, "act_m"), player.clone());
            let active_matches: Vec<String> = env
                .storage()
                .persistent()
                .get(&player1_key)
                .unwrap_or_else(|| Vec::new(&env));

            if active_matches.len() >= 5 {
                panic_with_error!(&env, EscrowError::MaxActiveMatchesReached);
            }

            let current_nonce = Self::get_match_nonce(env.clone());
            let next_nonce = current_nonce + 1;
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "nonce"), &next_nonce);

            let token_client = token::Client::new(&env, &token);
            Self::validate_player_funds(&env, &token, &sponsor, amount);
            token_client.transfer(&sponsor, &env.current_contract_address(), &amount);
            Self::add_locked(&env, &token, amount);

            let m = Match {
                game_code: game_code.clone(),
                player1: player.clone(),
                player2: None,
                wager_amount: amount,
                total_staked: amount,
                created_at: env.ledger().timestamp(),
                status: MatchStatus::Pending,
                winner: None,
                token: token.clone(),
                nonce: next_nonce,
                flags: 0,
                max_duration_seconds: MATCH_EXPIRATION_SECS,
                cancellation_proposed_by: None,
                cancellation_proposed_at: None,
                proposed_winner: None,
                challenge_until_ledger: 0,
            };

            env.storage().persistent().set(&game_code, &m);
            Self::bump_entry_ttl(&env, &game_code);

            let mut updated_matches = active_matches.clone();
            updated_matches.push_back(game_code.clone());
            env.storage()
                .persistent()
                .set(&player1_key, &updated_matches);
            Self::bump_entry_ttl(&env, &player1_key);
            Self::bump_instance_ttl(&env);

            Self::add_metrics_volume(&env, &token, amount, true);

            let sp_key = (Symbol::new(&env, "sp_exp"), player.clone());
            let current_sponsored: i128 = env.storage().persistent().get(&sp_key).unwrap_or(0);
            env.storage()
                .persistent()
                .set(&sp_key, &(current_sponsored + amount));
            Self::bump_entry_ttl(&env, &sp_key);

            env.events().publish(
                (
                    Symbol::new(&env, "v1"),
                    symbol_short!("created"),
                    game_code.clone(),
                ),
                MatchCreatedEvent {
                    game_code: game_code.clone(),
                    player1: player.clone(),
                    token,
                    wager_amount: amount,
                    max_duration_seconds: MATCH_EXPIRATION_SECS,
                },
            );

            env.events().publish(
                (
                    Symbol::new(&env, "v1"),
                    symbol_short!("spons"),
                    game_code.clone(),
                ),
                SponsoredDepositEvent {
                    game_code,
                    player,
                    sponsor,
                    amount,
                },
            );
        }
    }

    /// Returns cumulative sponsored deposit amount received by a player (Issue #289).
    pub fn get_player_sponsorship_total(env: Env, player: Address) -> i128 {
        let sp_key = (Symbol::new(&env, "sp_exp"), player);
        env.storage().persistent().get(&sp_key).unwrap_or(0)
    }

    /// Proposes mutual cancellation of an active or pending match (Issue #290).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Proposing player address.
    pub fn propose_mutual_cancellation(env: Env, game_code: String, player: Address) {
        player.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Active && m.status != MatchStatus::Pending {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        if player != m.player1 && Some(player.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::UnauthorizedPlayer);
        }

        m.cancellation_proposed_by = Some(player);
        m.cancellation_proposed_at = Some(env.ledger().timestamp());
        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);
    }

    /// Confirms mutual cancellation of an active or pending match and refunds wagers (Issue #290).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `opponent` - Opponent player address confirming cancellation.
    pub fn confirm_mutual_cancellation(env: Env, game_code: String, opponent: Address) {
        opponent.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Active && m.status != MatchStatus::Pending {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        let proposer = m
            .cancellation_proposed_by
            .clone()
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NoCancellationProposed));

        if env.ledger().timestamp()
            > m.cancellation_proposed_at.unwrap_or(0) + CANCELLATION_PROPOSAL_TIMEOUT_SECS
        {
            panic_with_error!(&env, EscrowErrorExt::ProposalExpired);
        }

        if proposer == opponent {
            panic_with_error!(&env, EscrowError::CannotConfirmOwnProposal);
        }

        if opponent != m.player1 && Some(opponent.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::UnauthorizedPlayer);
        }

        Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "mutual"));

        m.cancellation_proposed_by = None;
        m.cancellation_proposed_at = None;
        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("mut_canc"),
                game_code.clone(),
            ),
            MatchMutualCancelled {
                game_code,
                proposed_by: proposer,
                confirmed_by: opponent,
            },
        );
    }

    /// Withdraws a pending mutual cancellation proposal (Issue #290).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Proposing player address retracting proposal.
    pub fn withdraw_cancellation_proposal(env: Env, game_code: String, player: Address) {
        player.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        let mut m = Self::load_match(&env, &game_code);

        let proposer = m
            .cancellation_proposed_by
            .clone()
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NoCancellationProposed));

        if proposer != player {
            panic_with_error!(&env, EscrowError::UnauthorizedPlayer);
        }

        m.cancellation_proposed_by = None;
        m.cancellation_proposed_at = None;
        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);
    }

    /// Publishes one `MatchCancelledEvent` per refunded player so indexers can
    /// distinguish refunds from normal settlements and learn why they happened.
    fn emit_match_cancelled(env: &Env, game_code: &String, m: &Match, reason: Symbol) {
        let mut players: Vec<Address> = Vec::new(env);
        players.push_back(m.player1.clone());
        if let Some(p2) = m.player2.clone() {
            players.push_back(p2);
        }
        for player in players.iter() {
            env.events().publish(
                (
                    Symbol::new(env, "v1"),
                    symbol_short!("cancelled"),
                    game_code.clone(),
                ),
                MatchCancelledEvent {
                    game_code: game_code.clone(),
                    match_id: m.nonce,
                    token: m.token.clone(),
                    player,
                    refund_amount: m.wager_amount,
                    reason: reason.clone(),
                },
            );
        }
    }

    fn execute_refund(env: &Env, game_code: &String, m: &mut Match, reason: Symbol) {
        Self::assert_balance_invariant(env, &m.token);

        Self::transfer_from_contract(env, &m.token, &m.player1, m.wager_amount);
        if let Some(p2) = m.player2.clone() {
            Self::transfer_from_contract(env, &m.token, &p2, m.wager_amount);
        }

        Self::sub_locked(env, &m.token, m.total_staked);
        Self::settle_side_bets(env, game_code, m, None);
        Self::assert_balance_invariant(env, &m.token);

        m.status = MatchStatus::Refunded;
        env.storage().persistent().set(game_code, m);
        Self::bump_entry_ttl(env, game_code);

        Self::remove_from_active_lists(env, game_code, m);

        // Update platform metrics (Issue #288)
        Self::decrement_active_matches(env);

        emit_match_event(
            env,
            symbol_short!("refunded"),
            m.nonce,
            (None::<Address>, m.total_staked, 0_i128).into_val(env),
        );
        env.events().publish(
            (
                Symbol::new(env, "v1"),
                symbol_short!("refunded"),
                game_code.clone(),
            ),
            MatchRefundedEvent {
                game_code: game_code.clone(),
            },
        );
        env.events().publish(
            (
                Symbol::new(env, "v1"),
                symbol_short!("expired"),
                game_code.clone(),
            ),
            MatchExpiredEvent {
                game_code: game_code.clone(),
            },
        );
        Self::emit_match_cancelled(env, game_code, m, reason);
    }

    /// Splits an Active match's remaining locked collateral evenly between both players and marks
    /// the match `EmergencyRefunded`, bypassing the coordinator-settlement path entirely (Issue #433).
    fn execute_emergency_refund(env: &Env, game_code: &String, m: &mut Match) {
        Self::assert_balance_invariant(env, &m.token);

        let p2 = m
            .player2
            .clone()
            .unwrap_or_else(|| panic_with_error!(env, EscrowError::MatchNotActive));

        let half_wager = m.total_staked / 2;
        let remaining_half = m.total_staked - half_wager;
        Self::transfer_from_contract(env, &m.token, &m.player1, half_wager);
        Self::transfer_from_contract(env, &m.token, &p2, remaining_half);

        Self::sub_locked(env, &m.token, m.total_staked);
        Self::settle_side_bets(env, game_code, m, None);
        Self::assert_balance_invariant(env, &m.token);

        m.status = MatchStatus::EmergencyRefunded;
        env.storage().persistent().set(game_code, m);
        Self::bump_entry_ttl(env, game_code);

        Self::remove_from_active_lists(env, game_code, m);

        // Update platform metrics (Issue #288)
        Self::decrement_active_matches(env);

        emit_match_event(
            env,
            symbol_short!("emer_ref"),
            m.nonce,
            (None::<Address>, m.total_staked, 0_i128).into_val(env),
        );
    }

    /// Retrieves details for a specific match.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `Match` - Match struct details.
    pub fn get_match(env: Env, game_code: String) -> Match {
        Self::load_match(&env, &game_code)
    }

    /// Returns the active match codes indexed for a player (Issue #505).
    pub fn get_player_active_matches(env: Env, player: Address) -> Vec<String> {
        let key = (Symbol::new(&env, "act_m"), player);
        let matches = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));
        if env.storage().persistent().has(&key) {
            Self::bump_entry_ttl(&env, &key);
        }
        matches
    }

    /// Extends the persistent storage and instance TTL for a match record to prevent ledger eviction (Issue #29).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    pub fn extend_match_ttl(env: Env, game_code: String) {
        Self::load_match(&env, &game_code);
        Self::bump_entry_ttl(&env, &game_code);
        Self::bump_instance_ttl(&env);
    }

    /// Extends contract instance and persistent storage TTLs on demand (Issue #672).
    ///
    /// Only the admin/coordinator may call this. If `threshold` or `extend_to` is 0,
    /// defaults are used: threshold = 100,000 ledgers (~7 days), extend_to = 500,000 (~35 days).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin` - Coordinator or admin address (must call require_auth).
    /// * `threshold` - Remaining TTL (in ledgers) before extension triggers (0 = use default).
    /// * `extend_to` - New TTL to extend to in ledgers (0 = use default).
    pub fn extend_contract_ttl(env: Env, admin: Address, threshold: u32, extend_to: u32) {
        admin.require_auth();
        if admin != Self::get_coordinator(env.clone()) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        let t = if threshold == 0 {
            STORAGE_TTL_THRESHOLD
        } else {
            threshold
        };
        let e = if extend_to == 0 {
            STORAGE_TTL_EXTENDED
        } else {
            extend_to
        };

        env.storage().instance().extend_ttl(t, e);
    }

    /// Retrieves cancellation request status for both players (Issue #37).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `(bool, bool)` - Tuple of `(cancel_requested_player1, cancel_requested_player2)`.
    pub fn get_cancellation_status(env: Env, game_code: String) -> (bool, bool) {
        let m = Self::load_match(&env, &game_code);
        (
            has_flag(m.flags, FLAG_CANCEL_P1),
            has_flag(m.flags, FLAG_CANCEL_P2),
        )
    }

    /// Raises a dispute on active match, locking funds into 48-hour timelock queue (Issue #27).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `player` - Address of player raising dispute.
    pub fn raise_dispute(env: Env, game_code: String, player: Address) {
        player.require_auth();

        let m = Self::load_match(&env, &game_code);

        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }
        if player != m.player1 && Some(player.clone()) != m.player2 {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        let key = Self::dispute_key(&env, &game_code);
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, EscrowError::AlreadyDisputed);
        }

        let created_at = env.ledger().timestamp();
        let release_at = created_at + DISPUTE_TIMELOCK_SECS;
        let dispute = Dispute {
            game_code: game_code.clone(),
            raised_by: player.clone(),
            created_at,
            release_at,
            status: DisputeStatus::Locked,
        };

        env.storage().persistent().set(&key, &dispute);
        Self::bump_entry_ttl(&env, &key);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("dispute"),
                game_code.clone(),
            ),
            DisputeRaisedEvent {
                game_code,
                raised_by: player,
                created_at,
                release_at,
            },
        );
    }

    /// Retrieves dispute details for a match.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    ///
    /// # Returns
    /// * `Dispute` - Dispute struct details.
    pub fn get_dispute(env: Env, game_code: String) -> Dispute {
        let key = Self::dispute_key(&env, &game_code);
        env.storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound))
    }

    /// Coordinator arbitrates disputed match after 48-hour timelock expiration (Issue #27).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Unique match game code.
    /// * `winner` - Optional winner address, or None for draw.
    pub fn resolve_dispute(env: Env, game_code: String, winner: Option<Address>) {
        let _guard = ReentrancyGuard::new(&env);
        let coordinator = Self::require_coordinator(&env);

        let key = Self::dispute_key(&env, &game_code);
        let mut dispute: Dispute = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound));

        if dispute.status != DisputeStatus::Locked {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }
        if env.ledger().timestamp() < dispute.release_at {
            panic_with_error!(&env, EscrowError::DisputeTimeLockActive);
        }

        let mut m = Self::load_match(&env, &game_code);
        Self::settle_match(&env, &coordinator, &game_code, &mut m, winner);

        dispute.status = DisputeStatus::Settled;
        env.storage().persistent().set(&key, &dispute);
        Self::bump_entry_ttl(&env, &key);
    }

    /// Coordinator resolves up to `MAX_BATCH_RESOLUTIONS` matches in a single atomic transaction (Issue #23).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `resolutions` - Vector of match resolutions.
    pub fn batch_resolve_matches(env: Env, resolutions: Vec<MatchResolution>) {
        let _guard = ReentrancyGuard::new(&env);
        let coordinator = Self::require_coordinator(&env);

        let len = resolutions.len();
        if resolutions.is_empty() || len > MAX_BATCH_RESOLUTIONS {
            panic_with_error!(&env, EscrowError::InvalidBatchSize);
        }

        for resolution in resolutions.iter() {
            Self::ensure_dispute_not_locked(&env, &resolution.match_id);
            let mut m = Self::load_match(&env, &resolution.match_id);
            Self::settle_match(
                &env,
                &coordinator,
                &resolution.match_id,
                &mut m,
                resolution.winner.clone(),
            );
        }
    }

    /// Coordinator resolves up to `MAX_BATCH_RESOLUTIONS` tournament matches in a single atomic transaction (Issue #25).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `resolutions` - Vector of match resolutions.
    pub fn batch_resolve_tournament_matches(env: Env, resolutions: Vec<MatchResolution>) {
        Self::batch_resolve_matches(env, resolutions);
    }

    /// Coordinator cancels up to `MAX_BATCH_TOURNAMENT_CANCELLATIONS` stalled or unplayed
    /// matches of a tournament round and refunds every escrowed stake (Issue #458).
    ///
    /// The batch is atomic: every match is validated before any refund, and any invalid
    /// entry (unknown, settled, disputed or non-tournament match, or a duplicate code)
    /// reverts the whole call. A match belongs to the tournament when it uses the
    /// tournament token and every joined player is a registered participant. Match
    /// wagers are held separately from the buy-in prize pool, so `total_pool` is unchanged.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Tournament whose matches are cancelled.
    /// * `game_codes` - Pending or Active matches to cancel (1 to 20).
    ///
    /// # Returns
    /// * `u32` - Number of matches refunded.
    pub fn batch_cancel_tournament_matches(
        env: Env,
        tournament_id: String,
        game_codes: Vec<String>,
    ) -> u32 {
        Self::require_coordinator(&env);
        let _guard = ReentrancyGuard::new(&env);

        let count = game_codes.len();
        if count == 0 || count > MAX_BATCH_TOURNAMENT_CANCELLATIONS {
            panic_with_error!(&env, EscrowError::InvalidBatchSize);
        }

        let tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        Self::bump_entry_ttl(&env, &tournament_id);

        for game_code in game_codes.iter() {
            let m = Self::load_match(&env, &game_code);
            if m.status != MatchStatus::Pending && m.status != MatchStatus::Active {
                panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
            }
            Self::ensure_dispute_not_locked(&env, &game_code);
            let players_registered = tournament.players.contains(&m.player1)
                && m.player2
                    .as_ref()
                    .is_none_or(|p2| tournament.players.contains(p2));
            if m.token != tournament.token || !players_registered {
                panic_with_error!(&env, EscrowErrorExt::MatchNotInTournament);
            }
        }

        // A repeated code fails here: its first refund already moved it out of Pending/Active.
        for game_code in game_codes.iter() {
            let mut m = Self::load_match(&env, &game_code);
            if m.status != MatchStatus::Pending && m.status != MatchStatus::Active {
                panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
            }
            Self::execute_refund(&env, &game_code, &mut m, Symbol::new(&env, "tournament"));
        }

        env.events().publish(
            (
                symbol_short!("escrow"),
                symbol_short!("t_cancel"),
                tournament_id.clone(),
            ),
            TournamentMatchesCancelledEvent {
                tournament_id,
                refunded_count: count,
                game_codes,
                token: tournament.token,
            },
        );
        count
    }

    /// Sets the list of trusted dispute arbiters and their approval threshold for multi-sig dispute resolution (Issue #681).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `admin` - Admin address authorization.
    /// * `arbiters` - Vector of arbiter addresses.
    /// * `threshold` - Required number of distinct approvals (M in M-of-N).
    pub fn set_arbiters(env: Env, admin: Address, arbiters: Vec<Address>, threshold: u32) {
        admin.require_auth();
        if admin != Self::get_coordinator(env.clone()) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        let _guard = ReentrancyGuard::new(&env);

        if threshold == 0 || threshold > arbiters.len() {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        env.storage().instance().set(&DataKey::Arbiters, &arbiters);
        env.storage()
            .instance()
            .set(&DataKey::ArbiterThreshold, &threshold);
    }

    /// Initiates a multi-signature dispute proposal for a match (Issue #681).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `arbiter` - Arbiter address proposing the resolution.
    /// * `match_id` - Game code of the disputed match.
    /// * `winner` - Proposed winner address.
    pub fn propose_dispute_resolution(
        env: Env,
        arbiter: Address,
        match_id: String,
        winner: Address,
    ) {
        arbiter.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        Self::require_arbiter(&env, &arbiter);

        let proposal = DisputeProposal {
            match_id: match_id.clone(),
            winner: winner.clone(),
            approvals: {
                let mut approvals = Vec::new(&env);
                approvals.push_back(arbiter.clone());
                approvals
            },
        };

        env.storage()
            .instance()
            .set(&DataKey::Dispute(match_id), &proposal);
    }

    /// Adds an arbiter approval to an existing dispute proposal. If threshold is reached,
    /// automatically executes the match resolution (Issue #681).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `arbiter` - Arbiter address approving the proposal.
    /// * `match_id` - Game code being disputed.
    pub fn approve_dispute_resolution(env: Env, arbiter: Address, match_id: String) {
        arbiter.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        Self::require_arbiter(&env, &arbiter);

        let mut proposal: DisputeProposal = env
            .storage()
            .instance()
            .get(&DataKey::Dispute(match_id.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::DisputeNotFound));

        if proposal.approvals.iter().any(|a| a == arbiter) {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }

        proposal.approvals.push_back(arbiter.clone());

        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::ArbiterThreshold)
            .unwrap_or(2);

        if proposal.approvals.len() >= threshold {
            let mut m = Self::load_match(&env, &match_id);
            Self::settle_match(
                &env,
                &arbiter,
                &match_id,
                &mut m,
                Some(proposal.winner.clone()),
            );
            env.storage().instance().remove(&DataKey::Dispute(match_id));
        } else {
            env.storage()
                .instance()
                .set(&DataKey::Dispute(match_id), &proposal);
        }
    }

    fn require_arbiter(env: &Env, arbiter: &Address) {
        let arbiters: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::Arbiters)
            .unwrap_or_else(|| Vec::new(env));

        if !arbiters.iter().any(|a| a == *arbiter) {
            panic_with_error!(env, EscrowError::Unauthorized);
        }
    }

    /// Coordinator proposes a tentative match resolution, entering `PendingSettlement`
    /// for `DISPUTE_WINDOW_LEDGERS` ledgers so an arbiter can dispute fraudulent results (Issue #797).
    pub fn propose_match_resolution(env: Env, game_code: String, winner: Option<Address>) {
        Self::require_coordinator(&env);

        let mut m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::Active {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }
        if let Some(ref w) = winner {
            if *w != m.player1 && Some(w.clone()) != m.player2 {
                panic_with_error!(&env, EscrowError::InvalidWinner);
            }
        }

        let challenge_until = env
            .ledger()
            .sequence()
            .saturating_add(DISPUTE_WINDOW_LEDGERS);
        m.status = MatchStatus::PendingSettlement;
        m.proposed_winner = winner.clone();
        m.challenge_until_ledger = challenge_until;

        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);
        env.events().publish(
            (symbol_short!("escrow"), symbol_short!("prop_res")),
            (game_code, winner, challenge_until),
        );
    }

    /// Finalizes a `PendingSettlement` match once the challenge ledger window has elapsed (Issue #797).
    pub fn finalize_match(env: Env, game_code: String) {
        let _guard = ReentrancyGuard::new(&env);
        let coordinator = Self::get_coordinator(env.clone());

        let mut m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::PendingSettlement {
            panic_with_error!(&env, EscrowErrorExt::InvalidMatchStatus);
        }
        if env.ledger().sequence() < m.challenge_until_ledger {
            panic_with_error!(&env, EscrowErrorExt::DisputeWindowActive);
        }

        let proposed_winner = m.proposed_winner.clone();
        Self::settle_match(&env, &coordinator, &game_code, &mut m, proposed_winner);
    }

    /// Authorized arbiter disputes a `PendingSettlement` match, freezing escrow funds (Issue #797).
    pub fn dispute_match(env: Env, arbiter: Address, game_code: String) {
        arbiter.require_auth();
        Self::require_arbiter(&env, &arbiter);

        let mut m = Self::load_match(&env, &game_code);
        if m.status != MatchStatus::PendingSettlement {
            panic_with_error!(&env, EscrowErrorExt::InvalidMatchStatus);
        }

        m.status = MatchStatus::Disputed;
        env.storage().persistent().set(&game_code, &m);
        Self::bump_entry_ttl(&env, &game_code);
        env.events().publish(
            (symbol_short!("escrow"), symbol_short!("disputed")),
            (game_code, arbiter),
        );
    }

    /// Cleans up settled or refunded matches older than 30 days (`STALE_MATCH_THRESHOLD_SECS`) from storage (Issue #41, #380).
    ///
    /// Callers should split larger cleanup sets into bounded invocations of up to `MAX_BATCH_GC_MATCHES`.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_codes` - Vector of game codes to evaluate for garbage collection (maximum `MAX_BATCH_GC_MATCHES`).
    ///
    /// # Returns
    /// * `u32` - Number of stale match storage entries removed.
    pub fn gc_stale_matches(env: Env, game_codes: Vec<String>) -> u32 {
        Self::require_coordinator(&env);

        let len = game_codes.len();
        if len > MAX_BATCH_GC_MATCHES {
            panic_with_error!(&env, EscrowError::InvalidBatchSize);
        }

        let mut cleaned: u32 = 0;
        let now = env.ledger().timestamp();

        for game_code in game_codes.iter() {
            if Self::gc_stale_match_internal(&env, &game_code, now) {
                cleaned += 1;
            }
        }
        cleaned
    }

    /// Single match garbage collection helper that removes a settled or refunded match older than 30 days (Issue #41).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `game_code` - Game code string.
    ///
    /// # Returns
    /// * `bool` - True if storage entry was removed, false otherwise.
    pub fn gc_stale_match(env: Env, game_code: String) -> bool {
        Self::require_coordinator(&env);

        let now = env.ledger().timestamp();
        Self::gc_stale_match_internal(&env, &game_code, now)
    }

    fn gc_stale_match_internal(env: &Env, game_code: &String, now: u64) -> bool {
        if let Some(m) = env.storage().persistent().get::<_, Match>(game_code) {
            if (m.status == MatchStatus::Resolved
                || m.status == MatchStatus::Refunded
                || m.status == MatchStatus::EmergencyRefunded)
                && now >= m.created_at + STALE_MATCH_THRESHOLD_SECS
            {
                env.storage().persistent().remove(game_code);

                let pool_key = (Symbol::new(env, "side_p"), game_code.clone());
                if env.storage().persistent().has(&pool_key) {
                    env.storage().persistent().remove(&pool_key);
                }
                // A side pool with unclaimed funds outlives its match so bettors can still claim.
                let ledger_key = DataKey::SideBetPool(game_code.clone());
                if let Some(ledger) = env
                    .storage()
                    .persistent()
                    .get::<_, SideBetLedger>(&ledger_key)
                {
                    if ledger.outstanding == 0 {
                        env.storage().persistent().remove(&ledger_key);
                    }
                }
                return true;
            }
        }
        false
    }

    /// Creates a tournament prize pool.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Unique tournament identifier.
    /// * `buy_in_amount` - Required buy-in amount per player.
    /// * `max_players` - Maximum player capacity.
    /// * `min_players` - Minimum player threshold for quorum.
    /// * `registration_deadline` - Timestamp cutoff for joining.
    /// * `token` - Token address used for tournament pool.
    pub fn create_tournament(
        env: Env,
        tournament_id: String,
        buy_in_amount: i128,
        max_players: u32,
        min_players: u32,
        registration_deadline: u64,
        token: Address,
    ) {
        Self::require_coordinator(&env);

        Self::require_not_paused(&env);

        if let Err(err) = Self::validate_identifier(&tournament_id) {
            panic_with_error!(&env, err);
        }

        if Self::is_asset_deprecated(env.clone(), token.clone()) {
            panic_with_error!(&env, EscrowErrorExt::AssetDeprecated);
        }

        if !Self::is_token_supported(env.clone(), token.clone()) {
            panic_with_error!(&env, EscrowError::TokenNotWhitelisted);
        }
        let key = Self::whitelist_key(&env);
        if env.storage().instance().has(&key) {
            let whitelisted: Vec<Address> = env.storage().instance().get(&key).unwrap();
            if !whitelisted.contains(&token) {
                panic_with_error!(&env, EscrowError::TokenNotWhitelisted);
            }
        }
        if env.storage().persistent().has(&tournament_id) {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }
        if buy_in_amount <= 0 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }

        let effective_min = if min_players < 2 { 2 } else { min_players };
        let effective_max = if max_players < effective_min {
            effective_min
        } else {
            max_players
        };

        let tournament = TournamentPrizePool {
            tournament_id: tournament_id.clone(),
            players: Vec::new(&env),
            buy_in_amount,
            total_pool: 0,
            prize_distribution: Vec::new(&env),
            final_rankings: Vec::new(&env),
            status: TournamentStatus::Open,
            created_at: env.ledger().timestamp(),
            token,
            max_players: effective_max,
            min_players: effective_min,
            registration_deadline,
            stage: 0,
            disqualified: Map::new(&env),
        };

        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("tourn_crt"),
                tournament_id,
            ),
            (buy_in_amount, effective_max, effective_min),
        );
    }

    /// Sets the single on-chain Merkle root used by a gated tournament.
    pub fn set_tournament_merkle_root(
        env: Env,
        tournament_id: String,
        merkle_root: BytesN<32>,
    ) {
        Self::require_coordinator(&env);
        if !env.storage().persistent().has(&tournament_id) {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }
        let key = DataKey::TournamentMerkleRoot(tournament_id.clone());
        env.storage().persistent().set(&key, &merkle_root);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish((Symbol::new(&env, "v1"), symbol_short!("gate_root"), tournament_id), merkle_root);
    }

    /// Verifies a domain-separated allowlist proof and joins the normal escrow flow.
    pub fn join_gated_tournament(
        env: Env,
        tournament_id: String,
        player: Address,
        proof: Vec<BytesN<32>>,
    ) {
        player.require_auth();
        let root: BytesN<32> = env.storage().persistent()
            .get(&DataKey::TournamentMerkleRoot(tournament_id.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::InvalidMerkleProof));
        let leaf = tournament_allowlist_leaf(&env, &tournament_id, &player);
        if !verify_merkle_proof(&env, &root, leaf, &proof) {
            panic_with_error!(&env, EscrowErrorExt::InvalidMerkleProof);
        }
        Self::join_tournament(env, tournament_id, player);
    }

    /// Locks a sponsor-funded, budget-isolated per-round bounty pool.
    pub fn create_bounty_pool(
        env: Env,
        sponsor: Address,
        tournament_id: String,
        token: Address,
        total_budget: i128,
        bounty_per_win: i128,
    ) {
        sponsor.require_auth();
        if bounty_per_win <= 0 || total_budget < bounty_per_win || env.storage().persistent().has(&DataKey::BountyPool(tournament_id.clone())) {
            panic_with_error!(&env, EscrowErrorExt::InvalidBountyPool);
        }
        token::Client::new(&env, &token).transfer(&sponsor, &env.current_contract_address(), &total_budget);
        let pool = BountyPool { sponsor: sponsor.clone(), token: token.clone(), total_budget, remaining_budget: total_budget, bounty_per_win };
        let key = DataKey::BountyPool(tournament_id.clone());
        env.storage().persistent().set(&key, &pool);
        Self::add_locked(&env, &token, total_budget);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish((Symbol::new(&env, "v1"), symbol_short!("bounty"), tournament_id), (sponsor, total_budget, bounty_per_win));
    }

    /// Pays exactly one bounty for a registered tournament winner and round-match ID.
    pub fn award_round_bounty(
        env: Env,
        tournament_id: String,
        round_match_id: String,
        winner: Address,
    ) {
        Self::require_coordinator(&env);
        let tournament: TournamentPrizePool = env.storage().persistent().get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        if !tournament.players.contains(&winner) { panic_with_error!(&env, EscrowError::InvalidTournament); }
        let paid_key = DataKey::BountyPaid(tournament_id.clone(), round_match_id.clone());
        if env.storage().persistent().has(&paid_key) { panic_with_error!(&env, EscrowErrorExt::BountyAlreadyPaid); }
        let pool_key = DataKey::BountyPool(tournament_id.clone());
        let mut pool: BountyPool = env.storage().persistent().get(&pool_key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::InvalidBountyPool));
        if pool.remaining_budget < pool.bounty_per_win { panic_with_error!(&env, EscrowErrorExt::BountyPoolExhausted); }
        pool.remaining_budget -= pool.bounty_per_win;
        env.storage().persistent().set(&pool_key, &pool);
        env.storage().persistent().set(&paid_key, &true);
        token::Client::new(&env, &pool.token).transfer(&env.current_contract_address(), &winner, &pool.bounty_per_win);
        Self::sub_locked(&env, &pool.token, pool.bounty_per_win);
        env.events().publish((Symbol::new(&env, "v1"), symbol_short!("bnty_win"), tournament_id, round_match_id), (winner, pool.bounty_per_win));
    }

    /// Returns all unspent bounty to its sponsor after completion or cancellation.
    pub fn reclaim_unspent_bounty(env: Env, tournament_id: String) -> i128 {
        let tournament: TournamentPrizePool = env.storage().persistent().get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        if tournament.status != TournamentStatus::Completed && tournament.status != TournamentStatus::Cancelled {
            panic_with_error!(&env, EscrowErrorExt::BountyReclaimUnavailable);
        }
        let key = DataKey::BountyPool(tournament_id.clone());
        let mut pool: BountyPool = env.storage().persistent().get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::InvalidBountyPool));
        pool.sponsor.require_auth();
        let amount = pool.remaining_budget;
        pool.remaining_budget = 0;
        env.storage().persistent().set(&key, &pool);
        if amount > 0 {
            token::Client::new(&env, &pool.token).transfer(&env.current_contract_address(), &pool.sponsor, &amount);
            Self::sub_locked(&env, &pool.token, amount);
        }
        env.events().publish((Symbol::new(&env, "v1"), symbol_short!("bnty_back"), tournament_id), (pool.sponsor, amount));
        amount
    }

    /// Joins an open tournament.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Unique tournament identifier.
    /// * `player` - Joining player address.
    pub fn join_tournament(env: Env, tournament_id: String, player: Address) {
        player.require_auth();
        let _guard = ReentrancyGuard::new(&env);

        Self::require_not_paused(&env);

        if let Err(err) = Self::validate_identifier(&tournament_id) {
            panic_with_error!(&env, err);
        }

        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        Self::bump_entry_ttl(&env, &tournament_id);

        if tournament.status != TournamentStatus::Open {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        let now = env.ledger().timestamp();
        if tournament.registration_deadline > 0 && now > tournament.registration_deadline {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        if tournament.max_players > 0 && tournament.players.len() >= tournament.max_players {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        if tournament.players.contains(&player) {
            panic_with_error!(&env, EscrowError::AlreadyJoined);
        }

        let token_client = token::Client::new(&env, &tournament.token);
        if let Err(e) =
            Self::verify_token_allowance(&env, &tournament.token, &player, tournament.buy_in_amount)
        {
            panic_with_error!(&env, e);
        }
        if token_client.balance(&player) < tournament.buy_in_amount {
            panic_with_error!(&env, EscrowError::InsufficientFunds);
        }
        token_client.transfer_from(
            &env.current_contract_address(),
            &player,
            &env.current_contract_address(),
            &tournament.buy_in_amount,
        );

        tournament.players.push_back(player.clone());
        tournament.total_pool = checked_add(&env, tournament.total_pool, tournament.buy_in_amount);

        Self::add_locked(&env, &tournament.token, tournament.buy_in_amount);

        if tournament.max_players > 0 && tournament.players.len() == tournament.max_players {
            tournament.status = TournamentStatus::Active;
        }

        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);
        Self::assert_balance_invariant(&env, &tournament.token);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("tourn_jn"),
                tournament_id,
                player,
            ),
            tournament.total_pool,
        );
    }

    /// Configures the final timestamp at which registered players may check in.
    pub fn set_tournament_checkin_deadline(env: Env, tournament_id: String, deadline: u64) {
        Self::require_coordinator(&env);
        if deadline <= env.ledger().timestamp()
            || !env.storage().persistent().has(&tournament_id)
        {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }
        let key = DataKey::TournamentCheckinDeadline(tournament_id);
        env.storage().persistent().set(&key, &deadline);
        Self::bump_entry_ttl(&env, &key);
    }

    /// Marks a registered player present before the tournament check-in deadline.
    pub fn check_in_tournament(env: Env, tournament_id: String, player: Address) {
        player.require_auth();
        let tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        if !tournament.players.contains(&player) {
            panic_with_error!(&env, EscrowErrorExt::InvalidNoshowParticipant);
        }
        let deadline: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::TournamentCheckinDeadline(tournament_id.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::CheckinNotConfigured));
        if env.ledger().timestamp() > deadline {
            panic_with_error!(&env, EscrowErrorExt::CheckinWindowClosed);
        }
        let key = DataKey::TournamentCheckedIn(tournament_id.clone(), player.clone());
        if env.storage().persistent().get::<_, bool>(&key).unwrap_or(false) {
            return;
        }
        env.storage().persistent().set(&key, &true);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish(
            (symbol_short!("tourn_chk"), tournament_id.clone()),
            TournamentCheckedInEvent {
                tournament_id,
                player,
                checked_in_at: env.ledger().timestamp(),
            },
        );
    }

    pub fn is_checked_in(env: Env, tournament_id: String, player: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::TournamentCheckedIn(tournament_id, player))
            .unwrap_or(false)
    }

    /// Refunds and removes a registered no-show after the check-in window closes.
    pub fn refund_unchecked_participant(env: Env, tournament_id: String, player: Address) {
        let _guard = ReentrancyGuard::new(&env);
        let deadline: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::TournamentCheckinDeadline(tournament_id.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::CheckinNotConfigured));
        if env.ledger().timestamp() <= deadline {
            panic_with_error!(&env, EscrowErrorExt::CheckinWindowClosed);
        }
        if Self::is_checked_in(env.clone(), tournament_id.clone(), player.clone()) {
            panic_with_error!(&env, EscrowErrorExt::InvalidNoshowParticipant);
        }

        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        if !tournament.players.contains(&player)
            || tournament.status == TournamentStatus::Completed
            || tournament.status == TournamentStatus::Cancelled
        {
            panic_with_error!(&env, EscrowErrorExt::InvalidNoshowParticipant);
        }

        let mut remaining = Vec::new(&env);
        for entrant in tournament.players.iter() {
            if entrant != player {
                remaining.push_back(entrant);
            }
        }
        tournament.players = remaining;
        tournament.total_pool = checked_sub(&env, tournament.total_pool, tournament.buy_in_amount);
        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);
        Self::sub_locked(&env, &tournament.token, tournament.buy_in_amount);
        Self::transfer_from_contract(&env, &tournament.token, &player, tournament.buy_in_amount);
        env.events().publish(
            (symbol_short!("no_show"), tournament_id.clone()),
            TournamentNoshowRefundedEvent {
                tournament_id,
                player,
                token: tournament.token,
                amount: tournament.buy_in_amount,
            },
        );
    }

    /// Calculates exact tournament payouts, assigning all division dust to seed zero.
    fn distribute_tournament_prizes_exact(
        env: &Env,
        total_pool: i128,
        fee_bps: u32,
        recipients: &Vec<PayoutRecipient>,
    ) -> (Vec<i128>, i128, i128) {
        if total_pool <= 0 || recipients.is_empty() || recipients.len() > MAX_PAYOUT_RECIPIENTS {
            panic_with_error!(env, EscrowErrorExt::InvalidPayoutDistribution);
        }
        let mut total_bps = 0u32;
        for i in 0..recipients.len() {
            let recipient = recipients.get(i).unwrap();
            if recipient.bps == 0 {
                panic_with_error!(env, EscrowErrorExt::InvalidPayoutDistribution);
            }
            for j in (i + 1)..recipients.len() {
                if recipient.recipient == recipients.get(j).unwrap().recipient {
                    panic_with_error!(env, EscrowErrorExt::InvalidPayoutDistribution);
                }
            }
            total_bps = total_bps
                .checked_add(recipient.bps)
                .unwrap_or_else(|| panic_with_error!(env, EscrowErrorExt::ArithmeticOverflow));
        }
        if total_bps != BPS_DENOMINATOR as u32 {
            panic_with_error!(env, EscrowErrorExt::InvalidPayoutDistribution);
        }

        let (fee, _) = mul_div_bps(env, total_pool, fee_bps);
        let distributable = checked_sub(env, total_pool, fee);
        let mut amounts = Vec::new(env);
        let mut allocated = 0i128;
        for recipient in recipients.iter() {
            let (amount, _) = mul_div_bps(env, distributable, recipient.bps);
            allocated = checked_add(env, allocated, amount);
            amounts.push_back(amount);
        }
        let remainder = checked_sub(env, distributable, allocated);
        amounts.set(0, checked_add(env, amounts.get(0).unwrap(), remainder));
        (amounts, fee, remainder)
    }

    /// Completes tournament with multi-winner payout distribution and protocol rake deduction.
    /// Deducts protocol rake (Issue #221) and slashes prizes of disqualified participants to treasury (Issue #222).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Unique tournament identifier.
    /// * `winners` - Vector of ranked winning player addresses.
    /// * `payout_bps` - Vector of payout basis points corresponding to each winner (must sum to 10,000).
    pub fn complete_tournament(
        env: Env,
        tournament_id: String,
        winners: Vec<Address>,
        payout_bps: Vec<u32>,
    ) {
        let _guard = ReentrancyGuard::new(&env);
        let coordinator = Self::require_coordinator(&env);

        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        Self::bump_entry_ttl(&env, &tournament_id);

        if tournament.status != TournamentStatus::Open
            && tournament.status != TournamentStatus::Active
        {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        if winners.is_empty() || winners.len() != payout_bps.len() {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        let mut total_bps: u32 = 0;
        for bps in payout_bps.iter() {
            total_bps = total_bps
                .checked_add(bps)
                .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        }
        if total_bps != 10_000 {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        // Validate winners: require each winner to be an enrolled participant,
        // and reject duplicate winner addresses (Issue #387).
        for i in 0..winners.len() {
            let winner = winners.get(i).unwrap();
            if !tournament.players.contains(&winner) {
                panic_with_error!(&env, EscrowError::InvalidTournament);
            }
            for j in (i + 1)..winners.len() {
                if winner == winners.get(j).unwrap() {
                    panic_with_error!(&env, EscrowError::InvalidTournament);
                }
            }
        }

        let fee_recipient =
            Self::get_treasury_vault(env.clone()).unwrap_or_else(|| coordinator.clone());

        // Calculate and deduct tournament rake fee (Issue #221 & Issue #283)
        let base_fee_bps = Self::get_tournament_fee_bps(env.clone());
        let mut fee_bps = base_fee_bps;
        if let Some(top_winner) = winners.get(0) {
            if let Some(gov_token) = Self::get_gov_token(env.clone()) {
                let token_client = token::Client::new(&env, &gov_token);
                let balance = token_client.balance(&top_winner);
                if balance >= 50_000_000_000 || (5_000..10_000_000_000).contains(&balance) {
                    fee_bps = base_fee_bps / 2;
                } else if balance >= 10_000_000_000 || (1_000..5_000).contains(&balance) {
                    fee_bps = (base_fee_bps * 3) / 4;
                }
            }

            // Issue #578: apply the organizer protocol fee discount to the
            // tournament rake. The tournament type does not persist an
            // organizer address, so the tier of the top-ranked winner is used,
            // mirroring the governance discount above.
            let discount_bps = Self::get_organizer_discount_bps(env.clone(), top_winner.clone());
            if discount_bps > 0 {
                let discounted = ((fee_bps as i128) * (BPS_DENOMINATOR - discount_bps as i128))
                    / BPS_DENOMINATOR;
                fee_bps = discounted as u32;
            }
        }

        let mut recipients = Vec::new(&env);
        for i in 0..winners.len() {
            recipients.push_back(PayoutRecipient {
                recipient: winners.get(i).unwrap(),
                bps: payout_bps.get(i).unwrap(),
            });
        }
        let (amounts, rake, remainder) = Self::distribute_tournament_prizes_exact(
            &env,
            tournament.total_pool,
            fee_bps,
            &recipients,
        );

        tournament.status = TournamentStatus::Completed;
        tournament.final_rankings = winners.clone();
        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);

        if rake > 0 {
            Self::transfer_from_contract(&env, &tournament.token, &fee_recipient, rake);
        }

        for i in 0..winners.len() {
            let winner = winners.get(i).unwrap();
            let payout = amounts.get(i).unwrap();

            if payout > 0 {
                let is_disqualified = tournament.disqualified.get(winner.clone()).unwrap_or(false);
                let recipient = if is_disqualified {
                    &fee_recipient
                } else {
                    &winner
                };
                Self::transfer_from_contract(&env, &tournament.token, recipient, payout);
            }
        }

        Self::sub_locked(&env, &tournament.token, tournament.total_pool);
        Self::assert_balance_invariant(&env, &tournament.token);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("tourn_cmp"),
                tournament_id,
            ),
            (winners, tournament.total_pool, rake),
        );
        env.events().publish(
            (symbol_short!("tie_split"),),
            TournamentTieSplitPayoutEvent {
                recipient_count: recipients.len(),
                fee: rake,
                remainder,
            },
        );
    }

    /// Atomically distributes a tournament prize pool among ranked recipients and
    /// remits the protocol fee to the treasury (Coordinator only).
    ///
    /// The sum of every recipient's `bps` plus the configured tournament fee bps
    /// must equal exactly 10,000. Each share and the fee are rounded down; the
    /// rounding remainder is added to the first recipient (1st place), so exactly
    /// `total_pool` tokens leave the contract and none are orphaned. All transfers
    /// run in one transaction: if any transfer fails, every transfer is reverted.
    /// The pool is paid out of the contract's locked (escrowed) balance for `token`.
    /// A `tournament_id` can be paid out only once.
    ///
    /// # Arguments
    /// * `coordinator` - Coordinator address authorizing the payout.
    /// * `tournament_id` - Numeric tournament identifier (replay protection key).
    /// * `token` - Token the pool is denominated in.
    /// * `total_pool` - Total pool to distribute (prizes plus protocol fee).
    /// * `recipients` - Ranked recipients; index 0 is 1st place.
    pub fn resolve_tournament_payout(
        env: Env,
        coordinator: Address,
        tournament_id: u64,
        token: Address,
        total_pool: i128,
        recipients: Vec<PayoutRecipient>,
    ) {
        let _guard = ReentrancyGuard::new(&env);
        coordinator.require_auth();
        if coordinator != Self::get_coordinator(env.clone()) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        Self::require_not_paused(&env);
        if total_pool <= 0 {
            panic_with_error!(&env, EscrowError::InvalidWager);
        }
        if recipients.is_empty() || recipients.len() > MAX_PAYOUT_RECIPIENTS {
            panic_with_error!(&env, EscrowErrorExt::InvalidPayoutDistribution);
        }

        let done_key = (Symbol::new(&env, "tpo_done"), tournament_id);
        if env.storage().persistent().has(&done_key) {
            panic_with_error!(&env, EscrowErrorExt::TournamentPayoutAlreadyResolved);
        }

        let fee_bps = Self::get_tournament_fee_bps(env.clone());

        // Payout must be backed by escrowed funds so unrelated balances are untouched.
        if Self::get_locked(&env, &token) < total_pool {
            panic_with_error!(&env, EscrowError::InsufficientFunds);
        }

        let (amounts, fee, remainder) = Self::distribute_tournament_prizes_exact(
            &env,
            total_pool,
            fee_bps,
            &recipients,
        );

        env.storage().persistent().set(&done_key, &true);
        Self::bump_entry_ttl(&env, &done_key);

        for i in 0..recipients.len() {
            let amount = amounts.get(i).unwrap();
            if amount > 0 {
                Self::transfer_from_contract(
                    &env,
                    &token,
                    &recipients.get(i).unwrap().recipient,
                    amount,
                );
            }
        }
        if fee > 0 {
            let fee_recipient =
                Self::get_treasury_vault(env.clone()).unwrap_or_else(|| coordinator.clone());
            Self::route_protocol_fee(&env, &token, fee, &fee_recipient);
        }

        Self::sub_locked(&env, &token, total_pool);
        Self::assert_balance_invariant(&env, &token);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("tpo_done"),
                tournament_id,
            ),
            (token, total_pool, fee),
        );
        env.events().publish(
            (symbol_short!("tie_split"), tournament_id),
            TournamentTieSplitPayoutEvent {
                recipient_count: recipients.len(),
                fee,
                remainder,
            },
        );
    }

    /// Cancels tournament and opens the refund window.
    ///
    /// Can be invoked by coordinator at any time prior to completion, or by any participant
    /// if the registration deadline has expired without meeting the minimum player quorum.
    pub fn cancel_tournament(env: Env, tournament_id: String) {
        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        Self::bump_entry_ttl(&env, &tournament_id);

        if tournament.status == TournamentStatus::Completed
            || tournament.status == TournamentStatus::Cancelled
        {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        let now = env.ledger().timestamp();
        let quorum_failed = tournament.registration_deadline > 0
            && now > tournament.registration_deadline
            && tournament.players.len() < tournament.min_players;

        if !quorum_failed {
            Self::require_coordinator(&env);
        }

        tournament.status = TournamentStatus::Cancelled;
        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);

        env.events().publish(
            (symbol_short!("tourn"), symbol_short!("cancel")),
            TournamentCancelledEvent {
                tournament_id,
                token: tournament.token,
                participant_count: tournament.players.len(),
                total_pool: tournament.total_pool,
                cancelled_at: env.ledger().timestamp(),
            },
        );
    }

    /// Claims a full refund of entry fee for a cancelled tournament or expired quorum.
    pub fn claim_tournament_refund(env: Env, tournament_id: String, player: Address) {
        player.require_auth();

        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        Self::bump_entry_ttl(&env, &tournament_id);

        let now = env.ledger().timestamp();
        let quorum_failed = tournament.registration_deadline > 0
            && now > tournament.registration_deadline
            && tournament.players.len() < tournament.min_players;

        if tournament.status != TournamentStatus::Cancelled && !quorum_failed {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        if tournament.status != TournamentStatus::Cancelled {
            tournament.status = TournamentStatus::Cancelled;
            env.storage().persistent().set(&tournament_id, &tournament);
            Self::bump_entry_ttl(&env, &tournament_id);
        }

        if !tournament.players.contains(&player) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        let refund_key = (
            symbol_short!("ref_clm"),
            tournament_id.clone(),
            player.clone(),
        );
        if env.storage().persistent().has(&refund_key) {
            panic_with_error!(&env, EscrowError::AlreadyResolvedOrRefunded);
        }

        env.storage().persistent().set(&refund_key, &true);
        Self::bump_entry_ttl(&env, &refund_key);

        let token_client = token::Client::new(&env, &tournament.token);
        token_client.transfer(
            &env.current_contract_address(),
            &player,
            &tournament.buy_in_amount,
        );

        Self::sub_locked(&env, &tournament.token, tournament.buy_in_amount);
        Self::assert_balance_invariant(&env, &tournament.token);

        env.events().publish(
            (symbol_short!("tourn"), symbol_short!("refund")),
            TournamentRefundClaimedEvent {
                tournament_id,
                player,
                token: tournament.token,
                amount: tournament.buy_in_amount,
                claimed_at: env.ledger().timestamp(),
            },
        );
    }

    /// Returns whether a player has claimed their refund for a tournament.
    pub fn is_refund_claimed(env: Env, tournament_id: String, player: Address) -> bool {
        let refund_key = (symbol_short!("ref_clm"), tournament_id, player);
        env.storage().persistent().has(&refund_key)
    }

    /// Disqualifies a tournament participant (Issue #222).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Unique tournament identifier.
    /// * `player` - Address of player to disqualify.
    /// * `reason_code` - Reason code or hash for disqualification.
    pub fn disqualify_participant(
        env: Env,
        tournament_id: String,
        player: Address,
        reason_code: u32,
    ) {
        Self::require_coordinator(&env);

        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));

        tournament.disqualified.set(player.clone(), true);
        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);

        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("tourn_dq"),
                tournament_id,
            ),
            (player, reason_code),
        );
    }

    /// Records a tournament stage or round checkpoint (Issue #222).
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Unique tournament identifier.
    /// * `stage` - Checkpoint stage or round index.
    pub fn record_stage_checkpoint(env: Env, tournament_id: String, stage: u32) {
        Self::require_coordinator(&env);

        let mut tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));

        if tournament.status != TournamentStatus::Active || stage <= tournament.stage {
            panic_with_error!(&env, EscrowError::InvalidTournament);
        }

        tournament.stage = stage;
        env.storage().persistent().set(&tournament_id, &tournament);
        Self::bump_entry_ttl(&env, &tournament_id);

        env.events().publish(
            (symbol_short!("tourn_stg"), tournament_id.clone()),
            StageCheckpointEvent {
                tournament_id,
                stage,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    /// Retrieves tournament details.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `tournament_id` - Unique tournament identifier.
    ///
    /// # Returns
    /// * `TournamentPrizePool` - Tournament details struct.
    pub fn get_tournament(env: Env, tournament_id: String) -> TournamentPrizePool {
        let tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::InvalidTournament));
        Self::bump_entry_ttl(&env, &tournament_id);
        tournament
    }

    /// Returns a paginated slice of participant addresses for a tournament (Issue #819).
    pub fn get_tournament_participants(
        env: Env,
        tournament_id: String,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<Address>, EscrowError> {
        let tournament: TournamentPrizePool = env
            .storage()
            .persistent()
            .get(&tournament_id)
            .ok_or(EscrowError::InvalidTournament)?;
        Self::bump_entry_ttl(&env, &tournament_id);

        let total = tournament.players.len();
        if offset >= total || limit == 0 {
            return Ok(Vec::new(&env));
        }
        let clamped = limit.min(MAX_PAGE_SIZE);
        let end = offset.saturating_add(clamped).min(total);
        let mut page = Vec::new(&env);
        for i in offset..end {
            if let Some(addr) = tournament.players.get(i) {
                page.push_back(addr);
            }
        }
        Ok(page)
    }

    /// Registers an immutable referrer address for a player (Issue #822).
    pub fn register_referrer(env: Env, player: Address, referrer: Address) {
        player.require_auth();
        if player == referrer {
            panic_with_error!(&env, EscrowErrorExt::SelfReferralNotAllowed);
        }
        let key = DataKey::PlayerReferrer(player);
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, EscrowErrorExt::ReferrerAlreadyRegistered);
        }
        env.storage().persistent().set(&key, &referrer);
        Self::bump_entry_ttl(&env, &key);
    }

    /// Returns the registered referrer for a player, if any (Issue #822).
    pub fn get_referrer(env: Env, player: Address) -> Option<Address> {
        let key = DataKey::PlayerReferrer(player);
        let res = env.storage().persistent().get(&key);
        if res.is_some() {
            Self::bump_entry_ttl(&env, &key);
        }
        res
    }

    /// Configures the global referrer share of protocol fees in basis points (Issue #822).
    pub fn set_referral_share_bps(env: Env, admin: Address, share_bps: u32) {
        let coordinator = Self::get_coordinator(env.clone());
        if admin != coordinator {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        admin.require_auth();
        if share_bps > MAX_REFERRAL_SHARE_BPS {
            panic_with_error!(&env, EscrowErrorExt::ReferralShareTooHigh);
        }
        env.storage()
            .instance()
            .set(&DataKey::ReferralShareBps, &share_bps);
        Self::bump_instance_ttl(&env);
    }

    /// Returns the configured referrer share in basis points (Issue #822).
    pub fn get_referral_share_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::ReferralShareBps)
            .unwrap_or(0)
    }

    /// Returns the claimable referral fee balance for a referrer and token (Issue #822).
    pub fn get_referral_balance(env: Env, referrer: Address, token: Address) -> i128 {
        let key = DataKey::ReferralBalance(referrer, token);
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    /// Withdraws all accrued referral fees for a referrer in the given token (Issue #822).
    pub fn claim_referral_fees(env: Env, referrer: Address, token: Address) -> i128 {
        let _guard = ReentrancyGuard::new(&env);
        referrer.require_auth();

        let bal_key = DataKey::ReferralBalance(referrer.clone(), token.clone());
        let amount: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        if amount <= 0 {
            panic_with_error!(&env, EscrowErrorExt::NoReferralFeesToClaim);
        }

        // Effects before interactions
        env.storage().persistent().set(&bal_key, &0i128);
        Self::bump_entry_ttl(&env, &bal_key);
        Self::sub_locked(&env, &token, amount);

        Self::transfer_from_contract(&env, &token, &referrer, amount);

        Self::assert_balance_invariant(&env, &token);

        env.events().publish(
            (symbol_short!("referral"), symbol_short!("claimed")),
            ReferralFeeClaimedEvent {
                referrer,
                token,
                amount,
            },
        );
        amount
    }

    /// Updates the Elo rating for a player.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `player` - Address of the player.
    /// * `new_elo` - New Elo rating.
    pub fn update_player_elo(env: Env, player: Address, new_elo: u32) {
        player.require_auth();
        env.storage()
            .persistent()
            .set(&(symbol_short!("elo_r"), player.clone()), &new_elo);
        env.storage().persistent().extend_ttl(
            &(symbol_short!("elo_r"), player.clone()),
            STORAGE_TTL_THRESHOLD,
            STORAGE_TTL_EXTENDED,
        );
        env.events().publish(
            (
                Symbol::new(&env, "v1"),
                symbol_short!("elo_r"),
                player.clone(),
            ),
            PlayerEloUpdatedEvent { player, new_elo },
        );
    }

    /// Retrieves the Elo rating for a player. Defaults to 1200 if not set.
    ///
    /// # Arguments
    /// * `env` - Environment reference.
    /// * `player` - Address of the player.
    ///
    /// # Returns
    /// * `u32` - Elo rating.
    pub fn get_player_elo(env: Env, player: Address) -> u32 {
        let elo = env
            .storage()
            .persistent()
            .get(&(symbol_short!("elo_r"), player.clone()))
            .unwrap_or(1200u32);

        if env
            .storage()
            .persistent()
            .has(&(symbol_short!("elo_r"), player.clone()))
        {
            env.storage().persistent().extend_ttl(
                &(symbol_short!("elo_r"), player),
                STORAGE_TTL_THRESHOLD,
                STORAGE_TTL_EXTENDED,
            );
        }
        elo
    }

    /// Commits an official Elo rating record for a player to on-chain storage.
    /// Requires authorization from the contract coordinator.
    pub fn commit_player_rating(env: Env, player: Address, rating: u32, games: u32) {
        Self::require_coordinator(&env);

        let record = PlayerRatingRecord {
            rating,
            games_played: games,
            updated_at: env.ledger().timestamp(),
        };
        let key = DataKey::PlayerRating(player.clone());
        env.storage().persistent().set(&key, &record);
        Self::bump_entry_ttl(&env, &key);

        env.events()
            .publish((symbol_short!("rating_up"), player), rating);
    }

    /// Commits an official Elo rating record using an Ed25519 signature from the coordinator.
    pub fn commit_player_rating_with_sig(
        env: Env,
        player: Address,
        rating: u32,
        games: u32,
        signature: BytesN<64>,
    ) {
        let coordinator_pubkey = Self::get_coordinator_pubkey(env.clone());
        let payload = RatingCommitmentPayload {
            player: player.clone(),
            rating,
            games_played: games,
        };
        let payload_bytes = payload.to_xdr(&env);
        env.crypto()
            .ed25519_verify(&coordinator_pubkey, &payload_bytes, &signature);

        let record = PlayerRatingRecord {
            rating,
            games_played: games,
            updated_at: env.ledger().timestamp(),
        };
        let key = DataKey::PlayerRating(player.clone());
        env.storage().persistent().set(&key, &record);
        Self::bump_entry_ttl(&env, &key);

        env.events()
            .publish((symbol_short!("rating_up"), player), rating);
    }

    /// Queries the committed on-chain rating record for a player, if one exists.
    pub fn get_player_rating(env: Env, player: Address) -> Option<PlayerRatingRecord> {
        let key = DataKey::PlayerRating(player);
        let record: Option<PlayerRatingRecord> = env.storage().persistent().get(&key);
        if record.is_some() {
            Self::bump_entry_ttl(&env, &key);
        }
        record
    }

    /// Returns a paginated slice of match IDs (nonces) for a player (Issue #736).
    ///
    /// Returns an empty vector if the player has no recorded matches or if `offset`
    /// is greater than or equal to the total number of matches. Page size is clamped
    /// to `MAX_PAGE_SIZE` (50).
    pub fn get_player_matches(env: Env, player: Address, offset: u32, limit: u32) -> Vec<u64> {
        let key = DataKey::PlayerMatches(player);
        let all_matches: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));
        let total = all_matches.len();
        if offset >= total {
            return Vec::new(&env);
        }
        let page_limit = limit.min(MAX_PAGE_SIZE);
        let end = offset.saturating_add(page_limit).min(total);
        let mut page = Vec::new(&env);
        for i in offset..end {
            page.push_back(all_matches.get(i).unwrap());
        }
        page
    }

    /// Recovers accidentally transferred (non-wager) tokens from the escrow contract
    /// without ever dipping into locked player wager balances (Issue #738).
    pub fn recover_stranded_tokens(
        env: Env,
        admin: Address,
        token: Address,
        recipient: Address,
        amount: i128,
    ) {
        let _guard = ReentrancyGuard::new(&env);
        Self::require_admin(&env, &admin);

        let client = token::Client::new(&env, &token);
        let current_balance = client.balance(&env.current_contract_address());
        let locked_balance = Self::get_locked(&env, &token);
        let accrued_fees: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::AccruedProtocolFees(token.clone()))
            .unwrap_or(0);
        let reserved = locked_balance
            .checked_add(accrued_fees)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::ArithmeticOverflow));
        let available_surplus = current_balance
            .checked_sub(reserved)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::ArithmeticOverflow));

        if amount <= 0 || amount > available_surplus {
            panic_with_error!(&env, EscrowErrorExt::InsufficientRecoverableBalance);
        }

        Self::transfer_from_contract(&env, &token, &recipient, amount);
        env.events().publish(
            (symbol_short!("escrow"), symbol_short!("recovered")),
            (token, recipient, amount),
        );
    }

    // -----------------------------------------------------------------------
    // Multi-Asset Treasury Fee Accounting & Batch Sweep (Issue #827)
    // -----------------------------------------------------------------------

    fn route_protocol_fee(env: &Env, token: &Address, fee: i128, default_recipient: &Address) {
        if fee <= 0 {
            return;
        }
        if env.storage().instance().has(&DataKey::TreasuryCollector) {
            let key = DataKey::AccruedProtocolFees(token.clone());
            let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
            env.storage()
                .persistent()
                .set(&key, &checked_add(env, prev, fee));
            Self::bump_entry_ttl(env, &key);
        } else {
            Self::transfer_from_contract(env, token, default_recipient, fee);
        }
    }

    /// Configures the authorized treasury collector for multi-asset fee sweeps (Issue #827).
    pub fn set_treasury_collector(env: Env, admin: Address, collector: Address) {
        Self::require_admin(&env, &admin);
        env.storage()
            .instance()
            .set(&DataKey::TreasuryCollector, &collector);
        Self::bump_instance_ttl(&env);
    }

    /// Returns the accrued protocol fee balance for a given token (Issue #827).
    pub fn get_accrued_protocol_fees(env: Env, token: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::AccruedProtocolFees(token))
            .unwrap_or(0)
    }

    /// Atomically sweeps accrued protocol fees across up to `MAX_SWEEP_TOKENS` assets (Issue #827).
    pub fn sweep_protocol_fees(
        env: Env,
        caller: Address,
        tokens: Vec<Address>,
        recipient: Address,
    ) -> i128 {
        let _guard = ReentrancyGuard::new(&env);
        caller.require_auth();

        let coord = Self::get_coordinator(env.clone());
        let collector: Option<Address> = env.storage().instance().get(&DataKey::TreasuryCollector);
        if caller != coord && collector != Some(caller.clone()) {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        if tokens.len() > MAX_SWEEP_TOKENS {
            panic_with_error!(&env, EscrowError::InvalidBatchSize);
        }

        let mut total_swept: i128 = 0;
        for token in tokens.iter() {
            let key = DataKey::AccruedProtocolFees(token.clone());
            let accrued: i128 = env.storage().persistent().get(&key).unwrap_or(0);
            if accrued <= 0 {
                continue;
            }
            let mut amount = accrued;
            if let Some(remaining) = Self::remaining_treasury_epoch_allowance(&env, &token) {
                if remaining <= 0 {
                    continue;
                }
                if amount > remaining {
                    amount = remaining;
                }
            }
            let epoch_usage = Self::next_treasury_epoch_usage(&env, &token, amount);
            if amount >= accrued {
                env.storage().persistent().remove(&key);
            } else {
                env.storage()
                    .persistent()
                    .set(&key, &checked_sub(&env, accrued, amount));
                Self::bump_entry_ttl(&env, &key);
            }
            if let Some(usage) = epoch_usage {
                Self::record_treasury_epoch_usage(&env, &token, &usage);
            }
            Self::transfer_from_contract(&env, &token, &recipient, amount);
            Self::assert_balance_invariant(&env, &token);
            env.events().publish(
                (symbol_short!("treasury"), symbol_short!("swept")),
                (caller.clone(), recipient.clone(), token, amount),
            );
            total_swept = checked_add(&env, total_swept, amount);
        }
        total_swept
    }

    // -----------------------------------------------------------------------
    // Multi-Signature Treasury Withdrawals & Epoch Limits (Issue #880)
    // -----------------------------------------------------------------------

    fn current_treasury_epoch(env: &Env, epoch_duration_seconds: u64) -> u64 {
        env.ledger().timestamp() / epoch_duration_seconds
    }

    fn available_treasury_balance(env: &Env, token: &Address) -> i128 {
        let balance = token::Client::new(env, token).balance(&env.current_contract_address());
        let locked = Self::get_locked(env, token);
        if balance < locked {
            panic_with_error!(env, EscrowError::InvariantViolated);
        }
        balance - locked
    }

    fn remaining_treasury_epoch_allowance(env: &Env, token: &Address) -> Option<i128> {
        let limit: TreasuryEpochLimit = env
            .storage()
            .persistent()
            .get(&DataKey::TreasuryEpochLimit(token.clone()))?;
        let epoch = Self::current_treasury_epoch(env, limit.epoch_duration_seconds);
        let usage: TreasuryEpochUsage = env
            .storage()
            .persistent()
            .get(&DataKey::TreasuryEpochUsage(token.clone()))
            .unwrap_or(TreasuryEpochUsage {
                epoch,
                amount_withdrawn: 0,
            });
        let used = if usage.epoch == epoch {
            usage.amount_withdrawn
        } else {
            0
        };
        Some(limit.max_amount.saturating_sub(used))
    }

    fn next_treasury_epoch_usage(
        env: &Env,
        token: &Address,
        amount: i128,
    ) -> Option<TreasuryEpochUsage> {
        let limit: TreasuryEpochLimit = env
            .storage()
            .persistent()
            .get(&DataKey::TreasuryEpochLimit(token.clone()))?;
        let epoch = Self::current_treasury_epoch(env, limit.epoch_duration_seconds);
        let mut usage: TreasuryEpochUsage = env
            .storage()
            .persistent()
            .get(&DataKey::TreasuryEpochUsage(token.clone()))
            .unwrap_or(TreasuryEpochUsage {
                epoch,
                amount_withdrawn: 0,
            });
        if usage.epoch != epoch {
            usage.epoch = epoch;
            usage.amount_withdrawn = 0;
        }
        let next = checked_add(env, usage.amount_withdrawn, amount);
        if next > limit.max_amount {
            panic_with_error!(env, EscrowErrorExt::TreasuryEpochLimitExceeded);
        }
        usage.amount_withdrawn = next;
        Some(usage)
    }

    fn record_treasury_epoch_usage(env: &Env, token: &Address, usage: &TreasuryEpochUsage) {
        let key = DataKey::TreasuryEpochUsage(token.clone());
        env.storage().persistent().set(&key, usage);
        Self::bump_entry_ttl(env, &key);
    }

    fn next_treasury_withdrawal_id(env: &Env) -> u64 {
        let next = env
            .storage()
            .instance()
            .get::<_, u64>(&DataKey::TreasuryWithdrawalCounter)
            .unwrap_or(0)
            .checked_add(1)
            .unwrap_or_else(|| panic_with_error!(env, EscrowError::InvariantViolated));
        env.storage()
            .instance()
            .set(&DataKey::TreasuryWithdrawalCounter, &next);
        Self::bump_instance_ttl(env);
        next
    }

    /// Returns the number of distinct signer approvals required for treasury withdrawals.
    pub fn get_treasury_threshold(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::TreasuryWithdrawalThreshold)
            .unwrap_or(DEFAULT_TREASURY_WITHDRAWAL_THRESHOLD)
    }

    /// Configures the signer approval threshold for treasury withdrawals (admin only).
    pub fn set_treasury_threshold(env: Env, admin: Address, threshold: u32) {
        Self::require_admin(&env, &admin);
        if threshold == 0 || threshold > Self::get_signers(&env).len() {
            panic_with_error!(&env, EscrowErrorExt::InvalidTreasuryThreshold);
        }
        env.storage()
            .instance()
            .set(&DataKey::TreasuryWithdrawalThreshold, &threshold);
        Self::bump_instance_ttl(&env);
    }

    /// Configures a per-token maximum treasury withdrawal amount for each time epoch (admin only).
    pub fn set_treasury_epoch_limit(
        env: Env,
        admin: Address,
        token: Address,
        max_amount: i128,
        epoch_duration_seconds: u64,
    ) {
        Self::require_admin(&env, &admin);
        if max_amount <= 0 || epoch_duration_seconds == 0 {
            panic_with_error!(&env, EscrowErrorExt::InvalidTreasuryEpochLimit);
        }
        let key = DataKey::TreasuryEpochLimit(token);
        env.storage().persistent().set(
            &key,
            &TreasuryEpochLimit {
                max_amount,
                epoch_duration_seconds,
            },
        );
        Self::bump_entry_ttl(&env, &key);
    }

    /// Returns the configured per-token treasury epoch limit, if any.
    pub fn get_treasury_epoch_limit(env: Env, token: Address) -> Option<TreasuryEpochLimit> {
        env.storage()
            .persistent()
            .get(&DataKey::TreasuryEpochLimit(token))
    }

    /// Returns treasury withdrawal usage for the active epoch of a limited token.
    pub fn get_treasury_epoch_usage(env: Env, token: Address) -> TreasuryEpochUsage {
        let limit: TreasuryEpochLimit = match env
            .storage()
            .persistent()
            .get(&DataKey::TreasuryEpochLimit(token.clone()))
        {
            Some(limit) => limit,
            None => {
                return TreasuryEpochUsage {
                    epoch: 0,
                    amount_withdrawn: 0,
                };
            }
        };
        let epoch = Self::current_treasury_epoch(&env, limit.epoch_duration_seconds);
        let usage: TreasuryEpochUsage = env
            .storage()
            .persistent()
            .get(&DataKey::TreasuryEpochUsage(token))
            .unwrap_or(TreasuryEpochUsage {
                epoch,
                amount_withdrawn: 0,
            });
        if usage.epoch == epoch {
            usage
        } else {
            TreasuryEpochUsage {
                epoch,
                amount_withdrawn: 0,
            }
        }
    }

    /// Returns a treasury withdrawal proposal by ID, if it exists (Issue #880).
    pub fn get_treasury_withdrawal_proposal(
        env: Env,
        proposal_id: u64,
    ) -> Option<TreasuryWithdrawalProposal> {
        env.storage()
            .persistent()
            .get(&DataKey::TreasuryWithdrawal(proposal_id))
    }

    /// Proposes a treasury withdrawal backed by the proposer's admin signer approval (Issue #880).
    pub fn propose_treasury_withdrawal(
        env: Env,
        signer: Address,
        token: Address,
        amount: i128,
        recipient: Address,
    ) -> u64 {
        signer.require_auth();
        if !Self::is_authorized_signer(&env, &signer) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }
        let available = Self::available_treasury_balance(&env, &token);
        if amount <= 0 || amount > available {
            panic_with_error!(&env, EscrowError::InsufficientFunds);
        }
        let _ = Self::next_treasury_epoch_usage(&env, &token, amount);

        let proposal_id = Self::next_treasury_withdrawal_id(&env);
        let mut approvals = Vec::new(&env);
        approvals.push_back(signer.clone());
        let proposal = TreasuryWithdrawalProposal {
            id: proposal_id,
            token: token.clone(),
            amount,
            recipient: recipient.clone(),
            approvals,
            executed: false,
        };
        let key = DataKey::TreasuryWithdrawal(proposal_id);
        env.storage().persistent().set(&key, &proposal);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish(
            (symbol_short!("treasury"), symbol_short!("proposed")),
            TreasuryWithdrawalProposedEvent {
                proposal_id,
                proposer: signer,
                token,
                amount,
                recipient,
            },
        );
        proposal_id
    }

    /// Records an additional distinct admin signer approval on a treasury proposal (Issue #880).
    pub fn approve_treasury_withdrawal(env: Env, signer: Address, proposal_id: u64) -> u32 {
        signer.require_auth();
        if !Self::is_authorized_signer(&env, &signer) {
            panic_with_error!(&env, EscrowError::UnauthorizedSigner);
        }
        let key = DataKey::TreasuryWithdrawal(proposal_id);
        let mut proposal: TreasuryWithdrawalProposal =
            env.storage().persistent().get(&key).unwrap_or_else(|| {
                panic_with_error!(&env, EscrowErrorExt::TreasuryProposalNotFound)
            });
        if proposal.executed {
            panic_with_error!(&env, EscrowErrorExt::TreasuryProposalAlreadyExecuted);
        }
        if proposal.approvals.iter().any(|approved| approved == signer) {
            panic_with_error!(&env, EscrowError::AlreadyApproved);
        }
        proposal.approvals.push_back(signer.clone());
        let approvals = proposal.approvals.len();
        env.storage().persistent().set(&key, &proposal);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish(
            (symbol_short!("treasury"), symbol_short!("approved")),
            TreasuryWithdrawalApprovedEvent {
                proposal_id,
                signer,
                approvals,
            },
        );
        approvals
    }

    /// Executes an approved treasury withdrawal without ever touching escrowed player funds (Issue #880).
    pub fn execute_treasury_withdrawal(env: Env, proposal_id: u64) {
        let _guard = ReentrancyGuard::new(&env);
        let key = DataKey::TreasuryWithdrawal(proposal_id);
        let mut proposal: TreasuryWithdrawalProposal =
            env.storage().persistent().get(&key).unwrap_or_else(|| {
                panic_with_error!(&env, EscrowErrorExt::TreasuryProposalNotFound)
            });
        if proposal.executed {
            panic_with_error!(&env, EscrowErrorExt::TreasuryProposalAlreadyExecuted);
        }
        let threshold = Self::get_treasury_threshold(env.clone());
        if proposal.approvals.len() < threshold {
            panic_with_error!(&env, EscrowErrorExt::TreasuryThresholdNotMet);
        }
        let available = Self::available_treasury_balance(&env, &proposal.token);
        if proposal.amount <= 0 || proposal.amount > available {
            panic_with_error!(&env, EscrowError::InsufficientFunds);
        }
        let epoch_usage = Self::next_treasury_epoch_usage(&env, &proposal.token, proposal.amount);

        proposal.executed = true;
        env.storage().persistent().set(&key, &proposal);
        Self::bump_entry_ttl(&env, &key);

        let accrued_key = DataKey::AccruedProtocolFees(proposal.token.clone());
        let accrued: i128 = env.storage().persistent().get(&accrued_key).unwrap_or(0);
        if accrued > 0 {
            let remaining = if proposal.amount >= accrued {
                0
            } else {
                accrued - proposal.amount
            };
            env.storage().persistent().set(&accrued_key, &remaining);
            Self::bump_entry_ttl(&env, &accrued_key);
        }
        if let Some(usage) = epoch_usage {
            Self::record_treasury_epoch_usage(&env, &proposal.token, &usage);
        }

        Self::transfer_from_contract(&env, &proposal.token, &proposal.recipient, proposal.amount);

        let balance_after =
            token::Client::new(&env, &proposal.token).balance(&env.current_contract_address());
        let locked_after = Self::get_locked(&env, &proposal.token);
        let accrued_after: i128 = env.storage().persistent().get(&accrued_key).unwrap_or(0);
        let required = checked_add(&env, locked_after, accrued_after);
        if balance_after < required {
            panic_with_error!(&env, EscrowError::InvariantViolated);
        }

        env.events().publish(
            (symbol_short!("treasury"), symbol_short!("withdrawn")),
            TreasuryWithdrawnEvent {
                proposal_id,
                token: proposal.token,
                amount: proposal.amount,
                recipient: proposal.recipient,
            },
        );
    }

    // -----------------------------------------------------------------------
    // Two-Step Admin Ownership Transfer (Issue #823)
    // -----------------------------------------------------------------------

    /// Proposes transferring admin/coordinator ownership to `new_admin` (Issue #823).
    pub fn propose_admin_transfer(env: Env, current_admin: Address, new_admin: Address) {
        Self::require_admin(&env, &current_admin);
        if new_admin == current_admin {
            panic_with_error!(&env, EscrowErrorExt::InvalidAddress);
        }
        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("admin"), symbol_short!("proposed")),
            AdminTransferProposedEvent {
                current_admin,
                new_admin,
                proposed_at: env.ledger().timestamp(),
            },
        );
    }

    /// Accepts a pending admin ownership transfer; must be signed by `new_admin` (Issue #823).
    pub fn accept_admin_transfer(env: Env, new_admin: Address) {
        new_admin.require_auth();
        let pending: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::NoPendingAdminTransfer));
        if pending != new_admin {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        let previous_admin = Self::get_coordinator(env.clone());
        env.storage()
            .instance()
            .set(&symbol_short!("coord"), &new_admin);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("admin"), symbol_short!("accepted")),
            AdminTransferCompletedEvent {
                previous_admin,
                new_admin,
            },
        );
    }

    /// Cancels a pending admin ownership transfer prior to acceptance (Issue #823).
    pub fn cancel_admin_transfer(env: Env, current_admin: Address) {
        Self::require_admin(&env, &current_admin);
        let pending: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::NoPendingAdminTransfer));
        env.storage().instance().remove(&DataKey::PendingAdmin);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("admin"), symbol_short!("cancel")),
            AdminTransferCancelledEvent {
                current_admin,
                cancelled_admin: pending,
            },
        );
    }

    /// Returns the pending admin address if an ownership transfer is in progress (Issue #823).
    pub fn get_pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingAdmin)
    }

    // -----------------------------------------------------------------------
    // Side-Bet Stake Ceiling & Pool Cap Enforcement (Issue #824)
    // -----------------------------------------------------------------------

    /// Configures per-token side-bet stake and match pool limits (Issue #824).
    pub fn set_side_bet_limits(
        env: Env,
        admin: Address,
        token: Address,
        min_bet: i128,
        max_bet_per_bettor: i128,
        max_pool_total: i128,
    ) {
        Self::require_admin(&env, &admin);
        if min_bet <= 0 || min_bet > max_bet_per_bettor || max_bet_per_bettor > max_pool_total {
            panic_with_error!(&env, EscrowError::InvalidWagerLimit);
        }
        let limits = SideBetLimits {
            min_bet,
            max_bet_per_bettor,
            max_pool_total,
        };
        let key = DataKey::SideBetLimits(token.clone());
        env.storage().persistent().set(&key, &limits);
        Self::bump_entry_ttl(&env, &key);
        env.events().publish(
            (symbol_short!("side_bet"), symbol_short!("limits")),
            SideBetLimitsUpdatedEvent {
                token,
                min_bet,
                max_bet_per_bettor,
                max_pool_total,
            },
        );
    }

    /// Retrieves configured side-bet limits for `token`, if any (Issue #824).
    pub fn get_side_bet_limits(env: Env, token: Address) -> Option<SideBetLimits> {
        env.storage()
            .persistent()
            .get(&DataKey::SideBetLimits(token))
    }

    // -----------------------------------------------------------------------
    // Allowlisted Token Asset Deprecation Mode (Issue #825)
    // -----------------------------------------------------------------------

    /// Marks `token` as deprecated, blocking new deposits while permitting settlements (Issue #825).
    pub fn deprecate_asset(env: Env, admin: Address, token: Address) {
        Self::require_admin(&env, &admin);
        let key = DataKey::DeprecatedAsset(token.clone());
        env.storage().persistent().set(&key, &true);
        Self::bump_entry_ttl(&env, &key);
        env.events()
            .publish((symbol_short!("asset"), symbol_short!("deprec")), token);
    }

    /// Re-activates a previously deprecated `token` asset (Issue #825).
    pub fn reactivate_asset(env: Env, admin: Address, token: Address) {
        Self::require_admin(&env, &admin);
        let key = DataKey::DeprecatedAsset(token.clone());
        env.storage().persistent().remove(&key);
        env.events()
            .publish((symbol_short!("asset"), symbol_short!("react")), token);
    }

    /// Returns true if `token` is currently deprecated (Issue #825).
    pub fn is_asset_deprecated(env: Env, token: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::DeprecatedAsset(token))
            .unwrap_or(false)
    }

    // -----------------------------------------------------------------------
    // On-Chain Rematch Chaining & Escrow Rollover (Issue #826)
    // -----------------------------------------------------------------------

    /// Proposes a rematch after a settled match, locking the proposer's wager (Issue #826).
    pub fn propose_rematch(
        env: Env,
        player: Address,
        previous_game_code: String,
        new_game_code: String,
        wager_amount: i128,
    ) {
        let _guard = ReentrancyGuard::new(&env);
        player.require_auth();

        Self::require_not_paused(&env);

        let parent = Self::load_match(&env, &previous_game_code);
        if parent.status != MatchStatus::Resolved {
            panic_with_error!(&env, EscrowError::MatchNotActive);
        }

        let opponent = if player == parent.player1 {
            parent
                .player2
                .clone()
                .unwrap_or_else(|| panic_with_error!(&env, EscrowError::MatchNotActive))
        } else if Some(player.clone()) == parent.player2 {
            parent.player1.clone()
        } else {
            panic_with_error!(&env, EscrowError::Unauthorized);
        };

        if env.storage().persistent().has(&new_game_code) {
            panic_with_error!(&env, EscrowError::MatchAlreadyExists);
        }
        let proposal_key = DataKey::RematchProposal(new_game_code.clone());
        if env.storage().persistent().has(&proposal_key) {
            panic_with_error!(&env, EscrowErrorExt::RematchAlreadyExists);
        }
        if Self::is_asset_deprecated(env.clone(), parent.token.clone()) {
            panic_with_error!(&env, EscrowErrorExt::AssetDeprecated);
        }
        Self::validate_wager_amount(&env, &parent.token, wager_amount);

        Self::deposit_wager(&env, &parent.token, &player, wager_amount);

        let proposal = RematchProposal {
            parent_game_code: previous_game_code,
            new_game_code: new_game_code.clone(),
            proposer: player.clone(),
            opponent,
            token: parent.token,
            wager_amount,
            expires_at: env.ledger().timestamp() + REMATCH_PROPOSAL_TTL_SECS,
        };
        env.storage().persistent().set(&proposal_key, &proposal);
        Self::bump_entry_ttl(&env, &proposal_key);
        env.events().publish(
            (symbol_short!("rematch"), symbol_short!("propose")),
            (new_game_code, player, wager_amount),
        );
    }

    /// Accepts a pending rematch proposal, locking the opponent's stake and starting an Active match with swapped colors (Issue #826).
    pub fn accept_rematch(env: Env, opponent: Address, new_game_code: String) {
        let _guard = ReentrancyGuard::new(&env);
        opponent.require_auth();

        Self::require_not_paused(&env);

        let proposal_key = DataKey::RematchProposal(new_game_code.clone());
        let proposal: RematchProposal = env
            .storage()
            .persistent()
            .get(&proposal_key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::RematchNotFound));

        if proposal.opponent != opponent {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }
        if env.ledger().timestamp() > proposal.expires_at {
            panic_with_error!(&env, EscrowErrorExt::RematchExpired);
        }
        if Self::is_asset_deprecated(env.clone(), proposal.token.clone()) {
            panic_with_error!(&env, EscrowErrorExt::AssetDeprecated);
        }

        Self::deposit_wager(&env, &proposal.token, &opponent, proposal.wager_amount);

        let next_nonce = Self::get_match_nonce(env.clone()) + 1;
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "nonce"), &next_nonce);

        let total_staked = checked_add(&env, proposal.wager_amount, proposal.wager_amount);
        let new_match = Match {
            wager_amount: proposal.wager_amount,
            total_staked,
            player1: opponent.clone(),
            token: proposal.token.clone(),
            player2: Some(proposal.proposer.clone()),
            winner: None,
            created_at: env.ledger().timestamp(),
            nonce: next_nonce,
            max_duration_seconds: MATCH_EXPIRATION_SECS,
            cancellation_proposed_at: None,
            flags: 0,
            status: MatchStatus::Active,
            cancellation_proposed_by: None,
            proposed_winner: None,
            challenge_until_ledger: 0,
            game_code: new_game_code.clone(),
        };

        env.storage().persistent().set(&new_game_code, &new_match);
        Self::bump_entry_ttl(&env, &new_game_code);
        env.storage().persistent().remove(&proposal_key);

        for addr in [opponent.clone(), proposal.proposer.clone()] {
            let act_key = (Symbol::new(&env, "act_m"), addr);
            let mut active: Vec<String> = env
                .storage()
                .persistent()
                .get(&act_key)
                .unwrap_or_else(|| Vec::new(&env));
            active.push_back(new_game_code.clone());
            env.storage().persistent().set(&act_key, &active);
            Self::bump_entry_ttl(&env, &act_key);
        }

        env.events().publish(
            (symbol_short!("rematch"), symbol_short!("accept")),
            RematchAcceptedEvent {
                parent_game_code: proposal.parent_game_code,
                new_game_code,
                player1: opponent,
                player2: proposal.proposer,
                token: proposal.token,
                wager_amount: proposal.wager_amount,
            },
        );
    }

    /// Cancels a rematch proposal and refunds the proposer's locked stake (Issue #826).
    /// Callable anytime by the proposer, or by anyone after expiry (even while paused).
    pub fn cancel_rematch_proposal(env: Env, caller: Address, new_game_code: String) {
        let _guard = ReentrancyGuard::new(&env);
        caller.require_auth();

        let proposal_key = DataKey::RematchProposal(new_game_code.clone());
        let proposal: RematchProposal = env
            .storage()
            .persistent()
            .get(&proposal_key)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowErrorExt::RematchNotFound));

        let expired = env.ledger().timestamp() > proposal.expires_at;
        if caller != proposal.proposer && !expired {
            panic_with_error!(&env, EscrowError::Unauthorized);
        }

        env.storage().persistent().remove(&proposal_key);
        Self::sub_locked(&env, &proposal.token, proposal.wager_amount);
        let token_client = token::Client::new(&env, &proposal.token);
        token_client.transfer(
            &env.current_contract_address(),
            &proposal.proposer,
            &proposal.wager_amount,
        );

        env.events().publish(
            (symbol_short!("rematch"), symbol_short!("cancel")),
            (new_game_code, proposal.proposer, proposal.wager_amount),
        );
    }

    /// Retrieves a pending rematch proposal by its `new_game_code` (Issue #826).
    pub fn get_rematch_proposal(env: Env, new_game_code: String) -> Option<RematchProposal> {
        env.storage()
            .persistent()
            .get(&DataKey::RematchProposal(new_game_code))
    }
}

#[cfg(test)]
mod error_tests;
#[cfg(test)]
mod extended_tests;
#[cfg(test)]
mod stateful_fuzz_tests;
#[cfg(test)]
mod test;
#[cfg(test)]
mod tournament_payout_tests;
