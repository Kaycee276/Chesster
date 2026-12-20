import { rpc, TransactionBuilder, Networks, Contract, nativeToScVal, scValToNative, Transaction, Account, Keypair, xdr } from "@stellar/stellar-sdk";
import { signTransactionWithWalletKit } from "./walletKit";
import { useToastStore } from "../store/toastStore";

const RPC_URL = import.meta.env.VITE_STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const NETWORK_PASSPHRASE = import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
function getEscrowAddress(): string {
  return import.meta.env.VITE_ESCROW_CONTRACT_ADDRESS || import.meta.env.VITE_CONTRACT_ID || "";
}
const IS_MAINNET = NETWORK_PASSPHRASE === Networks.PUBLIC;
const HORIZON_URL =
  import.meta.env.VITE_STELLAR_HORIZON_URL ||
  (IS_MAINNET ? "https://horizon.stellar.org" : "https://horizon-testnet.stellar.org");
// Anyone can issue an asset called "USDC", so balances are matched on Circle's issuer.
export const USDC_ISSUER =
  import.meta.env.VITE_STELLAR_USDC_ISSUER ||
  (IS_MAINNET
    ? "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
    : "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");

const server = new rpc.Server(RPC_URL);

/**
 * Represents a mapped wallet error with a user-friendly category and message.
 */
export interface MappedWalletError {
  category: "user_rejection" | "insufficient_balance" | "timeout" | "wallet_issue" | "network_error" | "unknown";
  message: string;
}

/**
 * Maps unknown wallet/transaction errors to user-friendly categories and messages.
 * Handles errors from Freighter, Stellar SDK, RPC, and other sources.
 *
 * @param error - The caught error (Error, object, string, or any value)
 * @returns Mapped error with category and safe user-facing message
 *
 * The mapper:
 * - Prioritizes structured error codes and fields (e.g. error.code, error.message)
 * - Falls back to case-insensitive message substring matching
 * - Never leaks raw internals (XDR, stack traces, RPC payloads, addresses)
 * - Always returns a non-empty message; never silent failures
 * - Logs full details to console for debugging
 */
