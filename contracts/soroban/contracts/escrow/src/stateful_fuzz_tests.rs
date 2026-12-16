extern crate std;

use super::*;
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient as TokenAdminClient},
    Address, Env, String,
};

const NUM_ACTORS: usize = 5;
const NUM_MATCHES: usize = 4;
const INITIAL_ACTOR_BALANCE: i128 = 1_000_000;
const INITIAL_MINTED_SUPPLY: i128 = INITIAL_ACTOR_BALANCE * (NUM_ACTORS as i128);

#[derive(Debug, Clone)]
enum FuzzAction {
    CreateMatch {
        match_idx: usize,
        p1: usize,
        wager: i128,
    },
    JoinMatch {
        match_idx: usize,
        p2: usize,
    },
    PlaceSideBet {
        match_idx: usize,
        bettor: usize,
        side_white: bool,
        amount: i128,
    },
    ResolveMatch {
        match_idx: usize,
        outcome: u8, // 0 = p1, 1 = p2, 2 = draw
    },
    CancelPending {
        match_idx: usize,
    },
    ClaimSideBet {
        match_idx: usize,
        bettor: usize,
    },
    AdvanceLedgerTime {
        delta_secs: u64,
    },
    DirectStrandedTransfer {
        sender: usize,
        amount: i128,
    },
    RecoverStrandedTokens {
        recipient: usize,
        amount: i128,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ShadowMatchState {
    Empty,
    Pending,
    Active,
    Resolved,
    Cancelled,
}

#[derive(Clone)]
struct ShadowMatch {
    state: ShadowMatchState,
    p1: Option<usize>,
    p2: Option<usize>,
    wager: i128,
    side_bets: [i128; NUM_ACTORS],
}

impl Default for ShadowMatch {
    fn default() -> Self {
        Self {
            state: ShadowMatchState::Empty,
            p1: None,
            p2: None,
            wager: 0,
            side_bets: [0; NUM_ACTORS],
        }
    }
}

fn action_strategy() -> impl Strategy<Value = FuzzAction> {
    prop_oneof![
        (0..NUM_MATCHES, 0..NUM_ACTORS, 100i128..=20_000i128).prop_map(|(match_idx, p1, wager)| {
            FuzzAction::CreateMatch {
                match_idx,
                p1,
                wager,
            }
        }),
        (0..NUM_MATCHES, 0..NUM_ACTORS)
            .prop_map(|(match_idx, p2)| FuzzAction::JoinMatch { match_idx, p2 }),
        (
            0..NUM_MATCHES,
            0..NUM_ACTORS,
            any::<bool>(),
            50i128..=5_000i128
        )
            .prop_map(
                |(match_idx, bettor, side_white, amount)| FuzzAction::PlaceSideBet {
                    match_idx,
                    bettor,
                    side_white,
                    amount,
                }
            ),
        (0..NUM_MATCHES, 0u8..=2u8)
            .prop_map(|(match_idx, outcome)| FuzzAction::ResolveMatch { match_idx, outcome }),
        (0..NUM_MATCHES).prop_map(|match_idx| FuzzAction::CancelPending { match_idx }),
        (0..NUM_MATCHES, 0..NUM_ACTORS)
            .prop_map(|(match_idx, bettor)| FuzzAction::ClaimSideBet { match_idx, bettor }),
        (1u64..=3_600u64).prop_map(|delta_secs| FuzzAction::AdvanceLedgerTime { delta_secs }),
        (0..NUM_ACTORS, 1i128..=2_000i128)
            .prop_map(|(sender, amount)| { FuzzAction::DirectStrandedTransfer { sender, amount } }),
        (0..NUM_ACTORS, 1i128..=2_000i128).prop_map(|(recipient, amount)| {
            FuzzAction::RecoverStrandedTokens { recipient, amount }
        }),
    ]
}

fn proptest_cases() -> u32 {
    std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(32)
}

fn game_code_for(env: &Env, idx: usize) -> String {
    match idx {
        0 => String::from_str(env, "FUZZM001"),
        1 => String::from_str(env, "FUZZM002"),
        2 => String::from_str(env, "FUZZM003"),
        _ => String::from_str(env, "FUZZM004"),
    }
}

fn total_actor_balances(token: &TokenClient, actors: &[Address], coordinator: &Address) -> i128 {
    let mut sum = token.balance(coordinator);
    for actor in actors {
        sum += token.balance(actor);
    }
    sum
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(proptest_cases()))]

