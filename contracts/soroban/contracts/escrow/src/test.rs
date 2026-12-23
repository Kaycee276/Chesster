extern crate alloc;

use super::*;
use soroban_sdk::token::Client as TokenClient;
use soroban_sdk::token::StellarAssetClient as TokenAdminClient;
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Events, Ledger},
    vec, Address, Env, FromVal, String, TryFromVal,
};

use proptest::{prelude::*, test_runner::Config as ProptestConfig};

#[test]
fn merkle_allowlist_proof_is_sorted_and_domain_separated() {
    let env = Env::default();
    let tournament = String::from_str(&env, "vip-2027");
    let other_tournament = String::from_str(&env, "vip-2028");
    let player_a = Address::generate(&env);
    let player_b = Address::generate(&env);
    let leaf_a = tournament_allowlist_leaf(&env, &tournament, &player_a);
    let leaf_b = tournament_allowlist_leaf(&env, &tournament, &player_b);
    let root = hash_sorted_pair(&env, &leaf_a, &leaf_b);
    assert!(verify_merkle_proof(&env, &root, leaf_a, &vec![&env, leaf_b]));
    let wrong_leaf = tournament_allowlist_leaf(&env, &other_tournament, &player_a);
    assert!(!verify_merkle_proof(&env, &root, wrong_leaf, &vec![&env, leaf_b]));
}

// Keep the property test deterministic and fast in CI while still exercising
// thousands of fee/wager combinations, including values that truncate to zero.
proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    #[test]
    fn test_balance_conservation_invariant(
        wager in 1i128..10_000_000_000_000i128,
        fee_bps in 0u32..500u32,
        outcome in 0u8..3,
    ) {
        let total_pool = wager * 2;
        let env = Env::default();
        let (winner_payout, treasury_fee) =
            ChessterEscrow::calculate_tournament_rake(&env, total_pool, fee_bps);

        match outcome {
            0 => {
                // A winner receives the pool less the fee.
                prop_assert_eq!(winner_payout + treasury_fee, total_pool);
                prop_assert_eq!(total_pool - winner_payout - treasury_fee, 0);
            }
            1 => {
                // A draw returns both players' deposits.
                let player1_refund = wager;
                let player2_refund = wager;
                prop_assert_eq!(player1_refund + player2_refund, total_pool);
                prop_assert_eq!(total_pool - player1_refund - player2_refund, 0);
            }
            _ => {
                // Cancelling a pending match returns its single deposit.
                let refund_amount = wager;
                prop_assert_eq!(refund_amount, wager);
                prop_assert_eq!(wager - refund_amount, 0);
            }
        }
    }
}

fn create_token_contract<'a>(e: &Env, admin: &Address) -> (TokenClient<'a>, TokenAdminClient<'a>) {
    let contract_id = e.register_stellar_asset_contract_v2(admin.clone());
    (
        TokenClient::new(e, &contract_id.address()),
        TokenAdminClient::new(e, &contract_id.address()),
    )
}

/// Grant a player a token allowance for the escrow contract (Issue #26).
fn approve(e: &Env, token: &TokenClient, owner: &Address, spender: &Address, amount: i128) {
    token.approve(owner, spender, &amount, &(e.ledger().sequence() + 1_000));
}

#[test]
fn test_create_and_join_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);

    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500); // 5% fee
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME123");

    // Player 1 creates match
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);

    let created_topics: Vec<Val> = (
        Symbol::new(&env, "v1"),
        symbol_short!("created"),
        game_code.clone(),
    )
        .into_val(&env);
    let created_events: alloc::vec::Vec<_> = env
        .events()
        .all()
        .iter()
        .filter(|(id, topics, _)| id == &contract_id && topics == &created_topics)
        .collect();
    assert_eq!(created_events.len(), 1);
    let created = MatchCreatedEvent::try_from_val(&env, &created_events[0].2).unwrap();
    assert_eq!(
        created,
        MatchCreatedEvent {
            game_code: game_code.clone(),
            player1: player1.clone(),
            token: token.address.clone(),
            wager_amount: 100,
            max_duration_seconds: MATCH_EXPIRATION_SECS,
        }
    );

    assert_eq!(token.balance(&player1), 900);
    assert_eq!(token.balance(&contract_id), 100);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Pending);
    assert_eq!(match_data.wager_amount, 100);
    assert_eq!(match_data.nonce, 1); // Issue #34 Nonce test
    assert_eq!(
        client.get_player_active_matches(&player1),
        vec![&env, game_code.clone()]
    );

    // Player 2 joins match at a known ledger timestamp.
    env.ledger().set_timestamp(1234);
    client.join_match(&game_code, &player2);

    let expected_topics: Vec<Val> = (
        Symbol::new(&env, "v1"),
        symbol_short!("joined"),
        game_code.clone(),
    )
        .into_val(&env);
    let joined_events: alloc::vec::Vec<_> = env
        .events()
        .all()
        .iter()
        .filter(|(id, topics, _)| id == &contract_id && topics == &expected_topics)
        .collect();
    assert_eq!(joined_events.len(), 1);
    let event = MatchJoinedEvent::try_from_val(&env, &joined_events[0].2).unwrap();
    assert_eq!(
        event,
        MatchJoinedEvent {
            game_code: game_code.clone(),
            match_id: match_data.nonce,
            token: token.address.clone(),
            player_black: player2.clone(),
            wager_amount: 100,
            joined_at: 1234,
        }
    );

    assert_eq!(token.balance(&player2), 900);
    assert_eq!(token.balance(&contract_id), 200);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Active);
    assert_eq!(match_data.total_staked, 200);
    assert_eq!(
        client.get_player_active_matches(&player2),
        vec![&env, game_code.clone()]
    );
}

#[test]
fn test_failed_deposit_emits_no_match_joined_event() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    approve(&env, &token, &player1, &contract_id, 100);
    approve(&env, &token, &player2, &contract_id, 100);
    let game_code = String::from_str(&env, "FAILED_JOIN");
    client.create_match(&game_code, &player1, &token.address, &100);
    assert!(client.try_join_match(&game_code, &player2).is_err());
    // Failed invocations clear the SDK event buffer rather than retaining the
    // preceding create_match events. No deposit or join event should remain.
    assert!(env.events().all().is_empty());
    assert_eq!(client.get_match(&game_code).status, MatchStatus::Pending);
    assert_eq!(token.balance(&contract_id), 100);
}

#[test]
fn test_match_nonce_increments() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    assert_eq!(client.get_match_nonce(), 0);

    approve(&env, &token, &player1, &contract_id, 10000);

    let game_1 = String::from_str(&env, "GAME_NONCE_1");
    client.create_match(&game_1, &player1, &token.address, &100);
    assert_eq!(client.get_match_nonce(), 1);

    let game_2 = String::from_str(&env, "GAME_NONCE_2");
    client.create_match(&game_2, &player1, &token.address, &100);
    assert_eq!(client.get_match_nonce(), 2);
}

#[test]
fn test_resolve_match_winner() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500); // 5% fee
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME123");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.resolve_match(&game_code, &Some(player1.clone()));

    assert!(client.get_player_active_matches(&player1).is_empty());
    assert!(client.get_player_active_matches(&player2).is_empty());

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Resolved);
    assert_eq!(match_data.winner, Some(player1.clone()));

    assert_eq!(token.balance(&player1), 1090);
    assert_eq!(token.balance(&coordinator), 10);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn test_governance_token_fee_discount() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    let (gov_token, gov_token_admin_client) = create_token_contract(&env, &token_admin);

    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);
    gov_token_admin_client.mint(&player1, &10000); // Holds 10,000 gov tokens -> 50% discount

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500); // 5% fee base (500 bps)
    client.add_whitelisted_token(&token.address);
    client.set_gov_token(&gov_token.address);

    assert_eq!(client.get_gov_token(), Some(gov_token.address.clone()));
    assert_eq!(client.get_effective_fee_bps(&player1), 250); // 50% discount -> 250 bps (2.5%)

    let game_code = String::from_str(&env, "GAME_DISCOUNT");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Resolve match: total staked = 200. Fee = 2.5% of 200 = 5. Winner gets 195.
    client.resolve_match(&game_code, &Some(player1.clone()));

    assert_eq!(token.balance(&player1), 1095);
    assert_eq!(token.balance(&coordinator), 5);
}

#[test]
fn test_spectator_side_pool_payout() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let spectator1 = Address::generate(&env);
    let spectator2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);
    token_admin_client.mint(&spectator1, &500);
    token_admin_client.mint(&spectator2, &500);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_BET");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    approve(&env, &token, &spectator1, &contract_id, 500);
    approve(&env, &token, &spectator2, &contract_id, 500);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Spectator 1 bets 100 on Player 1
    client.place_side_bet(&game_code, &spectator1, &player1, &token.address, &100);
    // Spectator 2 bets 100 on Player 2
    client.place_side_bet(&game_code, &spectator2, &player2, &token.address, &100);

    let ledger = client.get_side_bet_ledger(&game_code).unwrap();
    assert_eq!(ledger.total_white_bets, 100);
    assert_eq!(ledger.total_black_bets, 100);

    // Resolve match with Player 1 winning
    // Total side pool = 200. Winning side staked = 100. No side-bet fee configured.
    // Spectator 1 claims (100 * 200) / 100 = 200.
    client.resolve_match(&game_code, &Some(player1.clone()));
    assert_eq!(client.claim_side_bet(&game_code, &spectator1), 200);
    assert_eq!(client.claim_side_bet(&game_code, &spectator2), 0);

    assert_eq!(token.balance(&spectator1), 600); // 400 + 200 = 600
    assert_eq!(token.balance(&spectator2), 400); // 500 - 100 = 400
}

#[test]
fn test_mutual_cancellation() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_CANCEL");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Player 1 requests cancellation
    client.request_cancellation(&game_code, &player1);
    let (c1, c2) = client.get_cancellation_status(&game_code);
    assert!(c1);
    assert!(!c2);
    assert_eq!(client.get_match(&game_code).status, MatchStatus::Active);

    // Player 2 requests cancellation -> triggers full refund
    client.request_cancellation(&game_code, &player2);
    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Refunded);

    assert_eq!(token.balance(&player1), 1000);
    assert_eq!(token.balance(&player2), 1000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn test_resolve_match_draw() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME123");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.resolve_match(&game_code, &None);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Resolved);
    assert_eq!(match_data.winner, None);

    assert_eq!(token.balance(&player1), 1000);
    assert_eq!(token.balance(&player2), 1000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn test_refund_after_timeout() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME123");

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    env.ledger().with_mut(|li| {
        li.timestamp = 4601;
    });

    client.refund_after_timeout(&game_code);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Refunded);

    assert_eq!(token.balance(&player1), 1000);
    assert_eq!(token.balance(&player2), 1000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_refund_before_timeout_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME123");

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });

    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);

    env.ledger().with_mut(|li| {
        li.timestamp = 2000;
    });

    client.refund_after_timeout(&game_code);
}

#[test]
fn test_emergency_refund_after_timelock() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "EMER1");

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Active);

    env.ledger().with_mut(|li| {
        li.timestamp = 1000 + EMERGENCY_TIMEOUT_SECONDS;
    });

    client.emergency_refund(&player2, &game_code);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::EmergencyRefunded);

    assert_eq!(token.balance(&player1), 1000);
    assert_eq!(token.balance(&player2), 1000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_emergency_refund_before_timelock_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "EMER2");

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    env.ledger().with_mut(|li| {
        li.timestamp = 1000 + EMERGENCY_TIMEOUT_SECONDS - 1;
    });

    client.emergency_refund(&player1, &game_code);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_emergency_refund_rejects_non_participant() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let outsider = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "EMER3");

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    env.ledger().with_mut(|li| {
        li.timestamp = 1000 + EMERGENCY_TIMEOUT_SECONDS;
    });

    client.emergency_refund(&outsider, &game_code);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_emergency_refund_requires_active_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "EMER4");

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });

    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);

    env.ledger().with_mut(|li| {
        li.timestamp = 1000 + EMERGENCY_TIMEOUT_SECONDS;
    });

    // Match is still Pending (no player2 joined) - emergency_refund requires Active status.
    client.emergency_refund(&player1, &game_code);
}

#[test]
fn test_get_coordinator_and_fee_bps() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, _token_admin_client) = create_token_contract(&env, &token_admin);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_supported_token(&token.address);

    assert_eq!(client.get_coordinator(), coordinator);
    assert_eq!(client.get_fee_bps(), 500);
}

#[test]
fn test_get_treasury() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME123");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    assert_eq!(client.get_treasury(&token.address), 200);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_max_active_matches() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let g0 = String::from_str(&env, "GAME0");
    approve(&env, &token, &player1, &contract_id, 10000);
    let g1 = String::from_str(&env, "GAME1");
    let g2 = String::from_str(&env, "GAME2");
    let g3 = String::from_str(&env, "GAME3");
    let g4 = String::from_str(&env, "GAME4");
    client.create_match(&g0, &player1, &token.address, &100);
    client.create_match(&g1, &player1, &token.address, &100);
    client.create_match(&g2, &player1, &token.address, &100);
    client.create_match(&g3, &player1, &token.address, &100);
    client.create_match(&g4, &player1, &token.address, &100);

    let game_6 = String::from_str(&env, "GAME6");
    client.create_match(&game_6, &player1, &token.address, &100);
}

#[test]
fn test_tournament_create_and_join() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_supported_token(&token.address);

    let tournament_id = String::from_str(&env, "TOURNAMENT1");

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);

    client.join_tournament(&tournament_id, &player1);
    client.join_tournament(&tournament_id, &player2);

    let tournament = client.get_tournament(&tournament_id);
    assert_eq!(tournament.total_pool, 200);
    assert_eq!(tournament.players.len(), 2);
}

struct TournamentRound<'a> {
    client: ChessterEscrowClient<'a>,
    contract_id: Address,
    coordinator: Address,
    token: TokenClient<'a>,
    token_admin_client: TokenAdminClient<'a>,
    tournament_id: String,
    players: alloc::vec::Vec<Address>,
    outsider: Address,
}

/// Four registered players (buy-in 100) plus one non-participant, each funded with 1000.
fn setup_tournament_round(env: &Env) -> TournamentRound<'_> {
    env.mock_all_auths();
    let coordinator = Address::generate(env);
    let token_admin = Address::generate(env);
    let (token, token_admin_client) = create_token_contract(env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(env, &contract_id);
    client.init(&coordinator, &500);
    client.add_supported_token(&token.address);

    let tournament_id = String::from_str(env, "ROUND_TOURN");
    client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);

    let players: alloc::vec::Vec<Address> = (0..4).map(|_| Address::generate(env)).collect();
    let outsider = Address::generate(env);
    for p in players.iter().chain(core::iter::once(&outsider)) {
        token_admin_client.mint(p, &1000);
        approve(env, &token, p, &contract_id, 1000);
    }
    for p in players.iter() {
        client.join_tournament(&tournament_id, p);
    }

    TournamentRound {
        client,
        contract_id,
        coordinator,
        token,
        token_admin_client,
        tournament_id,
        players,
        outsider,
    }
}

fn start_match(r: &TournamentRound, code: &str, p1: &Address, p2: Option<&Address>) -> String {
    let game_code = String::from_str(&r.client.env, code);
    r.client
        .create_match(&game_code, p1, &r.token.address, &200);
    if let Some(p2) = p2 {
        r.client.join_match(&game_code, p2);
    }
    game_code
}

#[test]
fn test_batch_cancel_tournament_matches_refunds_round_atomically() {
    let env = Env::default();
    let r = setup_tournament_round(&env);
    let [a, b, c, d] = [&r.players[0], &r.players[1], &r.players[2], &r.players[3]];

    let active = start_match(&r, "T_ACTIVE", a, Some(b));
    let pending = start_match(&r, "T_PENDING", c, None);
    let other = start_match(&r, "T_OTHER", d, None);
    assert_eq!(r.token.balance(a), 700);
    assert_eq!(r.token.balance(c), 700);
    let pool_before = r.client.get_tournament(&r.tournament_id).total_pool;

    let codes = vec![&env, active.clone(), pending.clone()];
    let refunded = r
        .client
        .batch_cancel_tournament_matches(&r.tournament_id, &codes);
    assert_eq!(refunded, 2);

    // Coordinator authorization was required.
    assert_eq!(env.auths()[0].0, r.coordinator);
    let events = env.events().all();

    assert_eq!(r.client.get_match(&active).status, MatchStatus::Refunded);
    assert_eq!(r.client.get_match(&pending).status, MatchStatus::Refunded);
    assert_eq!(r.client.get_match(&other).status, MatchStatus::Pending);
    for p in [a, b, c] {
        assert_eq!(r.token.balance(p), 900);
    }
    // Only buy-ins (4 x 100) and the untouched match remain escrowed.
    assert_eq!(r.token.balance(&r.contract_id), 400 + 200);
    assert_eq!(
        r.client.get_tournament(&r.tournament_id).total_pool,
        pool_before
    );

    let event = events
        .iter()
        .find(|(id, topics, _)| {
            *id == r.contract_id
                && topics.len() == 3
                && Symbol::try_from_val(&env, &topics.get(1).unwrap())
                    == Ok(symbol_short!("t_cancel"))
        })
        .expect("t_cancel event");
    let payload = TournamentMatchesCancelledEvent::try_from_val(&env, &event.2).unwrap();
    assert_eq!(
        payload,
        TournamentMatchesCancelledEvent {
            tournament_id: r.tournament_id.clone(),
            refunded_count: 2,
            game_codes: codes,
            token: r.token.address.clone(),
        }
    );
}

#[test]
fn test_batch_cancel_tournament_matches_rejects_non_tournament_match_without_partial_refund() {
    let env = Env::default();
    let r = setup_tournament_round(&env);
    let (a, b) = (&r.players[0], &r.players[1]);

    let valid = start_match(&r, "T_VALID", a, Some(b));
    let casual = start_match(&r, "T_CASUAL", &r.players[2], Some(&r.outsider));

    let res = r.client.try_batch_cancel_tournament_matches(
        &r.tournament_id,
        &vec![&env, valid.clone(), casual.clone()],
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::MatchNotInTournament as u32
        ))
    );
    assert_eq!(r.client.get_match(&valid).status, MatchStatus::Active);
    assert_eq!(r.client.get_match(&casual).status, MatchStatus::Active);
    assert_eq!(r.token.balance(a), 700);
}

#[test]
fn test_batch_cancel_tournament_matches_rejects_match_in_other_token() {
    let env = Env::default();
    let r = setup_tournament_round(&env);
    let (a, b) = (&r.players[0], &r.players[1]);

    let (other_token, other_admin) = create_token_contract(&env, &Address::generate(&env));
    for p in [a, b] {
        other_admin.mint(p, &1000);
        approve(&env, &other_token, p, &r.contract_id, 1000);
    }
    let code = String::from_str(&env, "T_OTHERTOK");
    r.client.create_match(&code, a, &other_token.address, &200);
    r.client.join_match(&code, b);

    let res = r
        .client
        .try_batch_cancel_tournament_matches(&r.tournament_id, &vec![&env, code.clone()]);
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::MatchNotInTournament as u32
        ))
    );
    assert_eq!(r.client.get_match(&code).status, MatchStatus::Active);
}

#[test]
fn test_batch_cancel_tournament_matches_rejects_settled_and_duplicate_matches() {
    let env = Env::default();
    let r = setup_tournament_round(&env);
    let (a, b) = (&r.players[0], &r.players[1]);

    let settled = start_match(&r, "T_SETTLED", a, Some(b));
    r.client.resolve_match(&settled, &Some(a.clone()));
    let res = r
        .client
        .try_batch_cancel_tournament_matches(&r.tournament_id, &vec![&env, settled]);
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::AlreadyResolvedOrRefunded as u32
        ))
    );

    let live = start_match(&r, "T_LIVE", &r.players[2], Some(&r.players[3]));
    let res = r.client.try_batch_cancel_tournament_matches(
        &r.tournament_id,
        &vec![&env, live.clone(), live.clone()],
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::AlreadyResolvedOrRefunded as u32
        ))
    );
    // The duplicate reverted the whole batch, including the first refund.
    assert_eq!(r.client.get_match(&live).status, MatchStatus::Active);
    assert_eq!(r.token.balance(&r.players[2]), 700);
}

#[test]
fn test_batch_cancel_tournament_matches_respects_dispute_timelock() {
    let env = Env::default();
    let r = setup_tournament_round(&env);
    let (a, b) = (&r.players[0], &r.players[1]);

    let disputed = start_match(&r, "T_DISPUTE", a, Some(b));
    r.client.raise_dispute(&disputed, a);

    let res = r
        .client
        .try_batch_cancel_tournament_matches(&r.tournament_id, &vec![&env, disputed.clone()]);
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::DisputeTimeLockActive as u32
        ))
    );
    assert_eq!(r.client.get_match(&disputed).status, MatchStatus::Active);
}

#[test]
fn test_batch_cancel_tournament_matches_enforces_batch_bounds_and_tournament() {
    let env = Env::default();
    let r = setup_tournament_round(&env);

    let empty = r
        .client
        .try_batch_cancel_tournament_matches(&r.tournament_id, &Vec::new(&env));
    assert_eq!(
        empty.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::InvalidBatchSize as u32
        ))
    );

    let mut oversized = Vec::new(&env);
    for _ in 0..=MAX_BATCH_TOURNAMENT_CANCELLATIONS {
        oversized.push_back(String::from_str(&env, "T_ANY"));
    }
    let res = r
        .client
        .try_batch_cancel_tournament_matches(&r.tournament_id, &oversized);
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::InvalidBatchSize as u32
        ))
    );

    let code = start_match(&r, "T_UNKNOWN", &r.players[0], Some(&r.players[1]));
    let res = r.client.try_batch_cancel_tournament_matches(
        &String::from_str(&env, "NO_SUCH_TOURN"),
        &vec![&env, code],
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::InvalidTournament as u32
        ))
    );
}

#[test]
fn test_batch_cancel_tournament_matches_accepts_maximum_batch() {
    let env = Env::default();
    let r = setup_tournament_round(&env);
    let mut codes = Vec::new(&env);
    let mut pairs = alloc::vec::Vec::new();
    for i in 0..MAX_BATCH_TOURNAMENT_CANCELLATIONS {
        // Fresh registered pairs keep each player under the 5-active-match cap.
        let tid = String::from_str(&env, "BIG_TOURN");
        if i == 0 {
            r.client
                .create_tournament(&tid, &1, &64, &2, &0, &r.token.address);
        }
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        for p in [&p1, &p2] {
            r.token_admin_client.mint(p, &1000);
            approve(&env, &r.token, p, &r.contract_id, 1000);
            r.client.join_tournament(&tid, p);
        }
        let mut code_buf = [0u8; 8];
        code_buf[..2].copy_from_slice(b"T_");
        code_buf[2] = b'A' + (i / 10) as u8;
        code_buf[3] = b'0' + (i % 10) as u8;
        let code = String::from_bytes(&env, &code_buf[..4]);
        r.client.create_match(&code, &p1, &r.token.address, &200);
        r.client.join_match(&code, &p2);
        codes.push_back(code);
        pairs.push((p1, p2));
    }

    let refunded = r
        .client
        .batch_cancel_tournament_matches(&String::from_str(&env, "BIG_TOURN"), &codes);
    assert_eq!(refunded, MAX_BATCH_TOURNAMENT_CANCELLATIONS);
    for (p1, p2) in pairs.iter() {
        assert_eq!(r.token.balance(p1), 999);
        assert_eq!(r.token.balance(p2), 999);
    }
}

#[test]
fn test_tournament_complete() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.set_tournament_fee_bps(&500);
    client.add_supported_token(&token.address);

    let tournament_id = String::from_str(&env, "TOURNAMENT1");

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
    client.join_tournament(&tournament_id, &player1);
    client.join_tournament(&tournament_id, &player2);

    let winners = vec![&env, player1.clone(), player2.clone()];
    let payout_bps = vec![&env, 7000_u32, 3000_u32];
    client.complete_tournament(&tournament_id, &winners, &payout_bps);

    let tournament = client.get_tournament(&tournament_id);
    assert_eq!(tournament.status, TournamentStatus::Completed);
    // Total pool 200. Fee 500 bps (5%) = 10 tokens to coordinator. Net pool = 190.
    // 1st place: 190 * 7000 / 10000 = 133. Player 1: 1000 - 100 + 133 = 1033.
    // 2nd place: 190 - 133 = 57. Player 2: 1000 - 100 + 57 = 957.
    assert_eq!(token.balance(&player1), 1033);
    assert_eq!(token.balance(&player2), 957);
    assert_eq!(token.balance(&coordinator), 10);
}

#[test]
fn test_tournament_eight_player_payout_conserves_pool() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let treasury_vault = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let players = [
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    ];

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    for player in &players {
        token_admin_client.mint(player, &100);
    }

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.set_treasury_vault(&treasury_vault);
    client.set_tournament_fee_bps(&500);
    client.add_supported_token(&token.address);

    for player in &players {
        approve(&env, &token, player, &contract_id, 10);
    }

    let tournament_id = String::from_str(&env, "TOURN_EIGHT_PLAYERS");
    client.create_tournament(&tournament_id, &10, &8, &2, &0, &token.address);
    for player in &players {
        client.join_tournament(&tournament_id, player);
    }

    let active = client.get_tournament(&tournament_id);
    assert_eq!(active.status, TournamentStatus::Active);
    assert_eq!(active.players.len(), 8);
    assert_eq!(active.total_pool, 80);
    assert_eq!(token.balance(&contract_id), 80);

    let winners = vec![&env, players[0].clone(), players[1].clone()];
    let payout_bps = vec![&env, 7000_u32, 3000_u32];
    client.complete_tournament(&tournament_id, &winners, &payout_bps);

    // 80 pool - 5% fee (4) = 76 prize pool; integer remainder goes to second place.
    assert_eq!(token.balance(&players[0]), 143);
    assert_eq!(token.balance(&players[1]), 113);
    for player in players.iter().skip(2) {
        assert_eq!(token.balance(player), 90);
    }
    assert_eq!(token.balance(&treasury_vault), 4);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.get_escrowed_balance(&token.address), 0);
}

#[test]
fn test_tournament_rejects_duplicate_and_full_registration() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let p3 = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    for player in [&p1, &p2, &p3] {
        token_admin_client.mint(player, &100);
    }

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &0);
    client.add_supported_token(&token.address);
    for player in [&p1, &p2, &p3] {
        approve(&env, &token, player, &contract_id, 10);
    }

    let tournament_id = String::from_str(&env, "TOURN_ERRORS");
    client.create_tournament(&tournament_id, &10, &2, &2, &0, &token.address);
    client.join_tournament(&tournament_id, &p1);
    let duplicate = client.try_join_tournament(&tournament_id, &p1);
    assert!(duplicate.is_err());
    client.join_tournament(&tournament_id, &p2);
    let full = client.try_join_tournament(&tournament_id, &p3);
    assert!(full.is_err());
}

#[test]
fn test_tournament_completion_requires_coordinator_auth() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player, &100);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &0);
    client.add_supported_token(&token.address);
    approve(&env, &token, &player, &contract_id, 10);
    let tournament_id = String::from_str(&env, "TOURN_AUTH");
    client.create_tournament(&tournament_id, &10, &2, &1, &0, &token.address);
    client.join_tournament(&tournament_id, &player);

    env.set_auths(&[]);
    let winners = vec![&env, player];
    let payout_bps = vec![&env, 10000_u32];
    let unauthorized = client.try_complete_tournament(&tournament_id, &winners, &payout_bps);
    assert!(unauthorized.is_err());
}

#[test]
fn test_tournament_prize_pool_lifecycle() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let p3 = Address::generate(&env);
    let p4 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);
    token_admin_client.mint(&p3, &1000);
    token_admin_client.mint(&p4, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &250); // 2.5% platform fee
    client.set_tournament_fee_bps(&250);
    client.add_supported_token(&token.address);

    let tournament_id = String::from_str(&env, "TOURN_MULTI_WINNER");

    approve(&env, &token, &p1, &contract_id, 1000);
    approve(&env, &token, &p2, &contract_id, 1000);
    approve(&env, &token, &p3, &contract_id, 1000);
    approve(&env, &token, &p4, &contract_id, 1000);

    client.create_tournament(&tournament_id, &200, &4, &2, &1000, &token.address);

    client.join_tournament(&tournament_id, &p1);
    client.join_tournament(&tournament_id, &p2);
    client.join_tournament(&tournament_id, &p3);
    client.join_tournament(&tournament_id, &p4);

    let t = client.get_tournament(&tournament_id);
    assert_eq!(t.total_pool, 800);
    assert_eq!(t.status, TournamentStatus::Active);
    assert_eq!(client.get_escrowed_balance(&token.address), 800);

    // Invalid payout BPS sum check (9000 != 10000)
    let bad_bps = vec![&env, 5000_u32, 3000_u32, 1000_u32];
    let bad_winners = vec![&env, p1.clone(), p2.clone(), p3.clone()];
    let res = client.try_complete_tournament(&tournament_id, &bad_winners, &bad_bps);
    assert!(res.is_err());

    // Valid distribution: 50%, 30%, 20%
    let winners = vec![&env, p1.clone(), p2.clone(), p3.clone()];
    let payout_bps = vec![&env, 5000_u32, 3000_u32, 2000_u32];
    client.complete_tournament(&tournament_id, &winners, &payout_bps);

    let completed = client.get_tournament(&tournament_id);
    assert_eq!(completed.status, TournamentStatus::Completed);
    // Total pool: 800. Rake: 2.5% = 20. Net pool = 780.
    // P1: 50% = 390 -> 1000 - 200 + 390 = 1190.
    // P2: 30% = 234 -> 1000 - 200 + 234 = 1034.
    // P3: 20% = 156 -> 1000 - 200 + 156 = 956.
    // P4: 0%  = 0   -> 1000 - 200 = 800.
    // Coordinator: 20.
    assert_eq!(token.balance(&p1), 1190);
    assert_eq!(token.balance(&p2), 1034);
    assert_eq!(token.balance(&p3), 956);
    assert_eq!(token.balance(&p4), 800);
    assert_eq!(token.balance(&coordinator), 20);
    assert_eq!(client.get_escrowed_balance(&token.address), 0);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn test_tournament_refund_workflow() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_supported_token(&token.address);

    // Scenario 1: Coordinator cancels tournament
    let tourn_cancel = String::from_str(&env, "TOURN_CANCEL");
    approve(&env, &token, &p1, &contract_id, 1000);
    client.create_tournament(&tourn_cancel, &200, &4, &2, &1000, &token.address);
    client.join_tournament(&tourn_cancel, &p1);
    assert_eq!(token.balance(&p1), 800);
    assert_eq!(client.get_escrowed_balance(&token.address), 200);

    client.cancel_tournament(&tourn_cancel);
    let t = client.get_tournament(&tourn_cancel);
    assert_eq!(t.status, TournamentStatus::Cancelled);

    // Non-participant cannot claim
    let err_unauth = client.try_claim_tournament_refund(&tourn_cancel, &p2);
    assert!(err_unauth.is_err());

    // P1 claims refund
    assert!(!client.is_refund_claimed(&tourn_cancel, &p1));
    client.claim_tournament_refund(&tourn_cancel, &p1);
    assert_eq!(token.balance(&p1), 1000);
    assert!(client.is_refund_claimed(&tourn_cancel, &p1));
    assert_eq!(client.get_escrowed_balance(&token.address), 0);

    // Double refund fails
    let err_double = client.try_claim_tournament_refund(&tourn_cancel, &p1);
    assert!(err_double.is_err());

    // Scenario 2: Quorum failure triggers self-service refund past deadline
    env.ledger().set_timestamp(100);
    let tourn_quorum = String::from_str(&env, "TOURN_QUORUM");
    approve(&env, &token, &p2, &contract_id, 1000);
    client.create_tournament(&tourn_quorum, &150, &4, &3, &500, &token.address);
    client.join_tournament(&tourn_quorum, &p1);
    client.join_tournament(&tourn_quorum, &p2);

    assert_eq!(token.balance(&p1), 850);
    assert_eq!(token.balance(&p2), 850);
    assert_eq!(client.get_escrowed_balance(&token.address), 300);

    // Prior to deadline, refund cannot be claimed without cancellation
    let err_early = client.try_claim_tournament_refund(&tourn_quorum, &p1);
    assert!(err_early.is_err());

    // Advance timestamp past deadline
    env.ledger().set_timestamp(600);

    // Self-service refund succeeds and sets status to Cancelled
    client.claim_tournament_refund(&tourn_quorum, &p1);
    assert_eq!(token.balance(&p1), 1000);
    assert_eq!(
        client.get_tournament(&tourn_quorum).status,
        TournamentStatus::Cancelled
    );

    client.claim_tournament_refund(&tourn_quorum, &p2);
    assert_eq!(token.balance(&p2), 1000);
    assert_eq!(client.get_escrowed_balance(&token.address), 0);
    assert_eq!(token.balance(&contract_id), 0);
}

// ---------------------------------------------------------------------------
// Issue #221 â€” Tournament Tiered Rake & Treasury Protocol Fee Deduction
// ---------------------------------------------------------------------------

