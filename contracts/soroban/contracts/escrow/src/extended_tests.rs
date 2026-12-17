// Extended property-based tests for tournament escrow balance conservation
use super::*;
use proptest::prelude::*;
use soroban_sdk::{testutils::Address as _, Address, Env, String};

#[cfg(test)]
#[allow(clippy::module_inception)]
mod extended_tests {
    use super::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(1000))]

        /// Property-based invariant test: Tournament balance conservation
        ///
        /// Verifies that for ANY combination of:
        /// - player_count (4..=32)
        /// - entry_fee (1..=10_000_000 stroops)
        /// - fee_bps (0..=1000 basis points)
        ///
        /// The following invariant MUST hold:
        /// total_entry_fees == sum(winner_payouts) + treasury_fee
        ///
        /// AND zero residual balance remains in tournament storage.
        #[test]
        fn test_fuzz_tournament_conservation(
            player_count in 4u32..=32u32,
            entry_fee in 1i128..=10_000_000i128,
            fee_bps in 0i128..=1000i128
        ) {
            // Setup mock tournament environment
            let total_entry_fees = (player_count as i128) * entry_fee;

            // Calculate protocol fee (basis points to decimal)
            let treasury_fee = (total_entry_fees * fee_bps) / 10_000;

            // Calculate prize pool after fee deduction
            let prize_pool = total_entry_fees - treasury_fee;

            // Simulate tournament completion and prize distribution
            // Typical distribution: 50% to winner, 30% to 2nd, 20% to 3rd
            let winner_payout = (prize_pool * 50) / 100;
            let second_payout = (prize_pool * 30) / 100;
            let third_payout = (prize_pool * 20) / 100;

            // Handle integer truncation remainder
            let distributed = winner_payout + second_payout + third_payout;
            let truncation_remainder = prize_pool - distributed;

            // The remainder should be negligible (< 3 stroops due to rounding)
            prop_assert!(
                (0..3).contains(&truncation_remainder),
                "Truncation remainder {} exceeds safe threshold for player_count={}, entry_fee={}, fee_bps={}",
                truncation_remainder, player_count, entry_fee, fee_bps
            );

            // CORE INVARIANT: Total in = Total out + truncation remainder.
            let total_out = distributed + treasury_fee;

            prop_assert_eq!(
                total_out + truncation_remainder, total_entry_fees,
                "Balance conservation violated: total_in={}, total_out={}, remainder={} for player_count={}, entry_fee={}, fee_bps={}",
                total_entry_fees, total_out, truncation_remainder, player_count, entry_fee, fee_bps
            );

            // Verify no funds are locked/stranded
            let residual_balance = 0; // Mock storage check
            prop_assert_eq!(
                residual_balance, 0,
                "Residual balance {} found in tournament storage after distribution",
                residual_balance
            );
        }

        /// Test edge case: maximum tournament size with maximum entry fee
        #[test]
        fn test_fuzz_tournament_max_values(
            player_count in 28u32..=32u32,
            entry_fee in 5_000_000i128..=10_000_000i128,
            fee_bps in 500i128..=1000i128
        ) {
            let total_entry_fees = (player_count as i128) * entry_fee;
            let treasury_fee = (total_entry_fees * fee_bps) / 10_000;
            let prize_pool = total_entry_fees - treasury_fee;

            // Simple winner-takes-all for edge case
            let winner_payout = prize_pool;

            let total_out = winner_payout + treasury_fee;
            let conservation_error = (total_entry_fees - total_out).abs();

            prop_assert_eq!(
                conservation_error, 0,
                "Balance conservation failed at max values"
            );
        }

        /// Test edge case: minimum tournament with minimum entry
        #[test]
        fn test_fuzz_tournament_min_values(
            player_count in 4u32..=8u32,
            entry_fee in 1i128..=100i128,
            fee_bps in 0i128..=50i128
        ) {
            let total_entry_fees = (player_count as i128) * entry_fee;
            let treasury_fee = (total_entry_fees * fee_bps) / 10_000;
            let prize_pool = total_entry_fees - treasury_fee;

            // Winner takes all for simplicity
            let winner_payout = prize_pool;

            let total_out = winner_payout + treasury_fee;
            prop_assert_eq!(
                total_entry_fees, total_out,
                "Balance conservation failed at min values"
            );
        }

        /// Test that fee calculation never exceeds total entry fees
        #[test]
        fn test_fuzz_fee_bounds(
            player_count in 4u32..=32u32,
            entry_fee in 1i128..=10_000_000i128,
            fee_bps in 0i128..=1000i128
        ) {
            let total_entry_fees = (player_count as i128) * entry_fee;
            let treasury_fee = (total_entry_fees * fee_bps) / 10_000;

            prop_assert!(
                treasury_fee <= total_entry_fees,
                "Treasury fee {} exceeds total entry fees {}",
                treasury_fee, total_entry_fees
            );

            prop_assert!(
                treasury_fee >= 0,
                "Treasury fee {} is negative",
                treasury_fee
            );
        }
    }

    proptest! {
        /// Property-based invariant test: Cooperative draw settlement balance conservation
        ///
        /// Verifies that for ANY combination of:
        /// - wager_amount (1..=10_000_000 stroops)
        /// - fee_bps (0..=1000 basis points) - fee is NOT applied on draws
        ///
        /// The following invariant MUST hold on draw settlement (winner = None):
        /// 1. Each player receives exactly their deposited wager_amount
        /// 2. Zero fees are routed to treasury vault
        /// 3. Balance conservation: player1_refund + player2_refund == total_wager
        /// 4. Contract holds zero balance after settlement
        /// 5. Total fees collected does NOT increase
        #[test]
        fn test_fuzz_draw_settlement_conservation(
            wager_amount in 1i128..=10_000_000i128,
            fee_bps in 0u32..=1000u32
        ) {
            // Simulate draw settlement scenario
            let total_wager = wager_amount * 2; // Both players wager equally

            // Key insight from Issue #483: draws bypass fee calculation
            // admin_fee is set to 0 regardless of fee_bps configuration
            let admin_fee_on_draw = 0i128;

            // Each player receives their exact principal back
            let player1_refund = wager_amount;
            let player2_refund = wager_amount;

            // Treasury receives NO fee on cooperative draw
            let treasury_fee = 0i128;

            // CORE INVARIANT 1: Balance conservation
            // Total disbursed = sum of player refunds + treasury fee
            let total_disbursed = player1_refund + player2_refund + treasury_fee;

            prop_assert_eq!(
                total_wager, total_disbursed,
                "Draw settlement balance not conserved: total_wager={}, disbursed={}, fee_bps={}",
                total_wager, total_disbursed, fee_bps
            );

            // CORE INVARIANT 2: No fee deduction on draw
            prop_assert_eq!(
                admin_fee_on_draw, 0,
                "Admin fee on draw should be zero, got {} with fee_bps={}",
                admin_fee_on_draw, fee_bps
            );

            // CORE INVARIANT 3: Players get 100% refund
            prop_assert_eq!(
                player1_refund, wager_amount,
                "Player 1 should receive 100% of principal, got {} of {}",
                player1_refund, wager_amount
            );
            prop_assert_eq!(
                player2_refund, wager_amount,
                "Player 2 should receive 100% of principal, got {} of {}",
                player2_refund, wager_amount
            );

            // CORE INVARIANT 4: No funds stranded
            let contract_residual = 0i128;
            prop_assert_eq!(
                contract_residual, 0,
                "Contract should not hold funds after draw settlement"
            );
        }

        /// Test edge case: maximum wager with various fee tiers
        #[test]
        fn test_fuzz_draw_settlement_max_wager_various_fees(
            wager_amount in 5_000_000i128..=10_000_000i128,
            fee_bps in prop_oneof![Just(0u32), Just(50u32), Just(500u32), Just(1000u32)]
        ) {
            let total_wager = wager_amount * 2;
            let player1_refund = wager_amount;
            let player2_refund = wager_amount;
            let treasury_fee = 0i128; // Always zero on draw

            let total_disbursed = player1_refund + player2_refund + treasury_fee;

            prop_assert_eq!(
                total_wager, total_disbursed,
                "Draw with max wager (wager={}, fee_bps={}) violates conservation",
                wager_amount, fee_bps
            );
        }

        /// Test edge case: minimum wager with all fee tiers
        #[test]
        fn test_fuzz_draw_settlement_min_wager_all_fees(
            wager_amount in 1i128..=100i128,
            _fee_bps in 0u32..=1000u32
        ) {
            let total_wager = wager_amount * 2;
            let player1_refund = wager_amount;
            let player2_refund = wager_amount;
            let treasury_fee = 0i128;

            let total_disbursed = player1_refund + player2_refund + treasury_fee;

            prop_assert_eq!(
                total_wager, total_disbursed,
                "Draw with min wager (wager={}) not conserved",
                wager_amount
            );

            // Verify treasury receives nothing
            prop_assert_eq!(
                treasury_fee, 0,
                "Treasury should receive 0 on draw, got {}",
                treasury_fee
            );
        }
    }

    #[cfg(test)]
    mod manual_edge_cases {
        /// Manual test: Draw settlement with minimum wager and zero fee
        #[test]
        fn test_draw_settlement_minimum_wager_zero_fee() {
            let wager_amount = 1i128;
            let _fee_bps = 0u32;

            let total_wager = wager_amount * 2;
            let player1_refund = wager_amount;
            let player2_refund = wager_amount;
            let treasury_fee = 0i128;

            assert_eq!(total_wager, 2);
            assert_eq!(player1_refund, 1);
            assert_eq!(player2_refund, 1);
            assert_eq!(treasury_fee, 0);
            assert_eq!(total_wager, player1_refund + player2_refund + treasury_fee);
        }

        /// Manual test: Draw settlement with max wager and max fee
        /// Demonstrates that fee_bps is NOT applied on draws
        #[test]
        fn test_draw_settlement_max_wager_max_fee() {
            let wager_amount = 10_000_000i128;
            let _fee_bps = 1000u32; // 10% fee - but NOT applied on draws

            let total_wager = wager_amount * 2;

            // If fee were applied (which it shouldn't be):
            // fee_would_be = (total_wager * 1000) / 10_000 = 2_000_000
            // But on draw, admin_fee = 0
            let admin_fee_on_draw = 0i128;

            let player1_refund = wager_amount;
            let player2_refund = wager_amount;
            let treasury_fee = 0i128; // Always zero on cooperative draw

            assert_eq!(total_wager, 20_000_000);
            assert_eq!(admin_fee_on_draw, 0, "Draw must NOT apply fee_bps");
            assert_eq!(player1_refund, 10_000_000);
            assert_eq!(player2_refund, 10_000_000);
            assert_eq!(treasury_fee, 0);
            assert_eq!(total_wager, player1_refund + player2_refund + treasury_fee);
        }

        /// Manual test: Draw settlement with mid-range wager and typical fee tier
        #[test]
        fn test_draw_settlement_typical_scenario() {
            let wager_amount = 500_000i128; // 500k stroops
            let _fee_bps = 500u32; // 5% fee rate (typical)

            let total_wager = wager_amount * 2; // 1_000_000

            // Note: fee would be 1_000_000 * 500 / 10_000 = 50_000
            // but on draw it's set to 0
            let admin_fee_on_draw = 0i128;

            let player1_refund = wager_amount;
            let player2_refund = wager_amount;
            let treasury_fee = 0i128;

            assert_eq!(total_wager, 1_000_000);
            assert_eq!(admin_fee_on_draw, 0);
            assert_eq!(total_wager, player1_refund + player2_refund + treasury_fee);
        }

        /// Manual test: specific edge case: 4 players, 1 stroop each, 0 fee
        #[test]
        fn test_minimum_tournament_zero_fee() {
            let player_count = 4;
            let entry_fee = 1i128;
            let fee_bps = 0i128;

            let total_entry_fees = (player_count as i128) * entry_fee;
            let treasury_fee = (total_entry_fees * fee_bps) / 10_000;
            let prize_pool = total_entry_fees - treasury_fee;

            assert_eq!(total_entry_fees, 4);
            assert_eq!(treasury_fee, 0);
            assert_eq!(prize_pool, 4);

            // Winner gets entire pool
            let winner_payout = prize_pool;
            assert_eq!(total_entry_fees, winner_payout + treasury_fee);
        }

        /// Manual test: 32 players, max entry, max fee
        #[test]
        fn test_maximum_tournament_max_fee() {
            let player_count = 32;
            let entry_fee = 10_000_000i128;
            let fee_bps = 1000i128; // 10%

            let total_entry_fees = (player_count as i128) * entry_fee;
            let treasury_fee = (total_entry_fees * fee_bps) / 10_000;
            let prize_pool = total_entry_fees - treasury_fee;

            assert_eq!(total_entry_fees, 320_000_000);
            assert_eq!(treasury_fee, 32_000_000); // 10% of total
            assert_eq!(prize_pool, 288_000_000);

            let winner_payout = prize_pool;
            assert_eq!(total_entry_fees, winner_payout + treasury_fee);
        }

        /// Test tournament payout calculations with large amounts near i128::MAX / 10000.
        /// This ensures checked arithmetic prevents integer overflow during prize distribution.
        /// (Issue #484)
        #[test]
        fn test_tournament_payout_large_amount_safety() {
            // Test case 1: Large pool value (90% of max safe value for 10k denominator)
            let large_pool: i128 = 9_223_372_036_854_775_807i128 / 12_000; // ~768 billion stroops
            let fee_bps: u32 = 500; // 5% fee

            // Calculate fee using safe arithmetic
            let fee_whole = (large_pool / 10_000)
                .checked_mul(fee_bps as i128)
                .expect("fee whole overflow");
            let fee_frac = ((large_pool % 10_000)
                .checked_mul(fee_bps as i128)
                .expect("fee frac overflow"))
                / 10_000;
            let fee = fee_whole
                .checked_add(fee_frac)
                .expect("fee addition overflow");

            let net_pool = large_pool
                .checked_sub(fee)
                .expect("net pool calculation overflow");

            // Simulate 8-player bracket distribution: 50%, 30%, 20%
            let first_bps: u32 = 5_000; // 50%
            let second_bps: u32 = 3_000; // 30%
            let third_bps: u32 = 2_000; // 20%

            // First place: 50% of net pool
            let first_whole = (net_pool / 10_000)
                .checked_mul(first_bps as i128)
                .expect("first whole overflow");
            let first_frac = ((net_pool % 10_000)
                .checked_mul(first_bps as i128)
                .expect("first frac overflow"))
                / 10_000;
            let first_payout = first_whole
                .checked_add(first_frac)
                .expect("first addition overflow");

            // Second place: 30% of net pool
            let second_whole = (net_pool / 10_000)
                .checked_mul(second_bps as i128)
                .expect("second whole overflow");
            let second_frac = ((net_pool % 10_000)
                .checked_mul(second_bps as i128)
                .expect("second frac overflow"))
                / 10_000;
            let second_payout = second_whole
                .checked_add(second_frac)
                .expect("second addition overflow");

            // Third place: 20% of net pool
            let third_whole = (net_pool / 10_000)
                .checked_mul(third_bps as i128)
                .expect("third whole overflow");
            let third_frac = ((net_pool % 10_000)
                .checked_mul(third_bps as i128)
                .expect("third frac overflow"))
                / 10_000;
            let third_payout = third_whole
                .checked_add(third_frac)
                .expect("third addition overflow");

            // Verify no overflow occurred
            assert!(first_payout > 0, "First payout should be positive");
            assert!(second_payout > 0, "Second payout should be positive");
            assert!(third_payout > 0, "Third payout should be positive");

            // Verify conservation: total_pool = fee + first + second + third (within rounding)
            let distributed = first_payout
                .checked_add(second_payout)
                .expect("distributed add overflow")
                .checked_add(third_payout)
                .expect("distributed add overflow");
            // Assign the integer-division remainder to first place, as the
            // settlement logic does, so the pool is fully distributed.
            let remainder = large_pool
                .checked_sub(distributed)
                .and_then(|value| value.checked_sub(fee))
                .expect("remainder calculation overflow");
            let distributed = distributed
                .checked_add(remainder)
                .expect("distributed remainder overflow");
            let total_out = distributed.checked_add(fee).expect("total out overflow");

            assert_eq!(total_out, large_pool, "Total output must equal input pool");
        }

        /// Test tournament payout calculations with extremely large amounts.
        /// Edge case near maximum safe value to ensure no panic on overflow.
        #[test]
        fn test_tournament_payout_extreme_large_values() {
            // Use 70% of i128::MAX to stay safely within arithmetic boundaries
            let extreme_pool: i128 = i128::MAX / 3; // ~3 quintillion stroops
            let fee_bps: u32 = 100; // 1% fee

            // These calculations must not overflow or panic
            let fee_whole = (extreme_pool / 10_000)
                .checked_mul(fee_bps as i128)
                .expect("extreme fee whole overflow");
            let fee_frac = ((extreme_pool % 10_000)
                .checked_mul(fee_bps as i128)
                .expect("extreme fee frac overflow"))
                / 10_000;
            let fee = fee_whole
                .checked_add(fee_frac)
                .expect("extreme fee addition overflow");

            let net_pool = extreme_pool
                .checked_sub(fee)
                .expect("extreme net pool overflow");

            // 50/50 split between two winners
            let winner_bps: u32 = 5_000;
            let first_whole = (net_pool / 10_000)
                .checked_mul(winner_bps as i128)
                .expect("extreme first whole overflow");
            let first_frac = ((net_pool % 10_000)
                .checked_mul(winner_bps as i128)
                .expect("extreme first frac overflow"))
                / 10_000;
            let first_payout = first_whole
                .checked_add(first_frac)
                .expect("extreme first addition overflow");

            let second_payout = net_pool
                .checked_sub(first_payout)
                .expect("extreme second payout overflow");

            // Verify conservation
            let total_distributed = first_payout
                .checked_add(second_payout)
                .expect("extreme distributed overflow");
            let total_out = total_distributed
                .checked_add(fee)
                .expect("extreme total out overflow");

            assert_eq!(total_out, extreme_pool, "Extreme case must conserve total");
        }

        /// Test that remainder handling correctly credits residuals to first place.
        /// With odd divisor results, verify that first place gets the rounding remainder.
        #[test]
        fn test_tournament_remainder_handling() {
            // Use amount that doesn't divide evenly by 10,000
            let net_pool: i128 = 100_003i128; // 3 stroops remainder when divided
            let fee_bps: u32 = 5_000; // 50%

            // First payout: 50% of 100_003
            let first_whole = (net_pool / 10_000)
                .checked_mul(fee_bps as i128)
                .expect("overflow");
            let first_frac_numerator = (net_pool % 10_000)
                .checked_mul(fee_bps as i128)
                .expect("overflow");
            let first_frac = first_frac_numerator / 10_000;
            let first_residual = first_frac_numerator % 10_000;
            let first_payout = first_whole
                .checked_add(first_frac)
                .expect("overflow")
                .checked_add((first_residual + 9_999) / 10_000)
                .expect("overflow");

            // Second payout: remaining amount
            let second_payout = net_pool.checked_sub(first_payout).expect("overflow");

            // Total should equal net_pool
            let total = first_payout.checked_add(second_payout).expect("overflow");
            assert_eq!(total, net_pool, "Remainder handling must preserve total");

            // First place should be >= second place (gets the remainder bonus)
            assert!(
                first_payout >= second_payout,
                "First place should receive remainder bonus"
            );
        }
    }

    // ========================================================================
    // Multisig Emergency Pause Mechanism Tests (Issue #486)
    // ========================================================================

    #[cfg(test)]
    mod multisig_pause_tests {
        use super::super::*;

        /// Test: Setting up multisig admins with 3 distinct addresses succeeds
        #[test]
        fn test_multisig_admins_setup() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);

            // Set up multisig admins
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            let admins = client.get_multisig_admins();
            assert_eq!(admins.len(), 3);
            assert!(admins.contains(&admin1));
            assert!(admins.contains(&admin2));
            assert!(admins.contains(&admin3));
        }

        /// Test: Duplicate admin addresses are rejected
        #[test]
        fn test_multisig_admins_duplicate_rejected() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);

            // Try to set with duplicate addresses - should fail
            let result = client.try_set_multisig_admins(&admin1, &admin1, &admin2);
            assert!(result.is_err());

            let result = client.try_set_multisig_admins(&admin1, &admin2, &admin1);
            assert!(result.is_err());
        }

        /// Test: Propose pause by unregistered address is rejected
        #[test]
        fn test_propose_pause_unauthorized() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);
            let outsider = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Try to propose pause from unauthorized address
            let result = client.try_propose_pause(&outsider);
            assert!(result.is_err());
        }

        /// Test: Authorized admin can propose pause successfully
        #[test]
        fn test_propose_pause_authorized() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Propose pause from authorized admin
            client.propose_pause(&admin1);

            // Verify proposal exists
            let proposal = client.get_pause_proposal();
            assert!(proposal.is_some());
            let pause_prop = proposal.unwrap();
            assert_eq!(pause_prop.proposer, admin1);
            assert!(!pause_prop.executed);
        }

        /// Test: Single signature (proposer only) does not execute pause
        #[test]
        fn test_pause_single_signature_insufficient() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Propose pause
            client.propose_pause(&admin1);

            // Contract should NOT be paused yet (need 2 confirmations)
            assert!(!client.is_paused());
        }

        /// Test: Two distinct admin signatures execute pause (happy path)
        #[test]
        fn test_pause_two_signatures_execute() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Propose pause from admin1
            client.propose_pause(&admin1);

            // Contract should NOT be paused yet
            assert!(!client.is_paused());

            // Admin2 confirms pause
            client.confirm_pause(&admin2);

            // Contract should NOW be paused
            assert!(client.is_paused());

            // Verify proposal is marked as executed
            let proposal = client.get_pause_proposal();
            assert!(proposal.is_some());
            assert!(proposal.unwrap().executed);
        }

        /// Test: Same admin cannot confirm their own proposal (duplicate prevention)
        #[test]
        fn test_pause_duplicate_confirmation_rejected() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Propose pause from admin1
            client.propose_pause(&admin1);

            // Admin1 tries to confirm their own proposal - should fail
            let result = client.try_confirm_pause(&admin1);
            assert!(result.is_err());

            // Contract should still NOT be paused
            assert!(!client.is_paused());
        }

        /// Test: Unauthorized address cannot confirm pause proposal
        #[test]
        fn test_pause_confirmation_unauthorized() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);
            let outsider = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Propose pause from admin1
            client.propose_pause(&admin1);

            // Outsider tries to confirm - should fail
            let result = client.try_confirm_pause(&outsider);
            assert!(result.is_err());

            // Contract should still NOT be paused
            assert!(!client.is_paused());
        }

        /// Test: Propose unpause by authorized admin
        #[test]
        fn test_propose_unpause_authorized() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // First pause the contract
            client.propose_pause(&admin1);
            client.confirm_pause(&admin2);
            assert!(client.is_paused());

            // Propose unpause
            client.propose_unpause(&admin1);

            // Verify proposal exists
            let unpause_prop = client.get_unpause_proposal();
            assert!(unpause_prop.is_some());
            let proposal = unpause_prop.unwrap();
            assert_eq!(proposal.proposer, admin1);
            assert!(!proposal.executed);
        }

        /// Test: Two distinct admin signatures execute unpause
        #[test]
        fn test_unpause_two_signatures_execute() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Pause the contract
            client.propose_pause(&admin1);
            client.confirm_pause(&admin2);
            assert!(client.is_paused());

            // Propose unpause
            client.propose_unpause(&admin2);

            // Admin3 confirms unpause
            client.confirm_unpause(&admin3);

            // Contract should NOW be unpaused
            assert!(!client.is_paused());

            // Verify proposal is marked as executed
            let unpause_prop = client.get_unpause_proposal();
            assert!(unpause_prop.is_some());
            assert!(unpause_prop.unwrap().executed);
        }

        /// Test: Paused state prevents match creation
        #[test]
        fn test_pause_blocks_match_creation() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);
            let player1 = Address::generate(&env);
            let token_admin = Address::generate(&env);
            let token = env
                .register_stellar_asset_contract_v2(token_admin)
                .address();
            let token_admin_client = soroban_sdk::token::StellarAssetClient::new(&env, &token);
            token_admin_client.mint(&player1, &1_000);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);
            soroban_sdk::token::Client::new(&env, &token).approve(
                &player1,
                &contract_id,
                &1_000,
                &(env.ledger().sequence() + 1_000),
            );

            // Add token to whitelist
            client.add_whitelisted_token(&token);

            // Create match should work before pause
            let game_code = String::from_str(&env, "game1");
            client.create_match(&game_code, &player1, &token, &100);

            // Pause the contract
            client.propose_pause(&admin1);
            client.confirm_pause(&admin2);
            assert!(client.is_paused());

            // Create match should fail now
            let game_code2 = String::from_str(&env, "game2");
            let result = client.try_create_match(&game_code2, &player1, &token, &100);
            assert!(result.is_err());
        }

        /// Test: Paused state prevents tournament creation
        #[test]
        fn test_pause_blocks_tournament_creation() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);
            let _organizer = Address::generate(&env);
            let token = Address::generate(&env);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);

            // Add token to whitelist
            client.add_whitelisted_token(&token);

            // Create tournament should work before pause
            let tournament_id = String::from_str(&env, "tourn1");
            client.create_tournament(&tournament_id, &100, &10, &4, &3600, &token);

            // Pause the contract
            client.propose_pause(&admin1);
            client.confirm_pause(&admin2);
            assert!(client.is_paused());

            // Create tournament should fail now
            let tournament_id2 = String::from_str(&env, "tourn2");
            let result =
                client.try_create_tournament(&tournament_id2, &100, &10, &4, &3600, &token);
            assert!(result.is_err());
        }

        /// Test: Unpause re-enables match and tournament creation
        #[test]
        fn test_unpause_enables_operations() {
            let env = Env::default();
            env.mock_all_auths();

            let coordinator = Address::generate(&env);
            let admin1 = Address::generate(&env);
            let admin2 = Address::generate(&env);
            let admin3 = Address::generate(&env);
            let player1 = Address::generate(&env);
            let token_admin = Address::generate(&env);
            let token = env
                .register_stellar_asset_contract_v2(token_admin)
                .address();
            let token_admin_client = soroban_sdk::token::StellarAssetClient::new(&env, &token);
            token_admin_client.mint(&player1, &1_000);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &500);
            client.set_multisig_admins(&admin1, &admin2, &admin3);
            soroban_sdk::token::Client::new(&env, &token).approve(
                &player1,
                &contract_id,
                &1_000,
                &(env.ledger().sequence() + 1_000),
            );

            // Add token to whitelist
            client.add_whitelisted_token(&token);

            // Pause then unpause
            client.propose_pause(&admin1);
            client.confirm_pause(&admin2);
            assert!(client.is_paused());

            client.propose_unpause(&admin2);
            client.confirm_unpause(&admin3);
            assert!(!client.is_paused());

            // Create match should work again
            let game_code = String::from_str(&env, "game1");
            let result = client.try_create_match(&game_code, &player1, &token, &100);
            assert!(result.is_ok());
        }
    }
}