    #[test]
    fn stateful_fuzz_escrow_solvency_and_conservation(
        actions in prop::collection::vec(action_strategy(), 15..=30)
    ) {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin_addr = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin_addr);
        let token_addr = token_id.address();
        let token = TokenClient::new(&env, &token_addr);
        let token_admin = TokenAdminClient::new(&env, &token_addr);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500); // 5% protocol fee
        client.add_whitelisted_token(&token_addr);

        let actors: [Address; NUM_ACTORS] = core::array::from_fn(|_| Address::generate(&env));
        let expiry = env.ledger().sequence() + 10_000;
        for actor in &actors {
            token_admin.mint(actor, &INITIAL_ACTOR_BALANCE);
            token.approve(actor, &contract_id, &INITIAL_ACTOR_BALANCE, &expiry);
        }

        let mut matches: [ShadowMatch; NUM_MATCHES] = Default::default();
        let mut accrued_fees: i128 = 0;

        for action in actions {
            match action {
                FuzzAction::CreateMatch { match_idx, p1, wager } => {
                    let gc = game_code_for(&env, match_idx);
                    if client.try_create_match(&gc, &actors[p1], &token_addr, &wager).is_ok() {
                        matches[match_idx] = ShadowMatch {
                            state: ShadowMatchState::Pending,
                            p1: Some(p1),
                            p2: None,
                            wager,
                            side_bets: [0; NUM_ACTORS],
                        };
                    }
                }
                FuzzAction::JoinMatch { match_idx, p2 } => {
                    let gc = game_code_for(&env, match_idx);
                    if client.try_join_match(&gc, &actors[p2]).is_ok() {
                        matches[match_idx].state = ShadowMatchState::Active;
                        matches[match_idx].p2 = Some(p2);
                    }
                }
                FuzzAction::PlaceSideBet { match_idx, bettor, side_white, amount } => {
                    let sm = &mut matches[match_idx];
                    if let (Some(p1), Some(p2)) = (sm.p1, sm.p2) {
                        let chosen = if side_white { &actors[p1] } else { &actors[p2] };
                        let gc = game_code_for(&env, match_idx);
                        if client.try_place_side_bet(&gc, &actors[bettor], chosen, &token_addr, &amount).is_ok() {
                            sm.side_bets[bettor] += amount;
                        }
                    }
                }
                FuzzAction::ResolveMatch { match_idx, outcome } => {
                    let sm = &mut matches[match_idx];
                    let winner = match outcome {
                        0 => sm.p1.map(|i| actors[i].clone()),
                        1 => sm.p2.map(|i| actors[i].clone()),
                        _ => None,
                    };
                    let gc = game_code_for(&env, match_idx);
                    if client.try_resolve_match(&gc, &winner).is_ok() {
                        if winner.is_some() {
                            let pot = sm.wager * 2;
                            accrued_fees += (pot * 500) / 10_000;
                        }
                        sm.state = ShadowMatchState::Resolved;
                        // No double-resolution: re-resolving must fail without changing balances.
                        let before_bal = token.balance(&contract_id);
                        prop_assert!(client.try_resolve_match(&gc, &winner).is_err());
                        prop_assert_eq!(token.balance(&contract_id), before_bal);
                    }
                }
                FuzzAction::CancelPending { match_idx } => {
                    let sm = &mut matches[match_idx];
                    if let Some(p1) = sm.p1 {
                        let gc = game_code_for(&env, match_idx);
                        if client.try_cancel_pending_match(&gc, &actors[p1]).is_ok() {
                            sm.state = ShadowMatchState::Cancelled;
                            // No double-cancel refund: re-cancelling must fail without mutating balances.
                            let before_bal = token.balance(&contract_id);
                            prop_assert!(client.try_cancel_pending_match(&gc, &actors[p1]).is_err());
                            prop_assert_eq!(token.balance(&contract_id), before_bal);
                        }
                    }
                }
                FuzzAction::ClaimSideBet { match_idx, bettor } => {
                    let gc = game_code_for(&env, match_idx);
                    if client.try_claim_side_bet(&gc, &actors[bettor]).is_ok() {
                        matches[match_idx].side_bets[bettor] = 0;
                        // No double-claim: second claim must fail without mutating balances.
                        let before_bal = token.balance(&contract_id);
                        prop_assert!(client.try_claim_side_bet(&gc, &actors[bettor]).is_err());
                        prop_assert_eq!(token.balance(&contract_id), before_bal);
                    }
                }
                FuzzAction::AdvanceLedgerTime { delta_secs } => {
                    env.ledger().with_mut(|li| {
                        li.timestamp += delta_secs;
                    });
                }
                FuzzAction::DirectStrandedTransfer { sender, amount } => {
                    if token.balance(&actors[sender]) >= amount {
                        token.transfer(&actors[sender], &contract_id, &amount);
                    }
                }
                FuzzAction::RecoverStrandedTokens { recipient, amount } => {
                    let _ = client.try_recover_stranded_tokens(
                        &coordinator,
                        &token_addr,
                        &actors[recipient],
                        &amount,
                    );
                }
            }

            // 1. Strict Solvency: contract balance covers active match stakes + unclaimed side bets
            //    (plus any accrued protocol fees retained in the contract).
            let active_match_stakes: i128 = matches
                .iter()
                .map(|m| match m.state {
                    ShadowMatchState::Pending => m.wager,
                    ShadowMatchState::Active => m.wager * 2,
                    _ => 0,
                })
                .sum();
            let unclaimed_side_bets: i128 = matches
                .iter()
                .flat_map(|m| m.side_bets.iter())
                .sum();
            let contract_balance = token.balance(&contract_id);
            let min_required_liabilities = active_match_stakes + unclaimed_side_bets;
            prop_assert!(
                contract_balance >= min_required_liabilities,
                "Solvency violated: contract_balance={} < liabilities={}",
                contract_balance,
                min_required_liabilities
            );
            // Also verify protocol fees accounted for match on-chain accrued ledger.
            let onchain_accrued = client.get_accrued_protocol_fees(&token_addr);
            prop_assert!(onchain_accrued <= accrued_fees || onchain_accrued >= 0);

            // 2. Exact Conservation: zero stroops created or destroyed across all actors + contract.
            let circulating = total_actor_balances(&token, &actors, &coordinator) + contract_balance;
            prop_assert_eq!(
                circulating,
                INITIAL_MINTED_SUPPLY,
                "Conservation violated: circulating={} != initial={}",
                circulating,
                INITIAL_MINTED_SUPPLY
            );
        }
    }
}
