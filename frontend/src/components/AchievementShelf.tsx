import { useEffect, useId, useState } from "react";
import { Award, Lock, Medal, ShieldCheck, Trophy } from "lucide-react";
import {
  fetchPlayerAchievements,
  type Achievement,
  type AchievementTier,
  type PlayerAchievements,
} from "../api/profileApi";

interface AchievementShelfProps {
  address: string;
}

type StatusFilter = "all" | "unlocked" | "locked";
type LoadState =
  | { key: string; status: "success"; data: PlayerAchievements }
  | { key: string; status: "error"; message: string };

const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unlocked", label: "Unlocked" },
  { key: "locked", label: "Locked" },
];

const TIER_STYLES: Record<
  AchievementTier,
  { card: string; badge: string; label: string; icon: typeof Award }
> = {
  bronze: {
    card: "border-amber-600/50 bg-amber-600/10",
    badge: "bg-amber-600/20 text-amber-500",
    label: "Bronze",
    icon: Medal,
  },
  silver: {
    card: "border-slate-400/50 bg-slate-400/10",
    badge: "bg-slate-400/20 text-slate-300",
    label: "Silver",
    icon: Award,
  },
  gold: {
    card: "border-yellow-500/50 bg-yellow-500/10",
    badge: "bg-yellow-500/20 text-yellow-400",
    label: "Gold",
    icon: Trophy,
  },
  platinum: {
    card: "border-cyan-400/50 bg-cyan-400/10",
    badge: "bg-cyan-400/20 text-cyan-300",
    label: "Platinum",
    icon: ShieldCheck,
  },
};