export function mapWalletError(error: unknown): MappedWalletError {
  // Log full error for debugging (not shown to user)
  console.error("[Wallet Error]", error);

  // Normalize the error to an object with message and code properties
  let errorMessage = "";
  let errorCode = "";
  let errorObj: Record<string, unknown> | null = null;

  if (error instanceof Error) {
    errorMessage = error.message;
    errorCode = (error as unknown as Record<string, unknown>).code as string || "";
    errorObj = error as unknown as Record<string, unknown>;
  } else if (typeof error === "object" && error !== null) {
    errorObj = error as Record<string, unknown>;
    errorMessage = String(errorObj.message || errorObj.msg || errorObj.detail || "");
    errorCode = String(errorObj.code || errorObj.error_code || "");
  } else if (typeof error === "string") {
    errorMessage = error;
  } else {
    errorMessage = String(error || "Unknown error");
  }

  const msgLower = errorMessage.toLowerCase();
  const codeLower = errorCode.toLowerCase();

  // ── User rejection / cancellation ────────────────────────────────────────
  // User deliberately cancelled in Freighter or wallet, not an actual failure.
  if (
    msgLower.includes("rejected") ||
    msgLower.includes("denied") ||
    msgLower.includes("user denied") ||
    msgLower.includes("user rejected") ||
    msgLower.includes("cancelled") ||
    msgLower.includes("cancelled by user") ||
    codeLower.includes("reject") ||
    codeLower.includes("cancel")
  ) {
    return {
      category: "user_rejection",
      message: "Transaction cancelled. Please try again if you'd like to proceed.",
    };
  }

  // ── Insufficient balance ─────────────────────────────────────────────────
  // User doesn't have enough XLM for fees or token balance for the wager.
  if (
    msgLower.includes("insufficient") ||
    msgLower.includes("insufficient balance") ||
    msgLower.includes("insufficient_balance") ||
    msgLower.includes("no_trust") ||
    msgLower.includes("op_no_trust") ||
    msgLower.includes("insufficient fee") ||
    msgLower.includes("tx_insufficient_balance") ||
    msgLower.includes("underfunded") ||
    codeLower.includes("insufficient") ||
    codeLower.includes("no_trust")
  ) {
    return {
      category: "insufficient_balance",
      message:
        "Insufficient balance. Ensure you have enough XLM to cover the wager amount and network fees.",
    };
  }

  // ── Timeout / Network / RPC errors ──────────────────────────────────────
  if (
    msgLower.includes("timeout") ||
    msgLower.includes("timed out") ||
    msgLower.includes("try_again_later") ||
    msgLower.includes("504") ||
    msgLower.includes("503") ||
    msgLower.includes("unable to reach") ||
    msgLower.includes("network") ||
    msgLower.includes("econnrefused") ||
    msgLower.includes("enotfound") ||
    codeLower.includes("timeout") ||
    codeLower.includes("try_again_later") ||
    codeLower.includes("network")
  ) {
    return {
      category: "timeout",
      message:
        "Network timeout. Please check your connection and try again. If the issue persists, the transaction may have succeeded — check your game status.",
    };
  }

  // ── Wallet not installed or locked ───────────────────────────────────────
  if (
    msgLower.includes("not installed") ||
    msgLower.includes("not found") ||
    msgLower.includes("wallet not detected") ||
    msgLower.includes("no such module") ||
    msgLower.includes("locked") ||
    msgLower.includes("wallet locked") ||
    msgLower.includes("not connected") ||
    msgLower.includes("not enabled") ||
    codeLower.includes("wallet_not_found") ||
    codeLower.includes("locked")
  ) {
    return {
      category: "wallet_issue",
      message: "Wallet issue: please ensure Freighter is installed, unlocked, and connected.",
    };
  }

  // ── Sequence number / transaction validation errors ──────────────────────
  // These are less common but indicate transaction structure problems
  if (
    msgLower.includes("bad_seq") ||
    msgLower.includes("txbad_seq") ||
    msgLower.includes("sequence") ||
    msgLower.includes("invalid xdr") ||
    msgLower.includes("xdr") ||
    codeLower.includes("bad_seq")
  ) {
    return {
      category: "network_error",
      message: "Transaction validation failed. Please try again.",
    };
  }

  // ── Generic network/RPC errors ──────────────────────────────────────────
  if (
    errorObj?.status === 400 ||
    errorObj?.status === 403 ||
    errorObj?.status === 404 ||
    errorObj?.status === 500 ||
    errorObj?.status === 503
  ) {
    return {
      category: "network_error",
      message:
        "Server error. Please check your network connection and try again.",
    };
  }

  // ── Unknown error: provide a safe fallback ───────────────────────────────
  // Never silently fail — always show the user something, but never leak details.
  return {
    category: "unknown",
    message:
      "Transaction failed. Please try again or contact support if the problem persists.",
  };
}


// Stellar account IDs (public keys) are 56-char base32 strings beginning with
// "G". Secret seeds share the same length/alphabet but begin with "S" and must
// never be requested, stored, transmitted, or logged by the frontend — signing
// is delegated entirely to the Freighter wallet extension.
const STELLAR_PUBLIC_KEY_REGEX = /^G[A-Z2-7]{55}$/;
const STELLAR_SECRET_KEY_REGEX = /^S[A-Z2-7]{55}$/;

/**
 * Defensive guard: throws if a value looks like a Stellar secret seed. Applied
 * to any externally supplied string that must only ever carry public data, so a
 * secret key accidentally passed into a client-side flow is rejected loudly
 * instead of being handled, stored, or sent over the wire.
 *
 * @param value - Untrusted string that must not contain a secret key.
 */
export function assertNoSecretKey(value: string): void {
    if (STELLAR_SECRET_KEY_REGEX.test(value)) {
        throw new Error("Secret keys must never be handled by the client");
    }
}

/**
 * Validates that a value is a well-formed Stellar public key (account ID) and
 * not a secret seed. Returns the key unchanged so call sites stay concise.
 *
 * @param publicKey - Caller-supplied wallet public key.
 * @returns The validated public key.
 */