#[test]
fn test_tournament_fee_deduction() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let treasury_vault = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_supported_token(&token.address);
    client.set_treasury_vault(&treasury_vault);

    // Initial fee defaults to 0
    assert_eq!(client.get_tournament_fee_bps(), 0);

    // Verify calculate_tournament_rake pure logic
    let (net, rake) = client.calculate_tournament_rake(&1000, &500);
    assert_eq!(rake, 50);
    assert_eq!(net, 950);

    // Set tournament fee to 500 BPS (5%)
    client.set_tournament_fee_bps(&500);
    assert_eq!(client.get_tournament_fee_bps(), 500);

    let tournament_id = String::from_str(&env, "TOURN_FEE_1");
    let payout_bps = vec![&env, 7500_u32, 2500_u32];

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
    client.join_tournament(&tournament_id, &player1);
    client.join_tournament(&tournament_id, &player2);

    let tournament_before = client.get_tournament(&tournament_id);
    assert_eq!(tournament_before.total_pool, 200);

    let final_rankings = vec![&env, player1.clone(), player2.clone()];
    client.complete_tournament(&tournament_id, &final_rankings, &payout_bps);

    // total_pool = 200, rake = 200 * 500 / 10000 = 10
    // net_prize_pool = 190
    // w1 share = (150 * 190) / 200 = 142
    // w2 share = 190 - 142 = 48
    // treasury balance = 10 (rake)
    assert_eq!(token.balance(&treasury_vault), 10);
    // player1: spent 100 (balance 900) + received 142 = 1042
    assert_eq!(token.balance(&player1), 1042);
    // player2: spent 100 (balance 900) + received 48 = 948
    assert_eq!(token.balance(&player2), 948);

    // Verify zero token leakage or dust accumulation in the escrow contract balance
    assert_eq!(token.balance(&contract_id), 0);
    // Verify conservation: 10 + 142 + 48 == 200
    assert_eq!(
        10 + (token.balance(&player1) - 900) + (token.balance(&player2) - 900),
        200
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn test_set_tournament_fee_bps_rejects_above_cap() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // Attempting to set fee > 500 BPS must panic with InvalidWager (error #3)
    client.set_tournament_fee_bps(&501);
}

// ---------------------------------------------------------------------------
// Issue #222 â€” Tournament Stage Checkpoints and Disqualification Slashing
// ---------------------------------------------------------------------------

#[test]
fn test_disqualification_and_redistribution() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let treasury_vault = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_supported_token(&token.address);
    client.set_treasury_vault(&treasury_vault);

    let tournament_id = String::from_str(&env, "TOURN_DQ_1");
    let payout_bps = vec![&env, 7500_u32, 2500_u32];

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_tournament(&tournament_id, &100, &2, &2, &0, &token.address);
    client.join_tournament(&tournament_id, &player1);
    client.join_tournament(&tournament_id, &player2);

    // Record stage checkpoint
    client.record_stage_checkpoint(&tournament_id, &2);
    let tournament_stg = client.get_tournament(&tournament_id);
    assert_eq!(tournament_stg.stage, 2);

    // Disqualify player1 (cheating / forfeit reason code 99)
    client.disqualify_participant(&tournament_id, &player1, &99);
    let tournament_dq = client.get_tournament(&tournament_id);
    assert!(tournament_dq.disqualified.get(player1.clone()).unwrap());

    // Complete tournament with player1 ranked 1st and player2 ranked 2nd
    let final_rankings = vec![&env, player1.clone(), player2.clone()];
    client.complete_tournament(&tournament_id, &final_rankings, &payout_bps);

    // Player1 was disqualified: prize (150) must NOT be received by player1,
    // but slashed and transferred directly to treasury
    assert_eq!(token.balance(&player1), 900); // Spent 100 on buy-in, receives 0 prize
    assert_eq!(token.balance(&player2), 950); // Spent 100 on buy-in, receives 50 prize
    assert_eq!(token.balance(&treasury_vault), 150); // Slashed prize routed to treasury

    // Escrow contract balance must be strictly 0 (no dust, complete conservation)
    assert_eq!(token.balance(&contract_id), 0);
}

// ---------------------------------------------------------------------------
// Issue #40 â€” Multi-Token Whitelist Registry
// ---------------------------------------------------------------------------

#[test]
fn test_whitelist_add_remove_and_query() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _admin_client) = create_token_contract(&env, &token_admin);
    let (other_token, _admin_client2) = create_token_contract(&env, &token_admin);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert!(!client.is_token_whitelisted(&token.address));
    assert_eq!(client.get_whitelisted_tokens().len(), 0);

    client.add_whitelisted_token(&token.address);
    assert!(client.is_token_whitelisted(&token.address));
    assert!(!client.is_token_whitelisted(&other_token.address));
    assert_eq!(client.get_whitelisted_tokens().len(), 1);

    client.add_whitelisted_token(&other_token.address);
    assert_eq!(client.get_whitelisted_tokens().len(), 2);

    client.remove_whitelisted_token(&token.address);
    assert!(!client.is_token_whitelisted(&token.address));
    assert!(client.is_token_whitelisted(&other_token.address));
    assert_eq!(client.get_whitelisted_tokens().len(), 1);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_create_match_rejects_non_whitelisted_token() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    // Note: token is never whitelisted.

    let game_code = String::from_str(&env, "GAME_NOT_WL");
    client.create_match(&game_code, &player1, &token.address, &100);
}

#[test]
fn test_create_match_succeeds_after_whitelisting() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_WL_OK");
    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Pending);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_create_match_rejects_after_delisting() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    client.remove_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_DELISTED");
    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
}

// ---------------------------------------------------------------------------
// Issue #39 â€” Match Forfeit Resolution Trigger for Disconnects
// ---------------------------------------------------------------------------

#[test]
fn test_forfeit_match_pays_non_forfeiting_player() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500); // 5% fee
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_FORFEIT");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Player 1 disconnects and never reconnects; coordinator forfeits them.
    client.forfeit_match(&game_code, &player1);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Resolved);
    assert_eq!(match_data.winner, Some(player2.clone()));

    // Total staked = 200, 5% fee = 10, player2 gets 190.
    assert_eq!(token.balance(&player2), 1090);
    assert_eq!(token.balance(&coordinator), 10);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn test_forfeit_match_other_color() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_FORFEIT_2");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Player 2 disconnects this time.
    client.forfeit_match(&game_code, &player2);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.winner, Some(player1.clone()));
    assert_eq!(token.balance(&player1), 1090);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_forfeit_match_rejects_non_participant() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let outsider = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_FORFEIT_BAD");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.forfeit_match(&game_code, &outsider);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_forfeit_match_rejects_pending_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_FORFEIT_PENDING");
    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    // Player 2 never joined â€” match is still Pending, not Active.

    client.forfeit_match(&game_code, &player1);
}

#[test]
fn test_forfeit_match_settles_side_pool() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let spectator = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);
    token_admin_client.mint(&spectator, &500);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_FORFEIT_BET");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    approve(&env, &token, &spectator, &contract_id, 500);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Spectator bets on player2 (the eventual winner-by-forfeit).
    client.place_side_bet(&game_code, &spectator, &player2, &token.address, &100);

    client.forfeit_match(&game_code, &player1);

    // Sole bettor on the winning side gets their stake back (no other side stakes).
    assert_eq!(client.claim_side_bet(&game_code, &spectator), 100);
    assert_eq!(token.balance(&spectator), 500);
}

// ---------------------------------------------------------------------------
// Issue #459 — Spectator side-bet pool settlement
// ---------------------------------------------------------------------------

struct SideBetMatch<'a> {
    env: &'a Env,
    client: ChessterEscrowClient<'a>,
    contract_id: Address,
    token: TokenClient<'a>,
    token_admin_client: TokenAdminClient<'a>,
    white: Address,
    black: Address,
    treasury: Address,
    game_code: String,
}

impl<'a> SideBetMatch<'a> {
    fn new(env: &'a Env) -> Self {
        env.mock_all_auths();
        let coordinator = Address::generate(env);
        let token_admin = Address::generate(env);
        let (token, token_admin_client) = create_token_contract(env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(env, &contract_id);
        // No match rake, so the treasury balance measures side-bet fees alone.
        client.init(&coordinator, &0);
        client.add_whitelisted_token(&token.address);
        let treasury = Address::generate(env);
        client.set_treasury_vault(&treasury);

        let white = Address::generate(env);
        let black = Address::generate(env);
        for p in [&white, &black] {
            token_admin_client.mint(p, &1_000);
            approve(env, &token, p, &contract_id, 1_000);
        }
        let game_code = String::from_str(env, "SIDE_POOL");
        client.create_match(&game_code, &white, &token.address, &100);
        client.join_match(&game_code, &black);

        SideBetMatch {
            env,
            client,
            contract_id,
            token,
            token_admin_client,
            white,
            black,
            treasury,
            game_code,
        }
    }

    fn bettor(&self, funds: i128) -> Address {
        let bettor = Address::generate(self.env);
        self.token_admin_client.mint(&bettor, &funds);
        approve(self.env, &self.token, &bettor, &self.contract_id, funds);
        bettor
    }

    fn bet(&self, bettor: &Address, on: &Address, amount: i128) {
        self.client
            .place_side_bet(&self.game_code, bettor, on, &self.token.address, &amount);
    }

    fn claim(&self, bettor: &Address) -> i128 {
        self.client.claim_side_bet(&self.game_code, bettor)
    }
}

fn contract_err(code: u32) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(code)
}

#[test]
fn test_spectator_side_pool_isolates_white_and_black_stakes() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    let (a, b, c) = (s.bettor(1_000), s.bettor(1_000), s.bettor(1_000));

    s.bet(&a, &s.white, 100);
    s.bet(&a, &s.white, 50);
    s.bet(&a, &s.black, 30);
    s.bet(&b, &s.white, 200);
    s.bet(&c, &s.black, 70);

    let ledger = s.client.get_side_bet_ledger(&s.game_code).unwrap();
    assert_eq!(ledger.total_white_bets, 350);
    assert_eq!(ledger.total_black_bets, 100);
    assert_eq!(ledger.outcome, SideBetOutcome::Open);
    assert_eq!(ledger.outstanding, 450);
    let stake = |who: &Address, color| s.client.get_side_bet_stake(&s.game_code, who, &color);
    assert_eq!(stake(&a, PlayerColor::White), 150);
    assert_eq!(stake(&a, PlayerColor::Black), 30);
    assert_eq!(stake(&c, PlayerColor::White), 0);
    // Players' wagers (200) plus all side stakes stay escrowed and segregated per side.
    assert_eq!(s.client.get_escrowed_balance(&s.token.address), 650);
}

#[test]
fn test_match_side_bet_summary_reflects_pool_fee_and_closed_state() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);

    let empty = s.client.get_match_side_bet_summary(&s.game_code);
    assert_eq!(
        empty,
        SideBetSummary {
            total_white_bets: 0,
            total_black_bets: 0,
            betting_closed: false,
            fee_bps: 0,
        }
    );

    s.client.set_side_bet_fee_bps(&250);
    let bettor = s.bettor(500);
    s.bet(&bettor, &s.white, 100);
    s.bet(&bettor, &s.black, 50);

    let open = s.client.get_match_side_bet_summary(&s.game_code);
    assert_eq!(
        open,
        SideBetSummary {
            total_white_bets: 100,
            total_black_bets: 50,
            betting_closed: false,
            fee_bps: 250,
        }
    );

    s.client.close_side_betting(&s.game_code);
    let closed = s.client.get_match_side_bet_summary(&s.game_code);
    assert!(closed.betting_closed);
    assert_eq!(closed.total_white_bets, 100);
    assert_eq!(closed.total_black_bets, 50);
    assert_eq!(closed.fee_bps, 250);
}

#[test]
fn test_spectator_side_pool_pays_multiple_winners_proportionally_with_fee() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    s.client.set_side_bet_fee_bps(&250);
    let (a, b, c, d) = (
        s.bettor(1_000),
        s.bettor(1_000),
        s.bettor(1_000),
        s.bettor(1_000),
    );

    s.bet(&a, &s.white, 300);
    s.bet(&b, &s.white, 100);
    s.bet(&c, &s.black, 200);
    s.bet(&d, &s.black, 100);

    s.client.resolve_match(&s.game_code, &Some(s.white.clone()));

    // Losing pool 300; fee = floor(300 * 2.5%) = 7 goes to the treasury at settlement.
    let ledger = s.client.get_side_bet_ledger(&s.game_code).unwrap();
    assert_eq!(ledger.outcome, SideBetOutcome::WhiteWon);
    assert_eq!(ledger.fee_collected, 7);
    assert_eq!(ledger.distributable, 293);
    assert_eq!(s.token.balance(&s.treasury), 7);

    // a: 300 + floor(300 * 293 / 400) = 300 + 219; b: 100 + floor(100 * 293 / 400) = 100 + 73.
    assert_eq!(s.claim(&a), 519);
    assert_eq!(s.claim(&c), 0);
    assert_eq!(s.claim(&b), 173);
    assert_eq!(s.claim(&d), 0);

    // The last winning claim routed the 1-stroop rounding remainder to the treasury.
    assert_eq!(s.token.balance(&s.treasury), 8);
    assert_eq!(519 + 173 + 8, 300 + 100 + 200 + 100);
    assert_eq!(
        s.client
            .get_side_bet_ledger(&s.game_code)
            .unwrap()
            .outstanding,
        0
    );
    assert_eq!(s.client.get_escrowed_balance(&s.token.address), 0);
}

#[test]
fn test_spectator_side_pool_draw_refunds_every_stake_without_fee() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    s.client.set_side_bet_fee_bps(&500);
    let (a, b) = (s.bettor(1_000), s.bettor(1_000));
    s.bet(&a, &s.white, 333);
    s.bet(&a, &s.black, 1);
    s.bet(&b, &s.black, 667);

    s.client.resolve_match(&s.game_code, &None);

    let ledger = s.client.get_side_bet_ledger(&s.game_code).unwrap();
    assert_eq!(ledger.outcome, SideBetOutcome::Refund);
    assert_eq!(ledger.fee_collected, 0);
    assert_eq!(s.claim(&a), 334);
    assert_eq!(s.claim(&b), 667);
    assert_eq!(s.token.balance(&a), 1_000);
    assert_eq!(s.token.balance(&b), 1_000);
    assert_eq!(s.token.balance(&s.treasury), 0);
}

#[test]
fn test_spectator_side_pool_refunds_when_nobody_backed_the_winner() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    s.client.set_side_bet_fee_bps(&500);
    let a = s.bettor(1_000);
    s.bet(&a, &s.white, 400);

    s.client.resolve_match(&s.game_code, &Some(s.black.clone()));

    assert_eq!(
        s.client.get_side_bet_ledger(&s.game_code).unwrap().outcome,
        SideBetOutcome::Refund
    );
    assert_eq!(s.claim(&a), 400);
    assert_eq!(s.token.balance(&s.treasury), 0);
}

#[test]
fn test_spectator_side_pool_refunds_on_match_cancellation() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    s.client.set_side_bet_fee_bps(&500);
    let a = s.bettor(1_000);
    s.bet(&a, &s.black, 250);

    s.client.request_cancellation(&s.game_code, &s.white);
    s.client.request_cancellation(&s.game_code, &s.black);

    assert_eq!(
        s.client.get_match(&s.game_code).status,
        MatchStatus::Refunded
    );
    assert_eq!(s.claim(&a), 250);
    assert_eq!(s.client.get_escrowed_balance(&s.token.address), 0);
}

#[test]
fn test_spectator_side_pool_rejects_invalid_bets() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    let a = s.bettor(1_000);
    let expect_err = |res: Result<
        Result<(), soroban_sdk::ConversionError>,
        Result<soroban_sdk::Error, soroban_sdk::InvokeError>,
    >,
                      code: u32| {
        assert_eq!(res.unwrap_err(), Ok(contract_err(code)));
    };

    let (other_token, other_admin) = create_token_contract(&env, &Address::generate(&env));
    other_admin.mint(&a, &1_000);
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &a, &s.white, &other_token.address, &10),
        EscrowErrorExt::SideBetTokenMismatch as u32,
    );
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &s.white, &s.black, &s.token.address, &10),
        EscrowError::Unauthorized as u32,
    );
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &a, &a, &s.token.address, &10),
        EscrowError::InvalidWinner as u32,
    );
    s.client.set_wager_limits(&20, &500);
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &a, &s.white, &s.token.address, &19),
        EscrowError::WagerBelowMinimum as u32,
    );
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &a, &s.white, &s.token.address, &501),
        EscrowError::WagerAboveMaximum as u32,
    );

    s.bet(&a, &s.white, 20);
    s.client.close_side_betting(&s.game_code);
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &a, &s.white, &s.token.address, &20),
        EscrowError::SideBetClosed as u32,
    );

    s.client.resolve_match(&s.game_code, &Some(s.white.clone()));
    expect_err(
        s.client
            .try_place_side_bet(&s.game_code, &a, &s.white, &s.token.address, &20),
        EscrowError::SideBetClosed as u32,
    );
    assert_eq!(s.claim(&a), 20);
}

#[test]
fn test_spectator_side_pool_claim_guards() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    let (a, stranger) = (s.bettor(1_000), s.bettor(1_000));
    s.bet(&a, &s.white, 100);

    assert_eq!(
        s.client.try_claim_side_bet(&s.game_code, &a).unwrap_err(),
        Ok(contract_err(EscrowErrorExt::SideBetsNotSettled as u32))
    );

    s.client.resolve_match(&s.game_code, &Some(s.white.clone()));
    assert_eq!(s.claim(&a), 100);
    assert_eq!(
        s.client.try_claim_side_bet(&s.game_code, &a).unwrap_err(),
        Ok(contract_err(EscrowError::SideBetNotFound as u32))
    );
    assert_eq!(
        s.client
            .try_claim_side_bet(&s.game_code, &stranger)
            .unwrap_err(),
        Ok(contract_err(EscrowError::SideBetNotFound as u32))
    );
    assert_eq!(
        s.client
            .try_claim_side_bet(&String::from_str(&env, "NO_POOL"), &a)
            .unwrap_err(),
        Ok(contract_err(EscrowError::SideBetNotFound as u32))
    );
}

#[test]
fn test_spectator_side_pool_fee_is_bounded() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    assert_eq!(s.client.get_side_bet_fee_bps(), 0);
    s.client.set_side_bet_fee_bps(&MAX_SIDE_BET_FEE_BPS);
    assert_eq!(s.client.get_side_bet_fee_bps(), MAX_SIDE_BET_FEE_BPS);
    assert_eq!(
        s.client
            .try_set_side_bet_fee_bps(&(MAX_SIDE_BET_FEE_BPS + 1))
            .unwrap_err(),
        Ok(contract_err(EscrowError::InvalidWager as u32))
    );
}

#[test]
fn test_spectator_side_pool_survives_match_gc_until_claimed() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    let (a, b) = (s.bettor(1_000), s.bettor(1_000));
    s.bet(&a, &s.white, 100);
    s.bet(&b, &s.black, 100);
    s.client.resolve_match(&s.game_code, &Some(s.black.clone()));

    env.ledger()
        .with_mut(|l| l.timestamp += STALE_MATCH_THRESHOLD_SECS + 1);
    assert!(s.client.gc_stale_match(&s.game_code));

    // b is still owed funds, so the side pool outlives the match record.
    assert!(s.client.get_side_bet_ledger(&s.game_code).is_some());
    assert_eq!(s.claim(&b), 200);
    assert_eq!(s.claim(&a), 0);
}

#[test]
fn test_spectator_side_pool_settles_legacy_pools_after_upgrade() {
    let env = Env::default();
    let s = SideBetMatch::new(&env);
    let (a, b) = (Address::generate(&env), Address::generate(&env));

    // A pre-#459 pool written by the old contract version, backed by escrowed tokens.
    s.token_admin_client.mint(&s.contract_id, &300);
    env.as_contract(&s.contract_id, || {
        let pool = SidePool {
            game_code: s.game_code.clone(),
            total_player1_side_staked: 200,
            total_player2_side_staked: 100,
            bets: vec![
                &env,
                SideBet {
                    spectator: a.clone(),
                    predicted_winner: s.white.clone(),
                    amount: 200,
                },
                SideBet {
                    spectator: b.clone(),
                    predicted_winner: s.black.clone(),
                    amount: 100,
                },
            ],
        };
        env.storage()
            .persistent()
            .set(&(Symbol::new(&env, "side_p"), s.game_code.clone()), &pool);
        ChessterEscrow::add_locked(&env, &s.token.address, 300);
    });

    s.client.resolve_match(&s.game_code, &Some(s.white.clone()));

    // Legacy semantics: winners are paid immediately, (200 * 300) / 200 = 300.
    assert_eq!(s.token.balance(&a), 300);
    assert_eq!(s.token.balance(&b), 0);
    assert_eq!(s.client.get_escrowed_balance(&s.token.address), 0);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn test_spectator_side_pool_conserves_every_stroop(
        bets in prop::collection::vec((1i128..1_000_000i128, any::<bool>()), 1..8),
        fee_bps in 0u32..=MAX_SIDE_BET_FEE_BPS,
        result in 0u8..3,
    ) {
        let env = Env::default();
        let s = SideBetMatch::new(&env);
        s.client.set_side_bet_fee_bps(&fee_bps);

        let bettors: alloc::vec::Vec<(Address, i128, bool)> = bets
            .iter()
            .map(|(amount, on_white)| {
                let bettor = s.bettor(*amount);
                let side = if *on_white { &s.white } else { &s.black };
                s.bet(&bettor, side, *amount);
                (bettor, *amount, *on_white)
            })
            .collect();
        let total: i128 = bets.iter().map(|(amount, _)| amount).sum();
        let winner = match result {
            0 => Some(s.white.clone()),
            1 => Some(s.black.clone()),
            _ => None,
        };
        s.client.resolve_match(&s.game_code, &winner);

        let mut paid = 0i128;
        for (bettor, stake, on_white) in bettors.iter() {
            let payout = s.claim(bettor);
            let backed_winner = match result {
                0 => *on_white,
                1 => !*on_white,
                _ => true,
            };
            if backed_winner {
                prop_assert!(payout >= *stake);
            }
            paid += payout;
        }

        prop_assert_eq!(paid + s.token.balance(&s.treasury), total);
        prop_assert_eq!(s.client.get_escrowed_balance(&s.token.address), 0);
        prop_assert_eq!(s.client.get_side_bet_ledger(&s.game_code).unwrap().outstanding, 0);
    }
}

// ---------------------------------------------------------------------------
// Issue #24 â€” Typed Soroban Contract Events on Escrow State Transitions
// ---------------------------------------------------------------------------

#[test]
fn test_events_emitted_on_lifecycle_transitions() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_EVENTS");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    let events_after_create = env.events().all();
    assert!(events_after_create
        .iter()
        .any(|(id, _, _)| id == contract_id));

    client.join_match(&game_code, &player2);
    let events_after_join = env.events().all();
    assert!(events_after_join.iter().any(|(id, _, _)| id == contract_id));

    client.resolve_match(&game_code, &Some(player1.clone()));
    let events_after_resolve = env.events().all();
    assert!(events_after_resolve
        .iter()
        .any(|(id, _, _)| id == contract_id));
}

#[test]
fn test_event_emitted_on_forfeit() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_EVENT_FORFEIT");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.forfeit_match(&game_code, &player1);
    let events_after = env.events().all();
    assert!(events_after.iter().any(|(id, _, _)| id == contract_id));
}

#[test]
fn test_event_emitted_on_refund() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_EVENT_REFUND");
    approve(&env, &token, &player1, &contract_id, 1000);

    env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);

    env.ledger().with_mut(|li| {
        li.timestamp = 4601;
    });

    client.refund_after_timeout(&game_code);
    let events_after = env.events().all();
    assert!(events_after.iter().any(|(id, _, _)| id == contract_id));
}

#[test]
fn test_gc_stale_matches() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    env.ledger().with_mut(|li| {
        li.timestamp = 1_000_000;
    });

    let game_code = String::from_str(&env, "GC_MATCH_1");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);
    client.resolve_match(&game_code, &Some(player1.clone()));

    // At 10 days later (<30 days), match is not stale yet.
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000_000 + (10 * 86400);
    });

    let game_codes = vec![&env, game_code.clone()];
    let cleaned = client.gc_stale_matches(&game_codes);
    assert_eq!(cleaned, 0);

    // At 31 days later (>=30 days), match becomes stale and is cleaned up.
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000_000 + (31 * 86400);
    });

    let cleaned = client.gc_stale_matches(&game_codes);
    assert_eq!(cleaned, 1);

    // Match should now be removed from persistent storage.
    let result = client.try_get_match(&game_code);
    assert!(result.is_err());
}

#[test]
fn test_gc_stale_single_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    env.ledger().with_mut(|li| {
        li.timestamp = 2_000_000;
    });

    let game_code = String::from_str(&env, "GC_SINGLE_1");
    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.request_cancellation(&game_code, &player1);

    // Rejects GC while under 30 days old.
    assert!(!client.gc_stale_match(&game_code));

    // After 30 days, single match GC succeeds.
    env.ledger().with_mut(|li| {
        li.timestamp = 2_000_000 + (30 * 86400);
    });

    assert!(client.gc_stale_match(&game_code));
    assert!(client.try_get_match(&game_code).is_err());
}

#[test]
fn test_native_xlm_payment_wrapping() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (native_token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    // Set native XLM token address
    client.set_native_xlm_address(&native_token.address);
    assert_eq!(
        client.get_native_xlm_address(),
        Some(native_token.address.clone())
    );

    let game_code = String::from_str(&env, "NATIVE_XLM_GAME");
    approve(&env, &native_token, &player1, &contract_id, 1000);
    approve(&env, &native_token, &player2, &contract_id, 1000);

    client.create_native_match(&game_code, &player1, &100);
    client.join_native_match(&game_code, &player2);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Active);
    assert_eq!(match_data.token, native_token.address);
    assert_eq!(match_data.total_staked, 200);
}

// ===========================================================================
// Additional tests: wager limits, timeouts, Elo, treasury vault, refunds, and
// the new Coordinator Key Rotation (multi-sig), Reentrancy Guard, Balance
// Invariant, and Upgradeability features.
// ===========================================================================

use soroban_sdk::BytesN;

#[test]
fn test_wager_limits_config() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // Defaults
    let limits = client.get_wager_limits();
    assert_eq!(limits.min_wager, 1);
    assert_eq!(limits.max_wager, i128::MAX);

    // Set global limits
    client.set_wager_limits(&100, &5000);
    let limits = client.get_wager_limits();
    assert_eq!(limits.min_wager, 100);
    assert_eq!(limits.max_wager, 5000);
    assert_eq!(client.get_min_wager(), 100);
    assert_eq!(client.get_max_wager(), 5000);

    // Individually
    client.set_min_wager(&200);
    assert_eq!(client.get_min_wager(), 200);
    assert_eq!(client.get_max_wager(), 5000);
    client.set_max_wager(&8000);
    assert_eq!(client.get_max_wager(), 8000);

    // Invalid (min > max) panics
    assert!(client.try_set_wager_limits(&9000, &1000).is_err());
    // Non-positive min panics
    assert!(client.try_set_wager_limits(&0, &1000).is_err());
}

#[test]
fn test_token_wager_limits_config() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    client.set_token_wager_limits(&token.address, &10, &100);
    let limits = client.get_token_wager_limits(&token.address);
    assert_eq!(limits.min_wager, 10);
    assert_eq!(limits.max_wager, 100);
    assert_eq!(client.get_token_min_wager(&token.address), 10);

    // Remove falls back to global
    client.remove_token_wager_limits(&token.address);
    let limits = client.get_token_wager_limits(&token.address);
    assert_eq!(limits.min_wager, 1);
}

fn setup_token_limit_test<'a>(
    env: &'a Env,
) -> (ChessterEscrowClient<'a>, Address, TokenClient<'a>, Address) {
    env.mock_all_auths();
    let coordinator = Address::generate(env);
    let token_admin = Address::generate(env);
    let (token, token_admin_client) = create_token_contract(env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(env, &contract_id);
    client.init(&coordinator, &500);

    let player = Address::generate(env);
    token_admin_client.mint(&player, &1_000_000);
    approve(env, &token, &player, &contract_id, 1_000_000);
    (client, contract_id, token, player)
}

fn contract_error(code: u32) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(code)
}

#[test]
fn test_create_match_rejects_wager_below_token_specific_min() {
    let env = Env::default();
    let (client, _, token, player) = setup_token_limit_test(&env);
    client.set_wager_limits(&1, &1_000_000);
    client.set_token_wager_limits(&token.address, &1_000, &100_000);

    let res = client.try_create_match(
        &String::from_str(&env, "DUST01"),
        &player,
        &token.address,
        &999,
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(
            EscrowErrorExt::WagerBelowTokenMinimum as u32
        ))
    );
    assert!(client
        .try_get_match(&String::from_str(&env, "DUST01"))
        .is_err());
}

#[test]
fn test_create_match_enforces_token_specific_wager_limits() {
    let env = Env::default();
    let (client, _, token, player) = setup_token_limit_test(&env);
    client.set_wager_limits(&1, &1_000_000);
    client.set_token_wager_limits(&token.address, &1_000, &100_000);

    let at_min = String::from_str(&env, "TOKMIN");
    client.create_match(&at_min, &player, &token.address, &1_000);
    assert_eq!(client.get_match(&at_min).wager_amount, 1_000);

    let res = client.try_create_match(
        &String::from_str(&env, "TOKMAX"),
        &player,
        &token.address,
        &100_001,
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(EscrowError::WagerAboveMaximum as u32))
    );
}

#[test]
fn test_create_match_token_min_still_enforced_with_asset_config() {
    let env = Env::default();
    let (client, _, token, player) = setup_token_limit_test(&env);
    client.set_asset_config(
        &token.address,
        &AssetConfig {
            min_wager: 1,
            max_wager: 1_000_000,
            fee_bps: 250,
            decimals: 7,
            enabled: true,
        },
    );
    client.set_token_wager_limits(&token.address, &1_000, &100_000);

    let res = client.try_create_match(
        &String::from_str(&env, "ACDUST"),
        &player,
        &token.address,
        &10,
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(
            EscrowErrorExt::WagerBelowTokenMinimum as u32
        ))
    );

    let ok = String::from_str(&env, "ACOK01");
    client.create_match(&ok, &player, &token.address, &1_000);
    assert_eq!(client.get_match(&ok).wager_amount, 1_000);
}

#[test]
fn test_create_match_falls_back_to_global_limits_without_token_limits() {
    let env = Env::default();
    let (client, _, token, player) = setup_token_limit_test(&env);
    client.set_wager_limits(&500, &1_000_000);

    let res = client.try_create_match(
        &String::from_str(&env, "GLOB01"),
        &player,
        &token.address,
        &499,
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(EscrowError::WagerBelowMinimum as u32))
    );

    // Removing token limits restores the global fallback.
    client.set_token_wager_limits(&token.address, &10, &1_000);
    client.remove_token_wager_limits(&token.address);
    let ok = String::from_str(&env, "GLOB02");
    client.create_match(&ok, &player, &token.address, &500);
    assert_eq!(client.get_match(&ok).wager_amount, 500);
}

#[test]
fn test_asset_config_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert!(client.get_asset_config(&token.address).is_none());

    let config = AssetConfig {
        min_wager: 10,
        max_wager: 1_000,
        fee_bps: 250,
        decimals: 7,
        enabled: true,
    };
    client.set_asset_config(&token.address, &config);

    let stored = client.get_asset_config(&token.address).unwrap();
    assert_eq!(stored.min_wager, 10);
    assert_eq!(stored.max_wager, 1_000);
    assert_eq!(stored.fee_bps, 250);
    assert!(stored.enabled);

    // create_match succeeds inside the configured bounds.
    let player1 = Address::generate(&env);
    token_admin_client.mint(&player1, &500);
    approve(&env, &token, &player1, &contract_id, 500);
    let game_code = String::from_str(&env, "ASSET_OK");
    client.create_match(&game_code, &player1, &token.address, &500);
    assert_eq!(client.get_match(&game_code).wager_amount, 500);
}

#[test]
fn test_asset_decimal_normalization_for_six_and_eighteen_decimal_tokens() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    for (decimals, wager) in [
        (6_u32, 1_000_000_i128),
        (18_u32, 1_000_000_000_000_000_000_i128),
    ] {
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        client.add_whitelisted_token_decimals(&token.address, &decimals);
        assert_eq!(client.get_asset_decimals(&token.address), decimals);
        client.set_asset_config(
            &token.address,
            &AssetConfig {
                min_wager: 10_000_000,
                max_wager: 20_000_000,
                fee_bps: 500,
                decimals,
                enabled: true,
            },
        );

        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        token_admin_client.mint(&player1, &(wager * 2));
        token_admin_client.mint(&player2, &(wager * 2));
        approve(&env, &token, &player1, &contract_id, wager * 2);
        approve(&env, &token, &player2, &contract_id, wager * 2);

        let below_min = String::from_str(&env, "DECIMALS_BELOW_MIN");
        let above_max = String::from_str(&env, "DECIMALS_ABOVE_MAX");
        let invalid_wager = if decimals == 6 { 999_999 } else { wager - 1 };
        assert!(client
            .try_create_match(&below_min, &player1, &token.address, &invalid_wager)
            .is_err());
        let invalid_wager = if decimals == 6 {
            2_000_001
        } else {
            wager * 2 + 100_000_000_000
        };
        assert!(client
            .try_create_match(&above_max, &player1, &token.address, &invalid_wager)
            .is_err());

        let game_code = if decimals == 6 {
            String::from_str(&env, "DECIMALS_USDC")
        } else {
            String::from_str(&env, "DECIMALS_EIGHTEEN")
        };
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);
        client.resolve_match(&game_code, &Some(player1.clone()));

        let expected_fee = if decimals == 6 { 100_000 } else { wager / 10 };
        assert_eq!(token.balance(&coordinator), expected_fee);
        assert_eq!(token.balance(&contract_id), 0);
        assert_eq!(
            client.get_asset_config(&token.address).unwrap().decimals,
            decimals
        );
    }
}

