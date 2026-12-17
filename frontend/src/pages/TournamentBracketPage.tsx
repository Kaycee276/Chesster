import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Eye, LoaderCircle, RefreshCw, Trophy, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  fetchTournamentById,
  normalizeBracketMatch,
  type BackendBracketMatch,
  type Tournament,
  type TournamentBracketMatch,
} from "../api/tournamentApi";
import { socketService } from "../api/socket";
import { getRoundLabels, upsertBracketMatch } from "../utils/tournamentRounds";

function totalRoundsFor(matches: TournamentBracketMatch[], tournament: Tournament | null): number {
  const maxRound = matches.reduce((max, match) => Math.max(max, Number(match.round) || 0), 0);
  const maxPlayers = Number(tournament?.max_players) || 0;
  const roundsFromSize = maxPlayers > 1 ? Math.ceil(Math.log2(maxPlayers)) : 0;
  return Math.max(maxRound, roundsFromSize, 1);
}

function MatchCard({
  match,
  onReady,
}: {
  match: TournamentBracketMatch;
  onReady: (match: TournamentBracketMatch) => void;
}) {
  const { t } = useTranslation();
  const isLive = match.status === "live";
  const isReady = match.status === "ready";
  const statusLabel = isLive
    ? t("tournament.statusActive", "Live")
    : isReady
    ? t("tournament.matchReady", "Match Ready")
    : match.status;

  return (
    <article className="flex min-h-28 flex-col gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) p-3 shadow-sm">
      <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-(--text-tertiary)">
        <span>Match {match.position}</span>
        <span className={isLive ? "text-(--success)" : "text-(--text-secondary)"}>
          {statusLabel}
        </span>
      </div>
      <div className="flex flex-1 flex-col justify-center gap-1 text-sm font-semibold">
        <span className={match.winner === match.player_one ? "text-(--accent-primary)" : ""}>
          {match.player_one || t("tournament.tbd", "TBD")}
        </span>
        <span className="text-[10px] font-normal text-(--text-tertiary)">vs</span>
        <span className={match.winner === match.player_two ? "text-(--accent-primary)" : ""}>
          {match.player_two || t("tournament.tbd", "TBD")}
        </span>
      </div>
      {isLive && match.game_code && (
        <Link
          to={`/spectate/${match.game_code}`}
          className="inline-flex items-center justify-center gap-1 rounded-lg bg-(--accent-dark) px-2 py-1.5 text-xs font-bold hover:bg-(--accent-primary)"
        >
          <Eye size={13} />
          {t("tournament.watchAsSpectator", "Watch as spectator")}
        </Link>
      )}
      {isReady && (
        <button
          type="button"
          onClick={() => onReady(match)}
          className="rounded-lg border border-(--accent-primary)/50 px-2 py-1.5 text-xs font-bold text-(--accent-primary) hover:bg-(--accent-primary)/10"
        >
          {t("tournament.matchReady", "Match Ready")}
        </button>
      )}
    </article>
  );
}

