import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Coins, Loader2, Wallet, X } from "lucide-react";
import {
  createTournament,
  type Tournament,
  type TournamentFormat,
  type TournamentTimeControlPreset,
} from "../api/tournamentApi";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useToastStore } from "../store/toastStore";
import { useWalletStore } from "../store/walletStore";

interface CreateTournamentModalProps {
  onClose: () => void;
  onCreated?: (tournament: Tournament) => void;
}

type Step = 1 | 2 | 3;
type Field = "name" | "format" | "maxPlayers" | "timeControlPreset" | "entryFee" | "startsAt";
type FieldErrors = Partial<Record<Field, string>>;

const TIME_CONTROLS: { value: TournamentTimeControlPreset; label: string }[] = [
  { value: "3+0", label: "3+0 Bullet" },
  { value: "5+0", label: "5+0 Blitz" },
  { value: "10+0", label: "10+0 Rapid" },
  { value: "15+10", label: "15+10 Rapid" },
];

const KNOCKOUT_CAPACITIES = [4, 8, 16, 32];
const MIN_START_MS = 10 * 60 * 1000;
const PROTOCOL_FEE_RATE = 0.05;

const inputClass =
  "w-full rounded-xl border border-(--border) bg-(--bg) px-3 py-2 text-sm text-(--text) outline-none transition-all placeholder:text-(--text-tertiary) focus:border-(--accent-primary) focus:ring-2 focus:ring-(--accent-primary)/30";

function toLocalDateTimeInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultStartTime(): string {
  return toLocalDateTimeInput(new Date(Date.now() + 30 * 60 * 1000));
}