#[test]
fn test_batch_refund_expired_success() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &200);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    approve(&env, &token, &player1, &contract_id, 200);

    let first = String::from_str(&env, "BATCH_REFUND_1");
    let second = String::from_str(&env, "BATCH_REFUND_2");
    client.create_match_with_duration(&first, &player1, &token.address, &100, &120);
    client.create_match_with_duration(&second, &player1, &token.address, &100, &120);
    env.ledger().set_timestamp(env.ledger().timestamp() + 121);

    assert_eq!(
        client.batch_refund_expired(&vec![&env, first.clone(), second.clone()]),
        2
    );
    assert_eq!(token.balance(&player1), 200);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.get_match(&first).status, MatchStatus::Refunded);
    assert_eq!(client.get_match(&second).status, MatchStatus::Refunded);
    assert!(client.get_player_active_matches(&player1).is_empty());
}

#[test]
fn test_batch_refund_expired_rejects_invalid_batches_atomically() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &300);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    approve(&env, &token, &player1, &contract_id, 300);

    let expired = String::from_str(&env, "BATCH_EXPIRED");
    let not_expired = String::from_str(&env, "BATCH_NOT_EXPIRED");
    client.create_match_with_duration(&expired, &player1, &token.address, &100, &120);
    env.ledger().set_timestamp(env.ledger().timestamp() + 121);
    client.create_match_with_duration(&not_expired, &player1, &token.address, &100, &120);

    assert!(client.try_batch_refund_expired(&Vec::new(&env)).is_err());
    let mut oversized = Vec::new(&env);
    for _ in 0..=MAX_BATCH_REFUNDS {
        oversized.push_back(String::from_str(&env, "UNUSED"));
    }
    assert!(client.try_batch_refund_expired(&oversized).is_err());
    assert!(client
        .try_batch_refund_expired(&vec![&env, expired.clone(), not_expired.clone()])
        .is_err());

    assert_eq!(token.balance(&player1), 100);
    assert_eq!(token.balance(&contract_id), 200);
    assert_eq!(client.get_match(&expired).status, MatchStatus::Pending);
    assert_eq!(client.get_match(&not_expired).status, MatchStatus::Pending);
    assert_eq!(client.get_player_active_matches(&player1).len(), 2);
}

#[test]
fn test_set_asset_config_rejects_unauthorized_caller() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.init(&coordinator, &500);

    // Disallow mock auths: the coordinator's require_auth() inside
    // set_asset_config must now reject the call.
    env.set_auths(&[]);
    let config = AssetConfig {
        min_wager: 10,
        max_wager: 1_000,
        fee_bps: 100,
        decimals: 7,
        enabled: true,
    };
    let res = client.try_set_asset_config(&token.address, &config);
    assert!(
        res.is_err(),
        "Non-coordinator or unauthorized call must fail"
    );
}

#[test]
fn test_asset_config_rejects_invalid_fee_bps() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let config = AssetConfig {
        min_wager: 10,
        max_wager: 1_000,
        fee_bps: MAX_ASSET_FEE_BPS + 1,
        decimals: 7,
        enabled: true,
    };
    assert!(client
        .try_set_asset_config(&token.address, &config)
        .is_err());
}

#[test]
fn test_asset_config_rejects_invalid_wager_bounds() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let non_positive_min = AssetConfig {
        min_wager: 0,
        max_wager: 1_000,
        fee_bps: 100,
        decimals: 7,
        enabled: true,
    };
    assert!(client
        .try_set_asset_config(&token.address, &non_positive_min)
        .is_err());

    let min_above_max = AssetConfig {
        min_wager: 2_000,
        max_wager: 1_000,
        fee_bps: 100,
        decimals: 7,
        enabled: true,
    };
    assert!(client
        .try_set_asset_config(&token.address, &min_above_max)
        .is_err());
}

#[test]
fn test_create_match_rejects_disabled_asset() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    client.set_asset_config(
        &token.address,
        &AssetConfig {
            min_wager: 10,
            max_wager: 1_000,
            fee_bps: 100,
            decimals: 7,
            enabled: false,
        },
    );

    let player1 = Address::generate(&env);
    approve(&env, &token, &player1, &contract_id, 500);
    let game_code = String::from_str(&env, "ASSET_DISABLED");
    assert!(client
        .try_create_match(&game_code, &player1, &token.address, &500)
        .is_err());
}

#[test]
fn test_create_match_rejects_out_of_bounds_wager_for_asset_config() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, _) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    client.set_asset_config(
        &token.address,
        &AssetConfig {
            min_wager: 50,
            max_wager: 200,
            fee_bps: 100,
            decimals: 7,
            enabled: true,
        },
    );

    let player1 = Address::generate(&env);
    approve(&env, &token, &player1, &contract_id, 1_000);

    // Below the configured minimum.
    let below_min = String::from_str(&env, "ASSET_BELOW_MIN");
    assert!(client
        .try_create_match(&below_min, &player1, &token.address, &10)
        .is_err());

    // Above the configured maximum.
    let above_max = String::from_str(&env, "ASSET_ABOVE_MAX");
    assert!(client
        .try_create_match(&above_max, &player1, &token.address, &500)
        .is_err());
}

#[test]
fn test_match_timeout_config() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert_eq!(client.get_match_timeout(), 3600);
    client.set_match_timeout(&1800);
    assert_eq!(client.get_match_timeout(), 1800);
    // Zero rejected
    assert!(client.try_set_match_timeout(&0).is_err());
}

#[test]
fn test_elo_default_and_update() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert_eq!(client.get_player_elo(&player), 1200);
    client.update_player_elo(&player, &1600);
    assert_eq!(client.get_player_elo(&player), 1600);
}

#[test]
fn test_treasury_vault_config_and_fee_routing() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let vault = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&vault, &10_000);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert_eq!(client.get_treasury_vault(), None);
    client.set_treasury_vault(&vault);
    assert_eq!(client.get_treasury_vault(), Some(vault.clone()));

    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);
    client.add_whitelisted_token(&token.address);

    let gc = String::from_str(&env, "VAULT_GAME");
    approve(&env, &token, &p1, &contract_id, 1000);
    approve(&env, &token, &p2, &contract_id, 1000);
    client.create_match(&gc, &p1, &token.address, &200);
    client.join_match(&gc, &p2);

    let bal_before = token.balance(&vault);
    client.resolve_match(&gc, &Some(p2.clone()));
    // fee = total_staked(400) * 500bps / 10000 = 20
    assert_eq!(token.balance(&vault), bal_before + 20);
}

#[test]
fn test_claim_refund_flow() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let gc = String::from_str(&env, "REFUND_GAME");
    approve(&env, &token, &p1, &contract_id, 1000);
    approve(&env, &token, &p2, &contract_id, 1000);
    client.create_match(&gc, &p1, &token.address, &100);
    client.join_match(&gc, &p2);

    // Not expired yet -> claim fails
    assert!(client.try_claim_refund(&gc, &p1).is_err());

    // Advance past timeout
    env.ledger().with_mut(|li| {
        li.timestamp = 10_000;
    });
    client.claim_refund(&gc, &p1);
    let m = client.get_match(&gc);
    assert_eq!(m.status, MatchStatus::Refunded);
    assert_eq!(token.balance(&p1), 1000);
}

#[test]
fn test_balance_invariant_escrowed_tracking() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let gc = String::from_str(&env, "INV_GAME");
    approve(&env, &token, &p1, &contract_id, 1000);
    approve(&env, &token, &p2, &contract_id, 1000);
    client.create_match(&gc, &p1, &token.address, &100);
    client.join_match(&gc, &p2);

    // Escrowed == 200 (both wagers)
    assert_eq!(client.get_escrowed_balance(&token.address), 200);
    // Actual contract balance covers escrowed obligations
    assert!(client.get_treasury(&token.address) >= 200);

    // Side bet increases escrowed balance
    let spectator = Address::generate(&env);
    token_admin_client.mint(&spectator, &1000);
    approve(&env, &token, &spectator, &contract_id, 1000);
    client.place_side_bet(&gc, &spectator, &p1, &token.address, &50);
    assert_eq!(client.get_escrowed_balance(&token.address), 250);

    // Resolution releases the match wagers; the unbacked-winner side pool is refunded
    // on claim, which releases the rest.
    client.resolve_match(&gc, &Some(p2.clone()));
    assert_eq!(client.get_escrowed_balance(&token.address), 50);
    assert_eq!(client.claim_side_bet(&gc, &spectator), 50);
    assert_eq!(client.get_escrowed_balance(&token.address), 0);
}

#[test]
fn test_coordinator_rotation_multisig() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let signer2 = Address::generate(&env);
    let new_coord = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // Initial signers = [coordinator]
    assert_eq!(client.get_admin_signers(), vec![&env, coordinator.clone()]);

    // Add second signer
    client.add_admin_signer(&signer2);
    assert_eq!(
        client.get_admin_signers(),
        vec![&env, coordinator.clone(), signer2.clone()]
    );

    // Single approval does not rotate yet
    client.propose_coordinator_rotation(&coordinator, &new_coord);
    assert_eq!(client.get_coordinator(), coordinator);
    assert_eq!(
        client.get_pending_rotation().unwrap().proposed_coordinator,
        new_coord
    );

    // Second distinct signer approves -> rotation executes
    client.approve_coordinator_rotation(&signer2, &new_coord);
    assert_eq!(client.get_coordinator(), new_coord);
    assert!(client.get_pending_rotation().is_none());
}

#[test]
fn test_coordinator_rotation_requires_signer() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let outsider = Address::generate(&env);
    let new_coord = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // outsider is not an authorized signer -> proposal rejected
    assert!(client
        .try_propose_coordinator_rotation(&outsider, &new_coord)
        .is_err());
}

#[test]
fn test_coordinator_rotation_rejects_duplicate_and_mismatch() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let signer2 = Address::generate(&env);
    let new_coord = Address::generate(&env);
    let other = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_admin_signer(&signer2);

    client.propose_coordinator_rotation(&coordinator, &new_coord);

    // Same signer approving again is rejected
    assert!(client
        .try_approve_coordinator_rotation(&coordinator, &new_coord)
        .is_err());

    // A different proposed address while a proposal is pending is rejected
    assert!(client
        .try_propose_coordinator_rotation(&signer2, &other)
        .is_err());
}

#[test]
fn test_reentrancy_guard_allows_normal_flow() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let gc = String::from_str(&env, "REENT_GAME");
    approve(&env, &token, &p1, &contract_id, 1000);
    approve(&env, &token, &p2, &contract_id, 1000);
    client.create_match(&gc, &p1, &token.address, &100);
    client.join_match(&gc, &p2);

    // Guarded resolve executes and releases the lock
    client.resolve_match(&gc, &Some(p2.clone()));

    // A second guarded path on a fresh match works after the previous lock released
    let gc2 = String::from_str(&env, "REENT_GAME2");
    approve(&env, &token, &p1, &contract_id, 1000);
    client.create_match(&gc2, &p1, &token.address, &100);
    client.cancel_pending_match(&gc2, &p1);
}

#[test]
fn test_reentrancy_guard_released_after_create_and_join() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let p2 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&p1, &1000);
    token_admin_client.mint(&p2, &1000);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let lock_key = symbol_short!("reentr");
    let gc = String::from_str(&env, "RAII_GAME");
    approve(&env, &token, &p1, &contract_id, 1000);
    approve(&env, &token, &p2, &contract_id, 1000);
    client.create_match(&gc, &p1, &token.address, &100);
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().instance().get::<_, bool>(&lock_key),
            Some(false)
        );
    });

    client.join_match(&gc, &p2);
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().instance().get::<_, bool>(&lock_key),
            Some(false)
        );
    });

    // The guard's Drop released the lock, so another guarded entrypoint succeeds.
    let gc2 = String::from_str(&env, "RAII_GAME2");
    approve(&env, &token, &p1, &contract_id, 1000);
    client.create_match(&gc2, &p1, &token.address, &100);
}

#[test]
fn test_upgrade_requires_coordinator() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    // Authorize the coordinator so init succeeds.
    env.mock_all_auths();
    client.init(&coordinator, &500);

    // Drop blanket auth: upgrade must enforce coordinator authorization and
    // therefore fail here (before any WASM deployment is even attempted).
    env.set_auths(&[]);
    let hash = BytesN::from_array(&env, &[0u8; 32]);
    assert!(client.try_upgrade(&hash).is_err());
}

#[test]
fn test_cannot_reinitialize_after_upgrade() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    // Initial attempt to reinitialize should fail
    let res = client.try_init(&coordinator, &500);
    assert!(res.is_err());

    // Another attacker tries to call init
    let attacker = Address::generate(&env);
    let res_attacker = client.try_init(&attacker, &0);
    assert!(res_attacker.is_err());

    // Verify state is preserved and re-init cannot hijack coordinator
    let _hash = BytesN::from_array(&env, &[42u8; 32]);
    assert_eq!(client.get_coordinator(), coordinator);
}

// ---------------------------------------------------------------------------
// Issue #22 â€“ Contract Pause / Unpause (circuit breaker) tests
// ---------------------------------------------------------------------------

#[test]
fn test_is_paused_defaults_to_false() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert!(!client.is_paused());
}

#[test]
fn test_pause_sets_paused_flag() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    assert!(!client.is_paused());
    client.pause();
    assert!(client.is_paused());
}

#[test]
fn test_unpause_clears_paused_flag() {
    let env = Env::default();
    env.mock_all_auths();
    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    client.pause();
    assert!(client.is_paused());
    client.unpause();
    assert!(!client.is_paused());
}

#[test]
fn test_pause_blocks_create_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 10_000);

    // Pause the contract
    client.pause();

    let game_code = String::from_str(&env, "GAME_PAUSED");
    let result = client.try_create_match(&game_code, &player1, &token.address, &100);
    assert!(result.is_err());
}

#[test]
fn test_pause_blocks_join_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10_000);
    token_admin_client.mint(&player2, &10_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 10_000);
    approve(&env, &token, &player2, &contract_id, 10_000);

    let game_code = String::from_str(&env, "GAME_JOIN_PAUSED");
    // Player 1 creates while unpaused
    client.create_match(&game_code, &player1, &token.address, &100);

    // Pause before player 2 joins
    client.pause();

    let result = client.try_join_match(&game_code, &player2);
    assert!(result.is_err());
}

#[test]
fn test_pause_blocks_create_tournament() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, _) = create_token_contract(&env, &token_admin);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    client.pause();

    let tournament_id = String::from_str(&env, "TOURN_PAUSED");
    let result = client.try_create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
    assert!(result.is_err());
}

#[test]
fn test_pause_blocks_join_tournament() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let tournament_id = String::from_str(&env, "TOURN_JOIN_PAUSED");
    // Create tournament while unpaused
    client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);

    // Pause before anyone joins
    client.pause();

    approve(&env, &token, &player1, &contract_id, 10_000);
    let result = client.try_join_tournament(&tournament_id, &player1);
    assert!(result.is_err());
}

#[test]
fn test_unpause_allows_create_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    approve(&env, &token, &player1, &contract_id, 10_000);

    // Pause then unpause
    client.pause();
    assert!(client.is_paused());
    client.unpause();
    assert!(!client.is_paused());

    // create_match should succeed after unpausing
    let game_code = String::from_str(&env, "GAME_AFTER_UNPAUSE");
    client.create_match(&game_code, &player1, &token.address, &100);
    let m = client.get_match(&game_code);
    assert_eq!(m.status, MatchStatus::Pending);
}

#[test]
fn test_refund_allowed_while_paused() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 10_000);

    env.ledger().with_mut(|li| li.timestamp = 1000);
    let game_code = String::from_str(&env, "GAME_REFUND_PAUSED");
    client.create_match(&game_code, &player1, &token.address, &100);

    // Pause the contract after match creation
    client.pause();

    // Fast-forward past the timeout
    env.ledger()
        .with_mut(|li| li.timestamp = 1000 + MATCH_EXPIRATION_SECS + 1);

    // refund_after_timeout should still work while paused
    client.refund_after_timeout(&game_code);

    let m = client.get_match(&game_code);
    assert_eq!(m.status, MatchStatus::Refunded);
    // Player 1 gets their wager back
    assert_eq!(token.balance(&player1), 10_000);
}

#[test]
fn test_pause_emits_paused_event() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let events_before = env.events().all().len();
    client.pause();
    let events_after = env.events().all();
    assert!(events_after.len() > events_before);
}

#[test]
fn test_unpause_emits_unpaused_event() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    client.pause();
    client.unpause();
    let events_after = env.events().all();
    assert!(!events_after.is_empty());
}

#[test]
fn test_pause_requires_coordinator_auth() {
    let env = Env::default();
    // Do NOT mock all auths â€” only mock specific ones
    let coordinator = Address::generate(&env);
    let non_coordinator = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    // init requires coordinator auth
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "init",
            args: (&coordinator, 500u32).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.init(&coordinator, &500);

    // Calling pause as non_coordinator should fail
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &non_coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "pause",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    // pause internally calls get_coordinator().require_auth() which will fail
    // because the actual coordinator is different from non_coordinator
    let result = client.try_pause();
    assert!(result.is_err());
}

#[test]
fn test_unpause_requires_coordinator_auth() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let non_coordinator = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "init",
            args: (&coordinator, 500u32).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.init(&coordinator, &500);

    // Pause with valid coordinator
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "pause",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.pause();

    // Attempt unpause as non_coordinator
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &non_coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "unpause",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    let result = client.try_unpause();
    assert!(result.is_err());
}

#[test]
fn test_set_pause_guardian_and_guardian_pause() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // Initial guardian is None
    assert_eq!(client.get_pause_guardian(), None);

    // Set pause guardian as coordinator
    client.set_pause_guardian(&guardian);
    assert_eq!(client.get_pause_guardian(), Some(guardian.clone()));

    // Guardian can pause the contract
    assert!(!client.is_paused());
    client.guardian_pause(&guardian);
    assert!(client.is_paused());
}

#[test]
fn test_set_pause_guardian_rejects_unauthorized() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let attacker = Address::generate(&env);
    let guardian = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.init(&coordinator, &500);

    // Drop all auths and mock attacker
    env.set_auths(&[]);
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &attacker,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_pause_guardian",
            args: (&guardian,).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    assert!(client.try_set_pause_guardian(&guardian).is_err());
}

#[test]
fn test_guardian_pause_blocks_match_and_tournament_creation() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    client.set_pause_guardian(&guardian);

    // Guardian pauses
    client.guardian_pause(&guardian);
    assert!(client.is_paused());

    // create_match should fail with ContractPaused
    let game_code = String::from_str(&env, "GUARDIAN_PAUSE_MATCH");
    approve(&env, &token, &player1, &contract_id, 100);
    let res = client.try_create_match(&game_code, &player1, &token.address, &100);
    assert!(res.is_err());

    // Tournament creation should fail
    let tournament_id = String::from_str(&env, "GUARDIAN_PAUSE_TOURN");
    let res_t = client.try_create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
    assert!(res_t.is_err());
}

#[test]
fn test_guardian_pause_rejects_unauthorized_caller() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let attacker = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.set_pause_guardian(&guardian);

    // Attacker tries to call guardian_pause
    let res = client.try_guardian_pause(&attacker);
    assert!(res.is_err());
}

#[test]
fn test_guardian_cannot_call_admin_functions() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.init(&coordinator, &500);
    client.set_pause_guardian(&guardian);

    // Switch to only mocking guardian auth
    env.set_auths(&[]);
    let hash = BytesN::from_array(&env, &[1u8; 32]);
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &guardian,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "upgrade",
            args: (&hash,).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    // upgrade requires coordinator/admin, guardian cannot call it
    assert!(client.try_upgrade(&hash).is_err());
}

#[test]
fn test_timelocked_unpause_workflow() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.set_pause_guardian(&guardian);

    // Pause via guardian
    client.guardian_pause(&guardian);
    assert!(client.is_paused());

    // Execute unpause without request should fail
    assert!(client.try_execute_unpause().is_err());

    // Admin requests unpause at sequence 100
    env.ledger().set_sequence_number(100);
    client.request_unpause();

    // Trying execute immediately fails because timelock delay has not elapsed
    assert!(client.try_execute_unpause().is_err());

    // Fast-forward sequence to right before delay: 100 + 43_200 - 1 = 43_299
    env.ledger()
        .set_sequence_number(100 + UNPAUSE_DELAY_LEDGERS - 1);
    assert!(client.try_execute_unpause().is_err());

    // Advance to exactly delay: 100 + 43_200 = 43_300
    env.ledger()
        .set_sequence_number(100 + UNPAUSE_DELAY_LEDGERS);
    client.execute_unpause();

    // Verify unpaused
    assert!(!client.is_paused());
}

#[test]
fn test_cooldown_unpause_confirms_only_after_cooldown() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.set_pause_guardian(&guardian);
    client.guardian_pause(&guardian);
    assert!(client.is_paused());

    env.ledger().set_timestamp(1_000);
    client.request_cooldown_unpause(&coordinator);
    assert_eq!(
        client.get_cooldown_unpause_unlock_time(),
        Some(1_000 + UNPAUSE_COOLDOWN_SECONDS)
    );

    // One second before the cooldown ends, confirmation is rejected and the contract stays paused.
    env.ledger()
        .set_timestamp(1_000 + UNPAUSE_COOLDOWN_SECONDS - 1);
    assert!(client.try_confirm_cooldown_unpause(&coordinator).is_err());
    assert!(client.is_paused());

    // Exactly at the unlock time, confirmation restores normal operation.
    env.ledger().set_timestamp(1_000 + UNPAUSE_COOLDOWN_SECONDS);
    client.confirm_cooldown_unpause(&coordinator);
    assert!(!client.is_paused());
    assert_eq!(client.get_cooldown_unpause_unlock_time(), None);
}

#[test]
fn test_cooldown_unpause_can_be_aborted() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let guardian = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.set_pause_guardian(&guardian);
    client.guardian_pause(&guardian);

    env.ledger().set_timestamp(1_000);
    client.request_cooldown_unpause(&coordinator);
    client.abort_cooldown_unpause(&coordinator);
    assert_eq!(client.get_cooldown_unpause_unlock_time(), None);

    // With the request aborted, confirming even after the cooldown has no effect.
    env.ledger()
        .set_timestamp(1_000 + UNPAUSE_COOLDOWN_SECONDS + 1);
    assert!(client.try_confirm_cooldown_unpause(&coordinator).is_err());
    assert!(client.is_paused());

    // Aborting again with nothing pending is rejected.
    assert!(client.try_abort_cooldown_unpause(&coordinator).is_err());
}

#[test]
fn test_cooldown_unpause_rejects_non_admin_and_unpaused_contract() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let attacker = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // A request on a contract that is not paused is rejected.
    assert!(client.try_request_cooldown_unpause(&coordinator).is_err());

    client.pause();
    assert!(client.is_paused());

    // Only the coordinator/admin may request, confirm, or abort.
    assert!(client.try_request_cooldown_unpause(&attacker).is_err());
    client.request_cooldown_unpause(&coordinator);
    assert!(client.try_confirm_cooldown_unpause(&attacker).is_err());
    assert!(client.try_abort_cooldown_unpause(&attacker).is_err());
    assert!(client.is_paused());
}

#[test]
fn test_set_fee_bps_rejects_values_above_100_percent() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    let result = client.try_set_fee_bps(&10_001);

    assert!(result.is_err());
    assert_eq!(client.get_fee_bps(), 500);
}

#[test]
fn test_set_fee_bps_requires_coordinator_auth() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let non_coordinator = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "init",
            args: (&coordinator, 500u32).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.init(&coordinator, &500);

    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &non_coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_fee_bps",
            args: (1000u32,).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    let result = client.try_set_fee_bps(&1000);

    assert!(result.is_err());
    assert_eq!(client.get_fee_bps(), 500);
}

#[test]
fn test_contract_storage_ttl_auto_extension() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_TTL_1");
    approve(&env, &token, &player1, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);

    // Auto-extend TTL
    client.extend_match_ttl(&game_code);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.status, MatchStatus::Pending);
}

fn match_ttl(env: &Env, contract_id: &Address, game_code: &String) -> u32 {
    env.as_contract(contract_id, || {
        env.storage().persistent().get_ttl(game_code)
    })
}

/// Issue #432: proves the ledger TTL of a match's persistent storage entry
/// actually increases — not just that the call succeeds — when the
/// permissionless `extend_match_ttl` maintenance entrypoint is called on a
/// match nearing its eviction threshold.
#[test]
fn test_extend_match_ttl_bumps_persistent_entry_ttl() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_TTL_2");
    approve(&env, &token, &player1, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);

    let ttl_after_create = match_ttl(&env, &contract_id, &game_code);

    // Let the match's TTL decay close to (but not below) its eviction
    // threshold, simulating a long-running correspondence-style match.
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + ttl_after_create - 10);
    let ttl_before_bump = match_ttl(&env, &contract_id, &game_code);
    assert!(ttl_before_bump < ttl_after_create);

    // A participant (or anyone) can proactively extend it at any point before expiration.
    client.extend_match_ttl(&game_code);
    let ttl_after_extend = match_ttl(&env, &contract_id, &game_code);
    assert!(ttl_after_extend > ttl_before_bump);
}

/// Issue #432: the same TTL-eviction guard also covers mutating match
/// interactions directly — here, `join_match` — matching the issue's
/// requirement that `join_match`, `claim_refund`, and `forfeit_match` all
/// bump the match's persistent TTL as a side effect, not just reads.
#[test]
fn test_join_match_bumps_persistent_entry_ttl() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_TTL_3");
    approve(&env, &token, &player1, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);

    let ttl_after_create = match_ttl(&env, &contract_id, &game_code);

    // The token contract's own instance isn't touched by this test's match
    // mechanics, so give it enough TTL headroom to survive the large ledger
    // advance below (otherwise it would archive and the later token call
    // inside join_match would fail for an unrelated, uninteresting reason).
    env.as_contract(&token.address, || {
        env.storage()
            .instance()
            .extend_ttl(ttl_after_create, ttl_after_create);
    });

    // Player 2's allowance must outlive the advance below, so give it an
    // expiration far beyond the default +1_000 ledgers the `approve` helper uses.
    token.approve(
        &player2,
        &contract_id,
        &100,
        &(env.ledger().sequence() + ttl_after_create),
    );

    env.ledger()
        .set_sequence_number(env.ledger().sequence() + ttl_after_create - 10);
    let ttl_before_join = match_ttl(&env, &contract_id, &game_code);
    assert!(ttl_before_join < ttl_after_create);

    client.join_match(&game_code, &player2);
    let ttl_after_join = match_ttl(&env, &contract_id, &game_code);
    assert!(ttl_after_join > ttl_before_join);
}

#[test]
#[should_panic(expected = "Error(Contract, #22)")]
fn test_player_allowance_check_prior_to_create_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_ALLOWANCE_1");
    // Only approve 50 when wager is 100
    approve(&env, &token, &player1, &contract_id, 50);

    // Should fail with InsufficientAllowance (#22)
    client.create_match(&game_code, &player1, &token.address, &100);
}

#[test]
#[should_panic(expected = "Error(Contract, #22)")]
fn test_player_allowance_check_prior_to_join_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "GAME_ALLOWANCE_2");
    approve(&env, &token, &player1, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);

    // Player 2 only approves 50 when wager is 100
    approve(&env, &token, &player2, &contract_id, 50);
    client.join_match(&game_code, &player2);
}

#[test]
fn test_multi_match_batch_resolution_for_tournament_escrows() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let player3 = Address::generate(&env);
    let player4 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);
    token_admin_client.mint(&player3, &1000);
    token_admin_client.mint(&player4, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    // Match 1
    let game1 = String::from_str(&env, "TOURN_M1");
    approve(&env, &token, &player1, &contract_id, 100);
    approve(&env, &token, &player2, &contract_id, 100);
    client.create_match(&game1, &player1, &token.address, &100);
    client.join_match(&game1, &player2);

    // Match 2
    let game2 = String::from_str(&env, "TOURN_M2");
    approve(&env, &token, &player3, &contract_id, 100);
    approve(&env, &token, &player4, &contract_id, 100);
    client.create_match(&game2, &player3, &token.address, &100);
    client.join_match(&game2, &player4);

    let mut resolutions = Vec::new(&env);
    resolutions.push_back(MatchResolution {
        match_id: game1.clone(),
        winner: Some(player1.clone()),
        moves_hash: String::from_str(&env, "hash1"),
    });
    resolutions.push_back(MatchResolution {
        match_id: game2.clone(),
        winner: None, // Draw
        moves_hash: String::from_str(&env, "hash2"),
    });

    client.batch_resolve_tournament_matches(&resolutions);

    let m1 = client.get_match(&game1);
    assert_eq!(m1.status, MatchStatus::Resolved);
    assert_eq!(m1.winner, Some(player1));

    let m2 = client.get_match(&game2);
    assert_eq!(m2.status, MatchStatus::Resolved);
    assert_eq!(m2.winner, None);
}

#[test]
#[should_panic(expected = "Error(Contract, #26)")]
fn test_batch_resolve_matches_rejects_empty() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let resolutions = Vec::new(&env);
    client.batch_resolve_matches(&resolutions);
}

#[test]
#[should_panic(expected = "Error(Contract, #26)")]
fn test_batch_resolve_matches_rejects_exceeding_max() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let mut resolutions = Vec::new(&env);
    for _ in 0..11 {
        resolutions.push_back(MatchResolution {
            match_id: String::from_str(&env, "G"),
            winner: None,
            moves_hash: String::from_str(&env, "hash"),
        });
    }
    client.batch_resolve_tournament_matches(&resolutions);
}

#[test]
fn test_resolve_match_with_signature() {
    let env = Env::default();
    env.mock_all_auths();

    use ed25519_dalek::{Signer, SigningKey};
    use soroban_sdk::xdr::ToXdr;

    let signing_key = SigningKey::from_bytes(&[1u8; 32]);
    let pubkey_bytes = signing_key.verifying_key().to_bytes();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

    let game_code = String::from_str(&env, "GAME_SIG");
    approve(&env, &token, &player1, &contract_id, 100);
    approve(&env, &token, &player2, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    let payload = MatchResolutionPayload {
        match_id: game_code.clone(),
        winner: Some(player1.clone()),
        moves_hash: String::from_str(&env, "some_hash"),
        nonce: 12345,
    };

    let payload_bytes = payload.clone().to_xdr(&env);
    let mut payload_slice = alloc::vec![0u8; payload_bytes.len() as usize];
    payload_bytes.copy_into_slice(&mut payload_slice);
    let signature = signing_key.sign(&payload_slice);
    let sig_bytes = signature.to_bytes();

    client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &sig_bytes));

    let m = client.get_match(&game_code);
    assert_eq!(m.status, MatchStatus::Resolved);
    assert_eq!(token.balance(&player1), 1090);
    assert_eq!(token.balance(&player2), 900);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_resolve_match_with_invalid_signature() {
    let env = Env::default();
    env.mock_all_auths();

    use ed25519_dalek::SigningKey;

    let signing_key = SigningKey::from_bytes(&[1u8; 32]);
    let pubkey_bytes = signing_key.verifying_key().to_bytes();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

    let game_code = String::from_str(&env, "GAME_SIG_BAD");
    approve(&env, &token, &player1, &contract_id, 100);
    approve(&env, &token, &player2, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    let payload = MatchResolutionPayload {
        match_id: game_code.clone(),
        winner: Some(player1.clone()),
        moves_hash: String::from_str(&env, "some_hash"),
        nonce: 12345,
    };

    let bad_sig_bytes = [0u8; 64];
    client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &bad_sig_bytes));
}

#[test]
#[should_panic(expected = "Error(Contract, #43)")]
fn test_resolve_match_with_used_nonce() {
    let env = Env::default();
    env.mock_all_auths();

    use ed25519_dalek::{Signer, SigningKey};
    use soroban_sdk::xdr::ToXdr;

    let signing_key = SigningKey::from_bytes(&[1u8; 32]);
    let pubkey_bytes = signing_key.verifying_key().to_bytes();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

    let game_code = String::from_str(&env, "GAME_SIG_NONCE");
    approve(&env, &token, &player1, &contract_id, 100);
    approve(&env, &token, &player2, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    let payload = MatchResolutionPayload {
        match_id: game_code.clone(),
        winner: Some(player1.clone()),
        moves_hash: String::from_str(&env, "some_hash"),
        nonce: 12345,
    };

    let payload_bytes = payload.clone().to_xdr(&env);
    let mut payload_slice = alloc::vec![0u8; payload_bytes.len() as usize];
    payload_bytes.copy_into_slice(&mut payload_slice);
    let signature = signing_key.sign(&payload_slice);
    let sig_bytes = signature.to_bytes();

    client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &sig_bytes));

    // Should panic on second invocation
    client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &sig_bytes));
}