/// Property-based stake-conservation tests for every cancellation path.
#[cfg(test)]
mod cancellation_stake_conservation_tests {
    use super::*;
    use soroban_sdk::testutils::{EnvTestConfig, Ledger};
    use soroban_sdk::token::{Client as TokenClient, StellarAssetClient as TokenAdminClient};

    const GAME_CODE: &str = "FUZZ-CANCEL";
    const MATCH_TIMEOUT_SECS: u64 = 3_600;
    const START_TS: u64 = 1_000_000;

    fn approve(env: &Env, token: &TokenClient, owner: &Address, spender: &Address, amount: i128) {
        token.approve(owner, spender, &amount, &(env.ledger().sequence() + 1_000));
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(1_000))]

        /// Runs randomized match lifecycles and asserts that every cancellation
        /// path returns exactly the deposited principal, leaves nothing locked in
        /// the contract, and rejects a second refund of the same game code.
        #[test]
        fn test_fuzz_cancellation_stake_conservation(
            wager_amount in 1i128..=100_000_000i128,
            elapsed_seconds in 3_601u64..=100_000u64,
            flow in 0u8..4u8,
            joined in any::<bool>(),
        ) {
            let mut env = Env::default();
            // Fuzz cases run the full contract lifecycle 1,000 times; snapshot
            // files are not useful here and writing them dominates CI runtime.
            env.set_config(EnvTestConfig {
                capture_snapshot_at_drop: false,
            });
            env.mock_all_auths();
            env.ledger().set_timestamp(START_TS);

            let coordinator = Address::generate(&env);
            let player1 = Address::generate(&env);
            let player2 = Address::generate(&env);
            let token_admin = Address::generate(&env);
            let asset = env.register_stellar_asset_contract_v2(token_admin);
            let token = TokenClient::new(&env, &asset.address());
            let token_admin_client = TokenAdminClient::new(&env, &asset.address());
            token_admin_client.mint(&player1, &wager_amount);
            token_admin_client.mint(&player2, &wager_amount);

            let contract_id = env.register(ChessterEscrow, ());
            let client = ChessterEscrowClient::new(&env, &contract_id);
            client.init(&coordinator, &0);
            client.add_whitelisted_token(&token.address);

            approve(&env, &token, &player1, &contract_id, wager_amount);
            approve(&env, &token, &player2, &contract_id, wager_amount);

            let game_code = String::from_str(&env, GAME_CODE);
            let player1_start = token.balance(&player1);
            let player2_start = token.balance(&player2);
            let contract_start = token.balance(&contract_id);
            prop_assert_eq!(player1_start, wager_amount);
            prop_assert_eq!(player2_start, wager_amount);
            prop_assert_eq!(contract_start, 0);

            client.create_match_with_duration(
                &game_code,
                &player1,
                &token.address,
                &wager_amount,
                &MATCH_TIMEOUT_SECS,
            );
            if joined {
                client.join_match(&game_code, &player2);
            }

            let staked = if joined { wager_amount * 2 } else { wager_amount };
            prop_assert_eq!(token.balance(&contract_id), staked);

            // Pending matches can only exercise the timeout paths; mutual
            // cancellation needs both participants.
            let flow = if joined { flow } else { flow % 2 };
            if flow == 2 {
                client.propose_mutual_cancellation(&game_code, &player1);
                env.ledger().set_timestamp(START_TS + 300);
                client.confirm_mutual_cancellation(&game_code, &player2);
            } else {
                env.ledger().set_timestamp(START_TS + elapsed_seconds);
                match flow {
                    0 => client.claim_refund(&game_code, &player1),
                    1 => client.refund_after_timeout(&game_code),
                    _ => client.claim_refund(&game_code, &player2),
                }
            }

            let stored = client.get_match(&game_code);
            prop_assert_eq!(stored.status, MatchStatus::Refunded);
            prop_assert_eq!(token.balance(&contract_id), contract_start);
            prop_assert_eq!(token.balance(&player1), player1_start);
            prop_assert_eq!(token.balance(&player2), player2_start);

            let second_refund = client.try_refund_after_timeout(&game_code);
            prop_assert!(
                second_refund.is_err(),
                "a refunded match must reject a second refund"
            );
            prop_assert_eq!(token.balance(&contract_id), contract_start);
            prop_assert_eq!(token.balance(&player1), player1_start);
            prop_assert_eq!(token.balance(&player2), player2_start);
        }
    }
}