export function assertValidPublicKey(publicKey: string): string {
    assertNoSecretKey(publicKey);
    if (!STELLAR_PUBLIC_KEY_REGEX.test(publicKey)) {
        throw new Error("Invalid Stellar public key");
    }
    return publicKey;
}

export interface WalletBalance {
    /** "XLM" for the native asset, otherwise the SAC's asset code. */
    assetCode: string;
    /** Human-readable balance, as returned by Horizon (e.g. "12.4550000"). */
    balance: string;
    /** Issuer account of the asset, absent for the native XLM balance. */
    assetIssuer?: string;
    /** Set on the zero XLM entry of an account that does not exist on-chain yet. */
    unfunded?: boolean;
}

export interface AccountBalances {
    xlm: string;
    /** Null when the account has no USDC trustline. */
    usdc: string | null;
    unfunded: boolean;
}

/** Picks the XLM and USDC balances out of a full balance list. */
export function summarizeBalances(balances: WalletBalance[]): AccountBalances {
    const native = balances.find((b) => b.assetCode === "XLM" && !b.assetIssuer);
    const usdc = balances.find((b) => b.assetCode === "USDC" && b.assetIssuer === USDC_ISSUER);
    return {
        xlm: native?.balance ?? "0",
        usdc: usdc?.balance ?? null,
        unfunded: Boolean(native?.unfunded),
    };
}

/**
 * Fetches the XLM and SAC token balances for a Stellar public key via Horizon.
 * Returns a zero XLM balance for accounts that haven't been funded/created yet,
 * since that's a normal state for a freshly-generated wallet rather than an error.
 */
export async function fetchAccountBalances(publicKey: string): Promise<WalletBalance[]> {
    if (!publicKey) throw new Error("A public key is required to fetch balances");

    let response: Response;
    try {
        response = await fetch(`${HORIZON_URL}/accounts/${publicKey}`);
    } catch {
        throw new Error("Unable to reach the Stellar network to fetch balances");
    }

    if (response.status === 404) {
        return [{ assetCode: "XLM", balance: "0", unfunded: true }];
    }

    if (!response.ok) {
        throw new Error(`Failed to fetch account balances (status ${response.status})`);
    }

    const data = await response.json();
    const rawBalances = Array.isArray(data?.balances) ? data.balances : [];

    return rawBalances.map(
        (b: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }) => ({
            assetCode: b.asset_type === "native" ? "XLM" : b.asset_code || "SAC",
            balance: b.balance,
            assetIssuer: b.asset_type === "native" ? undefined : b.asset_issuer,
        }),
    );
}

export async function depositXLM(fnName: "create_match" | "join_match", gameCode: string, amount: string, publicKey: string) {
    // Validate untrusted input first: only a public key may ever reach this
    // flow. Reject secret seeds and malformed keys before any configuration
    // lookup, network call, or transaction construction.
    assertValidPublicKey(publicKey);

    const escrowAddress = getEscrowAddress();
    if (!escrowAddress) throw new Error("Escrow contract address not configured");

    try {
        const account = await server.getAccount(publicKey);
        const contract = new Contract(escrowAddress);

        // Convert amount to stroops (1 XLM = 10,000,000 stroops)
        const amountStroops = BigInt(Math.round(parseFloat(amount) * 10_000_000)).toString();

        // The native token address on testnet
        const nativeTokenAddress = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

        const tx = new TransactionBuilder(account, {
            fee: "10000",
            networkPassphrase: NETWORK_PASSPHRASE,
        })
        .addOperation(
            contract.call(
                fnName,
                nativeToScVal(gameCode, { type: "string" }),
                nativeToScVal(publicKey, { type: "address" }),
                ...(fnName === "create_match" ? [nativeToScVal(nativeTokenAddress, { type: "address" })] : []),
                nativeToScVal(amountStroops, { type: "i128" })
            )
        )
        .setTimeout(30)
        .build();

        const preparedTx = await server.prepareTransaction(tx);
        const xdr = await signTransactionWithWalletKit(preparedTx.toXDR(), publicKey, NETWORK_PASSPHRASE);

        const sendResponse = await server.sendTransaction(
            TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE) as unknown as Transaction
        );

        if (sendResponse.status === "PENDING") {
            let txResponse = await server.getTransaction(sendResponse.hash);
            while (txResponse.status === "NOT_FOUND") {
                await new Promise((resolve) => setTimeout(resolve, 1000));
                txResponse = await server.getTransaction(sendResponse.hash);
            }
            if (txResponse.status !== "SUCCESS") {
                throw new Error(`Transaction failed: ${JSON.stringify(txResponse)}`);
            }
        } else {
            throw new Error(`Transaction failed: ${JSON.stringify(sendResponse)}`);
        }
    } catch (error: unknown) {
        // Map error and dispatch toast
        const mappedError = mapWalletError(error);
        const { addToast } = useToastStore.getState();
        
        // Use 'warning' variant for user rejection (info), 'error' for others
        const toastType = mappedError.category === "user_rejection" ? "info" : "error";
        addToast(mappedError.message, toastType);

        // Re-throw so caller can reset UI state
        throw error;
    }
}