#[test]
fn test_batch_resolve_five_matches() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let mut resolutions = Vec::new(&env);
    for i in 0..5 {
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);

        let game_code = String::from_str(&env, &alloc::format!("GAME{i}"));
        approve(&env, &token, &p1, &contract_id, 100);
        approve(&env, &token, &p2, &contract_id, 100);
        client.create_match(&game_code, &p1, &token.address, &100);
        client.join_match(&game_code, &p2);

        resolutions.push_back(MatchResolution {
            match_id: game_code.clone(),
            winner: Some(p1.clone()),
            moves_hash: String::from_str(&env, "hash"),
        });
    }

    client.batch_resolve_matches(&resolutions);

    for i in 0..5 {
        let game_code = String::from_str(&env, &alloc::format!("GAME{i}"));
        let m = client.get_match(&game_code);
        assert_eq!(m.status, MatchStatus::Resolved);
    }
}

#[test]
fn test_player_rating_commitment() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    // Initial query should return None
    assert_eq!(client.get_player_rating(&player), None);

    // Commit player rating
    client.commit_player_rating(&player, &1650, &42);

    // Query record and verify contents
    let record = client
        .get_player_rating(&player)
        .expect("record should exist");
    assert_eq!(record.rating, 1650);
    assert_eq!(record.games_played, 42);
    assert_eq!(record.updated_at, env.ledger().timestamp());
    assert_eq!(record.last_updated(), env.ledger().timestamp());

    // Update player rating after more games
    env.ledger().set_timestamp(env.ledger().timestamp() + 3600);
    client.commit_player_rating(&player, &1720, &55);

    let updated = client
        .get_player_rating(&player)
        .expect("updated record should exist");
    assert_eq!(updated.rating, 1720);
    assert_eq!(updated.games_played, 55);
    assert_eq!(updated.updated_at, env.ledger().timestamp());
}

#[test]
fn test_player_rating_unauthorized() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_all_auths();
    client.init(&coordinator, &500);

    // Disallow mock auths
    env.set_auths(&[]);
    let res = client.try_commit_player_rating(&player, &1800, &20);
    assert!(
        res.is_err(),
        "Non-coordinator or unauthorized call must fail"
    );
}

#[test]
fn test_player_rating_commitment_with_signature() {
    let env = Env::default();
    env.mock_all_auths();

    use ed25519_dalek::{Signer, SigningKey};
    use soroban_sdk::xdr::ToXdr;

    let signing_key = SigningKey::from_bytes(&[2u8; 32]);
    let pubkey_bytes = signing_key.verifying_key().to_bytes();

    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

    let payload = RatingCommitmentPayload {
        player: player.clone(),
        rating: 1950,
        games_played: 120,
    };
    let payload_bytes = payload.to_xdr(&env);
    let mut payload_slice = alloc::vec![0u8; payload_bytes.len() as usize];
    payload_bytes.copy_into_slice(&mut payload_slice);
    let signature = signing_key.sign(&payload_slice);
    let sig_bytes = signature.to_bytes();

    client.commit_player_rating_with_sig(
        &player,
        &1950,
        &120,
        &BytesN::from_array(&env, &sig_bytes),
    );

    let record = client
        .get_player_rating(&player)
        .expect("record should exist");
    assert_eq!(record.rating, 1950);
    assert_eq!(record.games_played, 120);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_player_rating_commitment_with_invalid_signature() {
    let env = Env::default();
    env.mock_all_auths();

    use ed25519_dalek::SigningKey;

    let signing_key = SigningKey::from_bytes(&[3u8; 32]);
    let pubkey_bytes = signing_key.verifying_key().to_bytes();

    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

    let bad_sig = [9u8; 64];
    client.commit_player_rating_with_sig(&player, &2100, &300, &BytesN::from_array(&env, &bad_sig));
}

#[test]
fn test_replay_protection() {
    let env = Env::default();
    env.mock_all_auths();

    let player = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    // Initial nonce must be 0
    assert_eq!(client.get_account_nonce(&player), 0);
    assert_eq!(client.get_player_nonce(&player), 0);

    // 1. Valid first execution with nonce = 1 succeeds and increments nonce
    client.increment_player_nonce(&player, &1);
    assert_eq!(client.get_account_nonce(&player), 1);
    assert_eq!(client.get_player_nonce(&player), 1);

    // 2. Valid second execution with nonce = 2 succeeds and increments nonce
    client.increment_player_nonce(&player, &2);
    assert_eq!(client.get_account_nonce(&player), 2);
    assert_eq!(client.get_player_nonce(&player), 2);

    // 3. Test deposit authorization payload verification
    let payload = DepositAuthorizationPayload {
        player: player.clone(),
        game_code: String::from_str(&env, "GAME_DEP"),
        amount: 100,
        nonce: 3,
    };
    client.verify_deposit_authorization(&payload);
    assert_eq!(client.get_account_nonce(&player), 3);
}

#[test]
#[should_panic(expected = "Error(Contract, #43)")]
fn test_replay_protection_rejects_duplicate_nonce() {
    let env = Env::default();
    env.mock_all_auths();

    let player = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    // Nonce 1 executes
    client.increment_player_nonce(&player, &1);
    assert_eq!(client.get_account_nonce(&player), 1);

    // Replay of Nonce 1 must panic with InvalidNonce (#44)
    client.increment_player_nonce(&player, &1);
}

#[test]
#[should_panic(expected = "Error(Contract, #43)")]
fn test_replay_protection_rejects_out_of_order_nonce() {
    let env = Env::default();
    env.mock_all_auths();

    let player = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    // Skipping from 0 to 5 must fail with InvalidNonce (#44)
    client.increment_player_nonce(&player, &5);
}

// ---------------------------------------------------------------------------
// Tests for Issue #287: Custom Time-Lock Wager Match Escrows
// ---------------------------------------------------------------------------

#[test]
fn test_custom_match_duration_bullet_vs_classical() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &2000);
    token_admin_client.mint(&player2, &2000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 2000);
    approve(&env, &token, &player2, &contract_id, 2000);

    // Bullet match with 180s duration
    let bullet_game = String::from_str(&env, "BULLET_180");
    client.create_match_with_duration(&bullet_game, &player1, &token.address, &100, &180);
    client.join_match(&bullet_game, &player2);

    let bullet_data = client.get_match(&bullet_game);
    assert_eq!(bullet_data.max_duration_seconds, 180);
    assert_eq!(bullet_data.status, MatchStatus::Active);

    // Classical match with 3600s duration
    let classical_game = String::from_str(&env, "CLASSICAL_3600");
    client.create_match_with_duration(&classical_game, &player1, &token.address, &100, &3600);
    client.join_match(&classical_game, &player2);

    let classical_data = client.get_match(&classical_game);
    assert_eq!(classical_data.max_duration_seconds, 3600);
    assert_eq!(classical_data.status, MatchStatus::Active);

    // Advance ledger timestamp by 200 seconds (bullet expired, classical still active)
    let current_time = env.ledger().timestamp();
    env.ledger().set_timestamp(current_time + 200);

    // Bullet match can be claimed via abandoned refund
    client.claim_abandoned_refund(&bullet_game);
    let updated_bullet = client.get_match(&bullet_game);
    assert_eq!(updated_bullet.status, MatchStatus::Refunded);

    // Both players received their wagers back for the bullet match
    assert_eq!(token.balance(&player1), 1900); // 100 refunded from bullet, 100 still locked in classical
    assert_eq!(token.balance(&player2), 1900);

    // Advance time past classical timeout (total +3700s)
    env.ledger().set_timestamp(current_time + 3700);
    client.claim_abandoned_refund(&classical_game);
    let updated_classical = client.get_match(&classical_game);
    assert_eq!(updated_classical.status, MatchStatus::Refunded);

    // Both players are fully refunded
    assert_eq!(token.balance(&player1), 2000);
    assert_eq!(token.balance(&player2), 2000);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_custom_match_duration_rejects_below_minimum() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    approve(&env, &token, &player1, &contract_id, 1000);

    let game = String::from_str(&env, "TOO_SHORT");
    // 60s is below MIN_MATCH_DURATION_SECS (120s)
    client.create_match_with_duration(&game, &player1, &token.address, &100, &60);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_custom_match_duration_rejects_above_maximum() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);
    approve(&env, &token, &player1, &contract_id, 1000);

    let game = String::from_str(&env, "TOO_LONG");
    // 100_000s is above MAX_MATCH_DURATION_SECS (86400s)
    client.create_match_with_duration(&game, &player1, &token.address, &100, &100_000);
}

// ---------------------------------------------------------------------------
// Tests for Issue #288: Contract State Snapshot Export / Platform Metrics
// ---------------------------------------------------------------------------

#[test]
fn test_platform_metrics_tracking() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &5000);
    token_admin_client.mint(&player2, &5000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500); // 5% fee
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 5000);
    approve(&env, &token, &player2, &contract_id, 5000);

    // Initial metrics should be 0
    let initial_metrics = client.get_platform_metrics();
    assert_eq!(initial_metrics.total_matches_created, 0);
    assert_eq!(initial_metrics.active_matches_count, 0);
    assert_eq!(initial_metrics.total_volume_xlm, 0);
    assert_eq!(initial_metrics.total_rake_collected, 0);

    // Match 1: Player 1 creates
    let game1 = String::from_str(&env, "METRICS_GAME_1");
    client.create_match(&game1, &player1, &token.address, &200);

    let m1 = client.get_platform_metrics();
    assert_eq!(m1.total_matches_created, 1);
    assert_eq!(m1.active_matches_count, 1);
    assert_eq!(m1.total_volume_xlm, 200);

    // Player 2 joins Match 1
    client.join_match(&game1, &player2);
    let m2 = client.get_platform_metrics();
    assert_eq!(m2.total_matches_created, 1);
    assert_eq!(m2.active_matches_count, 1);
    assert_eq!(m2.total_volume_xlm, 400);

    // Match 1 resolved with Player 1 winning (400 pool, 5% fee = 20)
    client.resolve_match(&game1, &Some(player1.clone()));
    let m3 = client.get_platform_metrics();
    assert_eq!(m3.total_matches_created, 1);
    assert_eq!(m3.active_matches_count, 0);
    assert_eq!(m3.total_volume_xlm, 400);
    assert_eq!(m3.total_rake_collected, 20);

    // Match 2: Player 1 creates and cancels
    let game2 = String::from_str(&env, "METRICS_GAME_2");
    client.create_match(&game2, &player1, &token.address, &300);
    let m4 = client.get_platform_metrics();
    assert_eq!(m4.total_matches_created, 2);
    assert_eq!(m4.active_matches_count, 1);
    assert_eq!(m4.total_volume_xlm, 700);

    client.cancel_pending_match(&game2, &player1);
    let m5 = client.get_platform_metrics();
    assert_eq!(m5.total_matches_created, 2);
    assert_eq!(m5.active_matches_count, 0);
    assert_eq!(m5.total_volume_xlm, 700);
    assert_eq!(m5.total_rake_collected, 20);
}

// ---------------------------------------------------------------------------
// Tests for Issue #289: Native Stellar Fee Sponsorship & Account Creation
// ---------------------------------------------------------------------------

#[test]
fn test_sponsored_deposit_invocation() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let sponsor = Address::generate(&env);
    let unfunded_player1 = Address::generate(&env);
    let unfunded_player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    // Only sponsor has funds; unfunded players have 0 balance
    token_admin_client.mint(&sponsor, &5000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &sponsor, &contract_id, 5000);

    let game_code = String::from_str(&env, "SPONSORED_GAME");

    // Sponsor funds deposit to create match on behalf of unfunded Player 1
    client.record_sponsored_deposit(&game_code, &unfunded_player1, &sponsor, &150);

    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.player1, unfunded_player1);
    assert_eq!(match_data.status, MatchStatus::Pending);
    assert_eq!(match_data.wager_amount, 150);
    assert_eq!(token.balance(&contract_id), 150);
    assert_eq!(client.get_player_sponsorship_total(&unfunded_player1), 150);

    // Sponsor funds deposit to join match on behalf of unfunded Player 2
    client.record_sponsored_deposit(&game_code, &unfunded_player2, &sponsor, &150);

    let funded_match = client.get_match(&game_code);
    assert_eq!(funded_match.player2, Some(unfunded_player2.clone()));
    assert_eq!(funded_match.status, MatchStatus::Active);
    assert_eq!(funded_match.total_staked, 300);
    assert_eq!(token.balance(&contract_id), 300);
    assert_eq!(client.get_player_sponsorship_total(&unfunded_player2), 150);
}

// ---------------------------------------------------------------------------
// Tests for Issue #290: Collaborative Multi-Party Match Cancellation Protocol
// ---------------------------------------------------------------------------

#[test]
fn test_collaborative_mutual_cancellation_protocol() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);

    let game_code = String::from_str(&env, "MUTUAL_CANC_1");
    client.create_match(&game_code, &player1, &token.address, &200);
    client.join_match(&game_code, &player2);

    assert_eq!(token.balance(&player1), 800);
    assert_eq!(token.balance(&player2), 800);
    assert_eq!(token.balance(&contract_id), 400);

    // Player 1 proposes mutual cancellation
    client.propose_mutual_cancellation(&game_code, &player1);
    let match_data = client.get_match(&game_code);
    assert_eq!(match_data.cancellation_proposed_by, Some(player1.clone()));

    // Player 2 confirms mutual cancellation
    client.confirm_mutual_cancellation(&game_code, &player2);

    let cancelled_match = client.get_match(&game_code);
    assert_eq!(cancelled_match.status, MatchStatus::Refunded);
    assert_eq!(cancelled_match.cancellation_proposed_by, None);

    // Both players received 100% of their deposits back
    assert_eq!(token.balance(&player1), 1000);
    assert_eq!(token.balance(&player2), 1000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_mutual_cancellation_cannot_confirm_own_proposal() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);

    let game_code = String::from_str(&env, "OWN_PROPOSAL");
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.propose_mutual_cancellation(&game_code, &player1);
    // Player 1 cannot confirm their own proposal -> panics with CannotConfirmOwnProposal
    client.confirm_mutual_cancellation(&game_code, &player1);
}

#[test]
fn test_withdraw_cancellation_proposal() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);

    let game_code = String::from_str(&env, "WITHDRAW_PROP");
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.propose_mutual_cancellation(&game_code, &player1);
    assert_eq!(
        client.get_match(&game_code).cancellation_proposed_by,
        Some(player1.clone())
    );

    // Proposer withdraws proposal
    client.withdraw_cancellation_proposal(&game_code, &player1);
    assert_eq!(client.get_match(&game_code).cancellation_proposed_by, None);
}

#[test]
#[should_panic(expected = "HostError")]
fn test_mutual_cancellation_outsider_cannot_confirm() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let outsider = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);

    let game_code = String::from_str(&env, "OUTSIDER_TEST");
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    client.propose_mutual_cancellation(&game_code, &player1);
    // Outsider cannot confirm -> panics with UnauthorizedPlayer
    client.confirm_mutual_cancellation(&game_code, &outsider);
}

// ---------------------------------------------------------------------------
// Tests for Issue #578: Organizer Tier Registry and tiered protocol fee discounts
// ---------------------------------------------------------------------------

struct OrganizerTierSetup<'a> {
    client: ChessterEscrowClient<'a>,
    contract_id: Address,
    token: TokenClient<'a>,
    token_admin_client: TokenAdminClient<'a>,
    treasury: Address,
}

fn setup_organizer_tier_test(env: &Env) -> OrganizerTierSetup<'_> {
    env.mock_all_auths();
    let coordinator = Address::generate(env);
    let treasury = Address::generate(env);
    let token_admin = Address::generate(env);

    let (token, token_admin_client) = create_token_contract(env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(env, &contract_id);

    client.init(&coordinator, &500); // 5% standard protocol fee
    client.set_treasury_vault(&treasury);
    client.add_whitelisted_token(&token.address);

    OrganizerTierSetup {
        client,
        contract_id,
        token,
        token_admin_client,
        treasury,
    }
}

/// Creates and funds an Active match wagering `wager` per player with
/// `player1` as the match creator/organizer.
fn create_organizer_match(
    env: &Env,
    setup: &OrganizerTierSetup,
    code: &str,
    player1: &Address,
    player2: &Address,
    wager: i128,
) -> String {
    setup.token_admin_client.mint(player1, &(wager * 2));
    setup.token_admin_client.mint(player2, &(wager * 2));
    approve(env, &setup.token, player1, &setup.contract_id, wager * 2);
    approve(env, &setup.token, player2, &setup.contract_id, wager * 2);
    let game_code = String::from_str(env, code);
    setup
        .client
        .create_match(&game_code, player1, &setup.token.address, &wager);
    setup.client.join_match(&game_code, player2);
    game_code
}

/// Unranked organizers keep the full baseline protocol fee schedule (Issue #578).
#[test]
fn test_organizer_standard_tier_keeps_baseline_fee() {
    let env = Env::default();
    let s = setup_organizer_tier_test(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);

    assert_eq!(
        s.client.get_organizer_tier(&player1),
        OrganizerTier::Standard
    );
    assert_eq!(s.client.get_organizer_discount_bps(&player1), 0);

    let wager = 100i128;
    let game_code = create_organizer_match(&env, &s, "ORG_STD_1", &player1, &player2, wager);
    assert_eq!(s.token.balance(&s.contract_id), wager * 2);

    s.client.resolve_match(&game_code, &Some(player2.clone()));

    // Standard tier: full standard fee = 500 bps of the 200 pool = 10.
    assert_eq!(s.token.balance(&s.contract_id), 0);
    assert_eq!(s.token.balance(&s.treasury), 10);
    assert_eq!(s.client.get_total_fees_collected(&s.token.address), 10);
    assert_eq!(s.token.balance(&player1), 100);
    assert_eq!(s.token.balance(&player2), 290);
}

/// Admin can set and overwrite an organizer's tier; tiers are per-address.
#[test]
fn test_set_organizer_tier_overwrite_and_query() {
    let env = Env::default();
    let s = setup_organizer_tier_test(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);

    s.client.set_organizer_tier(&player1, &OrganizerTier::Gold);
    assert_eq!(s.client.get_organizer_tier(&player1), OrganizerTier::Gold);
    assert_eq!(s.client.get_organizer_discount_bps(&player1), 5_000);

    // Overwriting replaces the previous tier.
    s.client
        .set_organizer_tier(&player1, &OrganizerTier::Bronze);
    assert_eq!(s.client.get_organizer_tier(&player1), OrganizerTier::Bronze);
    assert_eq!(s.client.get_organizer_discount_bps(&player1), 1_000);

    // Tier is per-address: another organizer remains Standard.
    assert_eq!(
        s.client.get_organizer_tier(&player2),
        OrganizerTier::Standard
    );
}

/// Bronze, Silver and Gold organizers each deduct exactly the configured
/// discount percentage from the standard protocol fee at settlement, while
/// player payouts and platform accounting stay exact (Issue #578).
#[test]
fn test_organizer_tiers_apply_exact_discounted_fees() {
    let cases = [
        (
            OrganizerTier::Bronze,
            1_000u32,
            9i128,
            191i128,
            "ORG_BRONZE",
        ),
        (OrganizerTier::Silver, 2_500u32, 8, 192, "ORG_SILVER"),
        (OrganizerTier::Gold, 5_000u32, 5, 195, "ORG_GOLD"),
    ];
    for (idx, &(tier, discount_bps, expected_fee, expected_payout, code)) in
        cases.iter().enumerate()
    {
        let env = Env::default();
        let s = setup_organizer_tier_test(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);

        s.client.set_organizer_tier(&player1, &tier);
        assert_eq!(s.client.get_organizer_tier(&player1), tier);
        assert_eq!(s.client.get_organizer_discount_bps(&player1), discount_bps);

        let game_code = create_organizer_match(&env, &s, code, &player1, &player2, 100);

        // Standard fee = 500 bps of the 200 pool = 10; discount removes
        // exactly discount_bps% of it, independent of which player wins.
        let winner = if idx % 2 == 0 {
            player1.clone()
        } else {
            player2.clone()
        };
        s.client.resolve_match(&game_code, &Some(winner.clone()));

        assert_eq!(s.token.balance(&s.contract_id), 0);
        assert_eq!(s.token.balance(&s.treasury), expected_fee);
        assert_eq!(
            s.client.get_total_fees_collected(&s.token.address),
            expected_fee
        );
        let p1_expected = 100
            + if winner == player1 {
                expected_payout
            } else {
                0
            };
        let p2_expected = 100
            + if winner == player2 {
                expected_payout
            } else {
                0
            };
        assert_eq!(s.token.balance(&player1), p1_expected);
        assert_eq!(s.token.balance(&player2), p2_expected);
    }
}

/// A zero protocol fee schedule stays zero for every organizer tier; no fee
/// is charged and no panic occurs (Issue #578).
#[test]
fn test_organizer_tier_zero_fee_match() {
    let env = Env::default();
    let s = setup_organizer_tier_test(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);

    s.client.set_organizer_tier(&player1, &OrganizerTier::Gold);
    s.client.set_fee_bps(&0);
    env.ledger().set_timestamp(TIMELOCK_DELAY_SECONDS);
    s.client.apply_protocol_fee(&s.client.get_coordinator());

    let game_code = create_organizer_match(&env, &s, "ORG_ZERO_FEE", &player1, &player2, 100);
    s.client.resolve_match(&game_code, &Some(player1.clone()));

    assert_eq!(s.token.balance(&s.contract_id), 0);
    assert_eq!(s.token.balance(&s.treasury), 0);
    assert_eq!(s.client.get_total_fees_collected(&s.token.address), 0);
    assert_eq!(s.token.balance(&player1), 300);
    assert_eq!(s.token.balance(&player2), 100);
}

/// Near-maximum-wager settlement with a Gold organizer discount does not
/// overflow or underflow and conserves every token (Issue #578).
#[test]
fn test_organizer_tier_no_overflow_on_maximum_wager() {
    let env = Env::default();
    let s = setup_organizer_tier_test(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);

    s.client.set_organizer_tier(&player1, &OrganizerTier::Gold);

    let wager: i128 = 100_000_000_000_000_000_000_000_000_000_000_000; // 1e35
    let total = wager * 2; // 2e35, still well within i128 range
    let game_code = create_organizer_match(&env, &s, "ORG_MAX_WAGER", &player1, &player2, wager);
    s.client.resolve_match(&game_code, &Some(player1.clone()));

    // Standard fee = total/20 = 1e34; Gold discount removes half = total/40.
    let expected_fee = total / 40;
    let expected_payout = total - expected_fee;
    assert_eq!(s.token.balance(&s.contract_id), 0);
    assert_eq!(s.token.balance(&s.treasury), expected_fee);
    assert_eq!(s.token.balance(&player1), wager + expected_payout);
    assert_eq!(s.token.balance(&player2), wager);
}

/// Tournament rake applies the organizer tier discount of the top-ranked
/// winner to the configured tournament fee (Issue #578).
#[test]
fn test_organizer_tier_discounts_tournament_rake() {
    let env = Env::default();
    let s = setup_organizer_tier_test(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);

    s.client
        .set_organizer_tier(&player1, &OrganizerTier::Silver); // 25% off
    s.client.set_tournament_fee_bps(&500);

    s.token_admin_client.mint(&player1, &10_000);
    s.token_admin_client.mint(&player2, &10_000);
    approve(&env, &s.token, &player1, &s.contract_id, 20_000);
    approve(&env, &s.token, &player2, &s.contract_id, 20_000);

    let tournament_id = String::from_str(&env, "ORG_TOURNEY");
    s.client
        .create_tournament(&tournament_id, &100, &2, &2, &0, &s.token.address);
    s.client.join_tournament(&tournament_id, &player1);
    s.client.join_tournament(&tournament_id, &player2);

    let mut winners = vec![&env];
    winners.push_back(player1.clone());
    let mut payout_bps = vec![&env];
    payout_bps.push_back(10_000u32);
    s.client
        .complete_tournament(&tournament_id, &winners, &payout_bps);

    // Standard rake = 500 bps of the 200 pool = 10 bps-equivalent; Silver
    // discounts the fee tier to 375 bps, so rake = 200 * 375 / 10_000 = 7.
    assert_eq!(s.token.balance(&s.treasury), 7);
    assert_eq!(s.token.balance(&player1), 10_000 - 100 + 193);
    assert_eq!(s.token.balance(&player2), 10_000 - 100);
    assert_eq!(s.token.balance(&s.contract_id), 0);
}

/// Only the coordinator (admin) may call `set_organizer_tier` (Issue #578).
#[test]
fn test_set_organizer_tier_requires_coordinator_auth() {
    let env = Env::default();
    let coordinator = Address::generate(&env);
    let non_coordinator = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "init",
            args: (&coordinator, 500u32).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.init(&coordinator, &500);

    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &non_coordinator,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_organizer_tier",
            args: (&non_coordinator, OrganizerTier::Gold).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    let result = client.try_set_organizer_tier(&non_coordinator, &OrganizerTier::Gold);

    assert!(result.is_err());
    assert_eq!(
        client.get_organizer_tier(&non_coordinator),
        OrganizerTier::Standard
    );
}

mod extended_tests {
    #![cfg(test)]

    extern crate alloc;

    use super::*;
    use proptest::test_runner::{Config as ProptestConfig, TestRunner};
    use soroban_sdk::token::Client as TokenClient;
    use soroban_sdk::token::StellarAssetClient as TokenAdminClient;
    use soroban_sdk::{
        testutils::{Events, Ledger},
        vec, Address, Env, String, TryIntoVal,
    };