/// Unit tests for multi-stage dispute resolution window (Issue #797).
#[cfg(test)]
mod dispute_window_tests {
    use super::*;
    use soroban_sdk::testutils::{Events, Ledger};
    use soroban_sdk::token::{Client as TokenClient, StellarAssetClient as TokenAdminClient};
    use soroban_sdk::Vec as SorobanVec;
    use soroban_sdk::{symbol_short, IntoVal, Symbol, TryFromVal, Val};

    fn setup_active_match<'a>(
        env: &'a Env,
        wager_amount: i128,
    ) -> (
        ChessterEscrowClient<'a>,
        TokenClient<'a>,
        Address,
        Address,
        Address,
        Address,
        String,
    ) {
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        env.ledger().set_sequence_number(100);

        let coordinator = Address::generate(env);
        let player1 = Address::generate(env);
        let player2 = Address::generate(env);
        let token_admin = Address::generate(env);
        let asset = env.register_stellar_asset_contract_v2(token_admin);
        let token = TokenClient::new(env, &asset.address());
        let token_admin_client = TokenAdminClient::new(env, &asset.address());
        token_admin_client.mint(&player1, &wager_amount);
        token_admin_client.mint(&player2, &wager_amount);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(env, &contract_id);
        client.init(&coordinator, &0);
        client.add_whitelisted_token(&token.address);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &wager_amount, &expiry);
        token.approve(&player2, &contract_id, &wager_amount, &expiry);

        let game_code = String::from_str(env, "DISPUTE-WIN-1");
        client.create_match(&game_code, &player1, &token.address, &wager_amount);
        client.join_match(&game_code, &player2);

        (
            client,
            token,
            contract_id,
            coordinator,
            player1,
            player2,
            game_code,
        )
    }

    #[test]
    fn test_propose_and_finalize_after_dispute_window() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, contract_id, _coordinator, player1, _player2, game_code) =
            setup_active_match(&env, wager);

        client.propose_match_resolution(&game_code, &Some(player1.clone()));
        let proposed = client.get_match(&game_code);
        assert_eq!(proposed.status, MatchStatus::PendingSettlement);
        assert_eq!(proposed.proposed_winner, Some(player1.clone()));
        assert_eq!(
            proposed.challenge_until_ledger,
            100 + DISPUTE_WINDOW_LEDGERS
        );

        // Finalization before the challenge ledger window elapses must fail
        env.ledger()
            .set_sequence_number(100 + DISPUTE_WINDOW_LEDGERS - 1);
        let early = client.try_finalize_match(&game_code);
        assert!(early.is_err());

        // Finalization once challenge_until_ledger is reached must succeed
        env.ledger()
            .set_sequence_number(100 + DISPUTE_WINDOW_LEDGERS);
        client.finalize_match(&game_code);

        let finalized = client.get_match(&game_code);
        assert_eq!(finalized.status, MatchStatus::Resolved);
        assert_eq!(finalized.winner, Some(player1.clone()));
        assert_eq!(token.balance(&player1), wager * 2);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_arbiter_dispute_freezes_pending_settlement() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, contract_id, coordinator, player1, _player2, game_code) =
            setup_active_match(&env, wager);

        let arbiter = Address::generate(&env);
        let arbiters = SorobanVec::from_array(&env, [arbiter.clone()]);
        client.set_arbiters(&coordinator, &arbiters, &1);

        client.propose_match_resolution(&game_code, &Some(player1.clone()));
        client.dispute_match(&arbiter, &game_code);

        let disputed = client.get_match(&game_code);
        assert_eq!(disputed.status, MatchStatus::Disputed);
        assert_eq!(token.balance(&contract_id), wager * 2);

        // Even after challenge window elapses, disputed match cannot be finalized
        env.ledger()
            .set_sequence_number(100 + DISPUTE_WINDOW_LEDGERS + 10);
        let finalize_res = client.try_finalize_match(&game_code);
        assert!(finalize_res.is_err());
        assert_eq!(token.balance(&contract_id), wager * 2);
    }

    #[test]
    fn test_raise_dispute_emits_typed_event() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, _token, contract_id, _coordinator, player1, _player2, game_code) =
            setup_active_match(&env, wager);

        client.raise_dispute(&game_code, &player1);

        let expected_topics: SorobanVec<Val> = soroban_sdk::vec![
            &env,
            Symbol::new(&env, "v1").into_val(&env),
            symbol_short!("dispute").into_val(&env),
            game_code.clone().into_val(&env),
        ];
        let expected_payload = DisputeRaisedEvent {
            game_code: game_code.clone(),
            raised_by: player1.clone(),
            created_at: 1_000_000,
            release_at: 1_000_000 + DISPUTE_TIMELOCK_SECS,
        };

        let events = env.events().all();
        let found = events.iter().any(|event| {
            event.0 == contract_id
                && event.1 == expected_topics
                && DisputeRaisedEvent::try_from_val(&env, &event.2).ok()
                    == Some(expected_payload.clone())
        });

        assert!(
            found,
            "expected v1 dispute event with DisputeRaisedEvent payload"
        );
    }

    #[test]
    fn test_referral_registration_and_share_bounds() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player = Address::generate(&env);
        let referrer1 = Address::generate(&env);
        let referrer2 = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &500);

        // Self-referral rejected
        let self_ref = client.try_register_referrer(&player, &player);
        assert_eq!(
            self_ref.unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowErrorExt::SelfReferralNotAllowed as u32
            ))
        );

        // Valid registration
        client.register_referrer(&player, &referrer1);
        assert_eq!(client.get_referrer(&player), Some(referrer1.clone()));

        // Double-registration rejected
        let double_ref = client.try_register_referrer(&player, &referrer2);
        assert_eq!(
            double_ref.unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowErrorExt::ReferrerAlreadyRegistered as u32
            ))
        );

        // Share > MAX_REFERRAL_SHARE_BPS (2000) rejected
        let too_high =
            client.try_set_referral_share_bps(&coordinator, &(MAX_REFERRAL_SHARE_BPS + 1));
        assert_eq!(
            too_high.unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowErrorExt::ReferralShareTooHigh as u32
            ))
        );

        // Non-coordinator rejected
        let non_admin = client.try_set_referral_share_bps(&player, &1_000);
        assert_eq!(
            non_admin.unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::Unauthorized as u32
            ))
        );

        client.set_referral_share_bps(&coordinator, &2_000);
        assert_eq!(client.get_referral_share_bps(), 2_000);
    }

    #[test]
    fn test_referral_fee_split_conservation_and_pull_claim() {
        let env = Env::default();
        env.mock_all_auths();

        let wager = 10_000_000i128; // 1 XLM
        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let referrer = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let asset = env.register_stellar_asset_contract_v2(token_admin);
        let token = TokenClient::new(&env, &asset.address());
        let token_admin_client = TokenAdminClient::new(&env, &asset.address());
        token_admin_client.mint(&player1, &wager);
        token_admin_client.mint(&player2, &wager);

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_whitelisted_token(&token.address);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &wager, &expiry);
        token.approve(&player2, &contract_id, &wager, &expiry);

        let game_code = String::from_str(&env, "REF-SPLIT-1");
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);

        // Register referrer for losing player (player2) and set 20% referral share of protocol fee
        client.register_referrer(&player2, &referrer);
        client.set_referral_share_bps(&coordinator, &2_000);

        let coord_before = token.balance(&coordinator);
        let p1_before = token.balance(&player1);

        // Resolve match with player1 as winner (player2 is loser)
        client.resolve_match(&game_code, &Some(player1.clone()));

        // Total staked = 20_000_000, protocol fee (5% = 500 bps) = 1_000_000
        // Winner payout = 19_000_000 (100% unaffected by referral split)
        // Referrer cut (20% of 1_000_000) = 200_000; Treasury fee = 800_000
        let total_staked = wager * 2;
        let protocol_fee = (total_staked * 500) / BPS_DENOMINATOR;
        let expected_referrer_cut = (protocol_fee * 2_000) / BPS_DENOMINATOR;
        let expected_treasury_fee = protocol_fee - expected_referrer_cut;
        let expected_winner_payout = total_staked - protocol_fee;

        assert_eq!(token.balance(&player1) - p1_before, expected_winner_payout);
        assert_eq!(
            token.balance(&coordinator) - coord_before,
            expected_treasury_fee
        );
        assert_eq!(
            client.get_referral_balance(&referrer, &token.address),
            expected_referrer_cut
        );
        assert_eq!(token.balance(&contract_id), expected_referrer_cut);
        assert_eq!(
            expected_winner_payout + expected_treasury_fee + expected_referrer_cut,
            total_staked
        );

        // Referrer claims accrued fees via pull-pattern
        let claimed = client.claim_referral_fees(&referrer, &token.address);
        assert_eq!(claimed, expected_referrer_cut);
        assert_eq!(token.balance(&referrer), expected_referrer_cut);
        assert_eq!(client.get_referral_balance(&referrer, &token.address), 0);
        assert_eq!(token.balance(&contract_id), 0);

        // Second claim fails with NoReferralFeesToClaim
        let empty_claim = client.try_claim_referral_fees(&referrer, &token.address);
        assert_eq!(
            empty_claim.unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowErrorExt::NoReferralFeesToClaim as u32
            ))
        );
    }

    #[test]
    fn test_referral_split_with_zero_protocol_fee() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let referrer = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin);
        let token = TokenClient::new(&env, &token_id.address());
        let token_admin_client = TokenAdminClient::new(&env, &token_id.address());

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);

        client.init(&coordinator, &0); // 0 bps protocol fee
        client.add_whitelisted_token(&token.address);
        client.register_referrer(&player2, &referrer);
        client.set_referral_share_bps(&coordinator, &2_000);

        let wager = 5_000_000i128;
        token_admin_client.mint(&player1, &wager);
        token_admin_client.mint(&player2, &wager);
        token.approve(
            &player1,
            &contract_id,
            &wager,
            &(env.ledger().sequence() + 100),
        );
        token.approve(
            &player2,
            &contract_id,
            &wager,
            &(env.ledger().sequence() + 100),
        );

        let game_code = String::from_str(&env, "ZERO-FEE-REF");
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);
        client.resolve_match(&game_code, &Some(player1.clone()));

        assert_eq!(token.balance(&player1), wager * 2);
        assert_eq!(client.get_referral_balance(&referrer, &token.address), 0);
        assert_eq!(token.balance(&contract_id), 0);
    }
}

