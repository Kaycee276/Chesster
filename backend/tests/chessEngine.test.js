const chessEngine = require("../services/chessEngine");

describe("Chess Engine", () => {
  describe("initBoard", () => {
    it("should initialize a standard 8x8 chess board", () => {
      const board = chessEngine.initBoard();
      expect(board.length).toBe(8);
      expect(board[0].length).toBe(8);
      
      // Check some initial positions
      expect(board[0][0]).toBe("r"); // Black rook
      expect(board[0][4]).toBe("k"); // Black king
      expect(board[7][0]).toBe("R"); // White rook
      expect(board[7][4]).toBe("K"); // White king
      expect(board[1][0]).toBe("p"); // Black pawn
      expect(board[6][0]).toBe("P"); // White pawn
      expect(board[3][3]).toBe("."); // Empty square
    });
  });

  describe("isValidMove", () => {
    let board;

    beforeEach(() => {
      board = chessEngine.initBoard();
    });

    it("should allow a valid pawn move", () => {
      const result = chessEngine.isValidMove(board, [6, 4], [4, 4], "white", null);
      expect(result.valid).toBe(true);
    });

    it("should reject an invalid pawn move", () => {
      const result = chessEngine.isValidMove(board, [6, 4], [3, 4], "white", null);
      expect(result.valid).toBe(false);
    });

    it("should reject moving opponent's piece", () => {
      const result = chessEngine.isValidMove(board, [1, 4], [3, 4], "white", null);
      expect(result.valid).toBe(false);
      expect(result.reason).toBe("Not your piece");
    });

    it("should allow a valid knight move", () => {
      const result = chessEngine.isValidMove(board, [7, 1], [5, 2], "white", null);
      expect(result.valid).toBe(true);
    });

    it("should allow a legal en passant capture", () => {
      const customBoard = chessEngine.initBoard().map(row => [...row]);
      customBoard[3][5] = "P";
      customBoard[3][4] = "p";
      customBoard[2][5] = ".";
      customBoard[2][4] = ".";

      const lastMove = { from: [1, 4], to: [3, 4], piece: "p" };
      const result = chessEngine.isValidMove(customBoard, [3, 5], [2, 4], "white", lastMove);

      expect(result.valid).toBe(true);
      expect(result.enPassant).toBe(true);
    });

    it("should reject castling when the king is currently in check", () => {
      const customBoard = [
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", "K", ".", ".", "R"]
      ];
      customBoard[0][4] = "r";

      const result = chessEngine.isValidMove(customBoard, [7, 4], [7, 6], "white", null);
      expect(result.valid).toBe(false);
    });

    it("should promote a pawn to a queen on the last rank", () => {
      const customBoard = chessEngine.initBoard().map(row => [...row]);
      customBoard[1][0] = ".";
      customBoard[1][0] = "P";
      customBoard[0][0] = ".";

      const result = chessEngine.isValidMove(customBoard, [1, 0], [0, 0], "white", null);
      expect(result.valid).toBe(true);

      const movedBoard = chessEngine.makeMove(customBoard, [1, 0], [0, 0], null, false);
      expect(movedBoard[0][0]).toBe("Q");
    });
  });

  describe("makeMove", () => {
    let board;

    beforeEach(() => {
      board = chessEngine.initBoard();
    });

    it("should update the board state correctly", () => {
      const newBoard = chessEngine.makeMove(board, [6, 4], [4, 4], null, false);
      expect(newBoard[6][4]).toBe(".");
      expect(newBoard[4][4]).toBe("P");
    });
  });

  describe("isKingInCheck", () => {
    it("should detect when king is in check", () => {
      const board = [
        [".", ".", ".", ".", "k", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", "R", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", ".", ".", ".", "."],
        [".", ".", ".", ".", "K", ".", ".", "."]
      ];
      
      expect(chessEngine.isKingInCheck(board, "black")).toBe(true);
      expect(chessEngine.isKingInCheck(board, "white")).toBe(false);
    });
  });
});