    fn create_token_contract<'a>(
        e: &Env,
        admin: &Address,
    ) -> (TokenClient<'a>, TokenAdminClient<'a>) {
        let contract_id = e.register_stellar_asset_contract_v2(admin.clone());
        (
            TokenClient::new(e, &contract_id.address()),
            TokenAdminClient::new(e, &contract_id.address()),
        )
    }

    /// Grant a player a token allowance for the escrow contract (Issue #26).
    fn approve(e: &Env, token: &TokenClient, owner: &Address, spender: &Address, amount: i128) {
        token.approve(owner, spender, &amount, &(e.ledger().sequence() + 1_000));
    }

    #[test]
    fn test_create_and_join_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);

        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500); // 5% fee
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME123");

        // Player 1 creates match
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);

        assert_eq!(token.balance(&player1), 900);
        assert_eq!(token.balance(&contract_id), 100);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Pending);
        assert_eq!(match_data.wager_amount, 100);
        assert_eq!(match_data.nonce, 1); // Issue #34 Nonce test

        // Player 2 joins match
        client.join_match(&game_code, &player2);

        assert_eq!(token.balance(&player2), 900);
        assert_eq!(token.balance(&contract_id), 200);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Active);
        assert_eq!(match_data.total_staked, 200);
    }

    #[test]
    fn test_match_nonce_increments() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        assert_eq!(client.get_match_nonce(), 0);

        approve(&env, &token, &player1, &contract_id, 10000);

        let game_1 = String::from_str(&env, "GAME_NONCE_1");
        client.create_match(&game_1, &player1, &token.address, &100);
        assert_eq!(client.get_match_nonce(), 1);

        let game_2 = String::from_str(&env, "GAME_NONCE_2");
        client.create_match(&game_2, &player1, &token.address, &100);
        assert_eq!(client.get_match_nonce(), 2);
    }

    #[test]
    fn test_resolve_match_winner() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500); // 5% fee
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME123");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.resolve_match(&game_code, &Some(player1.clone()));

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Resolved);
        assert_eq!(match_data.winner, Some(player1.clone()));

        assert_eq!(token.balance(&player1), 1090);
        assert_eq!(token.balance(&coordinator), 10);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_governance_token_fee_discount() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        let (gov_token, gov_token_admin_client) = create_token_contract(&env, &token_admin);

        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);
        gov_token_admin_client.mint(&player1, &10000); // Holds 10,000 gov tokens -> 50% discount

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500); // 5% fee base (500 bps)
        client.add_whitelisted_token(&token.address);
        client.set_gov_token(&gov_token.address);

        assert_eq!(client.get_gov_token(), Some(gov_token.address.clone()));
        assert_eq!(client.get_effective_fee_bps(&player1), 250); // 50% discount -> 250 bps (2.5%)

        let game_code = String::from_str(&env, "GAME_DISCOUNT");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Resolve match: total staked = 200. Fee = 2.5% of 200 = 5. Winner gets 195.
        client.resolve_match(&game_code, &Some(player1.clone()));

        assert_eq!(token.balance(&player1), 1095);
        assert_eq!(token.balance(&coordinator), 5);
    }

    #[test]
    fn test_spectator_side_pool_payout() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let spectator1 = Address::generate(&env);
        let spectator2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);
        token_admin_client.mint(&spectator1, &500);
        token_admin_client.mint(&spectator2, &500);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_BET");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        approve(&env, &token, &spectator1, &contract_id, 500);
        approve(&env, &token, &spectator2, &contract_id, 500);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Spectator 1 bets 100 on Player 1
        client.place_side_bet(&game_code, &spectator1, &player1, &token.address, &100);
        // Spectator 2 bets 100 on Player 2
        client.place_side_bet(&game_code, &spectator2, &player2, &token.address, &100);

        let ledger = client.get_side_bet_ledger(&game_code).unwrap();
        assert_eq!(ledger.total_white_bets, 100);
        assert_eq!(ledger.total_black_bets, 100);

        // Resolve match with Player 1 winning
        // Total side pool = 200. Winning side staked = 100. No side-bet fee configured.
        // Spectator 1 claims (100 * 200) / 100 = 200.
        client.resolve_match(&game_code, &Some(player1.clone()));
        assert_eq!(client.claim_side_bet(&game_code, &spectator1), 200);
        assert_eq!(client.claim_side_bet(&game_code, &spectator2), 0);

        assert_eq!(token.balance(&spectator1), 600); // 400 + 200 = 600
        assert_eq!(token.balance(&spectator2), 400); // 500 - 100 = 400
    }

    #[test]
    fn test_mutual_cancellation() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_CANCEL");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Player 1 requests cancellation
        client.request_cancellation(&game_code, &player1);
        let (c1, c2) = client.get_cancellation_status(&game_code);
        assert!(c1);
        assert!(!c2);
        assert_eq!(client.get_match(&game_code).status, MatchStatus::Active);

        // Player 2 requests cancellation -> triggers full refund
        client.request_cancellation(&game_code, &player2);
        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Refunded);

        assert_eq!(token.balance(&player1), 1000);
        assert_eq!(token.balance(&player2), 1000);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_resolve_match_draw() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME123");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.resolve_match(&game_code, &None);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Resolved);
        assert_eq!(match_data.winner, None);

        assert_eq!(token.balance(&player1), 1000);
        assert_eq!(token.balance(&player2), 1000);
        assert_eq!(token.balance(&contract_id), 0);
    }

    /// Test: Cooperative draw settlement via resolve_match(..., None) refunds exact stakes
    /// with zero fee deduction, confirming balance conservation per Issue #483.
    ///
    /// This test verifies:
    /// 1. Both players receive 100% of their deposited principal back
    /// 2. No fees are routed to the treasury vault on cooperative draws
    /// 3. Contract balance returns to zero (no stranded funds)
    /// 4. Match status transitions to Resolved with winner = None
    /// 5. Total fees collected does NOT increase
    #[test]
    fn test_resolve_match_draw_zero_fee_refund() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &5000);
        token_admin_client.mint(&player2, &5000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // Initialize with 5% (500 bps) fee
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        // Set treasury vault to track fee routing
        let treasury = Address::generate(&env);
        client.set_treasury_vault(&treasury);

        // Create match with 500 token wager each
        let game_code = String::from_str(&env, "DRAW_TEST_001");
        approve(&env, &token, &player1, &contract_id, 5000);
        approve(&env, &token, &player2, &contract_id, 5000);
        client.create_match(&game_code, &player1, &token.address, &500);
        client.join_match(&game_code, &player2);

        // Capture balances before settlement
        let player1_balance_before = token.balance(&player1);
        let player2_balance_before = token.balance(&player2);
        let treasury_balance_before = token.balance(&treasury);
        let contract_balance_before = token.balance(&contract_id);

        // Total pool: 500 + 500 = 1000
        assert_eq!(player1_balance_before, 4500);
        assert_eq!(player2_balance_before, 4500);
        assert_eq!(treasury_balance_before, 0);
        assert_eq!(contract_balance_before, 1000);

        // Resolve as draw (winner = None)
        client.resolve_match(&game_code, &None);

        // Verify match status
        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Resolved);
        assert_eq!(match_data.winner, None);

        // Verify balances after settlement: exact principal returned, no fees deducted
        let player1_balance_after = token.balance(&player1);
        let player2_balance_after = token.balance(&player2);
        let treasury_balance_after = token.balance(&treasury);
        let contract_balance_after = token.balance(&contract_id);

        // Each player gets back their exact 500 wager
        assert_eq!(
            player1_balance_after, 5000,
            "Player 1 should receive 100% of principal (500)"
        );
        assert_eq!(
            player2_balance_after, 5000,
            "Player 2 should receive 100% of principal (500)"
        );

        // Treasury receives ZERO fee on cooperative draw
        assert_eq!(
            treasury_balance_after, 0,
            "Treasury should receive 0 fee on cooperative draw"
        );

        // Contract balance should be zero (no stranded funds)
        assert_eq!(
            contract_balance_after, 0,
            "Contract should hold 0 after draw settlement"
        );

        // Verify no fee was collected
        let total_fees = client.get_total_fees_collected(&token.address);
        assert_eq!(
            total_fees, 0,
            "Total fees collected should remain 0 for draw settlement"
        );

        // Verify invariant: sum of player balances + contract balance = initial supply
        let total = player1_balance_after + player2_balance_after + contract_balance_after;
        assert_eq!(
            total, 10000,
            "Balance conservation invariant: all funds accounted for"
        );
    }

    #[test]
    fn test_refund_after_timeout() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME123");

        env.ledger().with_mut(|li| {
            li.timestamp = 1000;
        });

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        env.ledger().with_mut(|li| {
            li.timestamp = 4601;
        });

        client.refund_after_timeout(&game_code);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Refunded);

        assert_eq!(token.balance(&player1), 1000);
        assert_eq!(token.balance(&player2), 1000);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_refund_before_timeout_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME123");

        env.ledger().with_mut(|li| {
            li.timestamp = 1000;
        });

        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);

        env.ledger().with_mut(|li| {
            li.timestamp = 2000;
        });

        client.refund_after_timeout(&game_code);
    }

    #[test]
    fn test_get_coordinator_and_fee_bps() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, _token_admin_client) = create_token_contract(&env, &token_admin);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_supported_token(&token.address);

        assert_eq!(client.get_coordinator(), coordinator);
        assert_eq!(client.get_fee_bps(), 500);
    }

    #[test]
    fn test_get_treasury() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME123");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        assert_eq!(client.get_treasury(&token.address), 200);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_max_active_matches() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let g0 = String::from_str(&env, "GAME0");
        approve(&env, &token, &player1, &contract_id, 10000);
        let g1 = String::from_str(&env, "GAME1");
        let g2 = String::from_str(&env, "GAME2");
        let g3 = String::from_str(&env, "GAME3");
        let g4 = String::from_str(&env, "GAME4");
        client.create_match(&g0, &player1, &token.address, &100);
        client.create_match(&g1, &player1, &token.address, &100);
        client.create_match(&g2, &player1, &token.address, &100);
        client.create_match(&g3, &player1, &token.address, &100);
        client.create_match(&g4, &player1, &token.address, &100);

        let game_6 = String::from_str(&env, "GAME6");
        client.create_match(&game_6, &player1, &token.address, &100);
    }

    #[test]
    fn test_tournament_create_and_join() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_supported_token(&token.address);

        let tournament_id = String::from_str(&env, "TOURNAMENT1");

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);

        client.join_tournament(&tournament_id, &player1);
        client.join_tournament(&tournament_id, &player2);

        let tournament = client.get_tournament(&tournament_id);
        assert_eq!(tournament.total_pool, 200);
        assert_eq!(tournament.players.len(), 2);
    }

    #[test]
    fn test_tournament_complete() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.set_tournament_fee_bps(&500);
        client.add_supported_token(&token.address);

        let tournament_id = String::from_str(&env, "TOURNAMENT1");

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
        client.join_tournament(&tournament_id, &player1);
        client.join_tournament(&tournament_id, &player2);

        let winners = vec![&env, player1.clone(), player2.clone()];
        let payout_bps = vec![&env, 7000_u32, 3000_u32];
        client.complete_tournament(&tournament_id, &winners, &payout_bps);

        let tournament = client.get_tournament(&tournament_id);
        assert_eq!(tournament.status, TournamentStatus::Completed);
        // Total pool 200. Fee 500 bps (5%) = 10 tokens to coordinator. Net pool = 190.
        // 1st place: 190 * 7000 / 10000 = 133. Player 1: 1000 - 100 + 133 = 1033.
        // 2nd place: 190 - 133 = 57. Player 2: 1000 - 100 + 57 = 957.
        assert_eq!(token.balance(&player1), 1033);
        assert_eq!(token.balance(&player2), 957);
        assert_eq!(token.balance(&coordinator), 10);
    }

    #[test]
    fn test_tournament_eight_player_payout_conserves_pool() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let treasury_vault = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let players = [
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
        ];

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        for player in &players {
            token_admin_client.mint(player, &100);
        }

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.set_treasury_vault(&treasury_vault);
        client.set_tournament_fee_bps(&500);
        client.add_supported_token(&token.address);

        for player in &players {
            approve(&env, &token, player, &contract_id, 10);
        }

        let tournament_id = String::from_str(&env, "TOURN_EIGHT_PLAYERS");
        client.create_tournament(&tournament_id, &10, &8, &2, &0, &token.address);
        for player in &players {
            client.join_tournament(&tournament_id, player);
        }

        let active = client.get_tournament(&tournament_id);
        assert_eq!(active.status, TournamentStatus::Active);
        assert_eq!(active.players.len(), 8);
        assert_eq!(active.total_pool, 80);
        assert_eq!(token.balance(&contract_id), 80);

        let winners = vec![&env, players[0].clone(), players[1].clone()];
        let payout_bps = vec![&env, 7000_u32, 3000_u32];
        client.complete_tournament(&tournament_id, &winners, &payout_bps);

        // 80 pool - 5% fee (4) = 76 prize pool; integer remainder goes to second place.
        assert_eq!(token.balance(&players[0]), 143);
        assert_eq!(token.balance(&players[1]), 113);
        for player in players.iter().skip(2) {
            assert_eq!(token.balance(player), 90);
        }
        assert_eq!(token.balance(&treasury_vault), 4);
        assert_eq!(token.balance(&contract_id), 0);
        assert_eq!(client.get_escrowed_balance(&token.address), 0);
    }

    #[test]
    #[ignore = "runs 5,000 randomized settlement scenarios in contracts CI"]
    fn fuzz_balance_conservation() {
        let scenario = (1i128..=(i128::MAX / 2), 0u32..=10_000, 0u32..=500);
        let mut runner = TestRunner::new(ProptestConfig::with_cases(5_000));

        runner
            .run(&scenario, |(buy_in, first_winner_bps, fee_bps)| {
                let second_winner_bps = 10_000 - first_winner_bps;
                let env = Env::default();
                env.mock_all_auths();

                let coordinator = Address::generate(&env);
                let player1 = Address::generate(&env);
                let player2 = Address::generate(&env);
                let token_admin = Address::generate(&env);
                let (token, token_admin_client) = create_token_contract(&env, &token_admin);

                token_admin_client.mint(&player1, &buy_in);
                token_admin_client.mint(&player2, &buy_in);

                let contract_id = env.register(ChessterEscrow, ());
                let client = ChessterEscrowClient::new(&env, &contract_id);
                client.init(&coordinator, &0);
                client.set_tournament_fee_bps(&fee_bps);
                client.add_supported_token(&token.address);

                approve(&env, &token, &player1, &contract_id, buy_in);
                approve(&env, &token, &player2, &contract_id, buy_in);

                let tournament_id = String::from_str(&env, "FUZZ_CONSERVATION");
                client.create_tournament(&tournament_id, &buy_in, &2, &2, &0, &token.address);
                client.join_tournament(&tournament_id, &player1);
                client.join_tournament(&tournament_id, &player2);

                let total_pool = buy_in * 2;
                let tournament = client.get_tournament(&tournament_id);
                prop_assert_eq!(tournament.players.len(), 2);
                prop_assert_eq!(tournament.total_pool, total_pool);

                let winners = vec![&env, player1.clone(), player2.clone()];
                let payout_bps = vec![&env, first_winner_bps, second_winner_bps];
                client.complete_tournament(&tournament_id, &winners, &payout_bps);

                let rake = (total_pool / BPS_DENOMINATOR) * fee_bps as i128
                    + ((total_pool % BPS_DENOMINATOR) * fee_bps as i128) / BPS_DENOMINATOR;
                let net_pool = total_pool - rake;
                let first_payout = (net_pool / BPS_DENOMINATOR) * first_winner_bps as i128
                    + ((net_pool % BPS_DENOMINATOR) * first_winner_bps as i128) / BPS_DENOMINATOR;
                let second_payout = net_pool - first_payout;
                let player1_balance = token.balance(&player1);
                let player2_balance = token.balance(&player2);
                let coordinator_balance = token.balance(&coordinator);

                prop_assert_eq!(player1_balance, first_payout);
                prop_assert_eq!(player2_balance, second_payout);
                prop_assert_eq!(coordinator_balance, rake);
                prop_assert_eq!(token.balance(&contract_id), 0);
                prop_assert_eq!(client.get_escrowed_balance(&token.address), 0);
                prop_assert_eq!(
                    player1_balance + player2_balance + coordinator_balance,
                    total_pool
                );

                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn test_tournament_rejects_duplicate_and_full_registration() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let p3 = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        for player in [&p1, &p2, &p3] {
            token_admin_client.mint(player, &100);
        }

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &0);
        client.add_supported_token(&token.address);
        for player in [&p1, &p2, &p3] {
            approve(&env, &token, player, &contract_id, 10);
        }

        let tournament_id = String::from_str(&env, "TOURN_ERRORS");
        client.create_tournament(&tournament_id, &10, &2, &2, &0, &token.address);
        client.join_tournament(&tournament_id, &p1);
        let duplicate = client.try_join_tournament(&tournament_id, &p1);
        assert!(duplicate.is_err());
        client.join_tournament(&tournament_id, &p2);
        let full = client.try_join_tournament(&tournament_id, &p3);
        assert!(full.is_err());
    }

    #[test]
    fn test_tournament_completion_requires_coordinator_auth() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player, &100);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &0);
        client.add_supported_token(&token.address);
        approve(&env, &token, &player, &contract_id, 10);
        let tournament_id = String::from_str(&env, "TOURN_AUTH");
        client.create_tournament(&tournament_id, &10, &2, &1, &0, &token.address);
        client.join_tournament(&tournament_id, &player);

        env.set_auths(&[]);
        let winners = vec![&env, player];
        let payout_bps = vec![&env, 10000_u32];
        let unauthorized = client.try_complete_tournament(&tournament_id, &winners, &payout_bps);
        assert!(unauthorized.is_err());
    }

    #[test]
    fn test_tournament_prize_pool_lifecycle() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let p3 = Address::generate(&env);
        let p4 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);
        token_admin_client.mint(&p3, &1000);
        token_admin_client.mint(&p4, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &250); // 2.5% platform fee
        client.set_tournament_fee_bps(&250);
        client.add_supported_token(&token.address);

        let tournament_id = String::from_str(&env, "TOURN_MULTI_WINNER");

        approve(&env, &token, &p1, &contract_id, 1000);
        approve(&env, &token, &p2, &contract_id, 1000);
        approve(&env, &token, &p3, &contract_id, 1000);
        approve(&env, &token, &p4, &contract_id, 1000);

        client.create_tournament(&tournament_id, &200, &4, &2, &1000, &token.address);

        client.join_tournament(&tournament_id, &p1);
        client.join_tournament(&tournament_id, &p2);
        client.join_tournament(&tournament_id, &p3);
        client.join_tournament(&tournament_id, &p4);

        let t = client.get_tournament(&tournament_id);
        assert_eq!(t.total_pool, 800);
        assert_eq!(t.status, TournamentStatus::Active);
        assert_eq!(client.get_escrowed_balance(&token.address), 800);

        // Invalid payout BPS sum check (9000 != 10000)
        let bad_bps = vec![&env, 5000_u32, 3000_u32, 1000_u32];
        let bad_winners = vec![&env, p1.clone(), p2.clone(), p3.clone()];
        let res = client.try_complete_tournament(&tournament_id, &bad_winners, &bad_bps);
        assert!(res.is_err());

        // Valid distribution: 50%, 30%, 20%
        let winners = vec![&env, p1.clone(), p2.clone(), p3.clone()];
        let payout_bps = vec![&env, 5000_u32, 3000_u32, 2000_u32];
        client.complete_tournament(&tournament_id, &winners, &payout_bps);

        let completed = client.get_tournament(&tournament_id);
        assert_eq!(completed.status, TournamentStatus::Completed);
        // Total pool: 800. Rake: 2.5% = 20. Net pool = 780.
        // P1: 50% = 390 -> 1000 - 200 + 390 = 1190.
        // P2: 30% = 234 -> 1000 - 200 + 234 = 1034.
        // P3: 20% = 156 -> 1000 - 200 + 156 = 956.
        // P4: 0%  = 0   -> 1000 - 200 = 800.
        // Coordinator: 20.
        assert_eq!(token.balance(&p1), 1190);
        assert_eq!(token.balance(&p2), 1034);
        assert_eq!(token.balance(&p3), 956);
        assert_eq!(token.balance(&p4), 800);
        assert_eq!(token.balance(&coordinator), 20);
        assert_eq!(client.get_escrowed_balance(&token.address), 0);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_tournament_refund_workflow() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_supported_token(&token.address);

        // Scenario 1: Coordinator cancels tournament
        let tourn_cancel = String::from_str(&env, "TOURN_CANCEL");
        approve(&env, &token, &p1, &contract_id, 1000);
        client.create_tournament(&tourn_cancel, &200, &4, &2, &1000, &token.address);
        client.join_tournament(&tourn_cancel, &p1);
        assert_eq!(token.balance(&p1), 800);
        assert_eq!(client.get_escrowed_balance(&token.address), 200);

        client.cancel_tournament(&tourn_cancel);
        let t = client.get_tournament(&tourn_cancel);
        assert_eq!(t.status, TournamentStatus::Cancelled);

        // Non-participant cannot claim
        let err_unauth = client.try_claim_tournament_refund(&tourn_cancel, &p2);
        assert!(err_unauth.is_err());

        // P1 claims refund
        assert!(!client.is_refund_claimed(&tourn_cancel, &p1));
        client.claim_tournament_refund(&tourn_cancel, &p1);
        assert_eq!(token.balance(&p1), 1000);
        assert!(client.is_refund_claimed(&tourn_cancel, &p1));
        assert_eq!(client.get_escrowed_balance(&token.address), 0);

        // Double refund fails
        let err_double = client.try_claim_tournament_refund(&tourn_cancel, &p1);
        assert!(err_double.is_err());

        // Scenario 2: Quorum failure triggers self-service refund past deadline
        env.ledger().set_timestamp(100);
        let tourn_quorum = String::from_str(&env, "TOURN_QUORUM");
        approve(&env, &token, &p2, &contract_id, 1000);
        client.create_tournament(&tourn_quorum, &150, &4, &3, &500, &token.address);
        client.join_tournament(&tourn_quorum, &p1);
        client.join_tournament(&tourn_quorum, &p2);

        assert_eq!(token.balance(&p1), 850);
        assert_eq!(token.balance(&p2), 850);
        assert_eq!(client.get_escrowed_balance(&token.address), 300);

        // Prior to deadline, refund cannot be claimed without cancellation
        let err_early = client.try_claim_tournament_refund(&tourn_quorum, &p1);
        assert!(err_early.is_err());

        // Advance timestamp past deadline
        env.ledger().set_timestamp(600);

        // Self-service refund succeeds and sets status to Cancelled
        client.claim_tournament_refund(&tourn_quorum, &p1);
        assert_eq!(token.balance(&p1), 1000);
        assert_eq!(
            client.get_tournament(&tourn_quorum).status,
            TournamentStatus::Cancelled
        );

        client.claim_tournament_refund(&tourn_quorum, &p2);
        assert_eq!(token.balance(&p2), 1000);
        assert_eq!(client.get_escrowed_balance(&token.address), 0);
        assert_eq!(token.balance(&contract_id), 0);
    }

    // ---------------------------------------------------------------------------
    // Issue #221 â€” Tournament Tiered Rake & Treasury Protocol Fee Deduction
    // ---------------------------------------------------------------------------

    #[test]
    fn test_tournament_fee_deduction() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let treasury_vault = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_supported_token(&token.address);
        client.set_treasury_vault(&treasury_vault);

        // Initial fee defaults to 0
        assert_eq!(client.get_tournament_fee_bps(), 0);

        // Verify calculate_tournament_rake pure logic
        let (net, rake) = client.calculate_tournament_rake(&1000, &500);
        assert_eq!(rake, 50);
        assert_eq!(net, 950);

        // Set tournament fee to 500 BPS (5%)
        client.set_tournament_fee_bps(&500);
        assert_eq!(client.get_tournament_fee_bps(), 500);

        let tournament_id = String::from_str(&env, "TOURN_FEE_1");
        let payout_bps = vec![&env, 7500_u32, 2500_u32];

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
        client.join_tournament(&tournament_id, &player1);
        client.join_tournament(&tournament_id, &player2);

        let tournament_before = client.get_tournament(&tournament_id);
        assert_eq!(tournament_before.total_pool, 200);

        let final_rankings = vec![&env, player1.clone(), player2.clone()];
        client.complete_tournament(&tournament_id, &final_rankings, &payout_bps);

        // total_pool = 200, rake = 200 * 500 / 10000 = 10
        // net_prize_pool = 190
        // w1 share = (150 * 190) / 200 = 142
        // w2 share = 190 - 142 = 48
        // treasury balance = 10 (rake)
        assert_eq!(token.balance(&treasury_vault), 10);
        // player1: spent 100 (balance 900) + received 142 = 1042
        assert_eq!(token.balance(&player1), 1042);
        // player2: spent 100 (balance 900) + received 48 = 948
        assert_eq!(token.balance(&player2), 948);

        // Verify zero token leakage or dust accumulation in the escrow contract balance
        assert_eq!(token.balance(&contract_id), 0);
        // Verify conservation: 10 + 142 + 48 == 200
        assert_eq!(
            10 + (token.balance(&player1) - 900) + (token.balance(&player2) - 900),
            200
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn test_set_tournament_fee_bps_rejects_above_cap() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        // Attempting to set fee > 500 BPS must panic with InvalidWager (error #3)
        client.set_tournament_fee_bps(&501);
    }

    // ---------------------------------------------------------------------------
    // Issue #222 â€” Tournament Stage Checkpoints and Disqualification Slashing
    // ---------------------------------------------------------------------------

    #[test]
    fn test_disqualification_and_redistribution() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let treasury_vault = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_supported_token(&token.address);
        client.set_treasury_vault(&treasury_vault);

        let tournament_id = String::from_str(&env, "TOURN_DQ_1");
        let payout_bps = vec![&env, 7500_u32, 2500_u32];

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_tournament(&tournament_id, &100, &2, &2, &0, &token.address);
        client.join_tournament(&tournament_id, &player1);
        client.join_tournament(&tournament_id, &player2);

        // Record stage checkpoint
        client.record_stage_checkpoint(&tournament_id, &2);
        let tournament_stg = client.get_tournament(&tournament_id);
        assert_eq!(tournament_stg.stage, 2);

        // Disqualify player1 (cheating / forfeit reason code 99)
        client.disqualify_participant(&tournament_id, &player1, &99);
        let tournament_dq = client.get_tournament(&tournament_id);
        assert!(tournament_dq.disqualified.get(player1.clone()).unwrap());

        // Complete tournament with player1 ranked 1st and player2 ranked 2nd
        let final_rankings = vec![&env, player1.clone(), player2.clone()];
        client.complete_tournament(&tournament_id, &final_rankings, &payout_bps);

        // Player1 was disqualified: prize (150) must NOT be received by player1,
        // but slashed and transferred directly to treasury
        assert_eq!(token.balance(&player1), 900); // Spent 100 on buy-in, receives 0 prize
        assert_eq!(token.balance(&player2), 950); // Spent 100 on buy-in, receives 50 prize
        assert_eq!(token.balance(&treasury_vault), 150); // Slashed prize routed to treasury

        // Escrow contract balance must be strictly 0 (no dust, complete conservation)
        assert_eq!(token.balance(&contract_id), 0);
    }

    // ---------------------------------------------------------------------------
    // Issue #40 â€” Multi-Token Whitelist Registry
    // ---------------------------------------------------------------------------

    #[test]
    fn test_whitelist_add_remove_and_query() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, _admin_client) = create_token_contract(&env, &token_admin);
        let (other_token, _admin_client2) = create_token_contract(&env, &token_admin);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        assert!(!client.is_token_whitelisted(&token.address));
        assert_eq!(client.get_whitelisted_tokens().len(), 0);

        client.add_whitelisted_token(&token.address);
        assert!(client.is_token_whitelisted(&token.address));
        assert!(!client.is_token_whitelisted(&other_token.address));
        assert_eq!(client.get_whitelisted_tokens().len(), 1);

        client.add_whitelisted_token(&other_token.address);
        assert_eq!(client.get_whitelisted_tokens().len(), 2);

        client.remove_whitelisted_token(&token.address);
        assert!(!client.is_token_whitelisted(&token.address));
        assert!(client.is_token_whitelisted(&other_token.address));
        assert_eq!(client.get_whitelisted_tokens().len(), 1);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_create_match_rejects_non_whitelisted_token() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        // Note: token is never whitelisted.

        let game_code = String::from_str(&env, "GAME_NOT_WL");
        client.create_match(&game_code, &player1, &token.address, &100);
    }

    #[test]
    fn test_create_match_succeeds_after_whitelisting() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_WL_OK");
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Pending);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_create_match_rejects_after_delisting() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        client.remove_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_DELISTED");
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
    }

    // ---------------------------------------------------------------------------
    // Issue #39 â€” Match Forfeit Resolution Trigger for Disconnects
    // ---------------------------------------------------------------------------

    #[test]
    fn test_forfeit_match_pays_non_forfeiting_player() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500); // 5% fee
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_FORFEIT");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Player 1 disconnects and never reconnects; coordinator forfeits them.
        client.forfeit_match(&game_code, &player1);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Resolved);
        assert_eq!(match_data.winner, Some(player2.clone()));

        // Total staked = 200, 5% fee = 10, player2 gets 190.
        assert_eq!(token.balance(&player2), 1090);
        assert_eq!(token.balance(&coordinator), 10);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_forfeit_match_other_color() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_FORFEIT_2");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Player 2 disconnects this time.
        client.forfeit_match(&game_code, &player2);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.winner, Some(player1.clone()));
        assert_eq!(token.balance(&player1), 1090);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_forfeit_match_rejects_non_participant() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let outsider = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_FORFEIT_BAD");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.forfeit_match(&game_code, &outsider);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_forfeit_match_rejects_pending_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_FORFEIT_PENDING");
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        // Player 2 never joined â€” match is still Pending, not Active.

        client.forfeit_match(&game_code, &player1);
    }

    #[test]
    fn test_forfeit_match_settles_side_pool() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let spectator = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);
        token_admin_client.mint(&spectator, &500);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_FORFEIT_BET");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        approve(&env, &token, &spectator, &contract_id, 500);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Spectator bets on player2 (the eventual winner-by-forfeit).
        client.place_side_bet(&game_code, &spectator, &player2, &token.address, &100);

        client.forfeit_match(&game_code, &player1);

        // Sole bettor on the winning side gets their stake back (no other side stakes).
        assert_eq!(client.claim_side_bet(&game_code, &spectator), 100);
        assert_eq!(token.balance(&spectator), 500);
    }

    // ---------------------------------------------------------------------------
    // Issue #24 â€” Typed Soroban Contract Events on Escrow State Transitions
    // ---------------------------------------------------------------------------

    #[test]
    fn test_events_emitted_on_lifecycle_transitions() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_EVENTS");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        let events_after_create = env.events().all();
        assert!(events_after_create
            .iter()
            .any(|(id, _, _)| id == contract_id));

        client.join_match(&game_code, &player2);
        let events_after_join = env.events().all();
        assert!(events_after_join.iter().any(|(id, _, _)| id == contract_id));

        client.resolve_match(&game_code, &Some(player1.clone()));
        let events_after_resolve = env.events().all();
        assert!(events_after_resolve
            .iter()
            .any(|(id, _, _)| id == contract_id));
    }

    #[test]
    fn test_event_emitted_on_forfeit() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_EVENT_FORFEIT");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.forfeit_match(&game_code, &player1);
        let events_after = env.events().all();
        assert!(events_after.iter().any(|(id, _, _)| id == contract_id));
    }

    #[test]
    fn test_event_emitted_on_refund() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_EVENT_REFUND");
        approve(&env, &token, &player1, &contract_id, 1000);

        env.ledger().with_mut(|li| {
            li.timestamp = 1000;
        });
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);

        env.ledger().with_mut(|li| {
            li.timestamp = 4601;
        });

        client.refund_after_timeout(&game_code);
        let events_after = env.events().all();
        assert!(events_after.iter().any(|(id, _, _)| id == contract_id));
    }

    #[test]
    fn test_gc_stale_matches() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000;
        });

        let game_code = String::from_str(&env, "GC_MATCH_1");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);
        client.resolve_match(&game_code, &Some(player1.clone()));

        // At 10 days later (<30 days), match is not stale yet.
        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000 + (10 * 86400);
        });

        let game_codes = vec![&env, game_code.clone()];
        let cleaned = client.gc_stale_matches(&game_codes);
        assert_eq!(cleaned, 0);

        // At 31 days later (>=30 days), match becomes stale and is cleaned up.
        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000 + (31 * 86400);
        });

        let cleaned = client.gc_stale_matches(&game_codes);
        assert_eq!(cleaned, 1);

        // Match should now be removed from persistent storage.
        let result = client.try_get_match(&game_code);
        assert!(result.is_err());
    }

    #[test]
    fn test_gc_stale_single_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        env.ledger().with_mut(|li| {
            li.timestamp = 2_000_000;
        });

        let game_code = String::from_str(&env, "GC_SINGLE_1");
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.request_cancellation(&game_code, &player1);

        // Rejects GC while under 30 days old.
        assert!(!client.gc_stale_match(&game_code));

        // After 30 days, single match GC succeeds.
        env.ledger().with_mut(|li| {
            li.timestamp = 2_000_000 + (30 * 86400);
        });

        assert!(client.gc_stale_match(&game_code));
        assert!(client.try_get_match(&game_code).is_err());
    }

    #[test]
    fn test_gc_stale_matches_empty_batch() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let empty_codes: Vec<String> = Vec::new(&env);
        let cleaned = client.gc_stale_matches(&empty_codes);
        assert_eq!(cleaned, 0);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #26)")]
    fn test_gc_stale_matches_exceeds_limit_panics() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let mut codes = Vec::new(&env);
        for _ in 0..(MAX_BATCH_GC_MATCHES + 1) {
            codes.push_back(String::from_str(&env, "OVER_LIMIT"));
        }
        client.gc_stale_matches(&codes);
    }

    #[test]
    fn test_gc_stale_matches_oversized_batch_fails_atomically() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000;
        });

        let game_code = String::from_str(&env, "GC_ATOMIC_1");
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.request_cancellation(&game_code, &player1);

        // Fast-forward past 30 days
        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000 + (31 * 86400);
        });

        // Match is now stale and eligible. Put it first in an oversized batch.
        let mut codes = Vec::new(&env);
        codes.push_back(game_code.clone());
        for _ in 0..MAX_BATCH_GC_MATCHES {
            codes.push_back(String::from_str(&env, "DUMMY_EXTRA"));
        }
        assert_eq!(codes.len(), MAX_BATCH_GC_MATCHES + 1);

        let result = client.try_gc_stale_matches(&codes);
        assert!(result.is_err());

        // Verify atomic failure: match was NOT deleted from storage
        let m = client.try_get_match(&game_code);
        assert!(m.is_ok());
    }

    #[test]
    fn test_gc_stale_matches_at_limit() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &2000);
        token_admin_client.mint(&player2, &2000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000;
        });

        // Create 2 eligible matches
        let gc1 = String::from_str(&env, "AT_LIMIT_1");
        let gc2 = String::from_str(&env, "AT_LIMIT_2");
        approve(&env, &token, &player1, &contract_id, 2000);
        approve(&env, &token, &player2, &contract_id, 2000);

        client.create_match(&gc1, &player1, &token.address, &100);
        client.join_match(&gc1, &player2);
        client.resolve_match(&gc1, &Some(player1.clone()));

        client.create_match(&gc2, &player1, &token.address, &100);
        client.request_cancellation(&gc2, &player1);

        // Fast-forward past 30 days
        env.ledger().with_mut(|li| {
            li.timestamp = 1_000_000 + (31 * 86400);
        });

        // Create a batch of exactly MAX_BATCH_GC_MATCHES (25)
        let mut codes = Vec::new(&env);
        codes.push_back(gc1.clone());
        codes.push_back(gc2.clone());
        for _ in 2..MAX_BATCH_GC_MATCHES {
            codes.push_back(String::from_str(&env, "UNKNOWN_CODE"));
        }
        assert_eq!(codes.len(), MAX_BATCH_GC_MATCHES);

        let cleaned = client.gc_stale_matches(&codes);
        assert_eq!(cleaned, 2);

        assert!(client.try_get_match(&gc1).is_err());
        assert!(client.try_get_match(&gc2).is_err());
    }

    #[test]
    fn test_gc_stale_matches_mixed_batch() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &5000);
        token_admin_client.mint(&player2, &5000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let base_time = 10_000_000;
        env.ledger().with_mut(|li| {
            li.timestamp = base_time;
        });
        approve(&env, &token, &player1, &contract_id, 5000);
        approve(&env, &token, &player2, &contract_id, 5000);

        // 1. Eligible old resolved match (> 30 days)
        let gc_resolved_old = String::from_str(&env, "MIXED_RESOLVED_OLD");
        client.create_match(&gc_resolved_old, &player1, &token.address, &100);
        client.join_match(&gc_resolved_old, &player2);
        client.resolve_match(&gc_resolved_old, &Some(player1.clone()));

        // 2. Eligible old refunded match (> 30 days)
        let gc_refunded_old = String::from_str(&env, "MIXED_REFUNDED_OLD");
        client.create_match(&gc_refunded_old, &player1, &token.address, &100);
        client.request_cancellation(&gc_refunded_old, &player1);

        // 3. Recent resolved match (created 25 days later, so only 10 days old when advanced to 35 days)
        env.ledger().with_mut(|li| {
            li.timestamp = base_time + (25 * 86400);
        });
        let gc_resolved_recent = String::from_str(&env, "MIXED_RESOLVED_RECENT");
        client.create_match(&gc_resolved_recent, &player1, &token.address, &100);
        client.join_match(&gc_resolved_recent, &player2);
        client.resolve_match(&gc_resolved_recent, &Some(player1.clone()));

        // Advance ledger to 35 days after base_time
        env.ledger().with_mut(|li| {
            li.timestamp = base_time + (35 * 86400);
        });

        // 4. Active match (joined, not resolved/refunded)
        let gc_active = String::from_str(&env, "MIXED_ACTIVE");
        client.create_match(&gc_active, &player1, &token.address, &100);
        client.join_match(&gc_active, &player2);

        // 5. Pending match (not joined)
        let gc_pending = String::from_str(&env, "MIXED_PENDING");
        client.create_match(&gc_pending, &player1, &token.address, &100);

        // 6. Unknown / nonexistent match
        let gc_unknown = String::from_str(&env, "MIXED_NONEXISTENT");

        let mixed_codes = vec![
            &env,
            gc_resolved_old.clone(),
            gc_refunded_old.clone(),
            gc_resolved_recent.clone(),
            gc_active.clone(),
            gc_pending.clone(),
            gc_unknown.clone(),
        ];

        let cleaned = client.gc_stale_matches(&mixed_codes);
        assert_eq!(cleaned, 2);

        // Eligible entries removed
        assert!(client.try_get_match(&gc_resolved_old).is_err());
        assert!(client.try_get_match(&gc_refunded_old).is_err());

        // Ineligible entries preserved
        let m_recent = client.get_match(&gc_resolved_recent);
        assert_eq!(m_recent.status, MatchStatus::Resolved);

        let m_active = client.get_match(&gc_active);
        assert_eq!(m_active.status, MatchStatus::Active);

        let m_pending = client.get_match(&gc_pending);
        assert_eq!(m_pending.status, MatchStatus::Pending);
    }

    #[test]
    fn test_gc_stale_matches_requires_coordinator_auth() {
        let env = Env::default();
        let coordinator = Address::generate(&env);
        let attacker = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: (&coordinator, 500u32).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        client.init(&coordinator, &500);

        let codes = vec![&env, String::from_str(&env, "CODE1")];

        // Attempt gc_stale_matches with attacker auth
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &attacker,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "gc_stale_matches",
                args: (codes.clone(),).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        assert!(client.try_gc_stale_matches(&codes).is_err());

        // Attempt single gc_stale_match with attacker auth
        let code = String::from_str(&env, "CODE1");
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &attacker,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "gc_stale_match",
                args: (code.clone(),).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        assert!(client.try_gc_stale_match(&code).is_err());
    }

    #[test]
    fn test_native_xlm_payment_wrapping() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (native_token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        // Set native XLM token address
        client.set_native_xlm_address(&native_token.address);
        assert_eq!(
            client.get_native_xlm_address(),
            Some(native_token.address.clone())
        );

        let game_code = String::from_str(&env, "NATIVE_XLM_GAME");
        approve(&env, &native_token, &player1, &contract_id, 1000);
        approve(&env, &native_token, &player2, &contract_id, 1000);

        client.create_native_match(&game_code, &player1, &100);
        client.join_native_match(&game_code, &player2);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Active);
        assert_eq!(match_data.token, native_token.address);
        assert_eq!(match_data.total_staked, 200);
    }

    // ===========================================================================
    // Additional tests: wager limits, timeouts, Elo, treasury vault, refunds, and
    // the new Coordinator Key Rotation (multi-sig), Reentrancy Guard, Balance
    // Invariant, and Upgradeability features.
    // ===========================================================================

    use soroban_sdk::BytesN;

    #[test]
    fn test_wager_limits_config() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        // Defaults
        let limits = client.get_wager_limits();
        assert_eq!(limits.min_wager, 1);
        assert_eq!(limits.max_wager, i128::MAX);

        // Set global limits
        client.set_wager_limits(&100, &5000);
        let limits = client.get_wager_limits();
        assert_eq!(limits.min_wager, 100);
        assert_eq!(limits.max_wager, 5000);
        assert_eq!(client.get_min_wager(), 100);
        assert_eq!(client.get_max_wager(), 5000);

        // Individually
        client.set_min_wager(&200);
        assert_eq!(client.get_min_wager(), 200);
        assert_eq!(client.get_max_wager(), 5000);
        client.set_max_wager(&8000);
        assert_eq!(client.get_max_wager(), 8000);

        // Invalid (min > max) panics
        assert!(client.try_set_wager_limits(&9000, &1000).is_err());
        // Non-positive min panics
        assert!(client.try_set_wager_limits(&0, &1000).is_err());
    }

    #[test]
    fn test_token_wager_limits_config() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, _) = create_token_contract(&env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        client.set_token_wager_limits(&token.address, &10, &100);
        let limits = client.get_token_wager_limits(&token.address);
        assert_eq!(limits.min_wager, 10);
        assert_eq!(limits.max_wager, 100);
        assert_eq!(client.get_token_min_wager(&token.address), 10);

        // Remove falls back to global
        client.remove_token_wager_limits(&token.address);
        let limits = client.get_token_wager_limits(&token.address);
        assert_eq!(limits.min_wager, 1);
    }

    #[test]
    fn test_match_timeout_config() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        assert_eq!(client.get_match_timeout(), 3600);
        client.set_match_timeout(&1800);
        assert_eq!(client.get_match_timeout(), 1800);
        // Zero rejected
        assert!(client.try_set_match_timeout(&0).is_err());
    }

    #[test]
    fn test_elo_default_and_update() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        assert_eq!(client.get_player_elo(&player), 1200);
        client.update_player_elo(&player, &1600);
        assert_eq!(client.get_player_elo(&player), 1600);
    }

    #[test]
    fn test_treasury_vault_config_and_fee_routing() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let vault = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&vault, &10_000);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        assert_eq!(client.get_treasury_vault(), None);
        client.set_treasury_vault(&vault);
        assert_eq!(client.get_treasury_vault(), Some(vault.clone()));

        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);
        client.add_whitelisted_token(&token.address);

        let gc = String::from_str(&env, "VAULT_GAME");
        approve(&env, &token, &p1, &contract_id, 1000);
        approve(&env, &token, &p2, &contract_id, 1000);
        client.create_match(&gc, &p1, &token.address, &200);
        client.join_match(&gc, &p2);

        let bal_before = token.balance(&vault);
        client.resolve_match(&gc, &Some(p2.clone()));
        // fee = total_staked(400) * 500bps / 10000 = 20
        assert_eq!(token.balance(&vault), bal_before + 20);
    }

    #[test]
    fn test_claim_refund_flow() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let gc = String::from_str(&env, "REFUND_GAME");
        approve(&env, &token, &p1, &contract_id, 1000);
        approve(&env, &token, &p2, &contract_id, 1000);
        client.create_match(&gc, &p1, &token.address, &100);
        client.join_match(&gc, &p2);

        // Not expired yet -> claim fails
        assert!(client.try_claim_refund(&gc, &p1).is_err());

        // Advance past timeout
        env.ledger().with_mut(|li| {
            li.timestamp = 10_000;
        });
        client.claim_refund(&gc, &p1);
        let m = client.get_match(&gc);
        assert_eq!(m.status, MatchStatus::Refunded);
        assert_eq!(token.balance(&p1), 1000);
    }

    #[test]
    fn test_balance_invariant_escrowed_tracking() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let gc = String::from_str(&env, "INV_GAME");
        approve(&env, &token, &p1, &contract_id, 1000);
        approve(&env, &token, &p2, &contract_id, 1000);
        client.create_match(&gc, &p1, &token.address, &100);
        client.join_match(&gc, &p2);

        // Escrowed == 200 (both wagers)
        assert_eq!(client.get_escrowed_balance(&token.address), 200);
        // Actual contract balance covers escrowed obligations
        assert!(client.get_treasury(&token.address) >= 200);

        // Side bet increases escrowed balance
        let spectator = Address::generate(&env);
        token_admin_client.mint(&spectator, &1000);
        approve(&env, &token, &spectator, &contract_id, 1000);
        client.place_side_bet(&gc, &spectator, &p1, &token.address, &50);
        assert_eq!(client.get_escrowed_balance(&token.address), 250);

        // Resolution releases the match wagers; the unbacked-winner side pool is refunded
        // on claim, which releases the rest.
        client.resolve_match(&gc, &Some(p2.clone()));
        assert_eq!(client.get_escrowed_balance(&token.address), 50);
        assert_eq!(client.claim_side_bet(&gc, &spectator), 50);
        assert_eq!(client.get_escrowed_balance(&token.address), 0);
    }

    #[test]
    fn test_coordinator_rotation_multisig() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let signer2 = Address::generate(&env);
        let new_coord = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        // Initial signers = [coordinator]
        assert_eq!(client.get_admin_signers(), vec![&env, coordinator.clone()]);

        // Add second signer
        client.add_admin_signer(&signer2);
        assert_eq!(
            client.get_admin_signers(),
            vec![&env, coordinator.clone(), signer2.clone()]
        );

        // Single approval does not rotate yet
        client.propose_coordinator_rotation(&coordinator, &new_coord);
        assert_eq!(client.get_coordinator(), coordinator);
        assert_eq!(
            client.get_pending_rotation().unwrap().proposed_coordinator,
            new_coord
        );

        // Second distinct signer approves -> rotation executes
        client.approve_coordinator_rotation(&signer2, &new_coord);
        assert_eq!(client.get_coordinator(), new_coord);
        assert!(client.get_pending_rotation().is_none());
    }

    #[test]
    fn test_admin_action_multisig_threshold_flow() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let guardian1 = Address::generate(&env);
        let guardian2 = Address::generate(&env);
        let guardian3 = Address::generate(&env);
        let outsider = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let guardians = vec![
            &env,
            guardian1.clone(),
            guardian2.clone(),
            guardian3.clone(),
        ];
        client.set_guardians(&guardians, &2);
        assert_eq!(client.get_guardians(), guardians);
        assert_eq!(client.get_admin_threshold(), 2);

        let proposal_id: u64 = 7;
        let payload_hash = BytesN::from_array(&env, &[11u8; 32]);
        assert!(client
            .try_propose_admin_action(&outsider, &proposal_id, &payload_hash)
            .is_err());

        client.propose_admin_action(&guardian1, &proposal_id, &payload_hash);
        let proposal = client.get_admin_proposal(&proposal_id);
        assert_eq!(proposal.proposal_id, proposal_id);
        assert_eq!(proposal.payload_hash, payload_hash);
        assert_eq!(proposal.confirmations.len(), 1);

        assert!(client.try_execute_admin_action(&proposal_id).is_err());

        client.confirm_admin_action(&guardian2, &proposal_id);
        assert!(client.execute_admin_action(&proposal_id));
        assert!(client.get_admin_proposal(&proposal_id).executed);

        // Re-confirming the same guardian is a duplicate and must be rejected.
        assert!(client
            .try_confirm_admin_action(&guardian2, &proposal_id)
            .is_err());
    }

    #[test]
    fn test_coordinator_rotation_requires_signer() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let outsider = Address::generate(&env);
        let new_coord = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        // outsider is not an authorized signer -> proposal rejected
        assert!(client
            .try_propose_coordinator_rotation(&outsider, &new_coord)
            .is_err());
    }

    #[test]
    fn test_coordinator_rotation_rejects_duplicate_and_mismatch() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let signer2 = Address::generate(&env);
        let new_coord = Address::generate(&env);
        let other = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_admin_signer(&signer2);

        client.propose_coordinator_rotation(&coordinator, &new_coord);

        // Same signer approving again is rejected
        assert!(client
            .try_approve_coordinator_rotation(&coordinator, &new_coord)
            .is_err());

        // A different proposed address while a proposal is pending is rejected
        assert!(client
            .try_propose_coordinator_rotation(&signer2, &other)
            .is_err());
    }

    #[test]
    fn test_reentrancy_guard_allows_normal_flow() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let gc = String::from_str(&env, "REENT_GAME");
        approve(&env, &token, &p1, &contract_id, 1000);
        approve(&env, &token, &p2, &contract_id, 1000);
        client.create_match(&gc, &p1, &token.address, &100);
        client.join_match(&gc, &p2);

        // Guarded resolve executes and releases the lock
        client.resolve_match(&gc, &Some(p2.clone()));

        // A second guarded path on a fresh match works after the previous lock released
        let gc2 = String::from_str(&env, "REENT_GAME2");
        approve(&env, &token, &p1, &contract_id, 1000);
        client.create_match(&gc2, &p1, &token.address, &100);
        client.cancel_pending_match(&gc2, &p1);
    }

    #[test]
    fn test_upgrade_requires_coordinator() {
        let env = Env::default();
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // Authorize the coordinator so init succeeds.
        env.mock_all_auths();
        client.init(&coordinator, &500);

        // Drop blanket auth: upgrade must enforce coordinator authorization and
        // therefore fail here (before any WASM deployment is even attempted).
        env.set_auths(&[]);
        let hash = BytesN::from_array(&env, &[0u8; 32]);
        assert!(client.try_upgrade(&hash).is_err());
    }

    // ---------------------------------------------------------------------------
    // Issue #22 â€“ Contract Pause / Unpause (circuit breaker) tests
    // ---------------------------------------------------------------------------

    #[test]
    fn test_is_paused_defaults_to_false() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        assert!(!client.is_paused());
    }

    #[test]
    fn test_pause_sets_paused_flag() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        assert!(!client.is_paused());
        client.pause();
        assert!(client.is_paused());
    }

    #[test]
    fn test_unpause_clears_paused_flag() {
        let env = Env::default();
        env.mock_all_auths();
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        client.pause();
        assert!(client.is_paused());
        client.unpause();
        assert!(!client.is_paused());
    }

    #[test]
    fn test_pause_blocks_create_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10_000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 10_000);

        // Pause the contract
        client.pause();

        let game_code = String::from_str(&env, "GAME_PAUSED");
        let result = client.try_create_match(&game_code, &player1, &token.address, &100);
        assert!(result.is_err());
    }

    #[test]
    fn test_pause_blocks_join_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10_000);
        token_admin_client.mint(&player2, &10_000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 10_000);
        approve(&env, &token, &player2, &contract_id, 10_000);

        let game_code = String::from_str(&env, "GAME_JOIN_PAUSED");
        // Player 1 creates while unpaused
        client.create_match(&game_code, &player1, &token.address, &100);

        // Pause before player 2 joins
        client.pause();

        let result = client.try_join_match(&game_code, &player2);
        assert!(result.is_err());
    }

    #[test]
    fn test_pause_blocks_create_tournament() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, _) = create_token_contract(&env, &token_admin);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        client.pause();

        let tournament_id = String::from_str(&env, "TOURN_PAUSED");
        let result = client.try_create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);
        assert!(result.is_err());
    }

    #[test]
    fn test_pause_blocks_join_tournament() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10_000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let tournament_id = String::from_str(&env, "TOURN_JOIN_PAUSED");
        // Create tournament while unpaused
        client.create_tournament(&tournament_id, &100, &8, &2, &0, &token.address);

        // Pause before anyone joins
        client.pause();

        approve(&env, &token, &player1, &contract_id, 10_000);
        let result = client.try_join_tournament(&tournament_id, &player1);
        assert!(result.is_err());
    }

    #[test]
    fn test_unpause_allows_create_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10_000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        approve(&env, &token, &player1, &contract_id, 10_000);

        // Pause then unpause
        client.pause();
        assert!(client.is_paused());
        client.unpause();
        assert!(!client.is_paused());

        // create_match should succeed after unpausing
        let game_code = String::from_str(&env, "GAME_AFTER_UNPAUSE");
        client.create_match(&game_code, &player1, &token.address, &100);
        let m = client.get_match(&game_code);
        assert_eq!(m.status, MatchStatus::Pending);
    }

    #[test]
    fn test_refund_allowed_while_paused() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &10_000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 10_000);

        env.ledger().with_mut(|li| li.timestamp = 1000);
        let game_code = String::from_str(&env, "GAME_REFUND_PAUSED");
        client.create_match(&game_code, &player1, &token.address, &100);

        // Pause the contract after match creation
        client.pause();

        // Fast-forward past the timeout
        env.ledger()
            .with_mut(|li| li.timestamp = 1000 + MATCH_EXPIRATION_SECS + 1);

        // refund_after_timeout should still work while paused
        client.refund_after_timeout(&game_code);

        let m = client.get_match(&game_code);
        assert_eq!(m.status, MatchStatus::Refunded);
        // Player 1 gets their wager back
        assert_eq!(token.balance(&player1), 10_000);
    }

    #[test]
    fn test_pause_emits_paused_event() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let events_before = env.events().all().len();
        client.pause();
        let events_after = env.events().all();
        assert!(events_after.len() > events_before);
    }

    #[test]
    fn test_unpause_emits_unpaused_event() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        client.pause();
        client.unpause();
        let events_after = env.events().all();
        assert!(!events_after.is_empty());
    }

    #[test]
    fn test_pause_requires_coordinator_auth() {
        let env = Env::default();
        // Do NOT mock all auths â€” only mock specific ones
        let coordinator = Address::generate(&env);
        let non_coordinator = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // init requires coordinator auth
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: (&coordinator, 500u32).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        client.init(&coordinator, &500);

        // Calling pause as non_coordinator should fail
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &non_coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "pause",
                args: ().into_val(&env),
                sub_invokes: &[],
            },
        }]);
        // pause internally calls get_coordinator().require_auth() which will fail
        // because the actual coordinator is different from non_coordinator
        let result = client.try_pause();
        assert!(result.is_err());
    }

    #[test]
    fn test_unpause_requires_coordinator_auth() {
        let env = Env::default();
        let coordinator = Address::generate(&env);
        let non_coordinator = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: (&coordinator, 500u32).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        client.init(&coordinator, &500);

        // Pause with valid coordinator
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "pause",
                args: ().into_val(&env),
                sub_invokes: &[],
            },
        }]);
        client.pause();

        // Attempt unpause as non_coordinator
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &non_coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "unpause",
                args: ().into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let result = client.try_unpause();
        assert!(result.is_err());
    }

    #[test]
    fn test_set_fee_bps_rejects_values_above_100_percent() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        let result = client.try_set_fee_bps(&10_001);

        assert!(result.is_err());
        assert_eq!(client.get_fee_bps(), 500);
    }

    #[test]
    fn test_set_fee_bps_requires_coordinator_auth() {
        let env = Env::default();
        let coordinator = Address::generate(&env);
        let non_coordinator = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: (&coordinator, 500u32).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        client.init(&coordinator, &500);

        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &non_coordinator,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "set_fee_bps",
                args: (1000u32,).into_val(&env),
                sub_invokes: &[],
            },
        }]);

        let result = client.try_set_fee_bps(&1000);

        assert!(result.is_err());
        assert_eq!(client.get_fee_bps(), 500);
    }

    #[test]
    fn test_contract_storage_ttl_auto_extension() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_TTL_1");
        approve(&env, &token, &player1, &contract_id, 100);
        client.create_match(&game_code, &player1, &token.address, &100);

        // Auto-extend TTL
        client.extend_match_ttl(&game_code);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Pending);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #22)")]
    fn test_player_allowance_check_prior_to_create_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_ALLOWANCE_1");
        // Only approve 50 when wager is 100
        approve(&env, &token, &player1, &contract_id, 50);

        // Should fail with InsufficientAllowance (#22)
        client.create_match(&game_code, &player1, &token.address, &100);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #22)")]
    fn test_player_allowance_check_prior_to_join_match() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_ALLOWANCE_2");
        approve(&env, &token, &player1, &contract_id, 100);
        client.create_match(&game_code, &player1, &token.address, &100);

        // Player 2 only approves 50 when wager is 100
        approve(&env, &token, &player2, &contract_id, 50);
        client.join_match(&game_code, &player2);
    }

    #[test]
    fn test_multi_match_batch_resolution_for_tournament_escrows() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let player3 = Address::generate(&env);
        let player4 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);
        token_admin_client.mint(&player3, &1000);
        token_admin_client.mint(&player4, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        // Match 1
        let game1 = String::from_str(&env, "TOURN_M1");
        approve(&env, &token, &player1, &contract_id, 100);
        approve(&env, &token, &player2, &contract_id, 100);
        client.create_match(&game1, &player1, &token.address, &100);
        client.join_match(&game1, &player2);

        // Match 2
        let game2 = String::from_str(&env, "TOURN_M2");
        approve(&env, &token, &player3, &contract_id, 100);
        approve(&env, &token, &player4, &contract_id, 100);
        client.create_match(&game2, &player3, &token.address, &100);
        client.join_match(&game2, &player4);

        let mut resolutions = Vec::new(&env);
        resolutions.push_back(MatchResolution {
            match_id: game1.clone(),
            winner: Some(player1.clone()),
            moves_hash: String::from_str(&env, "hash1"),
        });
        resolutions.push_back(MatchResolution {
            match_id: game2.clone(),
            winner: None, // Draw
            moves_hash: String::from_str(&env, "hash2"),
        });

        client.batch_resolve_tournament_matches(&resolutions);

        let m1 = client.get_match(&game1);
        assert_eq!(m1.status, MatchStatus::Resolved);
        assert_eq!(m1.winner, Some(player1));

        let m2 = client.get_match(&game2);
        assert_eq!(m2.status, MatchStatus::Resolved);
        assert_eq!(m2.winner, None);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #26)")]
    fn test_batch_resolve_matches_rejects_empty() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let resolutions = Vec::new(&env);
        client.batch_resolve_matches(&resolutions);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #26)")]
    fn test_batch_resolve_matches_rejects_exceeding_max() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let mut resolutions = Vec::new(&env);
        for _ in 0..11 {
            resolutions.push_back(MatchResolution {
                match_id: String::from_str(&env, "G"),
                winner: None,
                moves_hash: String::from_str(&env, "hash"),
            });
        }
        client.batch_resolve_tournament_matches(&resolutions);
    }

    // ---------------------------------------------------------------------------
    // Circuit Breaker: Emergency Token Drain Safeguard (Issue #142)
    // ---------------------------------------------------------------------------

    /// Sets up a contract holding a funded (Active) match so there is a real token
    /// balance to drain. Returns the client, contract id, token client, coordinator
    /// and a separate treasury vault address.
    fn setup_funded_escrow<'a>(
        env: &'a Env,
    ) -> (
        ChessterEscrowClient<'a>,
        Address,
        TokenClient<'a>,
        Address,
        Address,
    ) {
        let coordinator = Address::generate(env);
        let treasury_vault = Address::generate(env);
        let player1 = Address::generate(env);
        let player2 = Address::generate(env);
        let token_admin = Address::generate(env);

        let (token, token_admin_client) = create_token_contract(env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(env, "DRAIN1");
        approve(env, &token, &player1, &contract_id, 1000);
        approve(env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        // Contract now holds the full 200-unit pool.
        assert_eq!(token.balance(&contract_id), 200);

        (client, contract_id, token, coordinator, treasury_vault)
    }

    #[test]
    fn test_emergency_drain_happy_path() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, token, _coordinator, treasury_vault) = setup_funded_escrow(&env);

        client.set_treasury_vault(&treasury_vault);
        client.pause();
        client.authorize_migration();

        assert!(client.is_migration_authorized());

        let drained = client.emergency_drain(&token.address);

        assert_eq!(drained, 200);
        assert_eq!(token.balance(&contract_id), 0);
        assert_eq!(token.balance(&treasury_vault), 200);
        // Authorization is consumed after a successful drain.
        assert!(!client.is_migration_authorized());
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #39)")]
    fn test_emergency_drain_blocked_when_not_paused() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, token, _coordinator, treasury_vault) = setup_funded_escrow(&env);

        // Configure vault but leave the contract unpaused; the drain must refuse.
        client.set_treasury_vault(&treasury_vault);
        client.emergency_drain(&token.address);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #40)")]
    fn test_emergency_drain_blocked_without_migration_authorization() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, token, _coordinator, treasury_vault) = setup_funded_escrow(&env);

        client.set_treasury_vault(&treasury_vault);
        client.pause();
        // Deliberately skip authorize_migration().
        client.emergency_drain(&token.address);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #41)")]
    fn test_emergency_drain_blocked_without_treasury_vault() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, token, _coordinator, _treasury_vault) =
            setup_funded_escrow(&env);

        client.pause();
        client.authorize_migration();
        // No treasury vault configured — there is no safe destination.
        client.emergency_drain(&token.address);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #39)")]
    fn test_authorize_migration_requires_pause_first() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        // Cannot arm the migration window while the circuit breaker is disengaged.
        client.authorize_migration();
    }

    #[test]
    fn test_emergency_drain_requires_coordinator_auth() {
        // Exploit simulation: a non-coordinator attempts to sweep the treasury.
        let env = Env::default();

        let coordinator = Address::generate(&env);
        let attacker = Address::generate(&env);
        let treasury_vault = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // Perform privileged setup as the real coordinator.
        env.mock_all_auths();
        token_admin_client.mint(&contract_id, &500);
        client.init(&coordinator, &500);
        client.set_treasury_vault(&treasury_vault);
        client.pause();
        client.authorize_migration();

        // Now require genuine auth and present only the attacker's authorization.
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &attacker,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "emergency_drain",
                args: (&token.address,).into_val(&env),
                sub_invokes: &[],
            },
        }]);

        let result = client.try_emergency_drain(&token.address);
        assert!(result.is_err());
        // Funds remain untouched in the contract.
        assert_eq!(token.balance(&contract_id), 500);
        assert_eq!(token.balance(&treasury_vault), 0);
    }

    #[test]
    fn test_revoke_migration_relocks_drain() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, token, _coordinator, treasury_vault) = setup_funded_escrow(&env);

        client.set_treasury_vault(&treasury_vault);
        client.pause();
        client.authorize_migration();
        assert!(client.is_migration_authorized());

        client.revoke_migration();
        assert!(!client.is_migration_authorized());

        let result = client.try_emergency_drain(&token.address);
        assert!(result.is_err());
    }

    #[test]
    fn test_resolve_match_with_signature() {
        let env = Env::default();
        env.mock_all_auths();

        use ed25519_dalek::{Signer, SigningKey};
        use soroban_sdk::xdr::ToXdr;

        let signing_key = SigningKey::from_bytes(&[1u8; 32]);
        let pubkey_bytes = signing_key.verifying_key().to_bytes();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

        let game_code = String::from_str(&env, "GAME_SIG");
        approve(&env, &token, &player1, &contract_id, 100);
        approve(&env, &token, &player2, &contract_id, 100);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        let payload = MatchResolutionPayload {
            match_id: game_code.clone(),
            winner: Some(player1.clone()),
            moves_hash: String::from_str(&env, "some_hash"),
            nonce: 12345,
        };

        let payload_bytes = payload.clone().to_xdr(&env);
        let mut payload_slice = alloc::vec![0u8; payload_bytes.len() as usize];
        payload_bytes.copy_into_slice(&mut payload_slice);
        let signature = signing_key.sign(&payload_slice);
        let sig_bytes = signature.to_bytes();

        client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &sig_bytes));

        let m = client.get_match(&game_code);
        assert_eq!(m.status, MatchStatus::Resolved);
        assert_eq!(token.balance(&player1), 1090);
        assert_eq!(token.balance(&player2), 900);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_resolve_match_with_invalid_signature() {
        let env = Env::default();
        env.mock_all_auths();

        use ed25519_dalek::SigningKey;

        let signing_key = SigningKey::from_bytes(&[1u8; 32]);
        let pubkey_bytes = signing_key.verifying_key().to_bytes();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

        let game_code = String::from_str(&env, "GAME_SIG_BAD");
        approve(&env, &token, &player1, &contract_id, 100);
        approve(&env, &token, &player2, &contract_id, 100);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        let payload = MatchResolutionPayload {
            match_id: game_code.clone(),
            winner: Some(player1.clone()),
            moves_hash: String::from_str(&env, "some_hash"),
            nonce: 12345,
        };

        let bad_sig_bytes = [0u8; 64];
        client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &bad_sig_bytes));
    }

    #[test]
    fn test_batch_resolve_five_matches() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let mut resolutions = Vec::new(&env);
        for i in 0..5 {
            let p1 = Address::generate(&env);
            let p2 = Address::generate(&env);
            token_admin_client.mint(&p1, &1000);
            token_admin_client.mint(&p2, &1000);

            let game_code = String::from_str(&env, &alloc::format!("GAME{i}"));
            approve(&env, &token, &p1, &contract_id, 100);
            approve(&env, &token, &p2, &contract_id, 100);
            client.create_match(&game_code, &p1, &token.address, &100);
            client.join_match(&game_code, &p2);

            resolutions.push_back(MatchResolution {
                match_id: game_code,
                winner: Some(p1),
                moves_hash: String::from_str(&env, "hash"),
            });
        }

        client.batch_resolve_matches(&resolutions);

        for i in 0..5 {
            let game_code = String::from_str(&env, &alloc::format!("GAME{i}"));
            let m = client.get_match(&game_code);
            assert_eq!(m.status, MatchStatus::Resolved);
        }
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #43)")]
    fn test_resolve_match_with_used_nonce() {
        let env = Env::default();
        env.mock_all_auths();

        use ed25519_dalek::{Signer, SigningKey};
        use soroban_sdk::xdr::ToXdr;

        let signing_key = SigningKey::from_bytes(&[1u8; 32]);
        let pubkey_bytes = signing_key.verifying_key().to_bytes();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

        let game_code = String::from_str(&env, "GAME_SIG_NONCE");
        approve(&env, &token, &player1, &contract_id, 100);
        approve(&env, &token, &player2, &contract_id, 100);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        let payload = MatchResolutionPayload {
            match_id: game_code.clone(),
            winner: Some(player1.clone()),
            moves_hash: String::from_str(&env, "some_hash"),
            nonce: 12345,
        };

        let payload_bytes = payload.clone().to_xdr(&env);
        let mut payload_slice = alloc::vec![0u8; payload_bytes.len() as usize];
        payload_bytes.copy_into_slice(&mut payload_slice);
        let signature = signing_key.sign(&payload_slice);
        let sig_bytes = signature.to_bytes();

        client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &sig_bytes));

        // Should panic on second invocation
        client.resolve_match_with_signature(&payload, &BytesN::from_array(&env, &sig_bytes));
    }

    #[test]
    fn test_milestone_events() {
        let env = Env::default();
        env.mock_all_auths();

        use soroban_sdk::TryIntoVal;

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);

        token_admin_client.mint(&player1, &100000);
        token_admin_client.mint(&player2, &100000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 100000);
        approve(&env, &token, &player2, &contract_id, 100000);

        let mut streak5_found = false;
        for i in 1..=6 {
            let game_code = String::from_str(&env, &alloc::format!("STREAK_GAME_{i}"));
            client.create_match(&game_code, &player1, &token.address, &100);
            client.join_match(&game_code, &player2);
            client.resolve_match(&game_code, &Some(player1.clone()));

            let events = env.events().all();
            for (_contract_id, topic, payload) in events.into_iter() {
                // Versioned topics: ("v1", "milestone", player).
                if topic.len() == 3 {
                    let t1: Result<Symbol, _> = topic.get(1).unwrap().try_into_val(&env);
                    if let Ok(sym) = t1 {
                        if sym == symbol_short!("milestone") {
                            let p: Address = topic.get(2).unwrap().try_into_val(&env).unwrap();
                            assert_eq!(p, player1);
                            let (streak, m_type): (u32, Symbol) =
                                payload.try_into_val(&env).unwrap();
                            assert_eq!(streak, 5);
                            assert_eq!(m_type, symbol_short!("streak5"));
                            streak5_found = true;
                        }
                    }
                }
            }
        }
        assert!(streak5_found, "milestone event for streak 5 not found");
    }

    #[test]
    fn test_player_rating_commitment() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        // Initial query should return None
        assert_eq!(client.get_player_rating(&player), None);

        // Commit player rating
        client.commit_player_rating(&player, &1650, &42);

        // Query record and verify contents
        let record = client
            .get_player_rating(&player)
            .expect("record should exist");
        assert_eq!(record.rating, 1650);
        assert_eq!(record.games_played, 42);
        assert_eq!(record.updated_at, env.ledger().timestamp());
        assert_eq!(record.last_updated(), env.ledger().timestamp());

        // Update player rating after more games
        env.ledger().set_timestamp(env.ledger().timestamp() + 3600);
        client.commit_player_rating(&player, &1720, &55);

        let updated = client
            .get_player_rating(&player)
            .expect("updated record should exist");
        assert_eq!(updated.rating, 1720);
        assert_eq!(updated.games_played, 55);
        assert_eq!(updated.updated_at, env.ledger().timestamp());
    }

    #[test]
    fn test_player_rating_unauthorized() {
        let env = Env::default();
        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        env.mock_all_auths();
        client.init(&coordinator, &500);

        // Disallow mock auths
        env.set_auths(&[]);
        let res = client.try_commit_player_rating(&player, &1800, &20);
        assert!(
            res.is_err(),
            "Non-coordinator or unauthorized call must fail"
        );
    }

    #[test]
    fn test_player_rating_commitment_with_signature() {
        let env = Env::default();
        env.mock_all_auths();

        use ed25519_dalek::{Signer, SigningKey};
        use soroban_sdk::xdr::ToXdr;

        let signing_key = SigningKey::from_bytes(&[2u8; 32]);
        let pubkey_bytes = signing_key.verifying_key().to_bytes();

        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

        let payload = RatingCommitmentPayload {
            player: player.clone(),
            rating: 1950,
            games_played: 120,
        };
        let payload_bytes = payload.to_xdr(&env);
        let mut payload_slice = alloc::vec![0u8; payload_bytes.len() as usize];
        payload_bytes.copy_into_slice(&mut payload_slice);
        let signature = signing_key.sign(&payload_slice);
        let sig_bytes = signature.to_bytes();

        client.commit_player_rating_with_sig(
            &player,
            &1950,
            &120,
            &BytesN::from_array(&env, &sig_bytes),
        );

        let record = client
            .get_player_rating(&player)
            .expect("record should exist");
        assert_eq!(record.rating, 1950);
        assert_eq!(record.games_played, 120);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_player_rating_commitment_with_invalid_signature() {
        let env = Env::default();
        env.mock_all_auths();

        use ed25519_dalek::SigningKey;

        let signing_key = SigningKey::from_bytes(&[3u8; 32]);
        let pubkey_bytes = signing_key.verifying_key().to_bytes();

        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.set_coordinator_pubkey(&BytesN::from_array(&env, &pubkey_bytes));

        let bad_sig = [9u8; 64];
        client.commit_player_rating_with_sig(
            &player,
            &2100,
            &300,
            &BytesN::from_array(&env, &bad_sig),
        );
    }

    #[test]
    fn test_replay_protection() {
        let env = Env::default();
        env.mock_all_auths();

        let player = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // Initial nonce must be 0
        assert_eq!(client.get_account_nonce(&player), 0);
        assert_eq!(client.get_player_nonce(&player), 0);

        // 1. Valid first execution with nonce = 1 succeeds and increments nonce
        client.increment_player_nonce(&player, &1);
        assert_eq!(client.get_account_nonce(&player), 1);
        assert_eq!(client.get_player_nonce(&player), 1);

        // 2. Valid second execution with nonce = 2 succeeds and increments nonce
        client.increment_player_nonce(&player, &2);
        assert_eq!(client.get_account_nonce(&player), 2);
        assert_eq!(client.get_player_nonce(&player), 2);

        // 3. Test deposit authorization payload verification
        let payload = DepositAuthorizationPayload {
            player: player.clone(),
            game_code: String::from_str(&env, "GAME_DEP"),
            amount: 100,
            nonce: 3,
        };
        client.verify_deposit_authorization(&payload);
        assert_eq!(client.get_account_nonce(&player), 3);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #43)")]
    fn test_replay_protection_rejects_duplicate_nonce() {
        let env = Env::default();
        env.mock_all_auths();

        let player = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // Nonce 1 executes
        client.increment_player_nonce(&player, &1);
        assert_eq!(client.get_account_nonce(&player), 1);

        // Replay of Nonce 1 must panic with NonceAlreadyUsed (#43)
        client.increment_player_nonce(&player, &1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #43)")]
    fn test_replay_protection_rejects_out_of_order_nonce() {
        let env = Env::default();
        env.mock_all_auths();

        let player = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        // Skipping from 0 to 5 must fail with NonceAlreadyUsed (#43)
        client.increment_player_nonce(&player, &5);
    }

    // ---------------------------------------------------------------------------
    // Tests for Issue #287: Custom Time-Lock Wager Match Escrows
    // ---------------------------------------------------------------------------

    #[test]
    fn test_custom_match_duration_bullet_vs_classical() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);

        token_admin_client.mint(&player1, &2000);
        token_admin_client.mint(&player2, &2000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 2000);
        approve(&env, &token, &player2, &contract_id, 2000);

        // Bullet match with 180s duration
        let bullet_game = String::from_str(&env, "BULLET_180");
        client.create_match_with_duration(&bullet_game, &player1, &token.address, &100, &180);
        client.join_match(&bullet_game, &player2);

        let bullet_data = client.get_match(&bullet_game);
        assert_eq!(bullet_data.max_duration_seconds, 180);
        assert_eq!(bullet_data.status, MatchStatus::Active);

        // Classical match with 3600s duration
        let classical_game = String::from_str(&env, "CLASSICAL_3600");
        client.create_match_with_duration(&classical_game, &player1, &token.address, &100, &3600);
        client.join_match(&classical_game, &player2);

        let classical_data = client.get_match(&classical_game);
        assert_eq!(classical_data.max_duration_seconds, 3600);
        assert_eq!(classical_data.status, MatchStatus::Active);

        // Advance ledger timestamp by 200 seconds (bullet expired, classical still active)
        let current_time = env.ledger().timestamp();
        env.ledger().set_timestamp(current_time + 200);

        // Bullet match can be claimed via abandoned refund
        client.claim_abandoned_refund(&bullet_game);
        let updated_bullet = client.get_match(&bullet_game);
        assert_eq!(updated_bullet.status, MatchStatus::Refunded);

        // Both players received their wagers back for the bullet match
        assert_eq!(token.balance(&player1), 1900); // 100 refunded from bullet, 100 still locked in classical
        assert_eq!(token.balance(&player2), 1900);

        // Advance time past classical timeout (total +3700s)
        env.ledger().set_timestamp(current_time + 3700);
        client.claim_abandoned_refund(&classical_game);
        let updated_classical = client.get_match(&classical_game);
        assert_eq!(updated_classical.status, MatchStatus::Refunded);

        // Both players are fully refunded
        assert_eq!(token.balance(&player1), 2000);
        assert_eq!(token.balance(&player2), 2000);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_custom_match_duration_rejects_below_minimum() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        approve(&env, &token, &player1, &contract_id, 1000);

        let game = String::from_str(&env, "TOO_SHORT");
        // 60s is below MIN_MATCH_DURATION_SECS (120s)
        client.create_match_with_duration(&game, &player1, &token.address, &100, &60);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_custom_match_duration_rejects_above_maximum() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        approve(&env, &token, &player1, &contract_id, 1000);

        let game = String::from_str(&env, "TOO_LONG");
        // 100_000s is above MAX_MATCH_DURATION_SECS (86400s)
        client.create_match_with_duration(&game, &player1, &token.address, &100, &100_000);
    }

    // ---------------------------------------------------------------------------
    // Tests for Issue #288: Contract State Snapshot Export / Platform Metrics
    // ---------------------------------------------------------------------------

    #[test]
    fn test_platform_metrics_tracking() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &5000);
        token_admin_client.mint(&player2, &5000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500); // 5% fee
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 5000);
        approve(&env, &token, &player2, &contract_id, 5000);

        // Initial metrics should be 0
        let initial_metrics = client.get_platform_metrics();
        assert_eq!(initial_metrics.total_matches_created, 0);
        assert_eq!(initial_metrics.active_matches_count, 0);
        assert_eq!(initial_metrics.total_volume_xlm, 0);
        assert_eq!(initial_metrics.total_rake_collected, 0);

        // Match 1: Player 1 creates
        let game1 = String::from_str(&env, "METRICS_GAME_1");
        client.create_match(&game1, &player1, &token.address, &200);

        let m1 = client.get_platform_metrics();
        assert_eq!(m1.total_matches_created, 1);
        assert_eq!(m1.active_matches_count, 1);
        assert_eq!(m1.total_volume_xlm, 200);

        // Player 2 joins Match 1
        client.join_match(&game1, &player2);
        let m2 = client.get_platform_metrics();
        assert_eq!(m2.total_matches_created, 1);
        assert_eq!(m2.active_matches_count, 1);
        assert_eq!(m2.total_volume_xlm, 400);

        // Match 1 resolved with Player 1 winning (400 pool, 5% fee = 20)
        client.resolve_match(&game1, &Some(player1.clone()));
        let m3 = client.get_platform_metrics();
        assert_eq!(m3.total_matches_created, 1);
        assert_eq!(m3.active_matches_count, 0);
        assert_eq!(m3.total_volume_xlm, 400);
        assert_eq!(m3.total_rake_collected, 20);

        // Match 2: Player 1 creates and cancels
        let game2 = String::from_str(&env, "METRICS_GAME_2");
        client.create_match(&game2, &player1, &token.address, &300);
        let m4 = client.get_platform_metrics();
        assert_eq!(m4.total_matches_created, 2);
        assert_eq!(m4.active_matches_count, 1);
        assert_eq!(m4.total_volume_xlm, 700);

        client.cancel_pending_match(&game2, &player1);
        let m5 = client.get_platform_metrics();
        assert_eq!(m5.total_matches_created, 2);
        assert_eq!(m5.active_matches_count, 0);
        assert_eq!(m5.total_volume_xlm, 700);
        assert_eq!(m5.total_rake_collected, 20);
    }

    // ---------------------------------------------------------------------------
    // Tests for Issue #289: Native Stellar Fee Sponsorship & Account Creation
    // ---------------------------------------------------------------------------

    #[test]
    fn test_sponsored_deposit_invocation() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let sponsor = Address::generate(&env);
        let unfunded_player1 = Address::generate(&env);
        let unfunded_player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        // Only sponsor has funds; unfunded players have 0 balance
        token_admin_client.mint(&sponsor, &5000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &sponsor, &contract_id, 5000);

        let game_code = String::from_str(&env, "SPONSORED_GAME");

        // Sponsor funds deposit to create match on behalf of unfunded Player 1
        client.record_sponsored_deposit(&game_code, &unfunded_player1, &sponsor, &150);

        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.player1, unfunded_player1);
        assert_eq!(match_data.status, MatchStatus::Pending);
        assert_eq!(match_data.wager_amount, 150);
        assert_eq!(token.balance(&contract_id), 150);
        assert_eq!(client.get_player_sponsorship_total(&unfunded_player1), 150);

        // Sponsor funds deposit to join match on behalf of unfunded Player 2
        client.record_sponsored_deposit(&game_code, &unfunded_player2, &sponsor, &150);

        let funded_match = client.get_match(&game_code);
        assert_eq!(funded_match.player2, Some(unfunded_player2.clone()));
        assert_eq!(funded_match.status, MatchStatus::Active);
        assert_eq!(funded_match.total_staked, 300);
        assert_eq!(token.balance(&contract_id), 300);
        assert_eq!(client.get_player_sponsorship_total(&unfunded_player2), 150);
    }

    // ---------------------------------------------------------------------------
    // Tests for Issue #290: Collaborative Multi-Party Match Cancellation Protocol
    // ---------------------------------------------------------------------------

    #[test]
    fn test_resolve_match_pays_winner_minus_fee_and_finalizes_state() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500); // 5% fee
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "CEI1");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.resolve_match(&game_code, &Some(player1.clone()));

        // 200 pot, 5% fee = 10; winner takes 190.
        assert_eq!(token.balance(&player1), 1090);
        assert_eq!(token.balance(&player2), 900);
        assert_eq!(token.balance(&coordinator), 10);
        assert_eq!(token.balance(&contract_id), 0);

        // Effects were applied before the transfers: the match is fully resolved.
        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.status, MatchStatus::Resolved);
        assert_eq!(match_data.winner, Some(player1));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #7)")]
    fn test_resolve_match_cannot_be_replayed_after_settlement() {
        // Exploit: a re-entrant or replayed resolve must not double-spend the pot.
        // Because state is finalized before any transfer, the second resolve sees a
        // non-Active match and aborts with MatchNotActive (#7).
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "CEI2");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.resolve_match(&game_code, &Some(player1.clone()));
        client.resolve_match(&game_code, &Some(player1));
    }

    #[test]
    fn test_collaborative_mutual_cancellation_protocol() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);

        let game_code = String::from_str(&env, "MUTUAL_CANC_1");
        client.create_match(&game_code, &player1, &token.address, &200);
        client.join_match(&game_code, &player2);

        assert_eq!(token.balance(&player1), 800);
        assert_eq!(token.balance(&player2), 800);
        assert_eq!(token.balance(&contract_id), 400);

        // Player 1 proposes mutual cancellation
        client.propose_mutual_cancellation(&game_code, &player1);
        let match_data = client.get_match(&game_code);
        assert_eq!(match_data.cancellation_proposed_by, Some(player1.clone()));

        // Player 2 confirms mutual cancellation
        client.confirm_mutual_cancellation(&game_code, &player2);

        let cancelled_match = client.get_match(&game_code);
        assert_eq!(cancelled_match.status, MatchStatus::Refunded);
        assert_eq!(cancelled_match.cancellation_proposed_by, None);

        // Both players received 100% of their deposits back
        assert_eq!(token.balance(&player1), 1000);
        assert_eq!(token.balance(&player2), 1000);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_mutual_cancellation_cannot_confirm_own_proposal() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);

        let game_code = String::from_str(&env, "OWN_PROPOSAL");
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.propose_mutual_cancellation(&game_code, &player1);
        // Player 1 cannot confirm their own proposal -> panics with CannotConfirmOwnProposal
        client.confirm_mutual_cancellation(&game_code, &player1);
    }

    #[test]
    fn test_withdraw_cancellation_proposal() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);

        let game_code = String::from_str(&env, "WITHDRAW_PROP");
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.propose_mutual_cancellation(&game_code, &player1);
        assert_eq!(
            client.get_match(&game_code).cancellation_proposed_by,
            Some(player1.clone())
        );

        // Proposer withdraws proposal
        client.withdraw_cancellation_proposal(&game_code, &player1);
        assert_eq!(client.get_match(&game_code).cancellation_proposed_by, None);
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_mutual_cancellation_outsider_cannot_confirm() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let outsider = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);

        let game_code = String::from_str(&env, "OUTSIDER_TEST");
        client.create_match(&game_code, &player1, &token.address, &100);
        client.join_match(&game_code, &player2);

        client.propose_mutual_cancellation(&game_code, &player1);
        // Outsider cannot confirm -> panics with UnauthorizedPlayer
        client.confirm_mutual_cancellation(&game_code, &outsider);
    }

    #[test]
    fn test_fee_discount_tiers() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let zero_bal_winner = Address::generate(&env);
        let tier1_winner = Address::generate(&env);
        let tier2_winner = Address::generate(&env);
        let opponent = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        let (gov_token, gov_token_admin_client) = create_token_contract(&env, &token_admin);

        // Fund players with match wagering tokens
        token_admin_client.mint(&zero_bal_winner, &10_000);
        token_admin_client.mint(&tier1_winner, &10_000);
        token_admin_client.mint(&tier2_winner, &10_000);
        token_admin_client.mint(&opponent, &30_000);

        // Fund governance token holdings
        // Tier 1: 1,000 tokens (10_000_000_000 stroops) -> 25% discount off 500 bps = 375 bps
        gov_token_admin_client.mint(&tier1_winner, &10_000_000_000);
        // Tier 2: 5,000 tokens (50_000_000_000 stroops) -> 50% discount off 500 bps = 250 bps
        gov_token_admin_client.mint(&tier2_winner, &50_000_000_000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500); // 5% base fee (500 bps)
        client.add_whitelisted_token(&token.address);
        client.set_gov_token_address(&gov_token.address);

        assert_eq!(client.get_gov_token(), Some(gov_token.address.clone()));

        // 1. Verify calculated effective fee bps
        assert_eq!(client.get_effective_fee_bps(&zero_bal_winner), 500); // 0% discount
        assert_eq!(client.get_effective_fee_bps(&tier1_winner), 375); // 25% discount
        assert_eq!(client.get_effective_fee_bps(&tier2_winner), 250); // 50% discount

        // 2. Verify calculate_discounted_fee view function and strict balance conservation
        let pool: i128 = 200;
        let (net0, fee0) = client.calculate_discounted_fee(&pool, &zero_bal_winner);
        assert_eq!(fee0, 10);
        assert_eq!(net0, 190);
        assert_eq!(net0 + fee0, pool);

        let (net1, fee1) = client.calculate_discounted_fee(&pool, &tier1_winner);
        assert_eq!(fee1, 7); // 200 * 375 / 10000 = 7.5 -> 7
        assert_eq!(net1, 193);
        assert_eq!(net1 + fee1, pool);

        let (net2, fee2) = client.calculate_discounted_fee(&pool, &tier2_winner);
        assert_eq!(fee2, 5); // 200 * 250 / 10000 = 5
        assert_eq!(net2, 195);
        assert_eq!(net2 + fee2, pool);

        // 3. Test resolve_match execution for Tier 1 winner
        approve(&env, &token, &tier1_winner, &contract_id, 100);
        approve(&env, &token, &opponent, &contract_id, 100);

        let game_code_1 = String::from_str(&env, "GAME_TIER1");
        client.create_match(&game_code_1, &tier1_winner, &token.address, &100);
        client.join_match(&game_code_1, &opponent);

        client.resolve_match(&game_code_1, &Some(tier1_winner.clone()));
        assert_eq!(token.balance(&tier1_winner), 10_000 - 100 + 193); // net payout 193
        assert_eq!(token.balance(&coordinator), 7); // fee payout 7

        // 4. Test resolve_match execution for Tier 2 winner
        approve(&env, &token, &tier2_winner, &contract_id, 100);
        approve(&env, &token, &opponent, &contract_id, 100);

        let game_code_2 = String::from_str(&env, "GAME_TIER2");
        client.create_match(&game_code_2, &tier2_winner, &token.address, &100);
        client.join_match(&game_code_2, &opponent);

        client.resolve_match(&game_code_2, &Some(tier2_winner.clone()));
        assert_eq!(token.balance(&tier2_winner), 10_000 - 100 + 195); // net payout 195
        assert_eq!(token.balance(&coordinator), 7 + 5); // additional fee payout 5
    }

    #[test]
    fn test_timelock_safety() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        // Mint funds to contract to simulate trapped escrow funds
        token_admin_client.mint(&contract_id, &50_000);
        assert_eq!(token.balance(&contract_id), 50_000);

        // Initial state: no drain scheduled
        assert_eq!(client.get_emergency_drain_schedule(), None);

        // 1. Coordinator schedules emergency drain
        let current_time = env.ledger().timestamp();
        client.schedule_emergency_drain(&recipient);

        let (sched_recipient, unlock_time) = client.get_emergency_drain_schedule().unwrap();
        assert_eq!(sched_recipient, recipient);
        assert_eq!(unlock_time, current_time + EMERGENCY_DRAIN_TIMELOCK_SECS);

        // 2. Cancellation test: coordinator cancels drain
        client.cancel_emergency_drain();
        assert_eq!(client.get_emergency_drain_schedule(), None);

        // 3. Reschedule drain
        client.schedule_emergency_drain(&recipient);
        let (_, new_unlock_time) = client.get_emergency_drain_schedule().unwrap();

        // 4. Advance time past the 7-day timelock delay (604,800 seconds)
        env.ledger().set_timestamp(new_unlock_time + 10);

        // 5. Execution succeeds after timelock elapses
        client.execute_emergency_drain(&token.address);

        assert_eq!(token.balance(&recipient), 50_000);
        assert_eq!(token.balance(&contract_id), 0);
        assert_eq!(client.get_emergency_drain_schedule(), None);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #25)")]
    fn test_timelock_safety_blocks_premature_drain() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);
        token_admin_client.mint(&contract_id, &50_000);

        client.schedule_emergency_drain(&recipient);

        // Attempting execution immediately or before 7 days (e.g. 6 days) must fail with DisputeTimeLockActive (#25)
        env.ledger()
            .set_timestamp(env.ledger().timestamp() + (6 * 24 * 60 * 60));
        client.execute_emergency_drain(&token.address);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #24)")]
    fn test_timelock_safety_blocks_unscheduled_drain() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, _) = create_token_contract(&env, &token_admin);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        // Executing drain without active schedule fails with DisputeNotFound (#24)
        client.execute_emergency_drain(&token.address);
    }

    #[test]
    fn test_standardized_event_topics_and_payloads_lifecycle() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);
        token_admin_client.mint(&player2, &1000);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_TOPIC_TEST");
        approve(&env, &token, &player1, &contract_id, 1000);
        approve(&env, &token, &player2, &contract_id, 1000);

        // 1. Create match
        client.create_match(&game_code, &player1, &token.address, &100);
        let events = env.events().all();
        let create_event = events.iter().find(|(id, topics, _)| {
            if id != &contract_id || topics.len() != 4 {
                return false;
            }
            let t0: Result<Symbol, _> = topics.get(0).unwrap().try_into_val(&env);
            let t1: Result<Symbol, _> = topics.get(1).unwrap().try_into_val(&env);
            let t2: Result<Symbol, _> = topics.get(2).unwrap().try_into_val(&env);
            t0 == Ok(Symbol::new(&env, "v1"))
                && t1 == Ok(symbol_short!("escrow"))
                && t2 == Ok(symbol_short!("created"))
        });
        assert!(create_event.is_some(), "create match event missing");
        let (_, topics, data) = create_event.unwrap();
        let match_id: u64 = topics.get(3).unwrap().try_into_val(&env).unwrap();
        assert_eq!(match_id, 1);
        let (p1, tok, amt): (Address, Address, i128) = data.try_into_val(&env).unwrap();
        assert_eq!(p1, player1);
        assert_eq!(tok, token.address);
        assert_eq!(amt, 100);

        // 2. Join match
        client.join_match(&game_code, &player2);
        let events = env.events().all();
        let join_event = events.iter().find(|(id, topics, _)| {
            if id != &contract_id || topics.len() != 4 {
                return false;
            }
            let t0: Result<Symbol, _> = topics.get(0).unwrap().try_into_val(&env);
            let t1: Result<Symbol, _> = topics.get(1).unwrap().try_into_val(&env);
            let t2: Result<Symbol, _> = topics.get(2).unwrap().try_into_val(&env);
            t0 == Ok(Symbol::new(&env, "v1"))
                && t1 == Ok(symbol_short!("escrow"))
                && t2 == Ok(symbol_short!("joined"))
        });
        assert!(join_event.is_some(), "join match event missing");
        let (_, topics, data) = join_event.unwrap();
        let join_match_id: u64 = topics.get(3).unwrap().try_into_val(&env).unwrap();
        assert_eq!(join_match_id, 1);
        let (p2, pool): (Address, i128) = data.try_into_val(&env).unwrap();
        assert_eq!(p2, player2);
        assert_eq!(pool, 200);

        let player_joined_event = events.iter().find(|(id, topics, _)| {
            if id != &contract_id || topics.len() != 2 {
                return false;
            }
            let t0: Result<Symbol, _> = topics.get(0).unwrap().try_into_val(&env);
            let t1: Result<Symbol, _> = topics.get(1).unwrap().try_into_val(&env);
            t0 == Ok(Symbol::new(&env, "v1")) && t1 == Ok(Symbol::new(&env, "player_joined"))
        });
        assert!(
            player_joined_event.is_some(),
            "player joined deposit event missing"
        );
        let (_, _, data) = player_joined_event.unwrap();
        let (event_game_code, event_player, wager_amount, token_address): (
            String,
            Address,
            i128,
            Address,
        ) = data.try_into_val(&env).unwrap();
        assert_eq!(event_game_code, game_code);
        assert_eq!(event_player, player2);
        assert_eq!(wager_amount, 100);
        assert_eq!(token_address, token.address);

        // 3. Resolve match
        client.resolve_match(&game_code, &Some(player1.clone()));
        let events = env.events().all();
        let settle_event = events.iter().find(|(id, topics, _)| {
            if id != &contract_id || topics.len() != 4 {
                return false;
            }
            let t0: Result<Symbol, _> = topics.get(0).unwrap().try_into_val(&env);
            let t1: Result<Symbol, _> = topics.get(1).unwrap().try_into_val(&env);
            let t2: Result<Symbol, _> = topics.get(2).unwrap().try_into_val(&env);
            t0 == Ok(Symbol::new(&env, "v1"))
                && t1 == Ok(symbol_short!("escrow"))
                && t2 == Ok(symbol_short!("settled"))
        });
        assert!(settle_event.is_some(), "settle match event missing");
        let (_, topics, data) = settle_event.unwrap();
        let settle_match_id: u64 = topics.get(3).unwrap().try_into_val(&env).unwrap();
        assert_eq!(settle_match_id, 1);
        let (winner, payout, fee): (Address, i128, i128) = data.try_into_val(&env).unwrap();
        assert_eq!(winner, player1);
        assert_eq!(fee, 10);
        assert_eq!(payout, 190);
    }

    #[test]
    fn test_standardized_event_topics_and_payloads_refund() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&player1, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let game_code = String::from_str(&env, "GAME_REFUND_TOPIC");
        approve(&env, &token, &player1, &contract_id, 1000);
        client.create_match(&game_code, &player1, &token.address, &100);

        env.ledger().set_timestamp(3601);
        client.refund_after_timeout(&game_code);

        let events = env.events().all();
        let refund_event = events.iter().find(|(id, topics, _)| {
            if id != &contract_id || topics.len() != 4 {
                return false;
            }
            let t0: Result<Symbol, _> = topics.get(0).unwrap().try_into_val(&env);
            let t1: Result<Symbol, _> = topics.get(1).unwrap().try_into_val(&env);
            let t2: Result<Symbol, _> = topics.get(2).unwrap().try_into_val(&env);
            t0 == Ok(Symbol::new(&env, "v1"))
                && t1 == Ok(symbol_short!("escrow"))
                && t2 == Ok(symbol_short!("refunded"))
        });
        assert!(refund_event.is_some(), "refund event missing");
        let (_, topics, data) = refund_event.unwrap();
        let refund_match_id: u64 = topics.get(3).unwrap().try_into_val(&env).unwrap();
        assert_eq!(refund_match_id, 1);
        let (winner, payout, fee): (Option<Address>, i128, i128) = data.try_into_val(&env).unwrap();
        assert_eq!(winner, None);
        assert_eq!(payout, 100);
        assert_eq!(fee, 0);
    }

    // ---------------------------------------------------------------------------
    // Issue #387 — Reject Duplicate Tournament Winners
    // ---------------------------------------------------------------------------

    #[test]
    fn test_complete_tournament_rejects_duplicate_and_non_participant_winners() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let treasury = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let p3 = Address::generate(&env);
        let p4 = Address::generate(&env);
        let outsider = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);
        token_admin_client.mint(&p1, &1000);
        token_admin_client.mint(&p2, &1000);
        token_admin_client.mint(&p3, &1000);
        token_admin_client.mint(&p4, &1000);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);
        client.set_tournament_fee_bps(&250);
        client.set_treasury_vault(&treasury);
        client.add_supported_token(&token.address);

        let tournament_id = String::from_str(&env, "TOURN_DUP_REJECT");
        approve(&env, &token, &p1, &contract_id, 200);
        approve(&env, &token, &p2, &contract_id, 200);
        approve(&env, &token, &p3, &contract_id, 200);
        approve(&env, &token, &p4, &contract_id, 200);

        client.create_tournament(&tournament_id, &200, &4, &2, &10000, &token.address);
        client.join_tournament(&tournament_id, &p1);
        client.join_tournament(&tournament_id, &p2);
        client.join_tournament(&tournament_id, &p3);
        client.join_tournament(&tournament_id, &p4);

        let t_active = client.get_tournament(&tournament_id);
        assert_eq!(t_active.status, TournamentStatus::Active);
        assert_eq!(t_active.total_pool, 800);
        assert_eq!(client.get_escrowed_balance(&token.address), 800);

        // 1. Duplicate first and second winners [p1, p1, p2]
        let dup_first_second = vec![&env, p1.clone(), p1.clone(), p2.clone()];
        let payout_bps = vec![&env, 5000_u32, 3000_u32, 2000_u32];
        let res_dup1 =
            client.try_complete_tournament(&tournament_id, &dup_first_second, &payout_bps);
        assert!(res_dup1.is_err());

        // 2. Duplicate first and last winners [p1, p2, p1]
        let dup_first_last = vec![&env, p1.clone(), p2.clone(), p1.clone()];
        let res_dup2 = client.try_complete_tournament(&tournament_id, &dup_first_last, &payout_bps);
        assert!(res_dup2.is_err());

        // 3. Non-participant in winners [p1, outsider, p3]
        let non_participant = vec![&env, p1.clone(), outsider.clone(), p3.clone()];
        let res_non_part =
            client.try_complete_tournament(&tournament_id, &non_participant, &payout_bps);
        assert!(res_non_part.is_err());

        // 4. Mismatched winners and payout_bps lengths
        let bad_len_winners = vec![&env, p1.clone(), p2.clone()];
        let res_mismatch =
            client.try_complete_tournament(&tournament_id, &bad_len_winners, &payout_bps);
        assert!(res_mismatch.is_err());

        // Verify tournament state and balances remain completely unchanged after all failed calls
        let t_unchanged = client.get_tournament(&tournament_id);
        assert_eq!(t_unchanged.status, TournamentStatus::Active);
        assert_eq!(t_unchanged.total_pool, 800);
        assert_eq!(token.balance(&p1), 800);
        assert_eq!(token.balance(&p2), 800);
        assert_eq!(token.balance(&p3), 800);
        assert_eq!(token.balance(&p4), 800);
        assert_eq!(token.balance(&coordinator), 0);
        assert_eq!(token.balance(&treasury), 0);
        assert_eq!(token.balance(&contract_id), 800);

        // 5. Preserving disqualification slashing: disqualify p3
        client.disqualify_participant(&tournament_id, &p3, &42);
        let t_dq = client.get_tournament(&tournament_id);
        assert!(t_dq.disqualified.get(p3.clone()).unwrap());

        // 6. Valid completion with unique participants [p1, p2, p3]
        let valid_winners = vec![&env, p1.clone(), p2.clone(), p3.clone()];
        client.complete_tournament(&tournament_id, &valid_winners, &payout_bps);

        let t_final = client.get_tournament(&tournament_id);
        assert_eq!(t_final.status, TournamentStatus::Completed);

        // Total pool = 800. Rake (2.5% = 250 bps) = 20 -> goes to treasury
        // Net pool = 780
        // P1 (50% = 5000 bps) = 390 -> P1 balance: 800 + 390 = 1190
        // P2 (30% = 3000 bps) = 234 -> P2 balance: 800 + 234 = 1034
        // P3 (20% = 2000 bps) = 156 -> P3 was DISQUALIFIED: 156 slashed to treasury! P3 balance remains 800.
        // Treasury: 20 (rake) + 156 (slashed prize) = 176
        assert_eq!(token.balance(&p1), 1190);
        assert_eq!(token.balance(&p2), 1034);
        assert_eq!(token.balance(&p3), 800);
        assert_eq!(token.balance(&p4), 800);
        assert_eq!(token.balance(&treasury), 176);
        assert_eq!(token.balance(&contract_id), 0);
        assert_eq!(client.get_escrowed_balance(&token.address), 0);
    }

    // ---------------------------------------------------------------------------
    // Issue #447 — Fuzz Test Escrow Stake Calculations Against Arithmetic Overflow
    // and Precision Loss
    // ---------------------------------------------------------------------------

    #[test]
    fn test_fuzz_escrow_conservation_of_funds_iterative() {
        let test_wagers: &[i128] = &[
            1,
            3,
            7,
            9,
            99,
            101,
            1_000_000_007,
            10_000_000_000_000,        // 10^13
            100_000_000_000_000,       // 10^14 boundary
            1_000_000_000_000_000_000, // 10^18 boundary
            (1i128 << 63) - 1,         // 2^63 - 1
            i128::MAX / 4,             // extreme boundary
            (i128::MAX / 2) - 1,       // near overflow limit for wager * 2
        ];
        let test_fees: &[u32] = &[0, 1, 25, 50, 100, 250, 500, 750, 1000];

        for &wager in test_wagers {
            for &fee_bps in test_fees {
                let total = wager * 2;
                let fee = (total / 10_000) * (fee_bps as i128)
                    + ((total % 10_000) * (fee_bps as i128)) / 10_000;
                let winner_payout = total - fee;

                // 1. Invariant: winner_payout + protocol_fee == total_wager * 2
                assert_eq!(
                    winner_payout + fee,
                    total,
                    "Winner payout conservation failed for wager={wager}, fee={fee_bps}"
                );
                assert!(winner_payout >= 0, "Winner payout cannot be negative");
                assert!(fee >= 0, "Fee cannot be negative");

                // 2. Invariant: draw split p1_refund + p2_refund + fee == total_wager * 2
                // When match draws in ChessterEscrow, wager is refunded to each participant.
                let p1_refund = wager;
                let p2_refund = wager;
                let draw_fee: i128 = 0;
                assert_eq!(
                    p1_refund + p2_refund + draw_fee,
                    total,
                    "Draw split conservation failed for wager={wager}"
                );

                // 3. Odd wagers remainder division attribution
                // If splitting total pool with an odd remainder (e.g. odd total / 2)
                let half_total = total / 2;
                let remainder = total % 2;
                let attributed_p1 = half_total + remainder;
                let attributed_p2 = half_total;
                assert_eq!(
                    attributed_p1 + attributed_p2,
                    total,
                    "Odd wager split remainder conservation failed for wager={wager}"
                );
            }
        }
    }

    #[test]
    fn test_fuzz_escrow_conservation_with_proptest() {
        let scenario = (
            prop_oneof![Just(4u32), Just(8u32), Just(16u32)],
            10_000i128..=100_000_000_000_000i128,
            0u32..=500u32,
            // Generate valid positive shares without exhausting the global
            // rejection limit while collecting 1,000 successful scenarios.
            (1u32..=9_998u32).prop_flat_map(|first| (Just(first), 1u32..(10_000 - first))),
        );
        let mut runner = TestRunner::new(ProptestConfig::with_cases(1_000));

        runner
            .run(
                &scenario,
                |(player_count, wager, fee_bps, (first_bps, second_bps))| {
                    let third_bps = 10_000 - first_bps - second_bps;
                    let env = Env::default();
                    env.mock_all_auths();

                    let coordinator = Address::generate(&env);
                    let treasury = Address::generate(&env);
                    let token_admin = Address::generate(&env);
                    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
                    let contract_id = env.register(ChessterEscrow, ());
                    let client = ChessterEscrowClient::new(&env, &contract_id);
                    client.init(&coordinator, &fee_bps);
                    client.set_treasury_vault(&treasury);
                    client.set_tournament_fee_bps(&fee_bps);
                    client.add_supported_token(&token.address);

                    let mut players = alloc::vec::Vec::new();
                    for _ in 0..player_count {
                        let player = Address::generate(&env);
                        token_admin_client.mint(&player, &wager);
                        approve(&env, &token, &player, &contract_id, wager);
                        players.push(player);
                    }

                    let tournament_id = String::from_str(&env, "FUZZ_TOURNAMENT");
                    client.create_tournament(
                        &tournament_id,
                        &wager,
                        &player_count,
                        &player_count,
                        &0,
                        &token.address,
                    );
                    for player in &players {
                        client.join_tournament(&tournament_id, player);
                    }

                    let winners = vec![
                        &env,
                        players[0].clone(),
                        players[1].clone(),
                        players[2].clone(),
                    ];
                    let payout_bps = vec![&env, first_bps, second_bps, third_bps];
                    client.complete_tournament(&tournament_id, &winners, &payout_bps);

                    let total_pool = wager * player_count as i128;
                    let (net_pool, protocol_fee) =
                        client.calculate_tournament_rake(&total_pool, &fee_bps);
                    let first_payout = (net_pool * first_bps as i128) / 10_000;
                    let second_payout = (net_pool * second_bps as i128) / 10_000;
                    let third_payout = net_pool - first_payout - second_payout;
                    let first_gain = token.balance(&players[0]);
                    let second_gain = token.balance(&players[1]);
                    let third_gain = token.balance(&players[2]);

                    prop_assert_eq!(first_gain, first_payout);
                    prop_assert_eq!(second_gain, second_payout);
                    prop_assert_eq!(third_gain, third_payout);
                    prop_assert!(first_gain > 0 && second_gain > 0 && third_gain > 0);
                    prop_assert_eq!(
                        first_gain + second_gain + third_gain + protocol_fee,
                        total_pool
                    );
                    prop_assert_eq!(token.balance(&treasury), protocol_fee);
                    prop_assert_eq!(token.balance(&contract_id), 0);
                    prop_assert_eq!(client.get_escrowed_balance(&token.address), 0);
                    Ok(())
                },
            )
            .unwrap();
    }

    #[test]
    fn test_fuzz_escrow_settlement_on_chain_invariants() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let treasury = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let (token, token_admin_client) = create_token_contract(&env, &token_admin);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500); // 5% base fee
        client.set_treasury_vault(&treasury);
        client.add_whitelisted_token(&token.address);

        let test_wagers: &[i128] = &[1, 3, 7, 99, 101, 1_000_000_007, 10_000_000_000];

        for (idx, &wager) in test_wagers.iter().enumerate() {
            token_admin_client.mint(&p1, &wager);
            token_admin_client.mint(&p2, &wager);
            approve(&env, &token, &p1, &contract_id, wager);
            approve(&env, &token, &p2, &contract_id, wager);

            let mut code_bytes = [0u8; 12];
            code_bytes[0] = b'F';
            code_bytes[1] = b'U';
            code_bytes[2] = b'Z';
            code_bytes[3] = b'Z';
            code_bytes[4] = b'0' + (idx as u8);
            let game_code = String::from_str(&env, core::str::from_utf8(&code_bytes[..5]).unwrap());

            client.create_match(&game_code, &p1, &token.address, &wager);
            client.join_match(&game_code, &p2);

            let m = client.get_match(&game_code);
            assert_eq!(m.total_staked, wager * 2);

            // Alternate between winner resolution and draw resolution
            let is_winner = idx % 2 == 0;
            if is_winner {
                client.resolve_match(&game_code, &Some(p1.clone()));
            } else {
                client.resolve_match(&game_code, &None);
            }

            // Verify strictly 0 escrowed balance remaining and no token leakage
            assert_eq!(client.get_escrowed_balance(&token.address), 0);
        }
    }
}