function formatXlm(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function validateDetails(name: string, format: TournamentFormat, maxPlayers: string, timeControlPreset: string): FieldErrors {
  const errors: FieldErrors = {};
  const trimmedName = name.trim();
  if (trimmedName.length < 3) {
    errors.name = "Name must be at least 3 characters";
  } else if (trimmedName.length > 120) {
    errors.name = "Name must be 120 characters or fewer";
  }

  const players = Number(maxPlayers);
  if (!Number.isInteger(players)) {
    errors.maxPlayers = "Enter a whole number of players";
  } else if (format === "knockout" && !KNOCKOUT_CAPACITIES.includes(players)) {
    errors.maxPlayers = "Knockout brackets require 4, 8, 16, or 32 players";
  } else if (format === "swiss" && (players < 4 || players > 64)) {
    errors.maxPlayers = "Swiss tournaments require between 4 and 64 players";
  }

  if (!TIME_CONTROLS.some((preset) => preset.value === timeControlPreset)) {
    errors.timeControlPreset = "Choose a valid time control";
  }

  return errors;
}

function validateSchedule(entryFee: string, startsAt: string, now: number): FieldErrors {
  const errors: FieldErrors = {};
  const trimmedFee = entryFee.trim();
  const fee = Number(trimmedFee);
  if (!trimmedFee || !Number.isFinite(fee)) {
    errors.entryFee = "Enter 0 for a free event or a positive entry fee";
  } else if (fee < 0) {
    errors.entryFee = "Entry fee cannot be negative";
  } else if (fee > 1_000_000) {
    errors.entryFee = "Entry fee must be 1,000,000 XLM or less";
  }

  if (!startsAt) {
    errors.startsAt = "Choose a start time";
  } else {
    const startMs = new Date(startsAt).getTime();
    if (!Number.isFinite(startMs)) {
      errors.startsAt = "Enter a valid start time";
    } else if (startMs < now + MIN_START_MS) {
      errors.startsAt = "Start time must be at least 10 minutes from now";
    }
  }

  return errors;
}

export default function CreateTournamentModal({ onClose, onCreated }: CreateTournamentModalProps) {
  const navigate = useNavigate();
  const addToast = useToastStore((state) => state.addToast);
  const { address, isConnected, connect } = useWalletStore();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(dialogRef, true);

  const [step, setStep] = useState<Step>(1);
  const [name, setName] = useState("");
  const [format, setFormat] = useState<TournamentFormat>("knockout");
  const [maxPlayers, setMaxPlayers] = useState("8");
  const [timeControlPreset, setTimeControlPreset] = useState<TournamentTimeControlPreset>("5+0");
  const [entryFee, setEntryFee] = useState("0");
  const [startsAt, setStartsAt] = useState(defaultStartTime);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, submitting]);

  const clearError = (field: Field) => {
    setErrors((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  };

  const handleFormatChange = (nextFormat: TournamentFormat) => {
    setFormat(nextFormat);
    clearError("format");
    clearError("maxPlayers");
  };

  const handleNext = () => {
    const nextErrors =
      step === 1
        ? validateDetails(name, format, maxPlayers, timeControlPreset)
        : step === 2
          ? validateSchedule(entryFee, startsAt, Date.now())
          : {};
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});
    setSubmitError(null);
    setStep((current) => (current < 3 ? ((current + 1) as Step) : current));
  };

  const handleBack = () => {
    setErrors({});
    setSubmitError(null);
    setStep((current) => (current > 1 ? ((current - 1) as Step) : current));
  };

  const handleSubmit = async () => {
    const detailsErrors = validateDetails(name, format, maxPlayers, timeControlPreset);
    const scheduleErrors = validateSchedule(entryFee, startsAt, Date.now());
    const allErrors = { ...detailsErrors, ...scheduleErrors };
    if (Object.keys(allErrors).length > 0) {
      setErrors(allErrors);
      setStep(Object.keys(detailsErrors).length > 0 ? 1 : 2);
      return;
    }
    if (!isConnected || !address) {
      setSubmitError("Connect your wallet to host a tournament");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createTournament({
        name: name.trim(),
        format,
        maxPlayers: Number(maxPlayers),
        entryFee: Number(entryFee),
        timeControlPreset,
        startsAt: new Date(startsAt).toISOString(),
        coordinatorAddress: address,
      });
      addToast(`Tournament "${created.title || name.trim()}" created`, "success");
      onCreated?.(created);
      onClose();
      navigate(`/tournaments/${created.id}/bracket`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create tournament";
      setSubmitError(message);
      addToast(message, "error");
    } finally {
      setSubmitting(false);
    }
  };

  const players = Number(maxPlayers);
  const safePlayers = Number.isFinite(players) && players > 0 ? players : 0;
  const feeNumber = Number(entryFee);
  const safeFee = entryFee.trim() && Number.isFinite(feeNumber) && feeNumber >= 0 ? feeNumber : 0;
  const grossPool = safeFee * safePlayers;
  const protocolFee = grossPool * PROTOCOL_FEE_RATE;
  const netPool = grossPool - protocolFee;

  const fieldError = (field: Field) =>
    errors[field] ? (
      <p id={`${titleId}-${field}-error`} role="alert" className="text-xs font-medium text-red-400">
        {errors[field]}
      </p>
    ) : null;

  const errorProps = (field: Field) => ({
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? `${titleId}-${field}-error` : undefined,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-(--border) bg-(--bg-secondary) shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-(--border) px-5 py-4">
          <div>
            <h2 id={titleId} className="text-xl font-bold">
              Host a Tournament
            </h2>
            <p className="mt-0.5 text-xs text-(--text-tertiary)">
              Set up a community event and share the bracket with players.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close create tournament dialog"
            className="rounded-lg p-1.5 text-(--text-tertiary) transition-colors hover:bg-(--bg-tertiary) hover:text-(--text) disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        <ol className="flex items-center gap-2 border-b border-(--border) px-5 py-3 text-xs font-semibold">
          {[
            { id: 1, label: "Details & Format" },
            { id: 2, label: "Buy-in & Schedule" },
            { id: 3, label: "Review & Sign" },
          ].map((item, index) => (
            <li key={item.id} className="flex flex-1 items-center gap-2" aria-current={step === item.id ? "step" : undefined}>
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] ${
                  step > item.id
                    ? "border-green-500/50 bg-green-500/20 text-green-400"
                    : step === item.id
                      ? "border-(--accent-primary) bg-(--accent-dark) text-white"
                      : "border-(--border) bg-(--bg) text-(--text-tertiary)"
                }`}
              >
                {step > item.id ? <Check size={12} /> : item.id}
              </span>
              <span className={step === item.id ? "text-(--text)" : "text-(--text-tertiary)"}>{item.label}</span>
              {index < 2 && <span aria-hidden="true" className="hidden h-px flex-1 bg-(--border) sm:block" />}
            </li>
          ))}
        </ol>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {step === 1 && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${titleId}-name`} className="text-sm font-semibold">
                  Tournament name
                </label>
                <input
                  id={`${titleId}-name`}
                  type="text"
                  value={name}
                  maxLength={120}
                  placeholder="Friday Night Blitz"
                  onChange={(event) => {
                    setName(event.target.value);
                    clearError("name");
                  }}
                  onBlur={() => setErrors(validateDetails(name, format, maxPlayers, timeControlPreset))}
                  className={inputClass}
                  {...errorProps("name")}
                />
                {fieldError("name")}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${titleId}-format`} className="text-sm font-semibold">
                    Format
                  </label>
                  <select
                    id={`${titleId}-format`}
                    value={format}
                    onChange={(event) => handleFormatChange(event.target.value as TournamentFormat)}
                    className={inputClass}
                    {...errorProps("format")}
                  >
                    <option value="knockout">Single Elimination (Knockout)</option>
                    <option value="swiss">Swiss</option>
                  </select>
                  {fieldError("format")}
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${titleId}-maxPlayers`} className="text-sm font-semibold">
                    Max players
                  </label>
                  <input
                    id={`${titleId}-maxPlayers`}
                    type="number"
                    min={4}
                    max={64}
                    step={1}
                    value={maxPlayers}
                    onChange={(event) => {
                      setMaxPlayers(event.target.value);
                      clearError("maxPlayers");
                    }}
                    onBlur={() => setErrors(validateDetails(name, format, maxPlayers, timeControlPreset))}
                    className={inputClass}
                    {...errorProps("maxPlayers")}
                  />
                  <p className="text-[11px] text-(--text-tertiary)">
                    {format === "knockout"
                      ? "Knockout brackets support 4, 8, 16, or 32 players."
                      : "Swiss events support 4 to 64 players."}
                  </p>
                  {fieldError("maxPlayers")}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${titleId}-timeControl`} className="text-sm font-semibold">
                  Time control
                </label>
                <select
                  id={`${titleId}-timeControl`}
                  value={timeControlPreset}
                  onChange={(event) => {
                    setTimeControlPreset(event.target.value as TournamentTimeControlPreset);
                    clearError("timeControlPreset");
                  }}
                  className={inputClass}
                  {...errorProps("timeControlPreset")}
                >
                  {TIME_CONTROLS.map((preset) => (
                    <option key={preset.value} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                {fieldError("timeControlPreset")}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${titleId}-entryFee`} className="text-sm font-semibold">
                  Entry fee (XLM)
                </label>
                <input
                  id={`${titleId}-entryFee`}
                  type="number"
                  min={0}
                  step="0.01"
                  value={entryFee}
                  onChange={(event) => {
                    setEntryFee(event.target.value);
                    clearError("entryFee");
                  }}
                  onBlur={() => setErrors(validateSchedule(entryFee, startsAt, Date.now()))}
                  className={inputClass}
                  {...errorProps("entryFee")}
                />
                <p className="text-[11px] text-(--text-tertiary)">
                  Use 0 for a free community event, or set a positive XLM buy-in.
                </p>
                {fieldError("entryFee")}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${titleId}-startsAt`} className="text-sm font-semibold">
                  Start time (local)
                </label>
                <input
                  id={`${titleId}-startsAt`}
                  type="datetime-local"
                  value={startsAt}
                  onChange={(event) => {
                    setStartsAt(event.target.value);
                    clearError("startsAt");
                  }}
                  onBlur={() => setErrors(validateSchedule(entryFee, startsAt, Date.now()))}
                  className={inputClass}
                  {...errorProps("startsAt")}
                />
                <p className="text-[11px] text-(--text-tertiary)">
                  Must be at least 10 minutes in the future. Saved as UTC ({startsAt ? new Date(startsAt).toISOString() : "–"}).
                </p>
                {fieldError("startsAt")}
              </div>

              <div className="rounded-xl border border-(--border) bg-(--bg) p-4">
                <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
                  <Coins size={15} className="text-amber-400" />
                  Prize pool preview
                </div>
                <dl className="grid gap-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-(--text-secondary)">Estimated prize pool ({safePlayers || 0} players)</dt>
                    <dd className="font-mono font-semibold">{formatXlm(grossPool)} XLM</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-(--text-secondary)">Protocol fee (5%)</dt>
                    <dd className="font-mono text-(--text-tertiary)">−{formatXlm(protocolFee)} XLM</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-(--border) pt-2 font-semibold">
                    <dt>Projected player payouts</dt>
                    <dd className="font-mono text-(--accent-primary)">{formatXlm(netPool)} XLM</dd>
                  </div>
                </dl>
                {grossPool === 0 && (
                  <p className="mt-3 text-xs text-(--text-tertiary)">Free community event — no prize pool.</p>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="flex flex-col gap-4">
              <div className="rounded-xl border border-(--border) bg-(--bg) p-4">
                <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-(--text-tertiary)">
                  Tournament summary
                </h3>
                <dl className="grid gap-2.5 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-(--text-tertiary)">Name</dt>
                    <dd className="font-semibold">{name.trim()}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--text-tertiary)">Format</dt>
                    <dd className="font-semibold">{format === "knockout" ? "Single Elimination" : "Swiss"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--text-tertiary)">Players</dt>
                    <dd className="font-semibold">{Number(maxPlayers)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--text-tertiary)">Time control</dt>
                    <dd className="font-semibold">{timeControlPreset}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--text-tertiary)">Entry fee</dt>
                    <dd className="font-semibold">{formatXlm(safeFee)} XLM</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--text-tertiary)">Payout pool (after 5% fee)</dt>
                    <dd className="font-mono font-semibold text-(--accent-primary)">{formatXlm(netPool)} XLM</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-(--text-tertiary)">Starts</dt>
                    <dd className="font-semibold">
                      {new Date(startsAt).toLocaleString()} <span className="text-(--text-tertiary)">({new Date(startsAt).toISOString()})</span>
                    </dd>
                  </div>
                </dl>
              </div>

              {!isConnected || !address ? (
                <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
                  <div className="flex items-start gap-2">
                    <Wallet size={16} className="mt-0.5 shrink-0 text-amber-400" />
                    <div className="flex-1">
                      <p className="text-sm font-semibold">Connect your wallet to host</p>
                      <p className="mt-0.5 text-xs text-(--text-secondary)">
                        Your wallet becomes the tournament coordinator and receives bracket updates.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void connect()}
                    className="mt-3 w-full rounded-xl bg-(--accent-dark) py-2 text-sm font-bold text-white transition-colors hover:bg-(--accent-primary)"
                  >
                    Connect Wallet
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-xl border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm">
                  <Wallet size={15} className="text-green-400" />
                  <span className="text-(--text-secondary)">Hosting as </span>
                  <span className="truncate font-mono text-xs font-semibold">{address}</span>
                </div>
              )}

              {submitError && (
                <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                  {submitError}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-(--border) px-5 py-4">
          {step > 1 ? (
            <button
              type="button"
              onClick={handleBack}
              disabled={submitting}
              className="flex items-center gap-1.5 rounded-xl border border-(--border) bg-(--bg) px-4 py-2 text-sm font-semibold text-(--text-secondary) transition-colors hover:text-(--text) disabled:opacity-50"
            >
              <ArrowLeft size={15} />
              Back
            </button>
          ) : (
            <span />
          )}

          {step < 3 ? (
            <button
              type="button"
              onClick={handleNext}
              className="flex items-center gap-1.5 rounded-xl bg-(--accent-dark) px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-(--accent-primary)"
            >
              Next
              <ArrowRight size={15} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={submitting || !isConnected || !address}
              className="flex items-center gap-2 rounded-xl bg-(--accent-dark) px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-(--accent-primary) disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting && <Loader2 size={15} className="animate-spin" />}
              {submitting ? "Creating…" : "Create tournament"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