export default function TournamentBracketPage() {
  const { t } = useTranslation();
  const { tournamentId } = useParams<{ tournamentId: string }>();
  const [tournament, setTournament] = useState<Tournament | null>(null);
  const [matches, setMatches] = useState<TournamentBracketMatch[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [readyMatch, setReadyMatch] = useState<TournamentBracketMatch | null>(null);

  const [isLive, setIsLive] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadTournament = useCallback(async () => {
    if (!tournamentId) return;
    const data = await fetchTournamentById(tournamentId);
    setTournament(data);
    setMatches(data.bracket_matches ?? []);
    setError(null);
  }, [tournamentId]);

  useEffect(() => {
    if (!tournamentId) return;
    let active = true;
    fetchTournamentById(tournamentId)
      .then((data) => {
        if (!active) return;
        setTournament(data);
        setMatches(data.bracket_matches ?? []);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Failed to load bracket");
      });
    return () => {
      active = false;
    };
  }, [tournamentId]);

  // Live bracket updates over the tournament Socket.IO room (Issue #895).
  useEffect(() => {
    if (!tournamentId) return;
    socketService.connect();
    socketService.joinTournament(tournamentId);
    const unsubscribe = socketService.onTournamentBracketUpdates({
      onConnectionChange: setIsLive,
      onTournamentUpdated: (event) => {
        if (String(event?.tournamentId) !== String(tournamentId)) return;
        const raw = (event.bracket_matches ?? event.tournament?.bracket_matches) as BackendBracketMatch[] | undefined;
        if (event.tournament) {
          setTournament((current) => (current ? { ...current, ...(event.tournament as Partial<Tournament>) } : current));
        }
        if (Array.isArray(raw)) setMatches(raw.map(normalizeBracketMatch));
      },
      onBracketMatchUpdated: (event) => {
        if (String(event?.tournamentId) !== String(tournamentId) || !event.match) return;
        const incoming = normalizeBracketMatch(event.match as unknown as BackendBracketMatch, 0);
        setMatches((current) => {
          const previous = current.find((match) => match.id === incoming.id);
          // Keep the existing slot when the payload omits its position.
          const merged = previous && event.match.position === undefined
            ? { ...incoming, position: previous.position }
            : incoming;
          return upsertBracketMatch(current, merged);
        });
      },
    });
    return () => {
      unsubscribe();
      socketService.leaveTournament(tournamentId);
    };
  }, [tournamentId]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadTournament();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Failed to load bracket");
    } finally {
      setRefreshing(false);
    }
  };

  const totalRounds = useMemo(() => totalRoundsFor(matches, tournament), [matches, tournament]);
  const roundLabels = useMemo(
    () =>
      getRoundLabels(totalRounds, (key, fallback, options) =>
        String(t(key, { defaultValue: fallback, ...(options ?? {}) })),
      ),
    [totalRounds, t],
  );

  const matchesByRound = useMemo(
    () =>
      roundLabels.map((_, roundIndex) =>
        matches
          .filter((match) => Number(match.round) === roundIndex + 1)
          .sort((a, b) => a.position - b.position),
      ),
    [matches, roundLabels],
  );

  if (error) {
    return <main className="mx-auto max-w-6xl p-6"><p className="text-(--warning)">{error}</p></main>;
  }

  if (!tournament) {
    return <main className="flex min-h-screen items-center justify-center"><LoaderCircle className="animate-spin" /></main>;
  }

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-8 sm:px-6">
      <Link to="/tournaments" className="mb-6 inline-flex items-center gap-2 text-sm text-(--text-secondary) hover:text-(--text)">
        <ArrowLeft size={16} /> {t("tournament.backToTournaments", "Back to tournaments")}
      </Link>
      <header className="mb-8 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Trophy className="mt-1 text-(--accent-primary)" />
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-(--text-tertiary)">{t("tournament.bracketTitle", "Tournament bracket")}</p>
            <h1 className="text-3xl font-bold">{tournament.title}</h1>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span
            role="status"
            data-testid="bracket-live-indicator"
            className={`inline-flex items-center gap-1.5 font-semibold ${isLive ? "text-(--success)" : "text-(--text-tertiary)"}`}
          >
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${isLive ? "bg-(--success) animate-pulse" : "bg-(--text-tertiary)"}`} />
            {isLive ? t("tournament.liveUpdates", "Live") : t("tournament.offlineUpdates", "Offline")}
          </span>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            aria-label={t("tournament.refreshBracket", "Refresh bracket")}
            className="inline-flex items-center gap-1 rounded-lg border border-(--border) px-2 py-1 text-(--text-secondary) hover:text-(--text) disabled:opacity-50"
          >
            <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
            {t("tournament.refresh", "Refresh")}
          </button>
        </div>
      </header>
      <section
        aria-label={t("tournament.bracketTitle", "Tournament bracket")}
        className="grid gap-5 overflow-x-auto"
        style={{ gridTemplateColumns: `repeat(${roundLabels.length}, minmax(12rem, 1fr))` }}
      >
        {roundLabels.map((label, index) => (
          <div key={`${index}-${label}`} className="flex flex-col gap-3">
            <h2 className="text-sm font-bold uppercase tracking-wider text-(--text-secondary)">{label}</h2>
            {matchesByRound[index].length === 0 ? (
              <p className="rounded-xl border border-dashed border-(--border) p-4 text-sm text-(--text-tertiary)">{t("tournament.matchesPending", "Matches pending")}</p>
            ) : (
              matchesByRound[index].map((match) => <MatchCard key={match.id} match={match} onReady={setReadyMatch} />)
            )}
          </div>
        ))}
      </section>
      {readyMatch && (
        <div role="dialog" aria-modal="true" aria-labelledby="match-ready-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-(--border) bg-(--bg-secondary) p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="match-ready-title" className="text-xl font-bold">{t("tournament.readyModalTitle", "Tournament Match Ready")}</h2>
                <p className="mt-2 text-sm text-(--text-secondary)">
                  {readyMatch.player_one || t("tournament.tbd", "TBD")} vs {readyMatch.player_two || t("tournament.tbd", "TBD")}
                </p>
              </div>
              <button type="button" aria-label={t("common.close", "Close")} onClick={() => setReadyMatch(null)}><X size={18} /></button>
            </div>
            <button type="button" onClick={() => setReadyMatch(null)} className="mt-6 w-full rounded-xl bg-(--accent-dark) py-2.5 font-bold hover:bg-(--accent-primary)">
              {t("tournament.continue", "Continue")}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