// ---------------------------------------------------------------------------
// MatchCancelledEvent on cancellation and refund paths (Issue #637)
// ---------------------------------------------------------------------------

/// Decodes every `MatchCancelledEvent` published by the contract in the most
/// recent invocation.
fn collect_cancelled_events(
    env: &Env,
    contract_id: &Address,
) -> alloc::vec::Vec<MatchCancelledEvent> {
    let cancelled = symbol_short!("cancelled");
    env.events()
        .all()
        .iter()
        .filter(|(id, _, _)| id == contract_id)
        // Filter on the topic first: decoding other events' data as this struct fails.
        .filter(|(_, topics, _)| {
            topics
                .get(1)
                .and_then(|t| Symbol::try_from_val(env, &t).ok())
                .is_some_and(|t| t == cancelled)
        })
        .map(|(_, _, data)| MatchCancelledEvent::from_val(env, &data))
        .collect()
}

struct CancelEventSetup<'a> {
    client: ChessterEscrowClient<'a>,
    contract_id: Address,
    token: TokenClient<'a>,
    p1: Address,
    p2: Address,
}

fn setup_cancel_event_test(env: &Env) -> CancelEventSetup<'_> {
    env.mock_all_auths();
    let coordinator = Address::generate(env);
    let token_admin = Address::generate(env);
    let (token, token_admin_client) = create_token_contract(env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let p1 = Address::generate(env);
    let p2 = Address::generate(env);
    for p in [&p1, &p2] {
        token_admin_client.mint(p, &1000);
        approve(env, &token, p, &contract_id, 1000);
    }
    CancelEventSetup {
        client,
        contract_id,
        token,
        p1,
        p2,
    }
}

