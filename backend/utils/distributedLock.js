const { getRedisClient } = require("../config/redis");

const inMemoryLocks = new Map();
const activeHeartbeats = new Map();

// Configuration
const LOCK_RENEWAL_INTERVAL = 3000; // Renew every 3 seconds
const DEFAULT_LOCK_TTL = 10000; // 10 second default TTL

// Lua script for atomic lock renewal
const renewLockScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('pexpire', KEYS[1], ARGV[2])
else
    return 0
end
`;

// Lua script for atomic lock release
const releaseLockScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
else
    return 0
end
`;

// Atomic matchmaking claim (Issue #904).
// KEYS[1], KEYS[2] = wallet claim keys, KEYS[3] = ticket stream key
// ARGV[1] = owner token, ARGV[2] = claim TTL (ms), ARGV[3] = consumer group,
// ARGV[4], ARGV[5] = stream entry ids of the two tickets
// Returns 1 when both claims were taken and both tickets acknowledged, else 0.
// The pending check runs before any write, so a ticket that is gone (or a
// missing group, which raises an error) never leaves a claim behind.
const claimMatchPairScript = `
for i = 4, 5 do
    if #redis.call('XPENDING', KEYS[3], ARGV[3], ARGV[i], ARGV[i], 1) == 0 then
        return 0
    end
end
if not redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then
    return 0
end
if not redis.call('SET', KEYS[2], ARGV[1], 'NX', 'PX', ARGV[2]) then
    redis.call('DEL', KEYS[1])
    return 0
end
redis.call('XACK', KEYS[3], ARGV[3], ARGV[4], ARGV[5])
return 1
`;

/**
 * Run the atomic claim script. All three keys must live on the same Redis node
 * (a Redis Cluster would need a shared hash tag).
 * @returns {Promise<number>} 1 when claimed, 0 otherwise
 */
async function claimMatchPairLua(redis, { lockKeys, streamKey, group, ids, token, ttlMs }) {
  return Number(
    await redis.eval(
      claimMatchPairScript,
      3,
      lockKeys[0],
      lockKeys[1],
      streamKey,
      token,
      ttlMs,
      group,
      ids[0],
      ids[1]
    )
  );
}

/**
 * Non-atomic equivalent of the script for clients without EVAL (the in-memory
 * stream fake used by tests). Production clients always take the Lua path.
 */
async function claimMatchPairSequential(redis, { lockKeys, streamKey, group, ids, token, ttlMs }) {
  const held = [];
  const abort = async (acked = 0) => {
    for (const key of held) await redis.del(key);
    return { claimed: false, acked };
  };

  for (const key of lockKeys) {
    if (!(await redis.set(key, token, "PX", ttlMs, "NX"))) return abort();
    held.push(key);
  }
  for (const id of ids) {
    const pending = await redis.xpending(streamKey, group, id, id, 1);
    if (!pending || pending.length === 0) return abort();
  }

  const acked = Number(await redis.xack(streamKey, group, ...ids));
  return acked === ids.length ? { claimed: true, acked } : abort(acked);
}

/**
 * Claim two players' wallets and acknowledge their tickets as one operation.
 * Either both claims are held and both tickets acknowledged, or neither claim
 * is left behind.
 * @param {Object} redis - Redis client
 * @param {Object} params
 * @param {string[]} params.lockKeys - the two wallet claim keys
 * @param {string} params.streamKey - ticket stream
 * @param {string} params.group - consumer group holding the tickets
 * @param {string[]} params.ids - the two ticket entry ids
 * @param {string} params.token - claim owner
 * @param {number} params.ttlMs - claim TTL in milliseconds
 * @returns {Promise<{claimed: boolean, acked: number}>} `acked` is non-zero with
 *   `claimed: false` only if the fallback path acknowledged a single ticket
 */
async function claimMatchPairAtomic(redis, params) {
  if (typeof redis.eval !== "function") return claimMatchPairSequential(redis, params);
  const claimed = (await claimMatchPairLua(redis, params)) === 1;
  return { claimed, acked: claimed ? params.ids.length : 0 };
}

/**
 * Start heartbeat renewal for a distributed lock
 * @param {Object} redis - Redis client
 * @param {string} lockKey - Lock key in Redis
 * @param {string} token - Unique lock token
 * @param {number} ttlMs - TTL in milliseconds
 * @returns {string} heartbeatId - Unique identifier for this heartbeat
 */
