import { Gauge, SkipForward } from "lucide-react";
import MoveBadge from "./MoveBadge";
import {
  findNextCriticalPly,
  formatAccuracy,
  MOVE_QUALITY_META,
  type AccuracySummary,
  type MoveQuality,
} from "../../utils/moveAccuracy";
import type { OpeningInfo } from "../../utils/openingEco";

/** Rows shown in the breakdown. "Good" is the Excellent tier of the classifier. */
const ROWS: MoveQuality[] = ["brilliant", "best", "good", "inaccuracy", "mistake", "blunder"];

type Side = "white" | "black";

interface AccuracySummaryCardProps {
  white: AccuracySummary;
  black: AccuracySummary;
  /** Per-ply classifications (white moves at even indexes). */
  moves: ReadonlyArray<{ quality: MoveQuality }>;
  /** Currently displayed ply, -1 for the start position. */
  currentIndex: number;
  /** Seeks the board and move navigator to a ply. */
  onSeek: (index: number) => void;
  opening?: OpeningInfo | null;
}

/**
 * Post-game accuracy summary: opening badge, per-side accuracy and a
 * classification breakdown. Counts and the "Next critical move" button seek
 * the board to the matching ply.
 */
export default function AccuracySummaryCard({
  white,
  black,
  moves,
  currentIndex,
  onSeek,
  opening,
}: AccuracySummaryCardProps) {
  const summaries: Record<Side, AccuracySummary> = { white, black };
  const nextCritical = findNextCriticalPly(moves, currentIndex);

  const seekQuality = (side: Side, quality: MoveQuality) => {
    const target = findNextCriticalPly(moves, currentIndex, {
      side,
      qualities: new Set([quality]),
    });
    if (target !== null) onSeek(target);
  };

  return (
    <section
      aria-label="Accuracy summary"
      className="shrink-0 rounded-xl bg-(--bg-secondary) border border-(--border) p-2.5 flex flex-col gap-2"
    >
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-(--accent-primary)">
        <Gauge size={11} /> Accuracy
        {opening && (
          <span
            data-testid="opening-badge"
            title={opening.name}
            className="ml-auto max-w-[70%] truncate rounded-full border border-(--border) bg-(--bg) px-2 py-0.5 normal-case font-medium text-(--text-secondary)"
          >
            {opening.eco && <span className="font-mono font-bold mr-1">{opening.eco}</span>}
            {opening.name}
          </span>
        )}
      </div>

      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] uppercase tracking-wide text-(--text-tertiary)">
            <th scope="col" className="text-left font-semibold">
              <span className="sr-only">Classification</span>
            </th>
            <th scope="col" className="text-right font-semibold">White</th>
            <th scope="col" className="text-right font-semibold">Black</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className="text-left font-semibold">Accuracy</th>
            {(["white", "black"] as const).map((side) => (
              <td key={side} className="text-right font-mono font-bold" data-testid={`${side}-accuracy`}>
                {summaries[side].total === 0 ? "—" : `${formatAccuracy(summaries[side].accuracy)}%`}
              </td>
            ))}
          </tr>
          {ROWS.map((quality) => {
            if (quality === "brilliant" && white.counts.brilliant + black.counts.brilliant === 0) {
              return null;
            }
            return (
              <tr key={quality}>
                <th scope="row" className="text-left font-normal">
                  <MoveBadge quality={quality} cpl={0} evalBefore={null} evalAfter={null} />
                  <span className="ml-1 text-(--text-secondary)">
                    {MOVE_QUALITY_META[quality].label}
                  </span>
                </th>
                {(["white", "black"] as const).map((side) => {
                  const count = summaries[side].counts[quality];
                  return (
                    <td key={side} className="text-right font-mono">
                      {count > 0 ? (
                        <button
                          type="button"
                          onClick={() => seekQuality(side, quality)}
                          aria-label={`${count} ${MOVE_QUALITY_META[quality].label} moves for ${side}, jump to next`}
                          data-testid={`${side}-${quality}-count`}
                          className="px-1.5 rounded hover:bg-(--bg) underline decoration-dotted cursor-pointer"
                        >
                          {count}
                        </button>
                      ) : (
                        <span data-testid={`${side}-${quality}-count`}>0</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>

      <button
        type="button"
        onClick={() => nextCritical !== null && onSeek(nextCritical)}
        disabled={nextCritical === null}
        className="flex items-center justify-center gap-1.5 rounded-lg border border-(--border) px-2 py-1 text-[11px] font-semibold text-(--text) hover:bg-(--bg) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        <SkipForward size={12} /> Next blunder / mistake
      </button>
    </section>
  );
}
