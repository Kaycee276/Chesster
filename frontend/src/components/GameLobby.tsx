import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import QRCode from "qrcode";
import { useGameStore } from "../store/gameStore";
import { useToastStore } from "../store/toastStore";
import { useWalletStore } from "../store/walletStore";
import { api } from "../api/gameApi";
import {
  Clock,
  Trophy,
  BarChart3,
  History,
  Share2,
  Copy,
  Check,
} from "lucide-react";
import { depositXLM } from "../services/stellarService";
import WalletDropdown from "./WalletDropdown";
import OpenChallengesTable from "./OpenChallengesTable";
import type { OpenChallenge } from "../api/socket";
import { getTimeCategory, isValidTimeControl } from "../utils/timeControl";
import { buildShareLink } from "../utils/shareLink";

// ── Time control options ───────────────────────────────────────────────────────
const TIME_CONTROLS = [
  { label: "5 min", seconds: 300, tag: "Blitz" },
  { label: "10 min", seconds: 600, tag: "Rapid" },
  { label: "15 min", seconds: 900, tag: "Rapid" },
  { label: "30 min", seconds: 1800, tag: "Classical" },
  { label: "45 min", seconds: 2700, tag: "Classical" },
  { label: "60 min", seconds: 3600, tag: "Classical" },
];

type Step =
  "idle" | "creating" | "depositing" | "fetching" | "join-confirming" | "joining" | "sharing";

// Quick-select wager amounts in XLM, offered alongside the custom input (#132).
const WAGER_PRESETS = [1, 5, 10, 25, 50] as const;

interface WagerInfo {
  wagerAmount: string;
}

// ── Spinner ───────────────────────────────────────────────────────────────────
function Spinner({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="animate-spin shrink-0"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
      />
    </svg>
  );
}

// ── Skeleton ──────────────────────────────────────────────────────────────────
function LobbySkeleton() {
  return (
    <div className="h-svh w-screen flex flex-col items-center justify-center bg-(--bg) p-4 gap-6">
      <div className="flex flex-col items-center gap-3 w-full max-w-xs">
        <div className="h-14 w-40 rounded-2xl bg-(--bg-secondary) animate-pulse" />
        <div className="h-4 w-56 rounded-lg bg-(--bg-secondary) animate-pulse" />
      </div>
      <div className="flex flex-col gap-3 w-full max-w-xs">
        <div className="h-13 rounded-2xl bg-(--bg-secondary) animate-pulse" />
        <div className="h-px bg-(--border)" />
        <div className="h-12 rounded-xl bg-(--bg-secondary) animate-pulse" />
        <div className="h-13 rounded-2xl bg-(--bg-secondary) animate-pulse" />
      </div>
    </div>
  );
}

