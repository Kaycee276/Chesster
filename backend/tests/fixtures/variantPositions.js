function emptyBoard() {
  return Array.from({ length: 8 }, () => Array(8).fill("."));
}

function boardFromPieces(pieces) {
  const board = emptyBoard();
  for (const [row, col, piece] of pieces) {
    board[row][col] = piece;
  }
  return board;
}

const CHESS960_CASTLING_CASES = {
  // White King on b1 (7,1), Rook on a1 (7,0) queenside -> King to c1 (7,2), Rook to d1 (7,3)
  // and King on b1 (7,1), Rook on f1 (7,5) kingside -> King to g1 (7,6), Rook to f1 (7,5)
  kingOnB1Clear: boardFromPieces([
    [0, 4, "k"],
    [7, 0, "R"],
    [7, 1, "K"],
    [7, 5, "R"],
  ]),
  // King on g1 (7,6), Rook on h1 (7,7) -> King stays on g1 (7,6), Rook moves to f1 (7,5)
  kingOnG1RookH1: boardFromPieces([
    [0, 4, "k"],
    [7, 0, "R"],
    [7, 6, "K"],
    [7, 7, "R"],
  ]),
  // King on b1 (7,1), Rook on f1 (7,5), with black rook attacking d1 (7,3) -> transit check!
  kingOnB1TransitAttacked: boardFromPieces([
    [0, 4, "k"],
    [0, 3, "r"],
    [7, 1, "K"],
    [7, 5, "R"],
  ]),
  // King on b1 (7,1), Rook on f1 (7,5), with own bishop obstructing e1 (7,4)
  kingOnB1Obstructed: boardFromPieces([
    [0, 4, "k"],
    [7, 1, "K"],
    [7, 4, "B"],
    [7, 5, "R"],
  ]),
};

const KOTH_CASES = {
  // White king on c3 (5,2) -> d4 (4,3)
  whiteToD4: {
    board: boardFromPieces([
      [0, 4, "k"],
      [5, 2, "K"],
    ]),
    from: [5, 2],
    to: [4, 3],
    color: "white",
  },
  // White king on e3 (5,4) -> e4 (4,4)
  whiteToE4: {
    board: boardFromPieces([
      [0, 0, "k"],
      [5, 4, "K"],
    ]),
    from: [5, 4],
    to: [4, 4],
    color: "white",
  },
  // Black king on d6 (2,3) -> d5 (3,3)
  blackToD5: {
    board: boardFromPieces([
      [7, 0, "K"],
      [2, 3, "k"],
    ]),
    from: [2, 3],
    to: [3, 3],
    color: "black",
  },
  // Black king on f6 (2,5) -> e5 (3,4)
  blackToE5: {
    board: boardFromPieces([
      [7, 0, "K"],
      [2, 5, "k"],
    ]),
    from: [2, 5],
    to: [3, 4],
    color: "black",
  },
  // White king on c3 (5,2) tries to step onto attacked d4 (4,3) guarded by black rook on d8 (0,3)
  attackedHillSquare: {
    board: boardFromPieces([
      [0, 4, "k"],
      [0, 3, "r"],
      [5, 2, "K"],
    ]),
    from: [5, 2],
    to: [4, 3],
    color: "white",
  },
  // Back-rank checkmate before either king reaches the hill
  checkmateBeforeHill: boardFromPieces([
    [0, 6, "k"],
    [1, 5, "p"],
    [1, 6, "p"],
    [1, 7, "p"],
    [0, 0, "R"],
    [7, 4, "K"],
  ]),
};

const THREE_CHECK_CASES = {
  // Discovered double check in one move:
  // Black king on e8 (0,4), White rook on e1 (7,4), White knight on e4 (4,4) -> Nf6+ delivers
  // BOTH knight check (from f6) and discovered rook check (along e-file).
  doubleCheckBoard: boardFromPieces([
    [0, 4, "k"],
    [7, 4, "R"],
    [4, 4, "N"],
    [7, 0, "K"],
  ]),
  doubleCheckMove: { from: [4, 4], to: [2, 5], color: "white" },
  // Checkmate delivered on the 1st check (black king trapped on h8)
  checkmateOnFirstCheck: boardFromPieces([
    [0, 7, "k"],
    [1, 6, "p"],
    [1, 7, "p"],
    [2, 6, "K"],
    [0, 0, "R"],
  ]),
};

module.exports = {
  boardFromPieces,
  CHESS960_CASTLING_CASES,
  KOTH_CASES,
  THREE_CHECK_CASES,
};