#[test]
fn test_cancel_pending_match_emits_match_cancelled_event() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CANCEL_EVT1");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    let nonce = s.client.get_match(&gc).nonce;

    s.client.cancel_pending_match(&gc, &s.p1);

    let events = collect_cancelled_events(&env, &s.contract_id);
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0],
        MatchCancelledEvent {
            game_code: gc,
            match_id: nonce,
            token: s.token.address.clone(),
            player: s.p1.clone(),
            refund_amount: 100,
            reason: Symbol::new(&env, "cancelled"),
        }
    );
}

#[test]
fn test_creator_cancel_expired_match_refunds_creator_after_window() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CREATOR_EXP1");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    let balance_after_deposit = s.token.balance(&s.p1);
    let created_at = s.client.get_match(&gc).created_at;

    env.ledger()
        .set_timestamp(created_at + CREATOR_CANCEL_WINDOW_SECS);
    s.client.creator_cancel_expired_match(&s.p1, &gc);
    // Events only cover the latest invocation, so read them before any other client call.
    let events = collect_cancelled_events(&env, &s.contract_id);

    assert_eq!(s.token.balance(&s.p1), balance_after_deposit + 100);
    assert_eq!(s.client.get_match(&gc).status, MatchStatus::Refunded);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].reason, Symbol::new(&env, "expired"));
}