function startHeartbeat(redis, lockKey, token, ttlMs) {
  const heartbeatId = `${lockKey}:${token}`;

  if (activeHeartbeats.has(heartbeatId)) {
    return heartbeatId; // Already running
  }

  const intervalId = setInterval(async () => {
    try {
      const renewed = await redis.eval(renewLockScript, 1, lockKey, token, ttlMs);

      if (!renewed) {
        console.warn(`[DistributedLock] Lock renewal failed for ${lockKey}, token no longer valid`);
        stopHeartbeat(heartbeatId);
      }
    } catch (error) {
      console.error(`[DistributedLock] Heartbeat renewal error for ${lockKey}:`, error.message);
      stopHeartbeat(heartbeatId);
    }
  }, LOCK_RENEWAL_INTERVAL);

  // Unref to prevent blocking process exit
  if (typeof intervalId.unref === "function") {
    intervalId.unref();
  }

  activeHeartbeats.set(heartbeatId, { intervalId, lockKey, token });
  return heartbeatId;
}

/**
 * Stop heartbeat renewal
 * @param {string} heartbeatId - Heartbeat identifier
 */
function stopHeartbeat(heartbeatId) {
  const heartbeat = activeHeartbeats.get(heartbeatId);
  if (heartbeat) {
    clearInterval(heartbeat.intervalId);
    activeHeartbeats.delete(heartbeatId);
  }
}

/**
 * Acquire a distributed lock with optional auto-renewal
 * @param {string} key - Lock identifier
 * @param {number} ttlMs - Lock TTL in milliseconds
 * @param {Object} options - Options object
 * @param {boolean} options.autoRenew - Enable automatic lease renewal
 * @returns {Object} Lock handle with token and release function
 */
async function acquireLock(key, ttlMs = DEFAULT_LOCK_TTL, options = {}) {
  const { autoRenew = false } = options;
  const redis = getRedisClient();
  const lockKey = `lock:${key}`;
  const token = `${Date.now()}-${Math.random().toString(36).substring(2)}`;

  if (redis) {
    const acquired = await redis.set(lockKey, token, "PX", ttlMs, "NX");
    if (!acquired) {
      return null; // Lock already held
    }

    let heartbeatId = null;
    if (autoRenew) {
      heartbeatId = startHeartbeat(redis, lockKey, token, ttlMs);
    }

    return {
      token,
      lockKey,
      heartbeatId,
      release: async () => {
        if (heartbeatId) {
          stopHeartbeat(heartbeatId);
        }
        await redis.eval(releaseLockScript, 1, lockKey, token);
      },
    };
  } else {
    // In-memory fallback
    if (inMemoryLocks.has(lockKey)) {
      return null; // Lock already held
    }

    inMemoryLocks.set(lockKey, token);

    // Auto-expire fallback (no heartbeat in memory mode)
    const timeout = setTimeout(() => {
      if (inMemoryLocks.get(lockKey) === token) {
        inMemoryLocks.delete(lockKey);
      }
    }, ttlMs);

    if (typeof timeout.unref === "function") {
      timeout.unref();
    }

    return {
      token,
      lockKey,
      heartbeatId: null,
      release: async () => {
        clearTimeout(timeout);
        if (inMemoryLocks.get(lockKey) === token) {
          inMemoryLocks.delete(lockKey);
        }
      },
    };
  }
}

/**
 * Execute a function with distributed lock protection and auto-renewal
 * @param {string} key - Lock identifier
 * @param {number} ttlMs - Lock TTL in milliseconds
 * @param {Function} fn - Function to execute
 * @param {Object} options - Options object
 * @param {boolean} options.autoRenew - Enable automatic lease renewal for long operations
 * @returns {*} Result of fn()
 */
async function withLock(key, ttlMs, fn, options = {}) {
  const lock = await acquireLock(key, ttlMs, options);

  if (!lock) {
    throw new Error("Concurrent move in progress, try again");
  }

  try {
    return await fn();
  } finally {
    await lock.release();
  }
}

/**
 * Get active heartbeat count (for monitoring/debugging)
 */
function getActiveHeartbeatCount() {
  return activeHeartbeats.size;
}

module.exports = {
  withLock,
  acquireLock,
  startHeartbeat,
  stopHeartbeat,
  getActiveHeartbeatCount,
  claimMatchPairAtomic,
  claimMatchPairLua,
  claimMatchPairScript,
  LOCK_RENEWAL_INTERVAL,
  DEFAULT_LOCK_TTL,
};