/**
 * Builds, wallet-signs and submits a single escrow contract call, then waits
 * for confirmation. Errors are mapped to a toast and re-thrown so callers can
 * reset UI state (same contract as `depositXLM`).
 */
async function submitEscrowCall(fnName: string, args: ReturnType<typeof nativeToScVal>[], publicKey: string) {
    assertValidPublicKey(publicKey);

    const escrowAddress = getEscrowAddress();
    if (!escrowAddress) throw new Error("Escrow contract address not configured");

    try {
        const account = await server.getAccount(publicKey);
        const contract = new Contract(escrowAddress);

        const tx = new TransactionBuilder(account, {
            fee: "10000",
            networkPassphrase: NETWORK_PASSPHRASE,
        })
            .addOperation(contract.call(fnName, ...args))
            .setTimeout(30)
            .build();

        const preparedTx = await server.prepareTransaction(tx);
        const xdr = await signTransactionWithWalletKit(preparedTx.toXDR(), publicKey, NETWORK_PASSPHRASE);

        const sendResponse = await server.sendTransaction(
            TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE) as unknown as Transaction
        );

        if (sendResponse.status !== "PENDING") {
            throw new Error(`Transaction failed: ${JSON.stringify(sendResponse)}`);
        }
        let txResponse = await server.getTransaction(sendResponse.hash);
        while (txResponse.status === "NOT_FOUND") {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            txResponse = await server.getTransaction(sendResponse.hash);
        }
        if (txResponse.status !== "SUCCESS") {
            throw new Error(`Transaction failed: ${JSON.stringify(txResponse)}`);
        }
        return sendResponse.hash;
    } catch (error: unknown) {
        const mappedError = mapWalletError(error);
        const toastType = mappedError.category === "user_rejection" ? "info" : "error";
        useToastStore.getState().addToast(mappedError.message, toastType);
        throw error;
    }
}

/**
 * Raises an on-chain dispute on an Active match, locking funds behind the
 * contract's 48-hour timelock (`raise_dispute(game_code, player)`).
 *
 * @returns The confirmed transaction hash.
 */
export async function raiseDispute(gameCode: string, publicKey: string): Promise<string> {
    assertValidPublicKey(publicKey);
    return submitEscrowCall(
        "raise_dispute",
        [nativeToScVal(gameCode, { type: "string" }), nativeToScVal(publicKey, { type: "address" })],
        publicKey
    );
}

/**
 * Claims the self-custodial refund on an Active match once 72 hours have
 * passed without coordinator settlement (`emergency_refund(caller, game_code)`).
 *
 * @returns The confirmed transaction hash.
 */
export async function claimEmergencyRefund(gameCode: string, publicKey: string): Promise<string> {
    assertValidPublicKey(publicKey);
    return submitEscrowCall(
        "emergency_refund",
        [nativeToScVal(publicKey, { type: "address" }), nativeToScVal(gameCode, { type: "string" })],
        publicKey
    );
}

/**
 * Lets the match creator reclaim their deposit from a match nobody joined.
 * The deployed contract exposes this as `cancel_pending_match(game_code,
 * player1)`; there is no separate `creator_cancel_expired_match` entrypoint.
 *
 * @returns The confirmed transaction hash.
 */