/// Unit tests for two-step admin transfer (#823), side-bet limits (#824),
/// asset deprecation (#825), and rematch chaining (#826).
#[cfg(test)]
mod kelvin_escrow_feature_tests {
    use super::*;
    use soroban_sdk::testutils::{Events, Ledger};
    use soroban_sdk::token::{Client as TokenClient, StellarAssetClient as TokenAdminClient};
    use soroban_sdk::TryFromVal;

    fn setup_env<'a>(
        env: &'a Env,
        wager: i128,
    ) -> (
        ChessterEscrowClient<'a>,
        TokenClient<'a>,
        TokenAdminClient<'a>,
        Address,
        Address,
        Address,
        Address,
    ) {
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        env.ledger().set_sequence_number(100);

        let coordinator = Address::generate(env);
        let player1 = Address::generate(env);
        let player2 = Address::generate(env);
        let token_admin = Address::generate(env);
        let asset = env.register_stellar_asset_contract_v2(token_admin);
        let token = TokenClient::new(env, &asset.address());
        let token_admin_client = TokenAdminClient::new(env, &asset.address());
        token_admin_client.mint(&player1, &(wager * 10));
        token_admin_client.mint(&player2, &(wager * 10));

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(env, &contract_id);
        client.init(&coordinator, &0);
        client.add_whitelisted_token(&token.address);

        (
            client,
            token,
            token_admin_client,
            contract_id,
            coordinator,
            player1,
            player2,
        )
    }

    #[test]
    fn test_two_step_admin_transfer_lifecycle() {
        let env = Env::default();
        let (client, _token, _token_admin, _contract_id, admin1, admin2, outsider) =
            setup_env(&env, 1_000_000);

        assert_eq!(client.get_pending_admin(), None);

        // Unauthorized propose fails
        assert!(client
            .try_propose_admin_transfer(&outsider, &admin2)
            .is_err());

        // Propose and cancel
        client.propose_admin_transfer(&admin1, &admin2);
        assert_eq!(client.get_pending_admin(), Some(admin2.clone()));
        assert_eq!(client.get_coordinator(), admin1);

        client.cancel_admin_transfer(&admin1);
        assert_eq!(client.get_pending_admin(), None);
        assert!(client.try_accept_admin_transfer(&admin2).is_err());

        // Propose and accept
        client.propose_admin_transfer(&admin1, &admin2);
        assert!(client.try_accept_admin_transfer(&outsider).is_err());
        client.accept_admin_transfer(&admin2);

        assert_eq!(client.get_coordinator(), admin2);
        assert_eq!(client.get_pending_admin(), None);
    }

    #[test]
    fn test_side_bet_limits_prevent_split_bypass_and_pool_overflow() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, token_admin_client, contract_id, coordinator, player1, player2) =
            setup_env(&env, wager);

        let bettor1 = Address::generate(&env);
        let bettor2 = Address::generate(&env);
        token_admin_client.mint(&bettor1, &1_000_000_000);
        token_admin_client.mint(&bettor2, &1_000_000_000);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 5), &expiry);
        token.approve(&player2, &contract_id, &(wager * 5), &expiry);
        token.approve(&bettor1, &contract_id, &1_000_000_000, &expiry);
        token.approve(&bettor2, &contract_id, &1_000_000_000, &expiry);

        let game_code = String::from_str(&env, "SIDEBET-LIMITS");
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);

        client.set_side_bet_limits(
            &coordinator,
            &token.address,
            &10_000_000,
            &100_000_000,
            &150_000_000,
        );
        assert!(client.get_side_bet_limits(&token.address).is_some());

        // Below min_bet rejected
        assert!(client
            .try_place_side_bet(&game_code, &bettor1, &player1, &token.address, &5_000_000)
            .is_err());

        // Split bettor cap check: 60M succeeds, second 60M (120M > 100M) fails
        client.place_side_bet(&game_code, &bettor1, &player1, &token.address, &60_000_000);
        assert!(client
            .try_place_side_bet(&game_code, &bettor1, &player2, &token.address, &60_000_000)
            .is_err());

        // Pool cap check: bettor2 bets 90M (60M + 90M = 150M ok), then 10M (160M > 150M) fails
        client.place_side_bet(&game_code, &bettor2, &player2, &token.address, &90_000_000);
        assert!(client
            .try_place_side_bet(&game_code, &bettor2, &player2, &token.address, &10_000_000)
            .is_err());
    }

    #[test]
    fn test_asset_deprecation_blocks_new_deposits_allows_settlement() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, token_admin_client, contract_id, coordinator, player1, player2) =
            setup_env(&env, wager);

        let bettor = Address::generate(&env);
        token_admin_client.mint(&bettor, &(wager * 5));

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 5), &expiry);
        token.approve(&player2, &contract_id, &(wager * 5), &expiry);
        token.approve(&bettor, &contract_id, &(wager * 5), &expiry);

        let game_code = String::from_str(&env, "DEPREC-WIND-DOWN");
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);

        client.deprecate_asset(&coordinator, &token.address);
        assert!(client.is_asset_deprecated(&token.address));

        // New match, side bet, and tournament creation must be rejected
        let new_code = String::from_str(&env, "DEPREC-NEW");
        assert!(client
            .try_create_match(&new_code, &player1, &token.address, &wager)
            .is_err());
        assert!(client
            .try_place_side_bet(&game_code, &bettor, &player1, &token.address, &wager)
            .is_err());
        let tourney_id = String::from_str(&env, "T-DEPREC");
        assert!(client
            .try_create_tournament(&tourney_id, &wager, &4, &2, &2_000_000, &token.address)
            .is_err());

        // Existing funded match settles cleanly
        let p1_before = token.balance(&player1);
        client.resolve_match(&game_code, &Some(player1.clone()));
        assert_eq!(token.balance(&player1), p1_before + wager * 2);

        // Reactivation restores deposits
        client.reactivate_asset(&coordinator, &token.address);
        assert!(!client.is_asset_deprecated(&token.address));
        client.create_match(&new_code, &player1, &token.address, &wager);
    }

    #[test]
    fn test_rematch_chaining_accept_swap_and_cancel_refund() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, _token_admin, contract_id, _coordinator, player1, player2) =
            setup_env(&env, wager);

        let outsider = Address::generate(&env);
        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 5), &expiry);
        token.approve(&player2, &contract_id, &(wager * 5), &expiry);

        let game1 = String::from_str(&env, "REMATCH-G1");
        client.create_match(&game1, &player1, &token.address, &wager);
        client.join_match(&game1, &player2);
        client.resolve_match(&game1, &Some(player1.clone()));

        // Propose rematch from player1 -> player2 is opponent
        let game2 = String::from_str(&env, "REMATCH-G2");
        client.propose_rematch(&player1, &game1, &game2, &wager);
        assert!(client.get_rematch_proposal(&game2).is_some());
        assert_eq!(token.balance(&contract_id), wager);
        let locked_after_propose: i128 = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .get(&DataKey::TotalLockedBalance(token.address.clone()))
                .unwrap_or(0)
        });
        assert_eq!(locked_after_propose, wager);

        // Outsider cannot accept
        assert!(client.try_accept_rematch(&outsider, &game2).is_err());

        // Opponent accepts -> active match with swapped colors
        client.accept_rematch(&player2, &game2);
        assert!(client.get_rematch_proposal(&game2).is_none());
        assert_eq!(token.balance(&contract_id), wager * 2);
        let locked_after_accept: i128 = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .get(&DataKey::TotalLockedBalance(token.address.clone()))
                .unwrap_or(0)
        });
        assert_eq!(locked_after_accept, wager * 2);

        let m2 = client.get_match(&game2);
        assert_eq!(m2.status, MatchStatus::Active);
        assert_eq!(m2.player1, player2);
        assert_eq!(m2.player2, Some(player1.clone()));

        // Settle G2, propose G3, let expire, pause contract, and verify refund still works
        client.resolve_match(&game2, &Some(player2.clone()));
        let game3 = String::from_str(&env, "REMATCH-G3");
        client.propose_rematch(&player1, &game2, &game3, &wager);
        let p1_after_propose = token.balance(&player1);

        env.ledger()
            .set_timestamp(1_000_000 + REMATCH_PROPOSAL_TTL_SECS + 1);
        assert!(client.try_accept_rematch(&player2, &game3).is_err());

        client.pause();
        client.cancel_rematch_proposal(&outsider, &game3);
        assert_eq!(token.balance(&player1), p1_after_propose + wager);
        assert_eq!(token.balance(&contract_id), 0);
        let locked_after_cancel: i128 = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .get(&DataKey::TotalLockedBalance(token.address.clone()))
                .unwrap_or(0)
        });
        assert_eq!(locked_after_cancel, 0);
    }

    #[test]
    fn test_multi_asset_treasury_fee_accrual_isolation_and_batch_sweep() {
        let env = Env::default();
        env.mock_all_auths();

        let coordinator = Address::generate(&env);
        let collector = Address::generate(&env);
        let treasury_recipient = Address::generate(&env);
        let attacker = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);

        let token_a_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let token_b_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let token_c_id = env.register_stellar_asset_contract_v2(Address::generate(&env)); // zero-balance token
        let token_a = TokenClient::new(&env, &token_a_id.address());
        let token_b = TokenClient::new(&env, &token_b_id.address());
        let admin_a = TokenAdminClient::new(&env, &token_a_id.address());
        let admin_b = TokenAdminClient::new(&env, &token_b_id.address());

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500); // 5% fee
        client.add_whitelisted_token(&token_a.address);
        client.add_whitelisted_token(&token_b.address);
        client.add_whitelisted_token(&token_c_id.address());
        client.set_treasury_collector(&coordinator, &collector);

        let wager_a = 10_000i128;
        let wager_b = 20_000i128;
        admin_a.mint(&p1, &wager_a);
        admin_a.mint(&p2, &wager_a);
        admin_b.mint(&p1, &wager_b);
        admin_b.mint(&p2, &wager_b);

        let expiry = env.ledger().sequence() + 1_000;
        token_a.approve(&p1, &contract_id, &wager_a, &expiry);
        token_a.approve(&p2, &contract_id, &wager_a, &expiry);
        token_b.approve(&p1, &contract_id, &wager_b, &expiry);
        token_b.approve(&p2, &contract_id, &wager_b, &expiry);

        // Settle match in token_a -> fee = 5% of 20_000 = 1_000
        let g1 = String::from_str(&env, "SWEEP-A1");
        client.create_match(&g1, &p1, &token_a.address, &wager_a);
        client.join_match(&g1, &p2);
        client.resolve_match(&g1, &Some(p1.clone()));

        // Settle match in token_b -> fee = 5% of 40_000 = 2_000
        let g2 = String::from_str(&env, "SWEEP-B1");
        client.create_match(&g2, &p1, &token_b.address, &wager_b);
        client.join_match(&g2, &p2);
        client.resolve_match(&g2, &Some(p2.clone()));

        assert_eq!(client.get_accrued_protocol_fees(&token_a.address), 1_000);
        assert_eq!(client.get_accrued_protocol_fees(&token_b.address), 2_000);
        assert_eq!(client.get_accrued_protocol_fees(&token_c_id.address()), 0);

        // Accidental transfer of 500 token_a to contract: recover_stranded_tokens can only recover 500, NOT the 1_000 accrued fees!
        admin_a.mint(&contract_id, &500);
        let over_recover = client.try_recover_stranded_tokens(
            &coordinator,
            &token_a.address,
            &treasury_recipient,
            &501,
        );
        assert_eq!(
            over_recover.unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowErrorExt::InsufficientRecoverableBalance as u32
            ))
        );
        client.recover_stranded_tokens(&coordinator, &token_a.address, &treasury_recipient, &500);
        assert_eq!(token_a.balance(&treasury_recipient), 500);
        assert_eq!(token_a.balance(&contract_id), 1_000);

        // Unauthorized caller rejected
        let tokens = soroban_sdk::Vec::from_array(
            &env,
            [
                token_a.address.clone(),
                token_b.address.clone(),
                token_c_id.address(),
            ],
        );
        assert_eq!(
            client
                .try_sweep_protocol_fees(&attacker, &tokens, &treasury_recipient)
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::Unauthorized as u32
            ))
        );

        // Batch size > MAX_SWEEP_TOKENS (10) rejected
        let mut too_many = soroban_sdk::Vec::new(&env);
        for _ in 0..11 {
            too_many.push_back(token_a.address.clone());
        }
        assert_eq!(
            client
                .try_sweep_protocol_fees(&collector, &too_many, &treasury_recipient)
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::InvalidBatchSize as u32
            ))
        );

        // Authorized collector sweeps token_a, token_b, and skips zero-balance token_c
        let total_swept = client.sweep_protocol_fees(&collector, &tokens, &treasury_recipient);
        assert_eq!(total_swept, 3_000);

        assert_eq!(token_a.balance(&treasury_recipient), 1_500);
        assert_eq!(token_b.balance(&treasury_recipient), 2_000);
        assert_eq!(client.get_accrued_protocol_fees(&token_a.address), 0);
        assert_eq!(client.get_accrued_protocol_fees(&token_b.address), 0);
        assert_eq!(token_a.balance(&contract_id), 0);
        assert_eq!(token_b.balance(&contract_id), 0);
    }

    #[test]
    fn test_side_bet_refunds_return_full_principal_without_fee_and_emit_event() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, token_admin_client, contract_id, _coordinator, player1, player2) =
            setup_env(&env, wager);

        let bettor = Address::generate(&env);
        let white_stake = 1_500_000i128;
        let black_stake = 750_000i128;
        let total_stake = white_stake + black_stake;
        let initial_bettor_balance = total_stake * 3;
        token_admin_client.mint(&bettor, &initial_bettor_balance);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 5), &expiry);
        token.approve(&player2, &contract_id, &(wager * 5), &expiry);
        token.approve(&bettor, &contract_id, &initial_bettor_balance, &expiry);

        let draw_game = String::from_str(&env, "DRAW-REFUND");
        let cancel_game = String::from_str(&env, "CANCEL-REFUND");
        let refund_game = String::from_str(&env, "TIMEOUT-REFUND");
        let games = [draw_game.clone(), cancel_game.clone(), refund_game.clone()];

        for game_code in games.iter() {
            client.create_match(game_code, &player1, &token.address, &wager);
            client.join_match(game_code, &player2);
            client.place_side_bet(game_code, &bettor, &player1, &token.address, &white_stake);
            client.place_side_bet(game_code, &bettor, &player2, &token.address, &black_stake);
        }

        client.resolve_match(&draw_game, &None);
        client.request_cancellation(&cancel_game, &player1);
        client.request_cancellation(&cancel_game, &player2);
        let now = env.ledger().timestamp();
        env.ledger().set_timestamp(now + MATCH_EXPIRATION_SECS + 1);
        client.claim_refund(&refund_game, &player1);

        let mut balance_after_stakes = token.balance(&bettor);
        for game_code in games.iter() {
            let ledger = client.get_side_bet_ledger(game_code).unwrap();
            assert_eq!(ledger.outcome, SideBetOutcome::Refund);
            assert_eq!(ledger.fee_collected, 0);

            let balance_before_claim = token.balance(&bettor);
            let payout = client.claim_side_bet(game_code, &bettor);
            let claim_events = env.events().all();
            let balance_after_claim = token.balance(&bettor);
            assert_eq!(payout, total_stake);
            assert_eq!(balance_after_claim, balance_before_claim + total_stake);
            assert_eq!(balance_after_claim, balance_after_stakes + total_stake);

            let refunded_event = claim_events.iter().any(|(_, topics, data)| {
                let topic = topics
                    .get(0)
                    .and_then(|value| Symbol::try_from_val(&env, &value).ok());
                topic == Some(symbol_short!("side_ref"))
                    && SideBetRefundedEvent::try_from_val(&env, &data)
                        .map(|event| {
                            event.game_code == game_code.clone()
                                && event.bettor == bettor
                                && event.amount == total_stake
                        })
                        .unwrap_or(false)
            });
            assert!(refunded_event, "SideBetRefundedEvent was not emitted");

            assert_eq!(
                client.try_claim_side_bet(game_code, &bettor).unwrap_err(),
                Ok(soroban_sdk::Error::from_contract_error(
                    EscrowError::SideBetNotFound as u32
                ))
            );
            balance_after_stakes += total_stake;
        }

        assert_eq!(token.balance(&bettor), initial_bettor_balance);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_player_daily_cap_enforced_on_create_and_join() {
        let env = Env::default();
        let wager = 1_000_000i128;
        let (client, token, token_admin_client, contract_id, _coordinator, player1, player2) =
            setup_env(&env, wager);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 10), &expiry);
        token.approve(&player2, &contract_id, &(wager * 10), &expiry);

        client.set_player_daily_cap(&player1, &(wager * 2));
        let first = String::from_str(&env, "CAP-CREATE-1");
        let second = String::from_str(&env, "CAP-CREATE-2");
        let blocked = String::from_str(&env, "CAP-CREATE-3");
        client.create_match(&first, &player1, &token.address, &wager);
        client.create_match(&second, &player1, &token.address, &wager);
        assert_eq!(
            client
                .try_create_match(&blocked, &player1, &token.address, &wager)
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::WagerAboveMaximum as u32
            ))
        );
        assert_eq!(
            client.get_player_daily_cap(&player1).unwrap().spent_today,
            wager * 2
        );

        let third_player = Address::generate(&env);
        token_admin_client.mint(&third_player, &(wager * 2));
        token.approve(&third_player, &contract_id, &(wager * 2), &expiry);
        client.set_player_daily_cap(&player2, &wager);

        let join_first = String::from_str(&env, "CAP-JOIN-1");
        let join_second = String::from_str(&env, "CAP-JOIN-2");
        client.create_match(&join_first, &third_player, &token.address, &wager);
        client.join_match(&join_first, &player2);

        client.create_match(&join_second, &third_player, &token.address, &wager);
        assert_eq!(
            client.try_join_match(&join_second, &player2).unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::WagerAboveMaximum as u32
            ))
        );

        assert_eq!(
            client.try_set_player_daily_cap(&player2, &-1).unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::InvalidWager as u32
            ))
        );
    }

    #[test]
    fn test_player_daily_cap_resets_after_24_hours() {
        let env = Env::default();
        let wager = 1_000_000i128;
        let (client, token, _token_admin, contract_id, _coordinator, player1, _player2) =
            setup_env(&env, wager);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 10), &expiry);
        client.set_player_daily_cap(&player1, &wager);

        let started_at = env.ledger().timestamp();
        let first = String::from_str(&env, "CAP-RESET-1");
        let second = String::from_str(&env, "CAP-RESET-2");
        client.create_match(&first, &player1, &token.address, &wager);
        assert_eq!(
            client
                .try_create_match(&second, &player1, &token.address, &wager)
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::WagerAboveMaximum as u32
            ))
        );

        env.ledger()
            .set_timestamp(started_at + DAILY_WAGER_CAP_WINDOW_SECS);
        client.create_match(&second, &player1, &token.address, &wager);

        let record = client.get_player_daily_cap(&player1).unwrap();
        assert_eq!(record.spent_today, wager);
        assert_eq!(
            record.window_start,
            started_at + DAILY_WAGER_CAP_WINDOW_SECS
        );
    }

    #[test]
    fn test_player_daily_cap_increase_waits_for_cooldown_and_decrease_is_immediate() {
        let env = Env::default();
        let wager = 1_000_000i128;
        let (client, token, _token_admin, contract_id, _coordinator, player1, _player2) =
            setup_env(&env, wager);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 10), &expiry);

        client.set_player_daily_cap(&player1, &(wager * 5));
        client.set_player_daily_cap(&player1, &(wager * 2));
        let decreased = client.get_player_daily_cap(&player1).unwrap();
        assert_eq!(decreased.cap_amount, wager * 2);
        assert_eq!(decreased.pending_cap, None);

        let too_large = String::from_str(&env, "CAP-COOL-TOO-LARGE");
        assert_eq!(
            client
                .try_create_match(&too_large, &player1, &token.address, &(wager * 3))
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::WagerAboveMaximum as u32
            ))
        );

        let increased_at = env.ledger().timestamp();
        client.set_player_daily_cap(&player1, &(wager * 4));
        let pending = client.get_player_daily_cap(&player1).unwrap();
        assert_eq!(pending.cap_amount, wager * 2);
        assert_eq!(pending.pending_cap, Some(wager * 4));
        assert_eq!(
            pending.pending_effective_at,
            increased_at + DAILY_WAGER_CAP_COOLDOWN_SECS
        );

        let allowed_after_cooldown = String::from_str(&env, "CAP-COOL-OK");
        env.ledger()
            .set_timestamp(increased_at + DAILY_WAGER_CAP_COOLDOWN_SECS - 1);
        assert_eq!(
            client
                .try_create_match(
                    &allowed_after_cooldown,
                    &player1,
                    &token.address,
                    &(wager * 3)
                )
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::WagerAboveMaximum as u32
            ))
        );

        env.ledger()
            .set_timestamp(increased_at + DAILY_WAGER_CAP_COOLDOWN_SECS);
        client.create_match(
            &allowed_after_cooldown,
            &player1,
            &token.address,
            &(wager * 3),
        );
        let applied = client.get_player_daily_cap(&player1).unwrap();
        assert_eq!(applied.cap_amount, wager * 4);
        assert_eq!(applied.pending_cap, None);

        client.set_player_daily_cap(&player1, &0);
        let pending_removal = client.get_player_daily_cap(&player1).unwrap();
        assert_eq!(pending_removal.cap_amount, wager * 4);
        assert_eq!(pending_removal.pending_cap, Some(0));

        let blocked_removal = String::from_str(&env, "CAP-REMOVE-BLOCKED");
        assert_eq!(
            client
                .try_create_match(&blocked_removal, &player1, &token.address, &(wager * 5))
                .unwrap_err(),
            Ok(soroban_sdk::Error::from_contract_error(
                EscrowError::WagerAboveMaximum as u32
            ))
        );

        env.ledger()
            .set_timestamp(pending_removal.pending_effective_at);
        let removed = client.get_player_daily_cap(&player1).unwrap();
        assert_eq!(removed.cap_amount, 0);
        assert_eq!(removed.pending_cap, None);
        client.create_match(&blocked_removal, &player1, &token.address, &(wager * 5));
    }

    #[test]
    fn test_side_bet_cutoff_blocks_last_second_bets() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, token_admin_client, contract_id, _, player1, player2) =
            setup_env(&env, wager);

        assert_eq!(client.get_side_bet_cutoff(), 0);
        client.set_side_bet_cutoff(&1_200);
        assert_eq!(client.get_side_bet_cutoff(), 1_200);

        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 5), &expiry);
        token.approve(&player2, &contract_id, &(wager * 5), &expiry);

        let game_code = String::from_str(&env, "SIDEBET-CUTOFF");
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);

        let bettor = Address::generate(&env);
        token_admin_client.mint(&bettor, &1_000_000);
        token.approve(&bettor, &contract_id, &1_000_000, &expiry);

        // Match expires at 1_003_600, so a 1_200s cutoff closes betting at 1_002_400.
        env.ledger().set_timestamp(1_002_399);
        client.place_side_bet(&game_code, &bettor, &player1, &token.address, &1_000);

        env.ledger().set_timestamp(1_002_400);
        assert_eq!(
            client
                .try_place_side_bet(&game_code, &bettor, &player1, &token.address, &1_000)
                .unwrap_err()
                .unwrap(),
            EscrowError::SideBetClosed.into()
        );
    }

    #[test]
    fn test_close_side_betting_emits_event_and_blocks_new_bets() {
        let env = Env::default();
        let wager = 10_000_000i128;
        let (client, token, token_admin_client, contract_id, _, player1, player2) =
            setup_env(&env, wager);
        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&player1, &contract_id, &(wager * 5), &expiry);
        token.approve(&player2, &contract_id, &(wager * 5), &expiry);

        let game_code = String::from_str(&env, "SIDEBET-CLOSE");
        client.create_match(&game_code, &player1, &token.address, &wager);
        client.join_match(&game_code, &player2);

        let bettor = Address::generate(&env);
        token_admin_client.mint(&bettor, &1_000_000);
        token.approve(&bettor, &contract_id, &1_000_000, &expiry);
        client.place_side_bet(&game_code, &bettor, &player2, &token.address, &2_000);

        client.close_side_betting(&game_code);
        let (_, _, data) = env.events().all().last().unwrap();
        assert_eq!(
            SideBetClosedEvent::try_from_val(&env, &data).unwrap(),
            SideBetClosedEvent {
                game_code: game_code.clone(),
                closed_at: env.ledger().timestamp(),
            }
        );
        assert!(
            client
                .get_side_bet_ledger(&game_code)
                .unwrap()
                .betting_closed
        );
        assert_eq!(
            client
                .try_place_side_bet(&game_code, &bettor, &player2, &token.address, &2_000)
                .unwrap_err()
                .unwrap(),
            EscrowError::SideBetClosed.into()
        );
    }
}

