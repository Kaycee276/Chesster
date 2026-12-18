import type { TournamentBracketMatch } from "../api/tournamentApi";

/** Minimal translator: key, English fallback, interpolation values. */
export type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string;

/**
 * Label for one round of a knockout bracket, counted from the final
 * (Issue #895): Finals, Semifinals, Quarterfinals, Round of 16, then
 * "Round N" for earlier rounds. Works for any bracket size.
 */
export function getRoundLabel(round: number, totalRounds: number, t?: Translate): string {
  const tr: Translate = (key, fallback, options) => (t ? t(key, fallback, options) : fallback);
  const fromEnd = totalRounds - round;
  if (fromEnd === 0) return tr("tournament.finals", "Finals");
  if (fromEnd === 1) return tr("tournament.semifinals", "Semifinals");
  if (fromEnd === 2) return tr("tournament.quarterfinals", "Quarterfinals");
  if (fromEnd === 3) return tr("tournament.roundOf16Label", "Round of 16");
  return tr("tournament.roundNumber", `Round ${round}`, { round });
}

/** Labels for every round, in order, for a bracket with `totalRounds` rounds. */
export function getRoundLabels(totalRounds: number, t?: Translate): string[] {
  const rounds = Math.max(1, Math.floor(totalRounds) || 1);
  return Array.from({ length: rounds }, (_, index) => getRoundLabel(index + 1, rounds, t));
}

/** Insert or replace one bracket match by id, keeping round/position order. */
export function upsertBracketMatch(
  matches: TournamentBracketMatch[],
  incoming: TournamentBracketMatch,
): TournamentBracketMatch[] {
  const exists = matches.some((match) => match.id === incoming.id);
  const next = exists
    ? matches.map((match) => (match.id === incoming.id ? { ...match, ...incoming } : match))
    : [...matches, incoming];
  return next.sort((a, b) => a.round - b.round || a.position - b.position);
}
