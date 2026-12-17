import { useCallback, useEffect, useRef, useState } from "react";
import { puzzleApi, type Puzzle } from "../api/puzzleApi";
import { startCountdownTicker } from "../services/countdownTicker";

export type PuzzleRushVariant = "blitz_3m" | "survival";
export type PuzzleRushStatus = "idle" | "running" | "finished";
export type PuzzleRushFinishReason = "three_strikes" | "time_expired" | "manual";

export interface PuzzleRushResult {
  puzzleId: string;
  fen: string;
  rating: number;
  solved: boolean;
  timeSpentMs: number;
}

export interface PuzzleRushHighScores {
  blitz_3m: number;
  survival: number;
}

export const PUZZLE_RUSH_STORAGE_KEY = "chesster:puzzle_rush_high_scores";
export const PUZZLE_RUSH_START_RATING = 800;
export const PUZZLE_RUSH_RATING_STEP = 75;
export const PUZZLE_RUSH_PREFETCH_SIZE = 3;
export const PUZZLE_RUSH_BLITZ_MS = 180_000;
export const PUZZLE_RUSH_MAX_STRIKES = 3;

const createDefaultHighScores = (): PuzzleRushHighScores => ({
  blitz_3m: 0,
  survival: 0,
});

function readHighScores(): PuzzleRushHighScores {
  if (typeof window === "undefined" || !window.localStorage) {
    return createDefaultHighScores();
  }

  try {
    const raw = window.localStorage.getItem(PUZZLE_RUSH_STORAGE_KEY);
    if (!raw) return createDefaultHighScores();
    const parsed = JSON.parse(raw) as Partial<PuzzleRushHighScores> | null;
    return {
      blitz_3m:
        typeof parsed?.blitz_3m === "number" && Number.isFinite(parsed.blitz_3m) && parsed.blitz_3m > 0
          ? Math.floor(parsed.blitz_3m)
          : 0,
      survival:
        typeof parsed?.survival === "number" && Number.isFinite(parsed.survival) && parsed.survival > 0
          ? Math.floor(parsed.survival)
          : 0,
    };
  } catch {
    return createDefaultHighScores();
  }
}

function persistHighScores(scores: PuzzleRushHighScores): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(PUZZLE_RUSH_STORAGE_KEY, JSON.stringify(scores));
  } catch {
    // Storage can be unavailable in private browsing or when the quota is full.
  }
}

export function getPuzzleRushRating(index: number): number {
  return PUZZLE_RUSH_START_RATING + Math.max(0, index) * PUZZLE_RUSH_RATING_STEP;
}

function getVariantDuration(variant: PuzzleRushVariant): number | null {
  return variant === "blitz_3m" ? PUZZLE_RUSH_BLITZ_MS : null;
}