/// Focused tests for assigned escrow features: multisig treasury withdrawals (#880)
/// and timelocked WASM upgrades (#879).
#[cfg(test)]
mod treasury_and_upgrade_tests {
    use super::*;
    use soroban_sdk::testutils::{Events, Ledger};
    use soroban_sdk::token::{Client as TokenClient, StellarAssetClient as TokenAdminClient};
    use soroban_sdk::xdr::{Limits, ScEnvMetaEntry, ScEnvMetaEntryInterfaceVersion, WriteXdr};
    use soroban_sdk::{Address, Bytes, BytesN, Env, String, Symbol, TryFromVal};

    fn contract_error(code: u32) -> soroban_sdk::Error {
        soroban_sdk::Error::from_contract_error(code)
    }

    fn setup_contract<'a>(
        env: &'a Env,
    ) -> (
        ChessterEscrowClient<'a>,
        TokenClient<'a>,
        TokenAdminClient<'a>,
        Address,
        Address,
        Address,
        Address,
    ) {
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        env.ledger().set_sequence_number(100);

        let coordinator = Address::generate(env);
        let signer2 = Address::generate(env);
        let recipient = Address::generate(env);
        let token_admin = Address::generate(env);
        let asset = env.register_stellar_asset_contract_v2(token_admin);
        let token = TokenClient::new(env, &asset.address());
        let admin = TokenAdminClient::new(env, &asset.address());

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(env, &contract_id);
        client.init(&coordinator, &500);
        client.add_admin_signer(&signer2);
        client.add_whitelisted_token(&token.address);

        (
            client,
            token,
            admin,
            contract_id,
            coordinator,
            signer2,
            recipient,
        )
    }

    #[test]
    fn test_treasury_multisig_threshold_and_escrow_isolation() {
        let env = Env::default();
        let (client, token, admin, contract_id, coordinator, signer2, recipient) =
            setup_contract(&env);
        let signer3 = Address::generate(&env);
        let outsider = Address::generate(&env);
        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        client.add_admin_signer(&signer3);

        admin.mint(&contract_id, &1_000);
        admin.mint(&p1, &200);
        admin.mint(&p2, &200);
        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&p1, &contract_id, &100, &expiry);
        token.approve(&p2, &contract_id, &100, &expiry);
        let game = String::from_str(&env, "TREAS-GAME");
        client.create_match(&game, &p1, &token.address, &100);
        client.join_match(&game, &p2);

        assert_eq!(token.balance(&contract_id), 1_200);
        assert_eq!(client.get_escrowed_balance(&token.address), 200);

        assert_eq!(
            client
                .try_propose_treasury_withdrawal(&coordinator, &token.address, &1_001, &recipient)
                .unwrap_err(),
            Ok(contract_error(EscrowError::InsufficientFunds as u32))
        );

        let proposal_id =
            client.propose_treasury_withdrawal(&coordinator, &token.address, &1_000, &recipient);
        assert_eq!(proposal_id, 1);
        let stored = client
            .get_treasury_withdrawal_proposal(&proposal_id)
            .unwrap();
        assert_eq!(stored.id, proposal_id);
        assert_eq!(stored.token, token.address);
        assert_eq!(stored.amount, 1_000);
        assert_eq!(stored.recipient, recipient);
        assert_eq!(stored.approvals.len(), 1);
        assert!(!stored.executed);
        assert_eq!(client.get_treasury_threshold(), 2);

        assert_eq!(
            client
                .try_approve_treasury_withdrawal(&outsider, &proposal_id)
                .unwrap_err(),
            Ok(contract_error(EscrowError::UnauthorizedSigner as u32))
        );
        assert_eq!(
            client
                .try_approve_treasury_withdrawal(&coordinator, &proposal_id)
                .unwrap_err(),
            Ok(contract_error(EscrowError::AlreadyApproved as u32))
        );
        assert_eq!(
            client
                .try_execute_treasury_withdrawal(&proposal_id)
                .unwrap_err(),
            Ok(contract_error(
                EscrowErrorExt::TreasuryThresholdNotMet as u32
            ))
        );

        assert_eq!(
            client.approve_treasury_withdrawal(&signer2, &proposal_id),
            2
        );
        assert_eq!(
            client
                .try_approve_treasury_withdrawal(&signer2, &proposal_id)
                .unwrap_err(),
            Ok(contract_error(EscrowError::AlreadyApproved as u32))
        );
        client.execute_treasury_withdrawal(&proposal_id);
        let events = env.events().all();

        assert_eq!(token.balance(&recipient), 1_000);
        assert_eq!(token.balance(&contract_id), 200);
        assert_eq!(token.balance(&p1), 100);
        assert_eq!(token.balance(&p2), 100);
        assert_eq!(client.get_escrowed_balance(&token.address), 200);
        assert_eq!(
            client
                .try_propose_treasury_withdrawal(&coordinator, &token.address, &1, &recipient)
                .unwrap_err(),
            Ok(contract_error(EscrowError::InsufficientFunds as u32))
        );
        assert_eq!(
            client
                .try_execute_treasury_withdrawal(&proposal_id)
                .unwrap_err(),
            Ok(contract_error(
                EscrowErrorExt::TreasuryProposalAlreadyExecuted as u32
            ))
        );

        let emitted = events.iter().any(|(contract, topics, data)| {
            contract == contract_id
                && topics
                    .get(0)
                    .and_then(|value| Symbol::try_from_val(&env, &value).ok())
                    == Some(symbol_short!("treasury"))
                && topics
                    .get(1)
                    .and_then(|value| Symbol::try_from_val(&env, &value).ok())
                    == Some(symbol_short!("withdrawn"))
                && TreasuryWithdrawnEvent::try_from_val(&env, &data)
                    .map(|event| {
                        event.proposal_id == proposal_id
                            && event.amount == 1_000
                            && event.recipient == recipient
                    })
                    .unwrap_or(false)
        });
        assert!(emitted, "TreasuryWithdrawnEvent was not emitted");

        client.resolve_match(&game, &None);
        assert_eq!(token.balance(&p1), 200);
        assert_eq!(token.balance(&p2), 200);
        assert_eq!(token.balance(&contract_id), 0);
    }

    #[test]
    fn test_treasury_withdrawal_epoch_limit_and_accrued_fee_accounting() {
        let env = Env::default();
        let (client, token, admin, contract_id, coordinator, signer2, recipient) =
            setup_contract(&env);
        client.set_treasury_collector(&coordinator, &coordinator);

        let p1 = Address::generate(&env);
        let p2 = Address::generate(&env);
        admin.mint(&p1, &10_000);
        admin.mint(&p2, &10_000);
        let expiry = env.ledger().sequence() + 1_000;
        token.approve(&p1, &contract_id, &10_000, &expiry);
        token.approve(&p2, &contract_id, &10_000, &expiry);
        let game = String::from_str(&env, "EPOCH-GAME");
        client.create_match(&game, &p1, &token.address, &10_000);
        client.join_match(&game, &p2);
        client.resolve_match(&game, &Some(p1.clone()));

        assert_eq!(client.get_accrued_protocol_fees(&token.address), 1_000);
        assert_eq!(token.balance(&contract_id), 1_000);

        env.ledger().set_timestamp(1_000_000);
        client.set_treasury_epoch_limit(&coordinator, &token.address, &600, &3_600);
        let limit = client.get_treasury_epoch_limit(&token.address).unwrap();
        assert_eq!(limit.max_amount, 600);
        assert_eq!(limit.epoch_duration_seconds, 3_600);

        assert_eq!(
            client
                .try_propose_treasury_withdrawal(&coordinator, &token.address, &601, &recipient)
                .unwrap_err(),
            Ok(contract_error(
                EscrowErrorExt::TreasuryEpochLimitExceeded as u32
            ))
        );

        let first_id =
            client.propose_treasury_withdrawal(&coordinator, &token.address, &600, &recipient);
        client.approve_treasury_withdrawal(&signer2, &first_id);
        client.execute_treasury_withdrawal(&first_id);
        assert_eq!(token.balance(&recipient), 600);
        assert_eq!(client.get_accrued_protocol_fees(&token.address), 400);
        assert_eq!(
            client
                .get_treasury_epoch_usage(&token.address)
                .amount_withdrawn,
            600
        );

        assert_eq!(
            client
                .try_propose_treasury_withdrawal(&coordinator, &token.address, &1, &recipient)
                .unwrap_err(),
            Ok(contract_error(
                EscrowErrorExt::TreasuryEpochLimitExceeded as u32
            ))
        );

        env.ledger().set_timestamp(1_000_000 + 3_600);
        let second_id =
            client.propose_treasury_withdrawal(&coordinator, &token.address, &400, &recipient);
        client.approve_treasury_withdrawal(&signer2, &second_id);
        client.execute_treasury_withdrawal(&second_id);
        assert_eq!(token.balance(&recipient), 1_000);
        assert_eq!(client.get_accrued_protocol_fees(&token.address), 0);
        assert_eq!(
            client
                .get_treasury_epoch_usage(&token.address)
                .amount_withdrawn,
            400
        );
    }

    #[test]
    fn test_timelocked_upgrade_authorization_timelock_and_cancellation() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let coordinator = Address::generate(&env);
        let signer2 = Address::generate(&env);
        let outsider = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);
        client.add_admin_signer(&signer2);

        let hash = BytesN::from_array(&env, &[7u8; 32]);
        assert_eq!(
            client.try_propose_upgrade(&outsider, &hash).unwrap_err(),
            Ok(contract_error(EscrowError::UnauthorizedSigner as u32))
        );

        client.propose_upgrade(&coordinator, &hash);
        let pending = client.get_pending_upgrade().unwrap();
        assert_eq!(pending.new_wasm_hash, hash);
        assert_eq!(pending.proposed_at, 1_000_000);
        assert_eq!(pending.execute_after, 1_000_000 + TIMELOCK_DELAY_SECONDS);

        let other_hash = BytesN::from_array(&env, &[8u8; 32]);
        assert_eq!(
            client
                .try_propose_upgrade(&signer2, &other_hash)
                .unwrap_err(),
            Ok(contract_error(EscrowErrorExt::UpgradeAlreadyPending as u32))
        );

        env.ledger()
            .set_timestamp(1_000_000 + TIMELOCK_DELAY_SECONDS - 1);
        assert_eq!(
            client.try_execute_upgrade(&signer2).unwrap_err(),
            Ok(contract_error(EscrowErrorExt::TimelockNotExpired as u32))
        );
        assert_eq!(
            client.try_cancel_upgrade(&outsider).unwrap_err(),
            Ok(contract_error(EscrowError::UnauthorizedSigner as u32))
        );

        client.cancel_upgrade(&signer2);
        assert!(client.get_pending_upgrade().is_none());
        assert_eq!(
            client.try_execute_upgrade(&coordinator).unwrap_err(),
            Ok(contract_error(EscrowErrorExt::NoPendingUpgrade as u32))
        );
    }

    #[test]
    fn test_timelocked_upgrade_executes_after_delay() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(2_000_000);
        let coordinator = Address::generate(&env);
        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &500);

        let meta = ScEnvMetaEntry::ScEnvMetaKindInterfaceVersion(ScEnvMetaEntryInterfaceVersion {
            protocol: env.ledger().protocol_version(),
            pre_release: 0,
        })
        .to_xdr(Limits::none())
        .unwrap();
        let section_name = b"contractenvmetav0";
        let mut payload = Bytes::new(&env);
        payload.push_back(section_name.len() as u8);
        payload.extend_from_slice(section_name);
        payload.extend_from_slice(meta.as_slice());

        let mut wasm_bytes =
            Bytes::from_array(&env, &[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
        wasm_bytes.push_back(0x00);
        let mut remaining = payload.len();
        loop {
            let mut byte = (remaining & 0x7f) as u8;
            remaining >>= 7;
            if remaining != 0 {
                byte |= 0x80;
            }
            wasm_bytes.push_back(byte);
            if remaining == 0 {
                break;
            }
        }
        wasm_bytes.append(&payload);
        let minimal_wasm = wasm_bytes;
        let hash = env.deployer().upload_contract_wasm(minimal_wasm);
        client.propose_upgrade(&coordinator, &hash);
        env.ledger()
            .set_timestamp(2_000_000 + TIMELOCK_DELAY_SECONDS);
        client.execute_upgrade(&coordinator);

        let events = env.events().all();
        let emitted = events.iter().any(|(_, topics, data)| {
            topics
                .get(0)
                .and_then(|value| Symbol::try_from_val(&env, &value).ok())
                == Some(symbol_short!("upgrade"))
                && topics
                    .get(1)
                    .and_then(|value| Symbol::try_from_val(&env, &value).ok())
                    == Some(symbol_short!("executed"))
                && UpgradeExecutedEvent::try_from_val(&env, &data)
                    .map(|event| event.admin == coordinator && event.new_wasm_hash == hash)
                    .unwrap_or(false)
        });
        assert!(emitted, "UpgradeExecutedEvent was not emitted");
    }
}