export async function cancelExpiredMatch(gameCode: string, publicKey: string): Promise<string> {
    assertValidPublicKey(publicKey);
    return submitEscrowCall(
        "cancel_pending_match",
        [nativeToScVal(gameCode, { type: "string" }), nativeToScVal(publicKey, { type: "address" })],
        publicKey
    );
}

// ── Spectator side betting (Issue #896) ─────────────────────────────────────

/** 1 XLM / SAC unit = 10,000,000 stroops. */
export const STROOPS_PER_UNIT = 10_000_000n;

/** Mirrors the contract's `SideBetOutcome` enum. */
export type SideBetOutcome = "open" | "white_won" | "black_won" | "refund";

const OUTCOME_BY_INDEX: SideBetOutcome[] = ["open", "white_won", "black_won", "refund"];

export interface SidePoolSnapshot {
  /** Total stroops staked on White. */
  whitePool: bigint;
  /** Total stroops staked on Black. */
  blackPool: bigint;
  /** True once the coordinator closed betting (or the match is no longer live). */
  bettingClosed: boolean;
  /** Settlement state of the pool. */
  outcome: SideBetOutcome;
  /** Protocol fee charged on the losing pool, in basis points. */
  feeBps: number;
}

/** The caller's unclaimed stake on each side of a match. */
export interface SideBetStake {
  white: bigint;
  black: bigint;
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  return 0n;
}

function parseOutcome(value: unknown): SideBetOutcome {
  if (typeof value === "number") return OUTCOME_BY_INDEX[value] ?? "open";
  if (Array.isArray(value) && typeof value[0] === "string") return parseOutcome(value[0]);
  const name = String(value ?? "").toLowerCase();
  if (name.includes("white")) return "white_won";
  if (name.includes("black")) return "black_won";
  if (name.includes("refund")) return "refund";
  return "open";
}

/** Converts a human amount ("1.5") to stroops, rejecting non-positive input. */
export function toStroops(amount: string): bigint {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) throw new Error("Enter a valid amount (up to 7 decimals)");
  const [whole, fraction = ""] = trimmed.split(".");
  const stroops = BigInt(whole) * STROOPS_PER_UNIT + BigInt(fraction.padEnd(7, "0"));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero");
  return stroops;
}

