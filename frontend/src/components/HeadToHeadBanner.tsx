import { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronUp, Swords } from "lucide-react";
import {
  fetchHeadToHead,
  type HeadToHeadMatch,
  type HeadToHeadSummary,
} from "../api/profileApi";

interface HeadToHeadBannerProps {
  currentUserAddress: string | null | undefined;
  opponentAddress: string | null | undefined;
  opponentName: string;
  limit?: number;
}

type LoadState =
  | { key: string; status: "success"; summary: HeadToHeadSummary }
  | { key: string; status: "error"; message: string };

const RESULT_STYLES: Record<HeadToHeadMatch["result"], string> = {
  win: "bg-green-500/15 text-green-400 border-green-500/30",
  loss: "bg-red-500/15 text-red-400 border-red-500/30",
  draw: "bg-(--bg-tertiary) text-(--text-secondary) border-(--border)",
};

const RESULT_LABELS: Record<HeadToHeadMatch["result"], string> = {
  win: "Win",
  loss: "Loss",
  draw: "Draw",
};

function formatXlm(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatDate(iso: string | null): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "Unknown date";
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function HeadToHeadBanner({
  currentUserAddress,
  opponentAddress,
  opponentName,
  limit = 5,
}: HeadToHeadBannerProps) {
  const matchesId = useId();
  const enabled = Boolean(
    currentUserAddress && opponentAddress && currentUserAddress !== opponentAddress,
  );
  const requestKey = `${currentUserAddress ?? ""}:${opponentAddress ?? ""}:${limit}`;
  const [reloadKey, setReloadKey] = useState(0);
  const [loadState, setLoadState] = useState<LoadState | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!enabled || !currentUserAddress || !opponentAddress) return;
    const key = `${requestKey}:${reloadKey}`;
    const controller = new AbortController();

    fetchHeadToHead(currentUserAddress, opponentAddress, limit, controller.signal)
      .then((summary) => {
        if (!controller.signal.aborted) setLoadState({ key, status: "success", summary });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadState({
          key,
          status: "error",
          message: error instanceof Error ? error.message : "Failed to load rivalry stats",
        });
      });

    return () => controller.abort();
  }, [enabled, currentUserAddress, opponentAddress, limit, requestKey, reloadKey]);

  if (!enabled || !currentUserAddress || !opponentAddress) return null;

  const activeKey = `${requestKey}:${reloadKey}`;
  const current = loadState?.key === activeKey ? loadState : null;

  if (!current) {
    return (
      <section
        aria-busy="true"
        aria-label="Loading head-to-head record"
        className="animate-pulse rounded-2xl border border-(--border) bg-(--bg-secondary) p-5"
      >
        <div className="h-4 w-36 rounded bg-(--bg-tertiary)" />
        <div className="mt-4 h-2.5 w-full rounded-full bg-(--bg-tertiary)" />
        <div className="mt-3 h-4 w-56 rounded bg-(--bg-tertiary)" />
      </section>
    );
  }

  if (current.status === "error") {
    return (
      <section
        aria-label="Head-to-head"
        className="flex items-center justify-between gap-3 rounded-2xl border border-(--border) bg-(--bg-secondary) px-5 py-4"
      >
        <p className="text-sm text-(--text-secondary)">Rivalry stats are unavailable right now.</p>
        <button
          type="button"
          onClick={() => setReloadKey((key) => key + 1)}
          className="rounded-lg border border-(--border) bg-(--bg) px-3 py-1.5 text-xs font-semibold text-(--text-secondary) transition-colors hover:text-(--text)"
        >
          Retry
        </button>
      </section>
    );
  }

  const { summary } = current;
  const total = summary.playerAWins + summary.playerBWins + summary.draws;
  const winPct = total > 0 ? (summary.playerAWins / total) * 100 : 0;
  const drawPct = total > 0 ? (summary.draws / total) * 100 : 0;
  const lossPct = total > 0 ? (summary.playerBWins / total) * 100 : 0;
  const delta = summary.netWagerDeltaPlayerA;
  const deltaLabel =
    delta > 0
      ? `+${formatXlm(delta)} XLM`
      : delta < 0
        ? `−${formatXlm(Math.abs(delta))} XLM`
        : "0 XLM";
  const deltaClass = delta > 0 ? "text-green-400" : delta < 0 ? "text-red-400" : "text-(--text-tertiary)";

  return (
    <section
      aria-label="Head-to-head"
      className="flex flex-col gap-4 rounded-2xl border border-(--border) bg-(--bg-secondary) p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-(--accent-dark)/25 text-(--accent-primary)">
            <Swords size={18} />
          </span>
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-(--text-tertiary)">
              Head to Head
            </h2>
            <p className="text-sm font-semibold">
              You {summary.playerAWins} <span aria-hidden="true">–</span> {summary.draws}{" "}
              <span aria-hidden="true">–</span> {summary.playerBWins} {opponentName}
            </p>
          </div>
        </div>

        <div className="text-right">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
            Net wagers
          </span>
          <span className={`font-mono text-sm font-bold ${deltaClass}`}>{deltaLabel}</span>
        </div>
      </div>

      {total === 0 ? (
        <p className="text-sm text-(--text-tertiary)">No matches played against this opponent yet</p>
      ) : (
        <>
          <div
            role="img"
            aria-label={`Record: ${summary.playerAWins} wins, ${summary.draws} draws, ${summary.playerBWins} losses`}
            className="flex h-2.5 w-full overflow-hidden rounded-full bg-(--bg-tertiary)"
          >
            {winPct > 0 && <span className="h-full bg-green-500" style={{ width: `${winPct}%` }} />}
            {drawPct > 0 && <span className="h-full bg-(--text-tertiary)/60" style={{ width: `${drawPct}%` }} />}
            {lossPct > 0 && <span className="h-full bg-red-500" style={{ width: `${lossPct}%` }} />}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-(--text-secondary)">
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-green-500" />You {summary.playerAWins} W</span>
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-(--text-tertiary)/60" />{summary.draws} D</span>
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-500" />{summary.playerBWins} L</span>
            <span className="text-(--text-tertiary)">· {summary.totalGames} {summary.totalGames === 1 ? "game" : "games"}</span>
          </div>

          {summary.recentMatches.length > 0 && (
            <div className="border-t border-(--border) pt-3">
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={matchesId}
                onClick={() => setExpanded((value) => !value)}
                className="flex items-center gap-1.5 text-xs font-semibold text-(--accent-primary) transition-colors hover:text-(--text)"
              >
                {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                {expanded ? "Hide recent matches" : `Show recent matches (${summary.recentMatches.length})`}
              </button>

              {expanded && (
                <ul id={matchesId} className="mt-3 flex flex-col divide-y divide-(--border) overflow-hidden rounded-xl border border-(--border) bg-(--bg)">
                  {summary.recentMatches.map((match) => (
                    <li key={match.gameCode} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
                      <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${RESULT_STYLES[match.result]}`}>
                        {RESULT_LABELS[match.result]}
                      </span>
                      <span className="text-xs text-(--text-tertiary)">
                        {formatDate(match.playedAt)} · as {match.color}
                      </span>
                      {match.wagerAmount > 0 && (
                        <span className="font-mono text-xs text-(--text-secondary)">
                          {formatXlm(match.wagerAmount)} XLM
                        </span>
                      )}
                      <Link
                        to={`/analysis/${encodeURIComponent(match.gameCode)}`}
                        className="ml-auto text-xs font-semibold text-(--accent-primary) hover:underline"
                      >
                        Analyze game
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