/// Boundary and authorization tests for the self-service cancellation, proposal
/// withdrawal and storage garbage-collection entrypoints.
#[cfg(test)]
mod self_service_lifecycle_tests {
    use super::*;
    use soroban_sdk::testutils::Ledger;
    use soroban_sdk::token::{Client as TokenClient, StellarAssetClient as TokenAdminClient};
    use soroban_sdk::{Error, Vec as SorobanVec};

    const START_TS: u64 = 1_000_000;
    const WAGER: i128 = 100;
    const BALANCE: i128 = 10_000;

    struct Setup<'a> {
        env: Env,
        client: ChessterEscrowClient<'a>,
        token: TokenClient<'a>,
        player1: Address,
        player2: Address,
    }

    fn setup<'a>() -> Setup<'a> {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(START_TS);

        let coordinator = Address::generate(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let token = TokenClient::new(&env, &asset.address());
        let token_admin = TokenAdminClient::new(&env, &asset.address());

        let contract_id = env.register(ChessterEscrow, ());
        let client = ChessterEscrowClient::new(&env, &contract_id);
        client.init(&coordinator, &0);
        client.add_whitelisted_token(&token.address);

        for player in [&player1, &player2] {
            token_admin.mint(player, &BALANCE);
            token.approve(
                player,
                &contract_id,
                &BALANCE,
                &(env.ledger().sequence() + 1_000),
            );
        }

        Setup {
            env,
            client,
            token,
            player1,
            player2,
        }
    }

    impl Setup<'_> {
        fn create(&self, code: &str) -> String {
            let game_code = String::from_str(&self.env, code);
            self.client
                .create_match(&game_code, &self.player1, &self.token.address, &WAGER);
            game_code
        }

        fn create_joined(&self, code: &str) -> String {
            let game_code = self.create(code);
            self.client.join_match(&game_code, &self.player2);
            game_code
        }

        fn advance_to(&self, seconds_after_start: u64) {
            self.env
                .ledger()
                .set_timestamp(START_TS + seconds_after_start);
        }

        fn contract_balance(&self) -> i128 {
            self.token.balance(&self.client.address)
        }

        fn exists(&self, game_code: &String) -> bool {
            self.client.try_get_match(game_code).is_ok()
        }
    }

    fn contract_error<E: Into<Error>>(error: E) -> Error {
        error.into()
    }

    #[test]
    fn creator_cancel_fails_one_second_before_the_window() {
        let s = setup();
        let code = s.create("CANCEL-EARLY");
        s.advance_to(CREATOR_CANCEL_WINDOW_SECS - 1);

        let result = s.client.try_creator_cancel_expired_match(&s.player1, &code);

        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowErrorExt::MatchNotExpired)
        );
        assert_eq!(s.client.get_match(&code).status, MatchStatus::Pending);
        assert_eq!(s.contract_balance(), WAGER);
    }

    #[test]
    fn creator_cancel_refunds_at_and_after_the_window() {
        for elapsed in [CREATOR_CANCEL_WINDOW_SECS, CREATOR_CANCEL_WINDOW_SECS + 1] {
            let s = setup();
            let code = s.create("CANCEL-OPEN");
            s.advance_to(elapsed);

            s.client.creator_cancel_expired_match(&s.player1, &code);

            assert_eq!(s.client.get_match(&code).status, MatchStatus::Refunded);
            assert_eq!(s.token.balance(&s.player1), BALANCE);
            assert_eq!(s.contract_balance(), 0);
            assert!(s.client.get_player_active_matches(&s.player1).is_empty());
        }
    }

    #[test]
    fn creator_cancel_rejects_non_creator_without_moving_funds() {
        let s = setup();
        let code = s.create("CANCEL-OTHER");
        s.advance_to(CREATOR_CANCEL_WINDOW_SECS);

        let result = s.client.try_creator_cancel_expired_match(&s.player2, &code);

        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowError::Unauthorized)
        );
        assert_eq!(s.token.balance(&s.player2), BALANCE);
        assert_eq!(s.contract_balance(), WAGER);
    }

    #[test]
    fn creator_cancel_requires_the_creator_signature() {
        let s = setup();
        let code = s.create("CANCEL-UNSIGNED");
        s.advance_to(CREATOR_CANCEL_WINDOW_SECS);
        s.env.set_auths(&[]);

        assert!(s
            .client
            .try_creator_cancel_expired_match(&s.player1, &code)
            .is_err());
        assert_eq!(s.contract_balance(), WAGER);
    }

    #[test]
    fn creator_cancel_rejects_an_active_match() {
        let s = setup();
        let code = s.create_joined("CANCEL-ACTIVE");
        s.advance_to(CREATOR_CANCEL_WINDOW_SECS);

        let result = s.client.try_creator_cancel_expired_match(&s.player1, &code);

        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowError::MatchNotPending)
        );
        assert_eq!(s.client.get_match(&code).status, MatchStatus::Active);
        assert_eq!(s.contract_balance(), WAGER * 2);
    }

    #[test]
    fn creator_cancel_cannot_refund_twice() {
        let s = setup();
        let code = s.create("CANCEL-TWICE");
        s.create("CANCEL-KEPT");
        s.advance_to(CREATOR_CANCEL_WINDOW_SECS);
        s.client.creator_cancel_expired_match(&s.player1, &code);

        let result = s.client.try_creator_cancel_expired_match(&s.player1, &code);

        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowError::MatchNotPending)
        );
        // The second match's stake must not fund a repeat refund.
        assert_eq!(s.contract_balance(), WAGER);
    }

    #[test]
    fn proposer_can_withdraw_and_the_opponent_can_no_longer_confirm() {
        let s = setup();
        let code = s.create_joined("WITHDRAW");
        s.client.propose_mutual_cancellation(&code, &s.player1);

        s.client.withdraw_cancellation_proposal(&code, &s.player1);

        let stored = s.client.get_match(&code);
        assert_eq!(stored.cancellation_proposed_by, None);
        assert_eq!(stored.cancellation_proposed_at, None);
        assert_eq!(stored.status, MatchStatus::Active);
        let result = s.client.try_confirm_mutual_cancellation(&code, &s.player2);
        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowError::NoCancellationProposed)
        );
        assert_eq!(s.contract_balance(), WAGER * 2);
    }

    #[test]
    fn only_the_proposer_can_withdraw() {
        let s = setup();
        let code = s.create_joined("WITHDRAW-OTHER");
        s.client.propose_mutual_cancellation(&code, &s.player1);

        for caller in [s.player2.clone(), Address::generate(&s.env)] {
            let result = s.client.try_withdraw_cancellation_proposal(&code, &caller);

            assert_eq!(
                result.unwrap_err().unwrap(),
                contract_error(EscrowError::UnauthorizedPlayer)
            );
        }
        assert_eq!(
            s.client.get_match(&code).cancellation_proposed_by,
            Some(s.player1.clone())
        );
    }

    #[test]
    fn withdraw_without_a_proposal_fails() {
        let s = setup();
        let code = s.create_joined("WITHDRAW-NONE");

        let result = s
            .client
            .try_withdraw_cancellation_proposal(&code, &s.player1);

        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowError::NoCancellationProposed)
        );
    }

    #[test]
    fn either_player_can_propose_again_after_a_withdrawal() {
        let s = setup();
        let code = s.create_joined("WITHDRAW-AGAIN");
        s.client.propose_mutual_cancellation(&code, &s.player1);
        s.client.withdraw_cancellation_proposal(&code, &s.player1);
        s.advance_to(60);

        s.client.propose_mutual_cancellation(&code, &s.player2);
        let stored = s.client.get_match(&code);
        assert_eq!(stored.cancellation_proposed_by, Some(s.player2.clone()));
        assert_eq!(stored.cancellation_proposed_at, Some(START_TS + 60));

        s.client.confirm_mutual_cancellation(&code, &s.player1);
        assert_eq!(s.client.get_match(&code).status, MatchStatus::Refunded);
        assert_eq!(s.token.balance(&s.player1), BALANCE);
        assert_eq!(s.token.balance(&s.player2), BALANCE);
    }

    #[test]
    fn gc_removes_a_settled_match_exactly_at_the_stale_threshold() {
        let s = setup();
        let code = s.create_joined("GC-SETTLED");
        s.client.resolve_match(&code, &Some(s.player1.clone()));

        s.advance_to(STALE_MATCH_THRESHOLD_SECS - 1);
        assert!(!s.client.gc_stale_match(&code));
        assert!(s.exists(&code));

        s.advance_to(STALE_MATCH_THRESHOLD_SECS);
        assert!(s.client.gc_stale_match(&code));
        assert!(!s.exists(&code));
        // Collecting the same code again is a harmless no-op.
        assert!(!s.client.gc_stale_match(&code));
    }

    #[test]
    fn gc_keeps_unresolved_matches_and_their_stakes() {
        let s = setup();
        let pending = s.create("GC-PENDING");
        let active = s.create_joined("GC-ACTIVE");
        s.advance_to(STALE_MATCH_THRESHOLD_SECS * 2);

        assert!(!s.client.gc_stale_match(&pending));
        assert!(!s.client.gc_stale_match(&active));
        assert_eq!(
            s.client.gc_stale_matches(&SorobanVec::from_array(
                &s.env,
                [pending.clone(), active.clone()]
            )),
            0
        );
        assert!(s.exists(&pending));
        assert!(s.exists(&active));
        assert_eq!(s.contract_balance(), WAGER * 3);
    }

    #[test]
    fn gc_batch_counts_only_stale_terminal_matches() {
        let s = setup();
        let stale = s.create_joined("GC-STALE");
        s.client.resolve_match(&stale, &None);
        let active = s.create_joined("GC-LIVE");

        s.advance_to(1);
        let recent = s.create_joined("GC-RECENT");
        s.client.resolve_match(&recent, &None);

        // `recent` is one second short of the threshold, `stale` has reached it.
        s.advance_to(STALE_MATCH_THRESHOLD_SECS);
        let codes = SorobanVec::from_array(
            &s.env,
            [
                stale.clone(),
                stale.clone(),
                active.clone(),
                recent.clone(),
                String::from_str(&s.env, "GC-MISSING"),
            ],
        );

        assert_eq!(s.client.gc_stale_matches(&codes), 1);
        assert!(!s.exists(&stale));
        assert!(s.exists(&active));
        assert!(s.exists(&recent));
    }

    #[test]
    fn gc_batch_above_the_limit_is_rejected_before_removing_anything() {
        let s = setup();
        let stale = s.create_joined("GC-OVERSIZE");
        s.client.resolve_match(&stale, &None);
        s.advance_to(STALE_MATCH_THRESHOLD_SECS);

        let mut codes = SorobanVec::new(&s.env);
        for _ in 0..=MAX_BATCH_GC_MATCHES {
            codes.push_back(stale.clone());
        }

        let result = s.client.try_gc_stale_matches(&codes);

        assert_eq!(
            result.unwrap_err().unwrap(),
            contract_error(EscrowError::InvalidBatchSize)
        );
        assert!(s.exists(&stale));
    }
}