// ── Loading overlay ───────────────────────────────────────────────────────────
function LoadingOverlay({ step, wagerEnabled }: { step: Step; wagerEnabled: boolean }) {
  const labels: Partial<Record<Step, { title: string; sub?: string }>> = {
    creating: {
      title: "Creating game\u2026",
      sub: wagerEnabled ? "Saving game after deposit confirmed" : undefined,
    },
    depositing: {
      title: "Confirm in wallet\u2026",
      sub: "Send XLM to the escrow contract",
    },
    fetching: { title: "Checking game\u2026" },
    joining: {
      title: wagerEnabled ? "Joining game on-chain\u2026" : "Joining game\u2026",
      sub: wagerEnabled ? "Locking XLM into escrow contract" : undefined,
    },
  };

  const info = labels[step];
  if (!info) return null;

  return (
    <div className="absolute inset-0 bg-black/60 flex items-center justify-center z-50 backdrop-blur-sm">
      <div className="bg-(--bg-secondary) border border-(--border) rounded-2xl px-8 py-7 flex flex-col items-center gap-3 shadow-2xl max-w-xs w-full mx-4">
        <Spinner size={32} />
        <p className="font-semibold text-center">{info.title}</p>
        {info.sub && <p className="text-xs text-(--text-tertiary) text-center">{info.sub}</p>}
        {wagerEnabled && (step === "depositing" || step === "joining") && (
          <div className="flex items-center gap-2 mt-1">
            <div
              className={`flex items-center gap-1.5 text-xs ${
                step === "depositing" ? "text-(--accent-primary) font-semibold" : "text-green-500"
              }`}
            >
              {step === "depositing" ? (
                <Spinner size={10} />
              ) : (
                <span className="text-green-500">&#10003;</span>
              )}
              Deposit
            </div>
            <div className="w-4 h-px bg-(--border)" />
            <div
              className={`flex items-center gap-1.5 text-xs ${
                step === "joining"
                  ? "text-(--accent-primary) font-semibold"
                  : "text-(--text-tertiary)"
              }`}
            >
              {step === "joining" && <Spinner size={10} />}
              Join
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Wager confirm panel ───────────────────────────────────────────────────────
function WagerConfirmPanel({
  info,
  onConfirm,
  onCancel,
  isDepositing,
}: {
  info: WagerInfo;
  onConfirm: () => void;
  onCancel: () => void;
  isDepositing: boolean;
}) {
  return (
    <div className="h-svh w-screen flex flex-col items-center justify-center bg-(--bg) p-4">
      <div className="w-full max-w-xs bg-(--bg-secondary) border border-(--border) rounded-2xl p-5 flex flex-col gap-4 shadow-xl">
        <div className="text-center flex flex-col gap-1">
          <div className="text-3xl mb-1">&#9888;&#65039;</div>
          <h2 className="font-bold text-lg">Wagered Game</h2>
          <p className="text-sm text-(--text-secondary)">This game requires a wager of</p>
          <p className="text-2xl font-bold">
            {info.wagerAmount}{" "}
            <span className="text-base font-semibold text-(--text-secondary)">XLM</span>
          </p>
        </div>

        <div className="bg-(--bg) rounded-xl p-3 flex flex-col gap-1 text-xs text-(--text-tertiary)">
          <p>&#8226; Winner takes the pot</p>
          <p>&#8226; Draws refund both players in full</p>
          <p>&#8226; Your wallet will ask to confirm the XLM transfer</p>
        </div>

        <button
          onClick={onConfirm}
          disabled={isDepositing}
          className="w-full py-3 font-bold bg-(--accent-dark) hover:bg-(--accent-primary) disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-all flex items-center justify-center gap-2"
        >
          {isDepositing ? (
            <>
              <Spinner size={16} />
              Depositing&#8230;
            </>
          ) : (
            "Send XLM & Join"
          )}
        </button>
        <button
          onClick={onCancel}
          disabled={isDepositing}
          className="w-full py-2.5 text-sm text-(--text-secondary) hover:text-(--text) bg-(--bg-tertiary) rounded-xl transition-all disabled:opacity-40"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── Share match link (QR code) panel ──────────────────────────────────────────
function ShareMatchModal({ gameCode, onContinue }: { gameCode: string; onContinue: () => void }) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);
  const [copied, setCopied] = useState(false);

  let shareLink = "";
  let linkError = false;
  try {
    shareLink = buildShareLink(gameCode);
  } catch {
    linkError = true;
  }

  useEffect(() => {
    if (!shareLink) return;
    let active = true;
    QRCode.toDataURL(shareLink, { width: 220, margin: 1 })
      .then((url: string) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrError(true);
      });
    return () => {
      active = false;
    };
  }, [shareLink]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unsupported/denied — the link is still visible to copy by hand.
    }
  };

  return (
    <div className="h-svh w-screen flex flex-col items-center justify-center bg-(--bg) p-4">
      <div className="w-full max-w-xs bg-(--bg-secondary) border border-(--border) rounded-2xl p-5 flex flex-col gap-4 shadow-xl items-center">
        <div className="flex items-center gap-2">
          <Share2 size={18} className="text-(--accent-primary)" />
          <h2 className="font-bold text-lg">Share Match Link</h2>
        </div>
        <p className="text-sm text-(--text-secondary) text-center">
          Scan this code on a mobile device to join instantly
        </p>

        <div className="w-48 h-48 flex items-center justify-center bg-white rounded-xl overflow-hidden shrink-0">
          {linkError || qrError ? (
            <span className="text-xs text-red-500 text-center px-3">
              Couldn&apos;t generate a QR code
            </span>
          ) : qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code to join game ${gameCode}`}
              className="w-full h-full"
            />
          ) : (
            <Spinner size={24} />
          )}
        </div>

        <div className="w-full flex items-center gap-2 bg-(--bg) border border-(--border) rounded-lg px-3 py-2">
          <span className="flex-1 text-xs font-mono truncate">
            {shareLink || "Unable to build link"}
          </span>
          <button
            onClick={handleCopy}
            disabled={!shareLink}
            className="flex items-center gap-1 text-xs font-semibold text-(--accent-primary) disabled:opacity-40 shrink-0"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>

        <button
          onClick={onContinue}
          className="w-full py-3 font-bold bg-(--accent-dark) hover:bg-(--accent-primary) rounded-xl transition-all"
        >
          Continue to Game
        </button>
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function GameLobby() {
  const [gameCode, setGameCode] = useState("");
  const [wagerEnabled, setWagerEnabled] = useState(false);
  const [wagerAmount, setWagerAmount] = useState("");
  const [selectedTimeControl, setSelectedTimeControl] = useState(TIME_CONTROLS[3]); // 10 min default
  const [customTimeControl, setCustomTimeControl] = useState({
    baseMinutes: 10,
    incrementSeconds: 0,
  });
  const [isCustomTimeControl, setIsCustomTimeControl] = useState(false);
  const [step, setStep] = useState<Step>("idle");
  const [pendingWager, setPendingWager] = useState<WagerInfo | null>(null);
  const [pendingShareCode, setPendingShareCode] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"quick" | "challenges">("quick");

  const { createGame, joinGame } = useGameStore();
  const { addToast } = useToastStore();
  const navigate = useNavigate();
  const { address, isConnected, connect } = useWalletStore();

  const isLoading = step !== "idle";
  const effectiveTimeControl = isCustomTimeControl
    ? {
        seconds: customTimeControl.baseMinutes * 60,
        tag: getTimeCategory(customTimeControl.baseMinutes, customTimeControl.incrementSeconds),
      }
    : selectedTimeControl;

  // ── Create game ───────────────────────────────────────────────────────────
  const handleCreateGame = async () => {
    if (!isConnected || !address) {
      addToast("Please connect your wallet first", "error");
      return;
    }

    if (wagerEnabled) {
      if (!wagerAmount || parseFloat(wagerAmount) <= 0) {
        addToast("Enter a valid wager amount", "error");
        return;
      }

      const preGeneratedCode = Math.random().toString(36).substring(2, 8).toUpperCase();

      setStep("depositing");
      try {
        await depositXLM("create_match", preGeneratedCode, wagerAmount, address);
        // Toast is handled by depositXLM itself
      } catch {
        // depositXLM already dispatched a toast, just reset state and return
        return;
      } finally {
        setStep("idle");
      }

      // If we reach here, deposit was successful, proceed to create game
      setStep("creating");
      try {
        const data = await api.createGame(
          "chess",
          address,
          wagerAmount,
          effectiveTimeControl.seconds,
          preGeneratedCode,
          isCustomTimeControl ? customTimeControl.incrementSeconds : 0
        );
        if (!data.success) throw new Error(data.error || "Failed to create game");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to create game";
        addToast(msg, "error");
        return;
      } finally {
        setStep("idle");
      }

      // If game creation successful, join and show share link
      try {
        await joinGame(preGeneratedCode, "white", address);
        setPendingShareCode(preGeneratedCode);
        setStep("sharing");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Something went wrong";
        addToast(msg, "error");
      }
    } else {
      setStep("creating");
      try {
        await createGame(
          address,
          undefined,
          effectiveTimeControl.seconds,
          isCustomTimeControl ? customTimeControl.incrementSeconds : 0
        );
        const code = useGameStore.getState().gameCode;
        if (code) {
          setPendingShareCode(code);
          setStep("sharing");
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Something went wrong";
        addToast(msg, "error");
      } finally {
        if (!pendingShareCode) {
          setStep("idle");
        }
      }
    }
  };

  // ── Continue from the share-link screen into the created game ─────────────
  const handleContinueToGame = () => {
    const code = pendingShareCode;
    setStep("idle");
    setPendingShareCode(null);
    if (code) navigate(`/${code}`);
  };

  // ── Join game by code ─────────────────────────────────────────────────────
  const handleJoinByCode = async (code: string) => {
    if (!isConnected || !address) {
      addToast("Please connect your wallet first", "error");
      return;
    }
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return;

    setStep("fetching");
    setGameCode(trimmed);
    let wagerInfo: { wager_amount?: number | null } = {};
    try {
      const json = await api.getGame(trimmed);
      if (!json.success) throw new Error(json.error || "Game not found");
      wagerInfo = json.data;
    } catch (err: unknown) {
      setStep("idle");
      const msg = err instanceof Error ? err.message : "Game not found";
      addToast(msg, "error");
      return;
    }

    if (wagerInfo.wager_amount) {
      setPendingWager({ wagerAmount: wagerInfo.wager_amount.toString() });
      setStep("join-confirming");
      return;
    }

    setStep("joining");
    try {
      await joinGame(trimmed, "black", address);
      navigate(`/${trimmed}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      addToast(msg, "error");
    } finally {
      setStep("idle");
    }
  };

  const handleJoinGame = () => handleJoinByCode(gameCode);

  // ── Join an open challenge from the live lobby table ─────────────────────
  const handleJoinChallenge = async (challenge: OpenChallenge) => {
    if (!isConnected || !address) {
      throw new Error("Please connect your wallet first");
    }

    if (challenge.wagerAmount > 0) {
      try {
        await depositXLM(
          "join_match",
          challenge.gameCode,
          challenge.wagerAmount.toString(),
          address,
        );
      } catch (error: unknown) {
        if (typeof error === "object" && error !== null) {
          (error as { toastShown?: boolean }).toastShown = true;
        }
        throw error;
      }
    }

    await joinGame(challenge.gameCode, "black", address);
    navigate(`/${challenge.gameCode}`);
  };

  // ── Deposit XLM & join (after wager confirmation) ─────────────────────────
  const handleDepositAndJoin = async () => {
    if (!pendingWager || !address) return;

    setStep("depositing");
    try {
      await depositXLM("join_match", gameCode, pendingWager.wagerAmount, address);
      // Toast is handled by depositXLM itself
    } catch {
      // depositXLM already dispatched a toast, just reset state and return
      setStep("join-confirming");
      return;
    }

    setStep("joining");
    try {
      await joinGame(gameCode, "black", address);
      navigate(`/${gameCode}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      addToast(msg, "error");
    } finally {
      setStep("idle");
      setPendingWager(null);
    }
  };

  // ── Show wager confirmation panel ─────────────────────────────────────────
  if (step === "join-confirming" && pendingWager) {
    return (
      <WagerConfirmPanel
        info={pendingWager}
        onConfirm={handleDepositAndJoin}
        onCancel={() => {
          setStep("idle");
          setPendingWager(null);
        }}
        isDepositing={false}
      />
    );
  }

  if (step === "fetching" && !isLoading) {
    return <LobbySkeleton />;
  }

  // ── Show share-match-link (QR code) panel after creating a game ───────────
  if (step === "sharing" && pendingShareCode) {
    return <ShareMatchModal gameCode={pendingShareCode} onContinue={handleContinueToGame} />;
  }

  // ── Main lobby ────────────────────────────────────────────────────────────
  return (
    <div className="min-h-svh sm:h-svh w-screen flex flex-col bg-(--bg) relative overflow-y-auto sm:overflow-hidden">
      {isLoading && step !== "join-confirming" && (
        <LoadingOverlay step={step} wagerEnabled={wagerEnabled || !!pendingWager} />
      )}

      {/* ── Header bar ── */}
      <header className="shrink-0 h-14 flex items-center justify-between px-3 sm:px-8 border-b border-(--border)/40 gap-2">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <h1 className="text-lg sm:text-xl font-bold tracking-tight shrink-0">Chesster</h1>
          <nav className="flex items-center gap-0.5 sm:gap-1">
            <button
              onClick={() => navigate("/tournaments")}
              className="flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold text-(--text-secondary) hover:text-(--text) hover:bg-(--bg-tertiary) transition-colors"
              title="Tournaments"
            >
              <Trophy size={14} className="text-(--accent-primary) shrink-0" />
              <span className="hidden sm:inline">Tournaments</span>
            </button>
            <button
              onClick={() => navigate("/offline-games")}
              aria-label="Offline games"
              title="Offline games"
              className="flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold text-(--text-secondary) hover:text-(--text) hover:bg-(--bg-tertiary) transition-colors"
            >
              <History size={14} className="text-(--accent-primary) shrink-0" />
              <span className="hidden sm:inline">Offline games</span>
            </button>
            <button
              onClick={() => navigate("/leaderboard")}
              className="flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold text-(--text-secondary) hover:text-(--text) hover:bg-(--bg-tertiary) transition-colors"
              title="Leaderboard"
            >
              <BarChart3 size={14} className="text-(--accent-primary) shrink-0" />
              <span className="hidden sm:inline">Leaderboard</span>
            </button>
          </nav>
        </div>
        <p className="text-(--text-tertiary) text-xs hidden lg:block">
          {isConnected
            ? "Create or join a game below"
            : "Connect your wallet to play on-chain chess"}
        </p>
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {isConnected ? (
            <WalletDropdown />
          ) : (
            <button
              onClick={connect}
              className="bg-(--accent-dark) hover:bg-(--accent-primary) px-3 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-bold transition-colors"
            >
              <span className="hidden xs:inline">Connect </span>Freighter
            </button>
          )}
        </div>
      </header>

      {/* ── Centered body ── */}
      <main className="flex-1 min-h-0 flex items-center justify-center p-3 sm:p-6 lg:p-10">
        <div className="w-full max-w-3xl lg:max-w-5xl flex flex-col gap-3 my-auto">
          <div
            role="tablist"
            aria-label="Lobby views"
            className="flex items-center gap-1 rounded-xl border border-(--border) bg-(--bg-secondary) p-1 shadow-lg"
          >
            <button
              type="button"
              role="tab"
              id="lobby-tab-quick"
              aria-selected={activeTab === "quick"}
              aria-controls="lobby-panel-quick"
              onClick={() => setActiveTab("quick")}
              className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition-colors sm:text-sm ${
                activeTab === "quick"
                  ? "bg-(--accent-dark) text-white"
                  : "text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text)"
              }`}
            >
              Quick Play
            </button>
            <button
              type="button"
              role="tab"
              id="lobby-tab-challenges"
              aria-selected={activeTab === "challenges"}
              aria-controls="lobby-panel-challenges"
              onClick={() => setActiveTab("challenges")}
              className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition-colors sm:text-sm ${
                activeTab === "challenges"
                  ? "bg-(--accent-dark) text-white"
                  : "text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text)"
              }`}
            >
              Open Challenges
            </button>
          </div>

          {activeTab === "quick" ? (
          <div
            id="lobby-panel-quick"
            role="tabpanel"
            aria-labelledby="lobby-tab-quick"
            className="w-full flex flex-col sm:flex-row bg-(--bg-secondary) border border-(--border) rounded-2xl shadow-2xl sm:overflow-hidden sm:max-h-[calc(100vh-56px-32px)]"
          >
          {/* ── LEFT: Create game ── */}
          <div className="flex-1 flex flex-col gap-3 p-4 sm:p-6 overflow-y-auto">
            <p className="text-xs font-semibold text-(--text-tertiary) uppercase tracking-widest">
              Create a game
            </p>

            {/* Time control selector */}
            {isConnected && (
              <div className="flex flex-col gap-2 p-3 bg-(--bg) border border-(--border) rounded-xl">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-(--text-tertiary) uppercase tracking-wider">
                  <Clock size={11} />
                  Game duration
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {TIME_CONTROLS.map((tc) => (
                    <button
                      key={tc.seconds}
                      onClick={() => {
                        setSelectedTimeControl(tc);
                        setIsCustomTimeControl(false);
                      }}
                      className={`flex flex-col items-center py-2 px-1 rounded-lg border text-xs transition-all ${
                        selectedTimeControl.seconds === tc.seconds
                          ? "border-(--accent-primary) bg-(--accent-dark)/20 text-white font-semibold"
                          : "border-(--border) bg-(--bg-secondary) text-(--text-secondary) hover:border-(--accent-primary)/50"
                      }`}
                    >
                      <span className="font-bold text-sm">{tc.label}</span>
                      <span
                        className={`text-[10px] mt-0.5 ${
                          selectedTimeControl.seconds === tc.seconds
                            ? "text-(--accent-primary)"
                            : "text-(--text-tertiary)"
                        }`}
                      >
                        {tc.tag}
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setIsCustomTimeControl(true)}
                    className={`col-span-3 flex items-center justify-center gap-2 py-2 px-1 rounded-lg border text-xs transition-all ${
                      isCustomTimeControl
                        ? "border-(--accent-primary) bg-(--accent-dark)/20 text-white font-semibold"
                        : "border-(--border) bg-(--bg-secondary) text-(--text-secondary) hover:border-(--accent-primary)/50"
                    }`}
                  >
                    Custom
                    {isCustomTimeControl && (
                      <span className="text-(--accent-primary)">
                        {getTimeCategory(
                          customTimeControl.baseMinutes,
                          customTimeControl.incrementSeconds
                        )}
                      </span>
                    )}
                  </button>
                </div>
                {isCustomTimeControl && (
                  <div className="flex flex-col gap-3 pt-2">
                    <label className="flex flex-col gap-1 text-xs text-(--text-secondary)">
                      <span className="flex justify-between">
                        <span>Base time</span>
                        <strong>{customTimeControl.baseMinutes} min</strong>
                      </span>
                      <input
                        type="range"
                        min="1"
                        max="60"
                        value={customTimeControl.baseMinutes}
                        onChange={(e) =>
                          setCustomTimeControl((current) => ({
                            ...current,
                            baseMinutes: Number(e.target.value),
                          }))
                        }
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs text-(--text-secondary)">
                      <span className="flex justify-between">
                        <span>Increment</span>
                        <strong>{customTimeControl.incrementSeconds} sec</strong>
                      </span>
                      <input
                        type="range"
                        min="0"
                        max="30"
                        value={customTimeControl.incrementSeconds}
                        onChange={(e) =>
                          setCustomTimeControl((current) => ({
                            ...current,
                            incrementSeconds: Number(e.target.value),
                          }))
                        }
                      />
                    </label>
                    <p className="text-[10px] text-(--text-tertiary)">
                      {customTimeControl.baseMinutes} min + {customTimeControl.incrementSeconds} sec
                      increment · {effectiveTimeControl.tag}
                    </p>
                    {!isValidTimeControl(
                      customTimeControl.baseMinutes,
                      customTimeControl.incrementSeconds
                    ) && <p className="text-[10px] text-red-400">Choose a valid time control.</p>}
                  </div>
                )}
              </div>
            )}

            {/* Wager toggle */}
            {isConnected && (
              <button
                onClick={() => setWagerEnabled((v) => !v)}
                className="flex items-center justify-between px-4 py-2.5 bg-(--bg) border border-(--border) rounded-xl w-full transition-colors hover:border-(--accent-primary)/50"
              >
                <span className="text-sm text-(--text-secondary)">
                  {wagerEnabled ? "Wager enabled" : "Play with wager"}
                </span>
                <div
                  className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${
                    wagerEnabled ? "bg-(--accent-dark)" : "bg-(--bg-tertiary)"
                  }`}
                >
                  <div
                    className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                      wagerEnabled ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </div>
              </button>
            )}

            {/* Wager settings */}
            {wagerEnabled && isConnected && (
              <div className="flex flex-col gap-2 p-3 bg-(--bg) border border-(--border) rounded-xl">
                <p className="text-xs font-semibold text-(--text-tertiary) uppercase tracking-wider">
                  Wager amount
                </p>
                <div className="relative">
                  <input
                    type="number"
                    placeholder="e.g. 10"
                    value={wagerAmount}
                    min="0"
                    step="1"
                    onChange={(e) => setWagerAmount(e.target.value)}
                    className="w-full px-3 py-2 pr-14 text-sm border border-(--border) rounded-lg bg-(--bg-secondary) text-(--text) placeholder:text-(--text-tertiary) outline-none focus:ring-2 focus:ring-(--accent-primary)"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-(--text-tertiary) pointer-events-none">
                    XLM
                  </span>
                </div>
                {/* Quick-select wager amounts (#132) */}
                <div
                  className="flex flex-wrap gap-2"
                  role="group"
                  aria-label="Quick wager amounts in XLM"
                >
                  {WAGER_PRESETS.map((preset) => {
                    const active = wagerAmount === String(preset);
                    return (
                      <button
                        key={preset}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setWagerAmount(String(preset))}
                        className={`px-3 py-1 text-xs font-semibold rounded-full border transition-all active:scale-95 ${
                          active
                            ? "bg-(--accent-primary) border-(--accent-primary) text-white"
                            : "bg-(--bg-secondary) border-(--border) text-(--text) hover:border-(--accent-primary)"
                        }`}
                      >
                        {preset} XLM
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-(--text-tertiary) leading-relaxed">
                  Winner takes the pot &#183; Draws refund both players
                </p>
              </div>
            )}

            {/* Spacer to push button to bottom on large screens */}
            <div className="flex-1" />

            {/* Create button */}
            <button
              onClick={handleCreateGame}
              disabled={isLoading || !isConnected}
              className="w-full px-6 py-3 text-base font-bold bg-(--accent-dark) hover:bg-(--accent-primary) disabled:opacity-40 disabled:cursor-not-allowed transition-all rounded-xl shadow-lg active:scale-[0.98] flex items-center justify-center gap-2"
            >
              {step === "creating" ? (
                <>
                  <Spinner size={16} />
                  Creating&#8230;
                </>
              ) : step === "depositing" && wagerEnabled ? (
                <>
                  <Spinner size={16} />
                  Confirm in wallet&#8230;
                </>
              ) : wagerEnabled ? (
                "Create Game & Wager XLM"
              ) : (
                "Create New Game"
              )}
            </button>
          </div>

          {/* ── Divider ── */}
          <div className="h-px sm:h-auto sm:w-px bg-(--border)/50 flex sm:flex-col items-center justify-center shrink-0">
            <span className="text-[10px] text-(--text-tertiary) px-3 sm:px-0 sm:py-3 bg-(--bg-secondary)">
              or
            </span>
          </div>

          {/* ── RIGHT: Join + Pending games ── */}
          <div className="flex-1 flex flex-col gap-3 p-4 sm:p-6 overflow-y-auto">
            <p className="text-xs font-semibold text-(--text-tertiary) uppercase tracking-widest">
              Join a game
            </p>

            <input
              type="text"
              placeholder="Enter game code"
              value={gameCode}
              onChange={(e) => setGameCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && !isLoading && handleJoinGame()}
              maxLength={10}
              disabled={isLoading}
              className="w-full px-4 py-3 text-base border border-(--border) rounded-xl text-center uppercase outline-none focus:ring-2 focus:ring-(--accent-primary) bg-(--bg) text-(--text) placeholder:text-(--text-tertiary) transition-all tracking-widest font-mono disabled:opacity-50"
            />
            <button
              onClick={handleJoinGame}
              disabled={!gameCode.trim() || isLoading || !isConnected}
              className="w-full px-6 py-3 text-base font-bold bg-(--bg-tertiary) hover:bg-(--bg) border border-(--border) disabled:opacity-40 disabled:cursor-not-allowed transition-all rounded-xl active:scale-[0.98] flex items-center justify-center gap-2"
            >
              {step === "fetching" || step === "joining" ? (
                <>
                  <Spinner size={16} />
                  {step === "fetching" ? "Checking\u2026" : "Joining\u2026"}
                </>
              ) : (
                "Join Game"
              )}
            </button>

          </div>
          </div>
          ) : (
            <div
              id="lobby-panel-challenges"
              role="tabpanel"
              aria-labelledby="lobby-tab-challenges"
              className="w-full rounded-2xl border border-(--border) bg-(--bg-secondary) p-4 shadow-2xl overflow-y-auto sm:max-h-[calc(100vh-56px-48px)] sm:p-6"
            >
              <OpenChallengesTable
                currentPlayerAddress={address}
                onJoin={handleJoinChallenge}
                disabled={isLoading}
              />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
