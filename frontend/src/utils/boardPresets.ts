export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export interface PositionPreset {
  id: string;
  label: string;
  description: string;
  fen: string;
}

/** One-click opening and endgame positions for study (Issue #892). */
export const POSITION_PRESETS: PositionPreset[] = [
  { id: "start", label: "Starting", description: "Standard starting position", fen: START_FEN },
  {
    id: "sicilian",
    label: "Sicilian Defense",
    description: "1.e4 c5",
    fen: "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
  },
  {
    id: "ruy-lopez",
    label: "Ruy Lopez",
    description: "1.e4 e5 2.Nf3 Nc6 3.Bb5",
    fen: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
  },
  {
    id: "lucena",
    label: "Lucena Endgame",
    description: "Rook endgame: building a bridge",
    fen: "1K1k4/1P6/8/8/8/8/r7/4R3 w - - 0 1",
  },
  {
    id: "philidor",
    label: "Philidor Position",
    description: "Rook endgame: third-rank defence",
    fen: "3k4/7R/r7/3PK3/8/8/8/8 b - - 0 1",
  },
  {
    id: "king-pawn",
    label: "King + Pawn",
    description: "King and pawn versus king",
    fen: "8/8/8/4k3/8/8/4P3/4K3 w - - 0 1",
  },
];