export function usePuzzleRush() {
  const [status, setStatus] = useState<PuzzleRushStatus>("idle");
  const [variant, setVariantState] = useState<PuzzleRushVariant>("blitz_3m");
  const [currentPuzzle, setCurrentPuzzle] = useState<Puzzle | null>(null);
  const [score, setScore] = useState(0);
  const [strikes, setStrikes] = useState(0);
  const [remainingMs, setRemainingMs] = useState<number | null>(PUZZLE_RUSH_BLITZ_MS);
  const [history, setHistory] = useState<PuzzleRushResult[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finishReason, setFinishReason] = useState<PuzzleRushFinishReason | null>(null);
  const [highScores, setHighScores] = useState<PuzzleRushHighScores>(readHighScores);
  const [isNewBest, setIsNewBest] = useState(false);

  const statusRef = useRef<PuzzleRushStatus>("idle");
  const variantRef = useRef<PuzzleRushVariant>("blitz_3m");
  const currentPuzzleRef = useRef<Puzzle | null>(null);
  const scoreRef = useRef(0);
  const strikesRef = useRef(0);
  const historyRef = useRef<PuzzleRushResult[]>([]);
  const highScoresRef = useRef(highScores);
  const queueRef = useRef<Puzzle[]>([]);
  const knownPuzzleIdsRef = useRef<Set<string>>(new Set());
  const nextPuzzleIndexRef = useRef(0);
  const lastFetchedIdRef = useRef<string | undefined>(undefined);
  const puzzleStartedAtRef = useRef(0);
  const currentResolvedRef = useRef(false);
  const runIdRef = useRef(0);
  const prefetchingRunRef = useRef<number | null>(null);
  const pendingRefillRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const tickerStopRef = useRef<(() => void) | null>(null);
  const deadlineRef = useRef<number | null>(null);

  const stopTicker = useCallback(() => {
    tickerStopRef.current?.();
    tickerStopRef.current = null;
  }, []);

  const finalizeRun = useCallback(
    (reason: PuzzleRushFinishReason) => {
      if (statusRef.current !== "running") return;

      const puzzle = currentPuzzleRef.current;
      if (puzzle && !currentResolvedRef.current) {
        currentResolvedRef.current = true;
        const timedOutResult: PuzzleRushResult = {
          puzzleId: puzzle.id,
          fen: puzzle.fen,
          rating: puzzle.rating,
          solved: false,
          timeSpentMs: Math.max(0, Date.now() - puzzleStartedAtRef.current),
        };
        historyRef.current = [...historyRef.current, timedOutResult];
        setHistory(historyRef.current);
      }

      statusRef.current = "finished";
      setStatus("finished");
      stopTicker();
      if (reason === "time_expired") setRemainingMs(0);
      abortRef.current?.abort();
      abortRef.current = null;

      const best = highScoresRef.current[variantRef.current] ?? 0;
      if (scoreRef.current > best) {
        const nextScores: PuzzleRushHighScores = {
          ...highScoresRef.current,
          [variantRef.current]: scoreRef.current,
        };
        highScoresRef.current = nextScores;
        setHighScores(nextScores);
        persistHighScores(nextScores);
        setIsNewBest(true);
      } else {
        setIsNewBest(false);
      }

      setFinishReason(reason);
    },
    [stopTicker],
  );

  const fillQueue = useCallback(
    async (runId: number) => {
      if (prefetchingRunRef.current === runId) {
        pendingRefillRef.current = true;
        return;
      }
      prefetchingRunRef.current = runId;
      pendingRefillRef.current = false;

      try {
        let keepFilling = true;
        while (keepFilling && runIdRef.current === runId && statusRef.current === "running") {
          pendingRefillRef.current = false;
          while (
            runIdRef.current === runId &&
            statusRef.current === "running" &&
            (currentPuzzleRef.current === null || queueRef.current.length < PUZZLE_RUSH_PREFETCH_SIZE)
          ) {
            const signal = abortRef.current?.signal;
            if (!signal || signal.aborted) break;

            const puzzleIndex = nextPuzzleIndexRef.current;
            nextPuzzleIndexRef.current = puzzleIndex + 1;
            const targetRating = getPuzzleRushRating(puzzleIndex);
            let candidate = await puzzleApi.fetchAdaptivePuzzle(
              targetRating,
              lastFetchedIdRef.current,
              signal,
            );

            if (runIdRef.current !== runId || statusRef.current !== "running") break;
            if (knownPuzzleIdsRef.current.has(candidate.id)) {
              candidate = await puzzleApi.fetchAdaptivePuzzle(targetRating, candidate.id, signal);
              if (runIdRef.current !== runId || statusRef.current !== "running") break;
            }

            knownPuzzleIdsRef.current.add(candidate.id);
            lastFetchedIdRef.current = candidate.id;

            if (currentPuzzleRef.current === null) {
              currentPuzzleRef.current = candidate;
              setCurrentPuzzle(candidate);
              puzzleStartedAtRef.current = Date.now();
              currentResolvedRef.current = false;
              setIsLoading(false);
            } else {
              queueRef.current = [...queueRef.current, candidate];
              setQueuedCount(queueRef.current.length);
            }
          }
          keepFilling = pendingRefillRef.current;
        }
      } catch (err) {
        if (runIdRef.current !== runId || statusRef.current !== "running") return;
        setError(err instanceof Error ? err.message : "Failed to load the next puzzle");
        if (currentPuzzleRef.current === null) {
          stopTicker();
          statusRef.current = "idle";
          setStatus("idle");
          setIsLoading(false);
        }
      } finally {
        if (prefetchingRunRef.current === runId) prefetchingRunRef.current = null;
      }
    },
    [stopTicker],
  );

  const advanceAfterAttempt = useCallback(
    (runId: number) => {
      if (runIdRef.current !== runId || statusRef.current !== "running") return;

      const [nextPuzzle, ...remainingQueue] = queueRef.current;
      if (nextPuzzle) {
        queueRef.current = remainingQueue;
        setQueuedCount(remainingQueue.length);
        currentPuzzleRef.current = nextPuzzle;
        setCurrentPuzzle(nextPuzzle);
        puzzleStartedAtRef.current = Date.now();
        currentResolvedRef.current = false;
        setIsLoading(false);
      } else {
        currentPuzzleRef.current = null;
        setCurrentPuzzle(null);
        setIsLoading(true);
      }

      void fillQueue(runId);
    },
    [fillQueue],
  );

  const recordAttempt = useCallback(
    (solved: boolean) => {
      if (statusRef.current !== "running") return;
      const puzzle = currentPuzzleRef.current;
      if (!puzzle || currentResolvedRef.current) return;

      currentResolvedRef.current = true;
      const result: PuzzleRushResult = {
        puzzleId: puzzle.id,
        fen: puzzle.fen,
        rating: puzzle.rating,
        solved,
        timeSpentMs: Math.max(0, Date.now() - puzzleStartedAtRef.current),
      };
      historyRef.current = [...historyRef.current, result];
      setHistory(historyRef.current);

      if (solved) {
        scoreRef.current += 1;
        setScore(scoreRef.current);
      } else {
        strikesRef.current += 1;
        setStrikes(strikesRef.current);
      }

      if (!solved && strikesRef.current >= PUZZLE_RUSH_MAX_STRIKES) {
        finalizeRun("three_strikes");
        return;
      }

      advanceAfterAttempt(runIdRef.current);
    },
    [advanceAfterAttempt, finalizeRun],
  );

  const solveCurrentPuzzle = useCallback(() => recordAttempt(true), [recordAttempt]);
  const recordIncorrectMove = useCallback(() => recordAttempt(false), [recordAttempt]);

  const start = useCallback(
    (selectedVariant: PuzzleRushVariant = variantRef.current) => {
      const runId = runIdRef.current + 1;
      runIdRef.current = runId;
      stopTicker();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      prefetchingRunRef.current = null;
      pendingRefillRef.current = false;

      variantRef.current = selectedVariant;
      setVariantState(selectedVariant);
      statusRef.current = "running";
      setStatus("running");
      currentPuzzleRef.current = null;
      setCurrentPuzzle(null);
      scoreRef.current = 0;
      setScore(0);
      strikesRef.current = 0;
      setStrikes(0);
      historyRef.current = [];
      setHistory([]);
      queueRef.current = [];
      setQueuedCount(0);
      knownPuzzleIdsRef.current = new Set();
      nextPuzzleIndexRef.current = 0;
      lastFetchedIdRef.current = undefined;
      currentResolvedRef.current = false;
      setError(null);
      setFinishReason(null);
      setIsNewBest(false);
      setIsLoading(true);

      const duration = getVariantDuration(selectedVariant);
      setRemainingMs(duration);
      if (duration !== null) {
        deadlineRef.current = Date.now() + duration;
        tickerStopRef.current = startCountdownTicker(() => {
          if (
            runIdRef.current !== runId ||
            statusRef.current !== "running" ||
            deadlineRef.current === null
          ) {
            return;
          }
          const nextRemaining = Math.max(0, deadlineRef.current - Date.now());
          setRemainingMs(nextRemaining);
          if (nextRemaining <= 0) finalizeRun("time_expired");
        });
      } else {
        deadlineRef.current = null;
      }

      void fillQueue(runId);
    },
    [fillQueue, finalizeRun, stopTicker],
  );

  const reset = useCallback(() => {
    runIdRef.current += 1;
    stopTicker();
    abortRef.current?.abort();
    abortRef.current = null;
    prefetchingRunRef.current = null;
    pendingRefillRef.current = false;
    deadlineRef.current = null;

    statusRef.current = "idle";
    setStatus("idle");
    currentPuzzleRef.current = null;
    setCurrentPuzzle(null);
    scoreRef.current = 0;
    setScore(0);
    strikesRef.current = 0;
    setStrikes(0);
    historyRef.current = [];
    setHistory([]);
    queueRef.current = [];
    setQueuedCount(0);
    knownPuzzleIdsRef.current = new Set();
    nextPuzzleIndexRef.current = 0;
    lastFetchedIdRef.current = undefined;
    currentResolvedRef.current = false;
    setIsLoading(false);
    setError(null);
    setFinishReason(null);
    setIsNewBest(false);
    setRemainingMs(getVariantDuration(variantRef.current));
  }, [stopTicker]);

  const setVariant = useCallback((nextVariant: PuzzleRushVariant) => {
    if (statusRef.current === "running") return;
    variantRef.current = nextVariant;
    setVariantState(nextVariant);
    if (statusRef.current === "idle") setRemainingMs(getVariantDuration(nextVariant));
  }, []);

  const finishRun = useCallback(() => finalizeRun("manual"), [finalizeRun]);

  const retry = useCallback(() => {
    if (statusRef.current !== "running") return;
    setError(null);
    if (currentPuzzleRef.current === null) setIsLoading(true);
    void fillQueue(runIdRef.current);
  }, [fillQueue]);

  useEffect(
    () => () => {
      runIdRef.current += 1;
      tickerStopRef.current?.();
      abortRef.current?.abort();
    },
    [],
  );

  return {
    status,
    variant,
    currentPuzzle,
    score,
    strikes,
    remainingMs,
    history,
    queuedCount,
    personalBest: highScores[variant],
    highScores,
    isLoading,
    error,
    finishReason,
    isNewBest,
    start,
    reset,
    setVariant,
    solveCurrentPuzzle,
    recordIncorrectMove,
    finishRun,
    retry,
  };
}