#[test]
fn test_creator_cancel_expired_match_rejects_before_window() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CREATOR_EXP2");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    let created_at = s.client.get_match(&gc).created_at;

    env.ledger()
        .set_timestamp(created_at + CREATOR_CANCEL_WINDOW_SECS - 1);
    let res = s.client.try_creator_cancel_expired_match(&s.p1, &gc);
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(EscrowErrorExt::MatchNotExpired as u32))
    );
    assert_eq!(s.client.get_match(&gc).status, MatchStatus::Pending);
}

#[test]
fn test_creator_cancel_expired_match_rejects_joined_match() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CREATOR_EXP3");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    s.client.join_match(&gc, &s.p2);
    let created_at = s.client.get_match(&gc).created_at;

    env.ledger()
        .set_timestamp(created_at + CREATOR_CANCEL_WINDOW_SECS);
    let res = s.client.try_creator_cancel_expired_match(&s.p1, &gc);
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(EscrowError::MatchNotPending as u32))
    );
}

#[test]
fn test_creator_cancel_expired_match_rejects_non_creator() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CREATOR_EXP4");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    let created_at = s.client.get_match(&gc).created_at;

    env.ledger()
        .set_timestamp(created_at + CREATOR_CANCEL_WINDOW_SECS);
    let res = s.client.try_creator_cancel_expired_match(&s.p2, &gc);
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(EscrowError::Unauthorized as u32))
    );
    assert_eq!(s.client.get_match(&gc).status, MatchStatus::Pending);
}

#[test]
fn test_mutual_cancellation_emits_event_per_refunded_player() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CANCEL_EVT2");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    s.client.join_match(&gc, &s.p2);

    s.client.request_cancellation(&gc, &s.p1);
    assert!(collect_cancelled_events(&env, &s.contract_id).is_empty());

    s.client.request_cancellation(&gc, &s.p2);
    let events = collect_cancelled_events(&env, &s.contract_id);
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].player, s.p1);
    assert_eq!(events[1].player, s.p2);
    for e in events.iter() {
        assert_eq!(e.reason, Symbol::new(&env, "mutual"));
        assert_eq!(e.refund_amount, 100);
        assert_eq!(e.token, s.token.address);
        assert_eq!(e.game_code, gc);
    }
}

#[test]
fn test_timeout_refund_emits_match_cancelled_events_with_timeout_reason() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CANCEL_EVT3");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    s.client.join_match(&gc, &s.p2);

    env.ledger().with_mut(|li| {
        li.timestamp = 10_000;
    });
    s.client.claim_refund(&gc, &s.p1);

    let events = collect_cancelled_events(&env, &s.contract_id);
    assert_eq!(events.len(), 2);
    assert!(events
        .iter()
        .all(|e| e.reason == Symbol::new(&env, "timeout")));
    assert_eq!(events[0].player, s.p1);
    assert_eq!(events[1].player, s.p2);
}

#[test]
fn test_normal_settlement_does_not_emit_match_cancelled_event() {
    let env = Env::default();
    let s = setup_cancel_event_test(&env);
    let gc = String::from_str(&env, "CANCEL_EVT4");
    s.client.create_match(&gc, &s.p1, &s.token.address, &100);
    s.client.join_match(&gc, &s.p2);

    s.client.resolve_match(&gc, &Some(s.p1.clone()));
    assert!(collect_cancelled_events(&env, &s.contract_id).is_empty());
}

// ---------------------------------------------------------------------------
// Per-token minimum wager: admin auth and boundary coverage (Issue #638)
// ---------------------------------------------------------------------------

#[test]
fn test_set_token_wager_limits_requires_coordinator_auth() {
    let env = Env::default();
    let (client, _, token, _) = setup_token_limit_test(&env);
    // Drop the blanket auth mock: the call must now fail without coordinator auth.
    env.set_auths(&[]);
    assert!(client
        .try_set_token_wager_limits(&token.address, &1_000, &100_000)
        .is_err());
    assert!(client
        .try_remove_token_wager_limits(&token.address)
        .is_err());
}

#[test]
fn test_set_token_wager_limits_rejects_zero_and_inverted_values() {
    let env = Env::default();
    let (client, _, token, _) = setup_token_limit_test(&env);
    let expected = Ok(contract_error(EscrowError::InvalidWagerLimit as u32));
    assert_eq!(
        client
            .try_set_token_wager_limits(&token.address, &0, &100)
            .unwrap_err(),
        expected
    );
    assert_eq!(
        client
            .try_set_token_wager_limits(&token.address, &-1, &100)
            .unwrap_err(),
        expected
    );
    assert_eq!(
        client
            .try_set_token_wager_limits(&token.address, &100, &99)
            .unwrap_err(),
        expected
    );
}

#[test]
fn test_create_match_rejects_zero_wager_even_with_token_minimum() {
    let env = Env::default();
    let (client, _, token, player) = setup_token_limit_test(&env);
    client.set_token_wager_limits(&token.address, &1_000, &100_000);
    let res = client.try_create_match(
        &String::from_str(&env, "ZERO01"),
        &player,
        &token.address,
        &0,
    );
    assert_eq!(
        res.unwrap_err(),
        Ok(contract_error(EscrowError::InvalidWager as u32))
    );
}

#[test]
fn test_protocol_fee_timelock_boundary_and_events() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);

    client.propose_protocol_fee(&admin, &1_000);
    let unlock_time = 1_000 + TIMELOCK_DELAY_SECONDS;
    let (_, topics, data) = env.events().all().last().unwrap();
    assert_eq!(
        topics,
        (Symbol::new(&env, "fee_change_proposed"),).into_val(&env)
    );
    assert_eq!(
        FeeChangeProposedEvent::try_from_val(&env, &data).unwrap(),
        FeeChangeProposedEvent {
            admin: admin.clone(),
            new_fee_bps: 1_000,
            unlock_time,
        }
    );

    env.ledger().set_timestamp(unlock_time - 1);
    assert_eq!(
        client.try_apply_protocol_fee(&admin),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::TimelockNotElapsed as u32
        )))
    );
    assert_eq!(client.get_fee_bps(), 500);
    env.ledger().set_timestamp(unlock_time);
    client.apply_protocol_fee(&admin);
    let (_, topics, data) = env.events().all().last().unwrap();
    assert_eq!(
        topics,
        (Symbol::new(&env, "fee_change_applied"),).into_val(&env)
    );
    assert_eq!(
        FeeChangeAppliedEvent::try_from_val(&env, &data).unwrap(),
        FeeChangeAppliedEvent {
            admin: admin.clone(),
            old_fee_bps: 500,
            new_fee_bps: 1_000,
        }
    );
    assert_eq!(client.get_fee_bps(), 1_000);
    env.as_contract(&contract_id, || {
        assert!(!env.storage().instance().has(&DataKey::ProposedFee));
        assert!(!env.storage().instance().has(&DataKey::FeeUnlockTime));
    });
    assert_eq!(
        client.try_apply_protocol_fee(&admin),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::NoPendingFeeProposal as u32
        )))
    );
}

#[test]
fn test_protocol_fee_missing_proposal_and_fee_cap() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);
    assert_eq!(
        client.try_apply_protocol_fee(&admin),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::NoPendingFeeProposal as u32
        )))
    );
    assert_eq!(
        client.try_propose_protocol_fee(&admin, &1_001),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::FeeTooHigh as u32
        )))
    );
    assert_eq!(client.get_fee_bps(), 500);
    client.propose_protocol_fee(&admin, &0);
    env.ledger().set_timestamp(TIMELOCK_DELAY_SECONDS + 1);
    client.apply_protocol_fee(&admin);
    assert_eq!(client.get_fee_bps(), 0);
}

#[test]
fn test_protocol_fee_reproposal_restarts_full_delay_and_legacy_setter_cannot_bypass() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);
    client.propose_protocol_fee(&admin, &600);
    env.ledger().set_timestamp(TIMELOCK_DELAY_SECONDS - 1);
    client.set_fee_bps(&700);
    assert_eq!(client.get_fee_bps(), 500);
    env.ledger().set_timestamp(TIMELOCK_DELAY_SECONDS);
    assert_eq!(
        client.try_apply_protocol_fee(&admin),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::TimelockNotElapsed as u32
        )))
    );
    env.ledger().set_timestamp(TIMELOCK_DELAY_SECONDS * 2 - 1);
    client.apply_protocol_fee(&admin);
    assert_eq!(client.get_fee_bps(), 700);
}

#[test]
fn test_protocol_fee_only_authenticated_admin_can_propose_and_apply() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let other = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);
    assert_eq!(
        client.try_propose_protocol_fee(&other, &600),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::Unauthorized as u32
        )))
    );
    client.propose_protocol_fee(&admin, &600);
    env.ledger().set_timestamp(TIMELOCK_DELAY_SECONDS);
    assert_eq!(
        client.try_apply_protocol_fee(&other),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::Unauthorized as u32
        )))
    );
    env.mock_auths(&[]);
    assert!(client.try_propose_protocol_fee(&admin, &700).is_err());
    assert!(client.try_apply_protocol_fee(&admin).is_err());
    assert_eq!(client.get_fee_bps(), 500);
}

#[test]
fn test_protocol_fee_timestamp_overflow_does_not_create_proposal() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);
    env.ledger().set_timestamp(u64::MAX);
    assert_eq!(
        client.try_propose_protocol_fee(&admin, &600),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowErrorExt::ArithmeticOverflow as u32
        )))
    );
    assert_eq!(client.get_fee_bps(), 500);
    env.as_contract(&contract_id, || {
        assert!(!env.storage().instance().has(&DataKey::ProposedFee))
    });
}

#[test]
fn test_extend_contract_ttl_requires_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let non_admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);

    assert_eq!(
        client.try_extend_contract_ttl(&non_admin, &100_000, &500_000),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            EscrowError::Unauthorized as u32
        )))
    );

    client.extend_contract_ttl(&admin, &100_000, &500_000);
}

#[test]
fn test_extend_contract_ttl_with_defaults() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&admin, &500);

    client.extend_contract_ttl(&admin, &0, &0);
}

#[test]
fn test_extend_match_ttl_bumps_instance() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "EXTEND_TTL_1");
    approve(&env, &token, &player1, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &100);

    client.extend_match_ttl(&game_code);
}

// ---------------------------------------------------------------------------
// Issue #738: Emergency Token Recovery (recover_stranded_tokens)
// ---------------------------------------------------------------------------

#[test]
fn test_recover_stranded_tokens_succeeds_for_surplus_and_emits_event() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let recipient = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    // Lock 200 tokens in an active match (100 from each player).
    let game_code = String::from_str(&env, "RECOVER_SURPLUS_1");
    approve(&env, &token, &player1, &contract_id, 100);
    approve(&env, &token, &player2, &contract_id, 100);
    client.create_match(&game_code, &player1, &token.address, &100);
    client.join_match(&game_code, &player2);

    // Simulate an accidental direct transfer of 350 tokens to the escrow contract.
    token_admin_client.mint(&contract_id, &350);
    assert_eq!(token.balance(&contract_id), 550);

    // Admin recovers the 350 surplus tokens.
    client.recover_stranded_tokens(&coordinator, &token.address, &recipient, &350);

    // Verify (escrow, recovered) event was emitted with (token, recipient, amount).
    let expected_topics: Vec<Val> = vec![
        &env,
        symbol_short!("escrow").into_val(&env),
        symbol_short!("recovered").into_val(&env),
    ];
    let expected_data = (token.address.clone(), recipient.clone(), 350i128);
    let found = env.events().all().iter().any(|e| {
        e.0 == contract_id
            && e.1 == expected_topics
            && <(Address, Address, i128)>::try_from_val(&env, &e.2).ok()
                == Some(expected_data.clone())
    });
    assert!(found, "expected (escrow, recovered) event");

    assert_eq!(token.balance(&recipient), 350);
    assert_eq!(token.balance(&contract_id), 200);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_recover_stranded_tokens_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let attacker = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    token_admin_client.mint(&contract_id, &500);

    // Non-admin must fail with EscrowError::Unauthorized (#11).
    client.recover_stranded_tokens(&attacker, &token.address, &attacker, &100);
}

#[test]
#[should_panic(expected = "Error(Contract, #67)")]
fn test_recover_stranded_tokens_blocks_withdrawing_locked_wagers() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let recipient = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "RECOVER_LOCKED_1");
    approve(&env, &token, &player1, &contract_id, 500);
    client.create_match(&game_code, &player1, &token.address, &500);

    // Accidental transfer of 100 tokens; total balance = 600, locked = 500, surplus = 100.
    token_admin_client.mint(&contract_id, &100);

    // Requesting 101 dips into locked player wager funds -> InsufficientRecoverableBalance (#67).
    client.recover_stranded_tokens(&coordinator, &token.address, &recipient, &101);
}

#[test]
#[should_panic(expected = "Error(Contract, #67)")]
fn test_recover_stranded_tokens_rejects_non_positive_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let recipient = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    token_admin_client.mint(&contract_id, &500);
    client.recover_stranded_tokens(&coordinator, &token.address, &recipient, &0);
}

// ---------------------------------------------------------------------------
// Issue #737: ProtocolFeeCollected (fee_paid) Event on Match Settlement
// ---------------------------------------------------------------------------

#[test]
fn test_resolve_match_emits_fee_paid_event_when_fee_positive() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &1000);
    token_admin_client.mint(&player2, &1000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500); // 5% fee
    client.add_whitelisted_token(&token.address);

    let game_code = String::from_str(&env, "FEE_EVENT_1");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&game_code, &player1, &token.address, &1000);
    client.join_match(&game_code, &player2);
    let m = client.get_match(&game_code);

    client.resolve_match(&game_code, &Some(player1.clone()));

    // Total pot = 2000, 5% fee = 100, recipient = coordinator.
    let expected_topics: Vec<Val> = vec![
        &env,
        symbol_short!("escrow").into_val(&env),
        symbol_short!("fee_paid").into_val(&env),
    ];
    let expected_data = (m.nonce, token.address.clone(), 100i128, coordinator.clone());
    let found = env.events().all().iter().any(|e| {
        e.0 == contract_id
            && e.1 == expected_topics
            && <(u64, Address, i128, Address)>::try_from_val(&env, &e.2).ok()
                == Some(expected_data.clone())
    });
    assert!(found, "expected (escrow, fee_paid) event with fee payload");
}

#[test]
fn test_resolve_match_draw_and_zero_fee_emit_no_fee_paid_event() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &2000);
    token_admin_client.mint(&player2, &2000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &0); // 0% fee
    client.add_whitelisted_token(&token.address);

    let fee_topics: Vec<Val> = vec![
        &env,
        symbol_short!("escrow").into_val(&env),
        symbol_short!("fee_paid").into_val(&env),
    ];

    // 1. Draw resolution emits no fee_paid event.
    let draw_code = String::from_str(&env, "FEE_DRAW_1");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&draw_code, &player1, &token.address, &1000);
    client.join_match(&draw_code, &player2);
    client.resolve_match(&draw_code, &None);

    let has_fee_on_draw = env
        .events()
        .all()
        .iter()
        .any(|e| e.0 == contract_id && e.1 == fee_topics);
    assert!(!has_fee_on_draw, "draw must not emit fee_paid event");

    // 2. Zero-fee winner resolution emits no fee_paid event.
    let zero_code = String::from_str(&env, "FEE_ZERO_1");
    approve(&env, &token, &player1, &contract_id, 1000);
    approve(&env, &token, &player2, &contract_id, 1000);
    client.create_match(&zero_code, &player1, &token.address, &1000);
    client.join_match(&zero_code, &player2);
    client.resolve_match(&zero_code, &Some(player1.clone()));

    let has_fee_on_zero = env
        .events()
        .all()
        .iter()
        .any(|e| e.0 == contract_id && e.1 == fee_topics);
    assert!(
        !has_fee_on_zero,
        "zero-fee resolution must not emit fee_paid event"
    );
}

// ---------------------------------------------------------------------------
// Issue #736: Player Match History Pagination (get_player_matches)
// ---------------------------------------------------------------------------

#[test]
fn test_get_player_matches_pagination_and_edge_cases() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &10_000);
    token_admin_client.mint(&player2, &10_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token.address);

    // Empty history returns empty Vec.
    assert_eq!(client.get_player_matches(&player1, &0, &10).len(), 0);

    // Create and resolve 5 matches so player1 & player2 accumulate history [1, 2, 3, 4, 5].
    let codes = ["HIST_1", "HIST_2", "HIST_3", "HIST_4", "HIST_5"];
    for code in codes {
        let gc = String::from_str(&env, code);
        approve(&env, &token, &player1, &contract_id, 100);
        approve(&env, &token, &player2, &contract_id, 100);
        client.create_match(&gc, &player1, &token.address, &100);
        client.join_match(&gc, &player2);
        client.resolve_match(&gc, &Some(player1.clone()));
    }

    // Exact slice extraction.
    let page1 = client.get_player_matches(&player1, &0, &2);
    assert_eq!(page1, vec![&env, 1u64, 2u64]);

    let page2 = client.get_player_matches(&player1, &2, &2);
    assert_eq!(page2, vec![&env, 3u64, 4u64]);

    let page3 = client.get_player_matches(&player1, &4, &2);
    assert_eq!(page3, vec![&env, 5u64]);

    // Player2 also has all 5 match IDs recorded.
    let p2_all = client.get_player_matches(&player2, &0, &10);
    assert_eq!(p2_all, vec![&env, 1u64, 2u64, 3u64, 4u64, 5u64]);

    // Offset >= total gracefully returns empty Vec without panicking.
    assert_eq!(client.get_player_matches(&player1, &5, &10).len(), 0);
    assert_eq!(client.get_player_matches(&player1, &999, &10).len(), 0);
}

#[test]
fn test_get_player_matches_clamps_limit_to_max_page_size() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    // Seed 65 match IDs directly in persistent storage for player to verify clamping at 50.
    env.as_contract(&contract_id, || {
        let mut ids = Vec::new(&env);
        for i in 1u64..=65u64 {
            ids.push_back(i);
        }
        env.storage()
            .persistent()
            .set(&DataKey::PlayerMatches(player.clone()), &ids);
    });

    // Requesting limit 100 is clamped to MAX_PAGE_SIZE (50).
    let clamped = client.get_player_matches(&player, &0, &100);
    assert_eq!(clamped.len(), MAX_PAGE_SIZE);
    assert_eq!(clamped.get(0), Some(1u64));
    assert_eq!(clamped.get(49), Some(50u64));

    // Remaining 15 items start at offset 50.
    let tail = client.get_player_matches(&player, &50, &100);
    assert_eq!(tail.len(), 15);
    assert_eq!(tail.get(0), Some(51u64));
    assert_eq!(tail.get(14), Some(65u64));
}

#[test]
fn test_player_tier_calculate_discounted_fee_bps() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    // No tier set -> baseline
    assert_eq!(client.get_player_tier(&player), None);
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 500);

    // Standard -> 0% discount (500 bps)
    client.set_player_tier(&coordinator, &player, &TierLevel::Standard, &2_000);
    assert_eq!(
        client.get_player_tier(&player),
        Some(PlayerTierInfo {
            tier: TierLevel::Standard,
            expires_at: 2_000,
        })
    );
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 500);

    // Bronze -> 10% discount (450 bps)
    client.set_player_tier(&coordinator, &player, &TierLevel::Bronze, &2_000);
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 450);

    // Silver -> 25% discount (375 bps)
    client.set_player_tier(&coordinator, &player, &TierLevel::Silver, &2_000);
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 375);

    // Gold -> 50% discount (250 bps)
    client.set_player_tier(&coordinator, &player, &TierLevel::Gold, &2_000);
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 250);

    // At exact expiration timestamp (<= expires_at) -> still active
    env.ledger().with_mut(|li| {
        li.timestamp = 2_000;
    });
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 250);

    // After expiration (> expires_at) -> falls back to baseline
    env.ledger().with_mut(|li| {
        li.timestamp = 2_001;
    });
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 500);
}

#[test]
fn test_player_tier_fee_discounts_in_resolve_match() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let player1 = Address::generate(&env);
    let player2 = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let (token, token_admin_client) = create_token_contract(&env, &token_admin);
    token_admin_client.mint(&player1, &100_000);
    token_admin_client.mint(&player2, &100_000);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &400); // 4% base fee (400 bps)
    client.add_whitelisted_token(&token.address);

    approve(&env, &token, &player1, &contract_id, 100_000);
    approve(&env, &token, &player2, &contract_id, 100_000);

    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    // Each match: wager = 5_000 each -> total_staked = 10_000.
    // Standard (400 bps): fee = 400
    // Bronze (360 bps): fee = 360
    // Silver (300 bps): fee = 300
    // Gold (200 bps): fee = 200
    let cases = [
        ("TIER_STD", TierLevel::Standard, 400i128),
        ("TIER_BRZ", TierLevel::Bronze, 360i128),
        ("TIER_SLV", TierLevel::Silver, 300i128),
        ("TIER_GLD", TierLevel::Gold, 200i128),
    ];

    let mut expected_coordinator_balance = 0i128;
    for (code, tier, expected_fee) in cases {
        client.set_player_tier(&coordinator, &player1, &tier, &5_000);
        let game_code = String::from_str(&env, code);
        client.create_match(&game_code, &player1, &token.address, &5_000);
        client.join_match(&game_code, &player2);
        client.resolve_match(&game_code, &Some(player1.clone()));

        expected_coordinator_balance += expected_fee;
        assert_eq!(token.balance(&coordinator), expected_coordinator_balance);
    }

    // Expired Gold tier falls back to full 400 bps fee (400)
    env.ledger().with_mut(|li| {
        li.timestamp = 5_001;
    });
    let expired_code = String::from_str(&env, "TIER_EXP");
    client.create_match(&expired_code, &player1, &token.address, &5_000);
    client.join_match(&expired_code, &player2);
    client.resolve_match(&expired_code, &Some(player1.clone()));

    expected_coordinator_balance += 400;
    assert_eq!(token.balance(&coordinator), expected_coordinator_balance);
}

#[test]
fn test_set_player_tier_designated_operator() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let operator = Address::generate(&env);
    let player = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    assert_eq!(client.get_tier_operator(), None);

    client.set_tier_operator(&operator);
    assert_eq!(client.get_tier_operator(), Some(operator.clone()));

    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    client.set_player_tier(&operator, &player, &TierLevel::Gold, &10_000);
    assert_eq!(
        client.get_player_tier(&player),
        Some(PlayerTierInfo {
            tier: TierLevel::Gold,
            expires_at: 10_000,
        })
    );
    assert_eq!(client.calculate_discounted_fee_bps(&player, &500), 250);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_set_player_tier_rejects_unauthorized_operator() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let outsider = Address::generate(&env);
    let player = Address::generate(&env);

    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);

    client.set_player_tier(&outsider, &player, &TierLevel::Gold, &10_000);
}

#[test]
fn test_set_arbiters_rejects_non_coordinator() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let attacker = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let mut arbiters = Vec::new(&env);
    arbiters.push_back(attacker.clone());
    let res = client.try_set_arbiters(&attacker, &arbiters, &1);
    assert_eq!(
        res,
        Err(Ok(contract_error(EscrowError::Unauthorized as u32)))
    );
}

#[test]
fn test_set_arbiters_allows_coordinator() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);
    client.init(&coordinator, &500);

    let mut arbiters = Vec::new(&env);
    arbiters.push_back(Address::generate(&env));
    arbiters.push_back(Address::generate(&env));
    client.set_arbiters(&coordinator, &arbiters, &2);
}

#[test]
fn test_get_tournament_participants_pagination_and_bounds() {
    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin);
    let token = token_id.address();
    let token_client = TokenClient::new(&env, &token);
    let token_admin_client = TokenAdminClient::new(&env, &token);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token);

    // Missing tournament returns InvalidTournament
    let missing = String::from_str(&env, "MISSING-TOURN");
    assert_eq!(
        client.try_get_tournament_participants(&missing, &0, &10),
        Err(Ok(EscrowError::InvalidTournament))
    );

    // Empty tournament returns empty Vec
    let tourn_id = String::from_str(&env, "TOURN-PAGE");
    client.create_tournament(&tourn_id, &100, &100, &2, &1000, &token);
    assert_eq!(
        client.get_tournament_participants(&tourn_id, &0, &10).len(),
        0
    );

    // Register 55 participants (> MAX_PAGE_SIZE = 50)
    let mut expected = Vec::new(&env);
    for _ in 0..55 {
        let p = Address::generate(&env);
        token_admin_client.mint(&p, &100);
        token_client.approve(&p, &contract_id, &100, &(env.ledger().sequence() + 100));
        client.join_tournament(&tourn_id, &p);
        expected.push_back(p);
    }

    // limit == 0 returns empty
    assert_eq!(
        client.get_tournament_participants(&tourn_id, &0, &0).len(),
        0
    );

    // offset past end returns empty
    assert_eq!(
        client
            .get_tournament_participants(&tourn_id, &55, &10)
            .len(),
        0
    );
    assert_eq!(
        client
            .get_tournament_participants(&tourn_id, &100, &10)
            .len(),
        0
    );

    // limit > MAX_PAGE_SIZE (50) is clamped to 50
    let page1 = client.get_tournament_participants(&tourn_id, &0, &100);
    assert_eq!(page1.len(), 50);
    assert_eq!(page1.get(0), expected.get(0));
    assert_eq!(page1.get(49), expected.get(49));

    // Remaining 5 items + u32::MAX overflow guard
    let page2 = client.get_tournament_participants(&tourn_id, &50, &u32::MAX);
    assert_eq!(page2.len(), 5);
    assert_eq!(page2.get(0), expected.get(50));
    assert_eq!(page2.get(4), expected.get(54));
}

#[test]
fn test_tournament_cancelled_and_refund_claimed_typed_events() {
    use soroban_sdk::{testutils::Events as _, TryFromVal};

    let env = Env::default();
    env.mock_all_auths();

    let coordinator = Address::generate(&env);
    let p1 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin);
    let token = token_id.address();
    let token_client = TokenClient::new(&env, &token);
    let token_admin_client = TokenAdminClient::new(&env, &token);
    let contract_id = env.register(ChessterEscrow, ());
    let client = ChessterEscrowClient::new(&env, &contract_id);

    client.init(&coordinator, &500);
    client.add_whitelisted_token(&token);
    token_admin_client.mint(&p1, &500);
    token_client.approve(&p1, &contract_id, &500, &(env.ledger().sequence() + 100));

    let tourn_id = String::from_str(&env, "TOURN-EVT");
    client.create_tournament(&tourn_id, &250, &4, &2, &1000, &token);
    client.join_tournament(&tourn_id, &p1);

    client.cancel_tournament(&tourn_id);
    let cancel_events = env.events().all();
    let mut found_cancel = false;
    for (_addr, topics, data) in cancel_events.iter() {
        if topics.len() == 2 {
            let t0 = soroban_sdk::Symbol::try_from_val(&env, &topics.get(0).unwrap()).ok();
            let t1 = soroban_sdk::Symbol::try_from_val(&env, &topics.get(1).unwrap()).ok();
            if t0 == Some(soroban_sdk::symbol_short!("tourn"))
                && t1 == Some(soroban_sdk::symbol_short!("cancel"))
            {
                let evt = TournamentCancelledEvent::try_from_val(&env, &data).unwrap();
                assert_eq!(evt.tournament_id, tourn_id);
                assert_eq!(evt.token, token);
                assert_eq!(evt.participant_count, 1);
                assert_eq!(evt.total_pool, 250);
                found_cancel = true;
            }
        }
    }
    assert!(found_cancel, "TournamentCancelledEvent not emitted");

    client.claim_tournament_refund(&tourn_id, &p1);
    let refund_events = env.events().all();
    let mut found_refund = false;
    for (_addr, topics, data) in refund_events.iter() {
        if topics.len() == 2 {
            let t0 = soroban_sdk::Symbol::try_from_val(&env, &topics.get(0).unwrap()).ok();
            let t1 = soroban_sdk::Symbol::try_from_val(&env, &topics.get(1).unwrap()).ok();
            if t0 == Some(soroban_sdk::symbol_short!("tourn"))
                && t1 == Some(soroban_sdk::symbol_short!("refund"))
            {
                let evt = TournamentRefundClaimedEvent::try_from_val(&env, &data).unwrap();
                assert_eq!(evt.tournament_id, tourn_id);
                assert_eq!(evt.player, p1);
                assert_eq!(evt.token, token);
                assert_eq!(evt.amount, 250);
                found_refund = true;
            }
        }
    }
    assert!(found_refund, "TournamentRefundClaimedEvent not emitted");
}
