import { useCallback, useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useGameStore } from "../store/gameStore";
import { useToastStore } from "../store/toastStore";
import { useWalletStore } from "../store/walletStore";
import { api } from "../api/gameApi";
import ChessBoard from "../components/ChessBoard";
import DisconnectBanner from "../components/DisconnectBanner";
import KeyboardShortcutsModal from "../components/KeyboardShortcutsModal";
import { useGraceCountdown } from "../hooks/useGraceCountdown";
import { socketService, type OpponentStatusEvent } from "../api/socket";
import { depositXLM } from "../services/stellarService";
import WalletDropdown from "../components/WalletDropdown";
import EscrowRecoveryModal from "../components/EscrowRecoveryModal";
import MobileDrawer from "../components/MobileDrawer";

interface GameInfo {
  wager_amount?: number | null;
  status?: string;
  player_white?: boolean;
  player_black?: boolean;
}

type JoinStep = "idle" | "depositing" | "joining";

const GRACE_PERIOD_SECONDS = 60;

/**
 * Live opponent-disconnect banner (#317).
 *
 * Subscribes to the server's presence events while mounted: when the
 * opponent's socket drops, the server starts a 60 s grace timer and
 * auto-forfeits the match when it expires. This component mirrors that
 * countdown above the board and shows a green badge when they return.
 */
function OpponentDisconnectBanner() {
  const gameCode = useGameStore((s) => s.gameCode);
  const playerColor = useGameStore((s) => s.playerColor);

  const [disconnectedColor, setDisconnectedColor] = useState<"white" | "black" | null>(null);
  const [reconnected, setReconnected] = useState(false);

  const isOpponentEvent = useCallback(
    (event: OpponentStatusEvent) =>
      !!event.color &&
      event.color !== playerColor &&
      (!event.gameCode ||
        !event.gameId ||
        event.gameCode === gameCode ||
        event.gameId === gameCode),
    [playerColor, gameCode]
  );

  useEffect(() => {
    if (!gameCode) return;

    const onReconnecting = (event: OpponentStatusEvent) => {
      // "reconnecting" is the server's disconnect marker; "online" (return)
      // and "offline" (auto-forfeit settled) are handled elsewhere.
      if (!isOpponentEvent(event) || event.status !== "reconnecting") return;
      setReconnected(false);
      setDisconnectedColor(event.color);
    };
    const onReconnected = (event: OpponentStatusEvent) => {
      if (!isOpponentEvent(event)) return;
      setReconnected(true);
    };

    socketService.onOpponentReconnecting(onReconnecting);
    socketService.onOpponentReconnected(onReconnected);
    return () => {
      socketService.offOpponentReconnecting();
      socketService.offOpponentReconnected();
    };
  }, [gameCode, isOpponentEvent]);

  // Restart the local mirror of the server's grace countdown whenever a new
  // disconnect arrives. Server auto-forfeits at 0 regardless of this timer.
  const remaining = useGraceCountdown(disconnectedColor === null ? 0 : GRACE_PERIOD_SECONDS);
  const graceSeconds = disconnectedColor === null ? 0 : remaining;

  const handleClaimWin = () => {
    // The actual forfeit is applied by the server when its grace timer
    // expires; refreshing surfaces the settled result.
    setDisconnectedColor(null);
    setReconnected(false);
    if (gameCode) {
      useGameStore.getState().fetchGameState();
    }
  };

  const handleDismiss = () => {
    setDisconnectedColor(null);
    setReconnected(false);
  };

  if (disconnectedColor === null) return null;

  return (
    <div className="px-2 pt-2">
      <DisconnectBanner
        opponentName={`Opponent (${disconnectedColor})`}
        graceSeconds={graceSeconds}
        totalSeconds={GRACE_PERIOD_SECONDS}
        reconnected={reconnected}
        onClaimWin={handleClaimWin}
        onDismiss={handleDismiss}
      />
    </div>
  );
}

/**
 * Floating escrow entry point for wagered games (#899). Shows an "Escrow"
 * button that opens the recovery modal where players can inspect lock state,
 * raise a dispute or self-refund once the timeouts expire.
 */