/** Formats stroops as a human amount with up to 7 decimals. */
export function formatStroops(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_UNIT;
  const fraction = (abs % STROOPS_PER_UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * Implied decimal payout multiplier for backing one side, before fees:
 * total pool / side pool. Returns null when nobody backed that side yet.
 */
export function impliedMultiplier(sidePool: bigint, otherPool: bigint): number | null {
  if (sidePool <= 0n) return null;
  return Number(sidePool + otherPool) / Number(sidePool);
}

/** Simulates a read-only contract call and returns its decoded native value. */
async function simulateEscrowRead(method: string, args: xdr.ScVal[], sourceAddress?: string): Promise<unknown> {
  const escrowAddress = getEscrowAddress();
  if (!escrowAddress) throw new Error("Escrow contract address not configured");
  // Simulation never submits, so any well-formed source account works.
  const source = new Account(sourceAddress || Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(escrowAddress).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const retval = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
  return retval ? scValToNative(retval) : null;
}

/**
 * Reads a match's live side-bet pool. Uses the current `SideBetLedger`
 * (totals + outcome) and falls back to `get_side_pool` for legacy pools
 * created before the ledger upgrade.
 */
export async function getSidePool(gameCode: string): Promise<SidePoolSnapshot> {
  const codeArg = nativeToScVal(gameCode, { type: "string" });
  const [ledger, summary] = await Promise.all([
    simulateEscrowRead("get_side_bet_ledger", [codeArg]).catch(() => null),
    simulateEscrowRead("get_match_side_bet_summary", [codeArg]).catch(() => null),
  ]);

  const l = (ledger ?? null) as Record<string, unknown> | null;
  const s = (summary ?? null) as Record<string, unknown> | null;
  if (l || s) {
    return {
      whitePool: toBigInt(l?.total_white_bets ?? s?.total_white_bets),
      blackPool: toBigInt(l?.total_black_bets ?? s?.total_black_bets),
      bettingClosed: Boolean(l?.betting_closed ?? s?.betting_closed),
      outcome: parseOutcome(l?.outcome),
      feeBps: Number(s?.fee_bps ?? 0),
    };
  }

  const legacy = (await simulateEscrowRead("get_side_pool", [codeArg])) as Record<string, unknown> | null;
  return {
    whitePool: toBigInt(legacy?.total_player1_side_staked),
    blackPool: toBigInt(legacy?.total_player2_side_staked),
    bettingClosed: false,
    outcome: "open",
    feeBps: 0,
  };
}

/** Reads the caller's unclaimed stake on each side of a match. */
export async function getSideBetStake(gameCode: string, bettor: string): Promise<SideBetStake> {
  assertValidPublicKey(bettor);
  // `PlayerColor` is an integer contract enum: White = 0, Black = 1.
  const read = (color: 0 | 1) =>
    simulateEscrowRead(
      "get_side_bet_stake",
      [
        nativeToScVal(gameCode, { type: "string" }),
        nativeToScVal(bettor, { type: "address" }),
        xdr.ScVal.scvU32(color),
      ],
      bettor,
    ).catch(() => 0n);
  const [white, black] = await Promise.all([read(0), read(1)]);
  return { white: toBigInt(white), black: toBigInt(black) };
}

async function buildPreparedEscrowTx(publicKey: string, method: string, args: xdr.ScVal[]): Promise<Transaction> {
  const escrowAddress = getEscrowAddress();
  if (!escrowAddress) throw new Error("Escrow contract address not configured");
  const account = await server.getAccount(publicKey);
  const tx = new TransactionBuilder(account, { fee: "10000", networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(escrowAddress).call(method, ...args))
    .setTimeout(30)
    .build();
  return server.prepareTransaction(tx);
}

/** Builds (and simulates/prepares) a `place_side_bet` transaction for wallet signing. */
export async function buildPlaceSideBetTx(params: {
  gameCode: string;
  bettor: string;
  chosenPlayer: string;
  token: string;
  amountStroops: bigint;
}): Promise<Transaction> {
  assertValidPublicKey(params.bettor);
  if (params.amountStroops <= 0n) throw new Error("Amount must be greater than zero");
  return buildPreparedEscrowTx(params.bettor, "place_side_bet", [
    nativeToScVal(params.gameCode, { type: "string" }),
    nativeToScVal(params.bettor, { type: "address" }),
    nativeToScVal(params.chosenPlayer, { type: "address" }),
    nativeToScVal(params.token, { type: "address" }),
    nativeToScVal(params.amountStroops, { type: "i128" }),
  ]);
}

/** Builds a `claim_side_bet` transaction (pays winnings, or refunds on a refund outcome). */
export async function buildClaimSideBetTx(gameCode: string, bettor: string): Promise<Transaction> {
  assertValidPublicKey(bettor);
  return buildPreparedEscrowTx(bettor, "claim_side_bet", [
    nativeToScVal(gameCode, { type: "string" }),
    nativeToScVal(bettor, { type: "address" }),
  ]);
}

/** Signs a prepared transaction with the connected wallet, submits it and waits for the result. */
export async function signAndSubmitEscrowTx(prepared: Transaction, publicKey: string): Promise<string> {
  const signedXdr = await signTransactionWithWalletKit(prepared.toXDR(), publicKey, NETWORK_PASSPHRASE);
  const sendResponse = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE) as unknown as Transaction,
  );
  if (sendResponse.status !== "PENDING") {
    throw new Error(`Transaction failed: ${sendResponse.status}`);
  }
  let txResponse = await server.getTransaction(sendResponse.hash);
  for (let attempt = 0; txResponse.status === "NOT_FOUND" && attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    txResponse = await server.getTransaction(sendResponse.hash);
  }
  if (txResponse.status !== "SUCCESS") {
    throw new Error(`Transaction failed: ${txResponse.status}`);
  }
  return sendResponse.hash;
}

/** Default native XLM Stellar Asset Contract on testnet, used when a match has no token set. */
export const NATIVE_TOKEN_CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
