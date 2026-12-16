const axios = require("axios");
const supabase = require("../config/supabase");

const COMMISSION_TIERS = [
	{ minimumVolume: 2500, tier: "gold", commissionBps: 2000 },
	{ minimumVolume: 500, tier: "silver", commissionBps: 1500 },
	{ minimumVolume: 0, tier: "bronze", commissionBps: 1000 },
];

function getCommissionTier(totalReferredVolume) {
	const volume = Number(totalReferredVolume);
	if (!Number.isFinite(volume) || volume < 0) {
		throw new Error("Referred wager volume must be a non-negative number");
	}
	return COMMISSION_TIERS.find((tier) => volume >= tier.minimumVolume);
}

function normalizeAmount(value) {
	if (typeof value === "bigint") return value;
	if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
	if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
	throw new Error("Rake amount must be a non-negative integer");
}

function maskWalletAddress(address) {
	if (!address || typeof address !== "string") return "";
	if (address.length <= 8) return address;
	return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

class ReferralService {
	constructor({ db = supabase, payoutTransfer } = {}) {
		this.db = db;
		this.payoutTransfer = payoutTransfer || this.requestPayoutTransfer.bind(this);
	}

	calculateCommission(rakeAmount, totalReferredVolume = 0) {
		const { commissionBps } = getCommissionTier(totalReferredVolume);
		return (normalizeAmount(rakeAmount) * BigInt(commissionBps)) / 10000n;
	}

	async getReferrerTier(walletAddress) {
		if (!walletAddress) throw new Error("Referrer wallet is required");
		const { data, error } = await this.db.rpc("get_referrer_tier", {
			p_referrer_wallet: walletAddress,
		});
		if (error) throw error;

		const row = Array.isArray(data) ? data[0] : data;
		if (!row) return { tier: "bronze", totalReferredVolume: "0", commissionBps: 1000 };
		return {
			tier: row.tier,
			totalReferredVolume: String(row.total_referred_volume || "0"),
			commissionBps: Number(row.commission_bps),
		};
	}

	async creditReferralCommission(gameId, rakeAmount, loserWallet) {
		if (!gameId || !loserWallet) throw new Error("Game ID and loser wallet are required");
		const { data, error } = await this.db.rpc("credit_referral_commission", {
			p_game_id: gameId,
			p_rake_amount: normalizeAmount(rakeAmount).toString(),
			p_loser_wallet: loserWallet,
		});
		if (error) throw error;

		const creditedAmount = BigInt(data || 0);
		return { credited: creditedAmount > 0n, amount: creditedAmount.toString() };
	}

	async getReferredUsers(walletAddress, { page = 1, limit = 20, status = "all" } = {}) {
		if (!walletAddress) throw new Error("Referrer wallet is required");

		const parsedPage = Number.parseInt(page, 10);
		const safePage = Number.isNaN(parsedPage) ? 1 : Math.max(1, parsedPage);
		const parsedLimit = Number.parseInt(limit, 10);
		const safeLimit = Number.isNaN(parsedLimit) ? 20 : Math.min(50, Math.max(1, parsedLimit));
		const from = (safePage - 1) * safeLimit;
		const to = from + safeLimit - 1;

		let query = this.db
			.from("referral_program")
			.select("referred_address, referred_at, status", { count: "exact" })
			.eq("referrer_address", walletAddress);

		if (status && status !== "all") {
			query = query.eq("status", status);
		}

		const { data, count, error } = await query
			.order("referred_at", { ascending: false })
			.range(from, to);

		if (error) throw error;

		const rows = data || [];
		const total = typeof count === "number" ? count : rows.length;
		const totalPages = total === 0 ? 0 : Math.ceil(total / safeLimit);

		const items = rows.map((row) => ({
			address: maskWalletAddress(row.referred_address),
			referredAt: row.referred_at,
			status: row.status,
			matchesPlayed: Number(row.matches_played || 0),
			commissionEarned: String(row.commission_earned || "0"),
		}));

		return {
			items,
			pagination: {
				page: safePage,
				limit: safeLimit,
				total,
				totalPages,
			},
		};
	}

	async getStats(walletAddress) {
		const { data: user, error: userError } = await this.db
			.from("users")
			.select("referral_code, claimable_commission")
			.eq("wallet_address", walletAddress)
			.single();
		if (userError) throw userError;

		const { data: rewards, error: rewardsError } = await this.db
			.from("referral_rewards")
			.select("amount, status")
			.eq("referrer_wallet", walletAddress);
		if (rewardsError) throw rewardsError;

		const totals = (rewards || []).reduce(
			(result, reward) => {
				const amount = BigInt(reward.amount);
				result.totalEarned += amount;
				if (reward.status === "claimed") result.totalClaimed += amount;
				return result;
			},
			{ totalEarned: 0n, totalClaimed: 0n },
		);

		return {
			referralCode: user.referral_code,
			claimableCommission: String(user.claimable_commission || "0"),
			totalEarned: totals.totalEarned.toString(),
			totalClaimed: totals.totalClaimed.toString(),
			rewardCount: (rewards || []).length,
		};
	}

	async claimCommission(walletAddress) {
		const { data, error } = await this.db.rpc("begin_referral_commission_claim", {
			p_referrer_wallet: walletAddress,
		});
		if (error) throw error;

		const claim = Array.isArray(data) ? data[0] : data;
		if (!claim) throw new Error("No commission available to claim");

		try {
			const payout = await this.payoutTransfer({
				walletAddress,
				amount: String(claim.amount),
				claimId: claim.claim_id,
			});
			const transactionHash = payout.transactionHash || payout.txHash || payout.id;
			if (!transactionHash) throw new Error("Payout provider did not return a transaction hash");

			const { error: completeError } = await this.db.rpc("complete_referral_commission_claim", {
				p_claim_id: claim.claim_id,
				p_payout_tx_hash: transactionHash,
			});
			if (completeError) throw completeError;

			return { claimId: claim.claim_id, amount: String(claim.amount), transactionHash };
		} catch (claimError) {
			await this.db.rpc("fail_referral_commission_claim", {
				p_claim_id: claim.claim_id,
				p_failure_reason: claimError.message,
			});
			throw claimError;
		}
	}

	async requestPayoutTransfer(payload) {
		if (!process.env.REFERRAL_PAYOUT_URL) {
			throw new Error("Referral payout provider is not configured");
		}
		const response = await axios.post(process.env.REFERRAL_PAYOUT_URL, payload, {
			headers: process.env.REFERRAL_PAYOUT_API_KEY
				? { Authorization: `Bearer ${process.env.REFERRAL_PAYOUT_API_KEY}` }
				: {},
			timeout: Number(process.env.REFERRAL_PAYOUT_TIMEOUT_MS) || 10000,
		});
		return response.data;
	}

	async getPendingReferrerBalances(minThreshold = 10) {
		const { data, error } = await this.db
			.from("claimable_commission_ledger")
			.select("referrer_address, amount_lumens")
			.eq("status", "pending");

		if (error) throw error;

		const balanceMap = new Map();
		(data || []).forEach((record) => {
			const address = record.referrer_address;
			const amount = typeof record.amount_lumens === "string"
				? BigInt(record.amount_lumens)
				: BigInt(Math.round(record.amount_lumens));

			if (balanceMap.has(address)) {
				balanceMap.set(address, balanceMap.get(address) + amount);
			} else {
				balanceMap.set(address, amount);
			}
		});

		const eligible = [];
		balanceMap.forEach((total, address) => {
			if (total >= BigInt(minThreshold)) {
				eligible.push({ referrer_address: address, total_amount: total.toString() });
			}
		});

		return eligible;
	}

	async processAutoClaimBatch(thresholdAmount = 10) {
		const eligible = await this.getPendingReferrerBalances(thresholdAmount);
		const results = [];

		for (const item of eligible) {
			const { referrer_address, total_amount } = item;

			try {
				const { data: records, error: fetchError } = await this.db
					.from("claimable_commission_ledger")
					.select("id")
					.eq("referrer_address", referrer_address)
					.eq("status", "pending");

				if (fetchError) throw fetchError;

				if (!records || records.length === 0) continue;

				const payout = await this.payoutTransfer({
					walletAddress: referrer_address,
					amount: total_amount,
					claimId: `auto-claim-${referrer_address}-${Date.now()}`,
				});

				const transactionHash = payout.transactionHash || payout.txHash || payout.id;
				if (!transactionHash) throw new Error("Payout provider did not return transaction hash");

				const recordIds = records.map((r) => r.id);
				const { error: updateError } = await this.db
					.from("claimable_commission_ledger")
					.update({ status: "claimed", claimed_at: new Date().toISOString() })
					.in("id", recordIds);

				if (updateError) throw updateError;

				results.push({
					referrer_address,
					amount: total_amount,
					transactionHash,
					recordCount: recordIds.length,
				});
			} catch (batchError) {
				results.push({
					referrer_address,
					error: batchError.message,
					amount: total_amount,
				});
			}
		}

		return results;
	}
}

module.exports = new ReferralService();
module.exports.ReferralService = ReferralService;
module.exports.getCommissionTier = getCommissionTier;
module.exports.COMMISSION_TIERS = COMMISSION_TIERS;