function formatUnlockDate(iso: string | null): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "Unlock date unavailable";
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function AchievementCard({ achievement }: { achievement: Achievement }) {
  const tooltipId = useId();
  const [tooltipVisible, setTooltipVisible] = useState(false);
  const tier = TIER_STYLES[achievement.tier];
  const Icon = achievement.unlocked ? tier.icon : Lock;

  return (
    <div className="relative">
      <button
        type="button"
        data-testid={`achievement-${achievement.key}`}
        data-tier={achievement.tier}
        data-unlocked={achievement.unlocked}
        aria-describedby={tooltipId}
        onMouseEnter={() => setTooltipVisible(true)}
        onMouseLeave={() => setTooltipVisible(false)}
        onFocus={() => setTooltipVisible(true)}
        onBlur={() => setTooltipVisible(false)}
        onClick={() => setTooltipVisible((value) => !value)}
        className={`flex h-full w-full flex-col gap-2 rounded-xl border p-3 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-primary) ${
          achievement.unlocked
            ? tier.card
            : "border-dashed border-(--border) bg-(--bg) opacity-60 grayscale"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${achievement.unlocked ? tier.badge : "bg-(--bg-tertiary) text-(--text-tertiary)"}`}>
            <Icon size={16} aria-hidden="true" />
          </span>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${achievement.unlocked ? tier.badge : "bg-(--bg-tertiary) text-(--text-tertiary)"}`}>
            {tier.label}
          </span>
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-bold">{achievement.title}</p>
          <p className="mt-0.5 text-[11px] capitalize text-(--text-tertiary)">
            {achievement.category} · {achievement.xpReward} XP
          </p>
          <p className="mt-1 text-[11px] text-(--text-secondary)">
            {achievement.unlocked
              ? `Unlocked ${formatUnlockDate(achievement.unlockedAt)}`
              : "Locked milestone"}
          </p>
        </div>
      </button>

      <span
        id={tooltipId}
        role="tooltip"
        className={
          tooltipVisible
            ? "absolute bottom-full left-1/2 z-20 mb-2 w-56 -translate-x-1/2 rounded-lg border border-(--border) bg-(--bg) p-2.5 text-xs shadow-xl"
            : "sr-only"
        }
      >
        <strong className="block text-(--text)">{achievement.title}</strong>
        <span className="mt-1 block text-(--text-secondary)">
          {achievement.description || "Complete the milestone to unlock this badge."}
        </span>
        <span className="mt-1 block text-(--text-tertiary)">
          {achievement.unlocked
            ? `Unlocked ${formatUnlockDate(achievement.unlockedAt)} · ${achievement.xpReward} XP`
            : `Locked · ${tier.label} tier · ${achievement.xpReward} XP`}
        </span>
      </span>
    </div>
  );
}

export default function AchievementShelf({ address }: AchievementShelfProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [reloadKey, setReloadKey] = useState(0);
  const [loadState, setLoadState] = useState<LoadState | null>(null);
  const requestKey = `${address}:${reloadKey}`;

  useEffect(() => {
    if (!address) return;
    const key = `${address}:${reloadKey}`;
    const controller = new AbortController();

    fetchPlayerAchievements(address, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setLoadState({ key, status: "success", data });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadState({
          key,
          status: "error",
          message: error instanceof Error ? error.message : "Failed to load achievements",
        });
      });

    return () => controller.abort();
  }, [address, reloadKey]);

  if (!address) return null;

  const current = loadState?.key === requestKey ? loadState : null;

  if (!current) {
    return (
      <section
        aria-busy="true"
        aria-label="Loading achievements"
        className="animate-pulse rounded-2xl border border-(--border) bg-(--bg-secondary) p-5"
      >
        <div className="h-4 w-40 rounded bg-(--bg-tertiary)" />
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="h-24 rounded-xl bg-(--bg-tertiary)" />
          ))}
        </div>
      </section>
    );
  }

  if (current.status === "error") {
    return (
      <section
        aria-label="Achievements"
        className="flex items-center justify-between gap-3 rounded-2xl border border-(--border) bg-(--bg-secondary) px-5 py-4"
      >
        <p className="text-sm text-(--text-secondary)">Achievements could not be loaded right now.</p>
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

  const { data } = current;
  const categories = Array.from(new Set(data.achievements.map((achievement) => achievement.category))).sort();
  const activeCategory =
    categoryFilter !== "all" && !categories.includes(categoryFilter) ? "all" : categoryFilter;
  const filtered = data.achievements.filter((achievement) => {
    if (statusFilter === "unlocked" && !achievement.unlocked) return false;
    if (statusFilter === "locked" && achievement.unlocked) return false;
    if (activeCategory !== "all" && achievement.category !== activeCategory) return false;
    return true;
  });

  return (
    <section
      aria-label="Achievements"
      className="flex flex-col gap-4 rounded-2xl border border-(--border) bg-(--bg-secondary) p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-(--text-tertiary)">
            Achievements
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            {data.unlockedCount} of {data.totalCount} unlocked · {data.completionPercentage}% complete
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Achievement status filter" className="flex gap-1 rounded-lg border border-(--border) bg-(--bg) p-1">
            {STATUS_FILTERS.map((filter) => (
              <button
                key={filter.key}
                type="button"
                aria-pressed={statusFilter === filter.key}
                onClick={() => setStatusFilter(filter.key)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  statusFilter === filter.key
                    ? "bg-(--accent-dark) text-white"
                    : "text-(--text-secondary) hover:text-(--text)"
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>

          {categories.length > 0 && (
            <select
              aria-label="Filter achievements by category"
              value={activeCategory}
              onChange={(event) => setCategoryFilter(event.target.value)}
              className="rounded-lg border border-(--border) bg-(--bg) px-2.5 py-1.5 text-xs font-semibold text-(--text-secondary) outline-none focus:ring-2 focus:ring-(--accent-primary)/40"
            >
              <option value="all">All categories</option>
              {categories.map((category) => (
                <option key={category} value={category}>
                  {category.charAt(0).toUpperCase() + category.slice(1)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {data.achievements.length === 0 ? (
        <p className="py-4 text-center text-sm text-(--text-tertiary)">
          No achievements available yet.
        </p>
      ) : filtered.length === 0 ? (
        <p className="py-4 text-center text-sm text-(--text-tertiary)">
          No achievements match these filters.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {filtered.map((achievement) => (
            <AchievementCard key={achievement.key} achievement={achievement} />
          ))}
        </div>
      )}
    </section>
  );
}