describe("isValidFenStructure", () => {
  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

  it("accepts valid FENs", () => {
    expect(chessEngine.isValidFenStructure(START)).toBe(true);
    expect(chessEngine.isValidFenStructure("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1")).toBe(true);
    expect(chessEngine.isValidFenStructure("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR  w - - 0 1")).toBe(true);
  });

  it("accepts FENs produced by boardToFen", () => {
    const fen = chessEngine.boardToFen(chessEngine.initBoard(), 'black', 3, 2);
    expect(chessEngine.isValidFenStructure(fen)).toBe(true);
  });

  it.each([
    [null], [undefined], [123], [{}], [""],
  ])("rejects non-string or empty input %p", (v) => {
    expect(chessEngine.isValidFenStructure(v)).toBe(false);
  });

  it("rejects strings over 128 characters", () => {
    expect(chessEngine.isValidFenStructure(START + " ".repeat(200))).toBe(false);
    expect(chessEngine.isValidFenStructure("a".repeat(5000))).toBe(false);
  });

  it("rejects wrong token counts", () => {
    expect(chessEngine.isValidFenStructure("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -")).toBe(false);
    expect(chessEngine.isValidFenStructure(START + " extra")).toBe(false);
  });

  it("rejects wrong rank count", () => {
    expect(chessEngine.isValidFenStructure("rnbqkbnr/pppppppp/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toBe(false);
    expect(chessEngine.isValidFenStructure("rnbqkbnr/pppppppp/8/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toBe(false);
  });

  it("rejects invalid active color, castling, en passant and counters", () => {
    expect(chessEngine.isValidFenStructure(START.replace(" w ", " x "))).toBe(false);
    expect(chessEngine.isValidFenStructure(START.replace("KQkq", "ZZ"))).toBe(false);
    expect(chessEngine.isValidFenStructure(START.replace(" - 0 1", " e5 0 1"))).toBe(false);
    expect(chessEngine.isValidFenStructure(START.replace(" 0 1", " a b"))).toBe(false);
  });

  it("rejects invalid piece characters", () => {
    expect(chessEngine.isValidFenStructure("xnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toBe(false);
  });

  it("fenToBoard throws a sanitized error for invalid FEN", () => {
    expect(() => chessEngine.fenToBoard("garbage")).toThrow("Invalid FEN structure");
    expect(() => chessEngine.fenToBoard("a".repeat(5000))).toThrow("Invalid FEN structure");
    expect(() => chessEngine.fenToBoard(START)).not.toThrow();
  });
});

describe("Chess960 (Fischer Random) support (#833)", () => {
  it("generates exact standard chess back rank for SP-ID 518", () => {
    expect(chessEngine.generateChess960BackRank(518)).toEqual(["R", "N", "B", "Q", "K", "B", "N", "R"]);
  });

  it("rejects out-of-range or non-integer position IDs", () => {
    expect(() => chessEngine.generateChess960BackRank(-1)).toThrow();
    expect(() => chessEngine.generateChess960BackRank(960)).toThrow();
    expect(() => chessEngine.generateChess960BackRank(1.5)).toThrow();
  });

  it("satisfies opposite-color bishops, R..K..R ordering, and uniqueness across all 960 IDs", () => {
    const seen = new Set();
    for (let id = 0; id < 960; id++) {
      const rank = chessEngine.generateChess960BackRank(id);
      expect(rank).toHaveLength(8);
      seen.add(rank.join(""));

      const b1 = rank.indexOf("B");
      const b2 = rank.lastIndexOf("B");
      expect(b1 % 2).not.toBe(b2 % 2);

      const r1 = rank.indexOf("R");
      const k = rank.indexOf("K");
      const r2 = rank.lastIndexOf("R");
      expect(r1).toBeLessThan(k);
      expect(k).toBeLessThan(r2);
    }
    expect(seen.size).toBe(960);
  });

  it("validates Chess960 castling including edge cases where King/Rook occupy destination squares", () => {
    // Empty board with White King on g1 (col 6) and Rook on f1 (col 5) -> queenside/kingside edge cases
    // Wait: f1 (5) and g1 (6) -> King on f1 (5) and Rook on g1 (6): King moves to g1 (Rook's square!), Rook moves to f1 (King's square!)
    const board = Array.from({ length: 8 }, () => Array(8).fill("."));
    board[0][4] = "k";
    board[7][5] = "K"; // f1
    board[7][6] = "R"; // g1 (kingside rook)
    board[7][2] = "R"; // c1 (queenside rook)

    const kingside = chessEngine.isValidVariantMove(board, [7, 5], [7, 6], "white", "chess960");
    expect(kingside.valid).toBe(true);
    expect(kingside.isCastle).toBe(true);
    expect(kingside.kingDest).toEqual([7, 6]);
    expect(kingside.rookDest).toEqual([7, 5]);

    // Queenside: King on f1 (5) -> c1 (2), King lands c1 (2), Rook lands d1 (3)
    const queenside = chessEngine.isValidVariantMove(board, [7, 5], [7, 2], "white", "chess960");
    expect(queenside.valid).toBe(true);
    expect(queenside.kingDest).toEqual([7, 2]);
    expect(queenside.rookDest).toEqual([7, 3]);

    // Obstructed by knight on d1 (3)
    board[7][3] = "N";
    const blocked = chessEngine.isValidVariantMove(board, [7, 5], [7, 2], "white", "chess960");
    expect(blocked.valid).toBe(false);

    // King transit square attacked by black rook on e8 (col 4)
    board[7][3] = ".";
    board[1][4] = "r";
    const attacked = chessEngine.isValidVariantMove(board, [7, 5], [7, 2], "white", "chess960");
    expect(attacked.valid).toBe(false);
  });
});

describe("King of the Hill & Three-Check variants (#835)", () => {
  it("detects King of the Hill victory on d4/e4/d5/e5 for White and Black", () => {
    const emptyBoard = () => Array.from({ length: 8 }, () => Array(8).fill("."));

    for (const [r, c] of [[3, 3], [3, 4], [4, 3], [4, 4]]) {
      const bWhite = emptyBoard();
      bWhite[r][c] = "K";
      bWhite[0][0] = "k";
      expect(chessEngine.isKingOnHill(bWhite, "white")).toBe(true);
      expect(chessEngine.evaluateVariantVictory(bWhite, "king_of_the_hill")).toEqual({
        isOver: true,
        winner: "white",
        endReason: "king_of_the_hill",
      });

      const bBlack = emptyBoard();
      bBlack[r][c] = "k";
      bBlack[7][7] = "K";
      expect(chessEngine.isKingOnHill(bBlack, "black")).toBe(true);
      expect(chessEngine.evaluateVariantVictory(bBlack, "king_of_the_hill")).toEqual({
        isOver: true,
        winner: "black",
        endReason: "king_of_the_hill",
      });
    }
  });

  it("rejects moving King onto an attacked hill square in king_of_the_hill", () => {
    const board = Array.from({ length: 8 }, () => Array(8).fill("."));
    board[0][0] = "k";
    board[5][4] = "K"; // e3
    board[1][4] = "r"; // black rook controls e-file (e4 is attacked)

    const res = chessEngine.isValidVariantMove(board, [5, 4], [4, 4], "white", "king_of_the_hill");
    expect(res.valid).toBe(false);
  });

  it("evaluates three_check victory only on 3rd check, not 2nd check", () => {
    const board = chessEngine.initBoard();
    const twoChecks = [
      { player: "white", is_check: true },
      { player: "black", is_check: true },
      { player: "white", is_check: true },
    ];
    expect(chessEngine.countChecksFromHistory(twoChecks)).toEqual({ whiteChecks: 2, blackChecks: 1 });
    expect(chessEngine.evaluateVariantVictory(board, "three_check", { moveHistory: twoChecks })).toEqual({
      isOver: false,
      winner: null,
      endReason: null,
    });

    const threeChecks = [...twoChecks, { player: "white", is_check: true }];
    expect(chessEngine.evaluateVariantVictory(board, "three_check", { moveHistory: threeChecks })).toEqual({
      isOver: true,
      winner: "white",
      endReason: "three_check",
    });
  });

  it("preserves standard checkmate and stalemate in KOTH and three_check", () => {
    const board = Array.from({ length: 8 }, () => Array(8).fill("."));
    board[0][7] = "k";
    board[2][6] = "Q";
    board[2][7] = "K";
    // Stalemate for black
    expect(chessEngine.isStalemate(board, "black")).toBe(true);
    expect(chessEngine.evaluateVariantVictory(board, "king_of_the_hill").isOver).toBe(false);
  });
});