function EscrowRecoveryTrigger({ gameCode }: { gameCode: string }) {
  const { address } = useWalletStore();
  const [wagered, setWagered] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getGame(gameCode)
      .then((json) => {
        if (!cancelled && json?.success) setWagered(!!json.data?.wager_amount);
      })
      .catch(() => {
        /* no wager info — hide the trigger */
      });
    return () => {
      cancelled = true;
    };
  }, [gameCode]);

  if (!wagered) return null;
  return (
    <>
      <button
        type="button"
        data-testid="escrow-recovery-trigger"
        onClick={() => setOpen(true)}
        className="fixed bottom-3 left-3 z-30 px-3 py-1.5 rounded-full text-xs font-bold bg-(--bg-secondary) border border-yellow-500/40 text-yellow-300 hover:border-yellow-400 transition-colors"
      >
        Escrow
      </button>
      {open && (
        <EscrowRecoveryModal
          gameCode={gameCode}
          playerAddress={address}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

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

export default function GamePage() {
  const { gameCode } = useParams<{ gameCode: string }>();
  const navigate = useNavigate();
  const { rejoinGame, gameCode: storedGameCode, playerColor, joinGame } = useGameStore();
  const { addToast } = useToastStore();
  const { address, isConnected, connect } = useWalletStore();

  const [gameInfo, setGameInfo] = useState<GameInfo | null>(null);
  const [fetchingInfo, setFetchingInfo] = useState(true);
  const [joinStep, setJoinStep] = useState<JoinStep>("idle");
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);

  // Fetch game info on mount (for wager display + validity check)
  useEffect(() => {
    if (!gameCode) {
      navigate("/");
      return;
    }

    // Rejoin if already a player in this game
    if (storedGameCode === gameCode && playerColor) {
      rejoinGame(gameCode);
      return;
    }

    // Fetch game info to show wager details for the join prompt
    const fetchInfo = async () => {
      setFetchingInfo(true);
      try {
        const json = await api.getGame(gameCode);
        if (json.success) setGameInfo(json.data);
      } catch {
        // silently fail — join prompt will still show, just without wager info
      } finally {
        setFetchingInfo(false);
      }
    };
    fetchInfo();
  }, [gameCode, storedGameCode, playerColor, rejoinGame, navigate]);

  const hasWager = !!gameInfo?.wager_amount;
  const wagerAmount = gameInfo?.wager_amount;
  const potentialWinnings = wagerAmount
    ? (parseFloat(String(wagerAmount)) * 2 * 0.95).toFixed(6)
    : null;

  const handleJoin = async () => {
    if (!gameCode) return;
    if (!isConnected || !address) {
      addToast("Please connect your wallet first", "error");
      return;
    }

    // Wagered game: deposit XLM first
    if (hasWager && wagerAmount) {
      setJoinStep("depositing");
      try {
        await depositXLM("join_match", gameCode, String(wagerAmount), address);
        // Toast is handled by depositXLM itself
      } catch {
        // depositXLM already dispatched a toast
        setJoinStep("idle");
        return;
      }
    }

    setJoinStep("joining");
    try {
      await joinGame(gameCode, "black", address);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      addToast(msg, "error");
    } finally {
      setJoinStep("idle");
    }
  };

  // Already a player → show board & responsive layout
  if (storedGameCode === gameCode && playerColor) {
    return (
      <div className="h-dvh max-h-dvh w-dvw overflow-hidden flex flex-col bg-(--bg) relative">
        {/* Opponent disconnect/reconnect banner above the board (#317). */}
        <OpponentDisconnectBanner />
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <ChessBoard onOpenShortcuts={() => setIsShortcutsOpen(true)} />
        </div>
        {/* Responsive mobile bottom drawer layout (#684) */}
        <MobileDrawer />
        {/* Keyboard shortcut helper (#750) */}
        <KeyboardShortcutsModal
          isOpen={isShortcutsOpen}
          onClose={() => setIsShortcutsOpen(false)}
        />
        <EscrowRecoveryTrigger gameCode={gameCode!} />
      </div>
    );
  }

  // Fetching game info
  if (fetchingInfo) {
    return (
      <div className="flex flex-col items-center justify-center h-svh overflow-hidden gap-4 bg-(--bg)">
        <Spinner size={28} />
        <p className="text-sm text-(--text-secondary)">Loading game…</p>
      </div>
    );
  }

  // Join prompt
  return (
    <div className="flex flex-col items-center justify-between min-h-svh gap-6 bg-(--bg) p-4 py-4 sm:py-6">
      <div className="w-full max-w-sm flex items-center justify-between">
        <button
          onClick={() => navigate("/")}
          className="text-lg sm:text-xl font-bold tracking-tight hover:opacity-80 transition-opacity"
        >
          Chesster
        </button>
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

      <div className="w-full max-w-sm flex flex-col gap-5 my-auto">
        {/* Header */}
        <div className="text-center flex flex-col gap-1">
          <p className="text-xs font-semibold uppercase tracking-widest text-(--text-tertiary)">
            Game
          </p>
          <h2 className="text-3xl sm:text-4xl font-bold font-mono tracking-widest">{gameCode}</h2>
        </div>

        {/* Stake info card (only for wagered games) */}
        {hasWager && (
          <div className="bg-(--bg-secondary) border border-yellow-500/30 rounded-2xl p-4 flex flex-col gap-3">
            {/* Header row */}
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-full bg-yellow-500/15 flex items-center justify-center text-sm">
                🔒
              </div>
              <span className="text-sm font-semibold text-yellow-400">Wagered Game</span>
            </div>

            {/* Stake breakdown */}
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-(--bg) rounded-xl p-3 flex flex-col gap-0.5">
                <p className="text-xs text-(--text-tertiary)">Your stake</p>
                <p className="text-lg font-bold">
                  {wagerAmount}{" "}
                  <span className="text-sm font-semibold text-(--text-secondary)">XLM</span>
                </p>
              </div>
              <div className="bg-(--bg) rounded-xl p-3 flex flex-col gap-0.5">
                <p className="text-xs text-(--text-tertiary)">Win up to</p>
                <p className="text-lg font-bold text-green-400">
                  {potentialWinnings} <span className="text-sm font-semibold">XLM</span>
                </p>
              </div>
            </div>

            {/* Fee disclaimer */}
            <div className="flex flex-col gap-0.5 text-xs text-(--text-tertiary)">
              <p>• Total pot: {(parseFloat(String(wagerAmount)) * 2).toString()} XLM</p>
              <p>• Winner takes the pot</p>
              <p>• Draws refund both players in full</p>
            </div>
          </div>
        )}

        {/* Free game info */}
        {!hasWager && gameInfo && (
          <div className="bg-(--bg-secondary) border border-(--border) rounded-2xl p-4 text-center">
            <p className="text-sm text-(--text-secondary)">Free game · No wager</p>
          </div>
        )}

        {/* Action */}
        {!isConnected ? (
          <div className="flex flex-col items-center gap-3">
            <p className="text-sm text-(--text-secondary) text-center">
              Connect your wallet to join this game
            </p>
            <button
              onClick={connect}
              className="bg-(--accent-dark) hover:bg-(--accent-primary) px-4 py-2 rounded-lg text-sm font-bold transition-colors"
            >
              Connect Freighter
            </button>
          </div>
        ) : (
          <button
            onClick={handleJoin}
            disabled={joinStep !== "idle"}
            className="w-full py-4 text-base font-bold rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-lg bg-(--accent-dark) hover:bg-(--accent-primary)"
          >
            {joinStep === "depositing" ? (
              <>
                <Spinner size={16} /> Depositing XLM…
              </>
            ) : joinStep === "joining" ? (
              <>
                <Spinner size={16} /> Joining game…
              </>
            ) : hasWager ? (
              "Deposit XLM & Play as Black"
            ) : (
              "Play as Black"
            )}
          </button>
        )}

        {/* Step indicator for wagered join */}
        {hasWager && joinStep !== "idle" && (
          <div className="flex items-center justify-center gap-3 text-xs">
            <div
              className={`flex items-center gap-1 ${joinStep === "depositing" ? "text-(--accent-primary) font-semibold" : "text-green-500"}`}
            >
              {joinStep === "depositing" ? <Spinner size={10} /> : <span>✓</span>}
              Deposit
            </div>
            <div className="w-6 h-px bg-(--border)" />
            <div
              className={`flex items-center gap-1 ${joinStep === "joining" ? "text-(--accent-primary) font-semibold" : "text-(--text-tertiary)"}`}
            >
              {joinStep === "joining" && <Spinner size={10} />}
              Join
            </div>
          </div>
        )}

        <button
          onClick={() => navigate("/")}
          className="text-sm text-(--text-tertiary) hover:text-(--text) transition-colors text-center"
        >
          ← Back to lobby
        </button>
      </div>
    </div>
  );
}
