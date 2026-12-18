const chessEngine = require("../services/chessEngine");
const {
  boardFromPieces,
  CHESS960_CASTLING_CASES,
  KOTH_CASES,
  THREE_CHECK_CASES,
} = require("./fixtures/variantPositions");

describe("Chess Variants Integration Suite", () => {
  describe("Chess960 Matrix", () => {
    test("validates all 960 Scharnagl starting IDs (0..959) in < 500ms", () => {
      const start = performance.now();
      const seen = new Set();

      for (let id = 0; id < 960; id += 1) {
        const rank = chessEngine.generateChess960BackRank(id);
        expect(rank).toHaveLength(8);
        seen.add(rank.join(""));

        const firstRook = rank.indexOf("R");
        const king = rank.indexOf("K");
        const secondRook = rank.lastIndexOf("R");
        expect(firstRook).toBeGreaterThanOrEqual(0);
        expect(king).toBeGreaterThan(firstRook);
        expect(secondRook).toBeGreaterThan(king);

        const firstBishop = rank.indexOf("B");
        const secondBishop = rank.lastIndexOf("B");
        expect(firstBishop % 2).not.toBe(secondBishop % 2);
      }

      expect(seen.size).toBe(960);
      expect(chessEngine.generateChess960BackRank(518).join("")).toBe("RNBQKBNR");
      expect(performance.now() - start).toBeLessThan(500);
    });

    test("supports castling with King on b1/g1, Rook on a1/h1/f1, and rejects invalid/revoked castles", () => {
      // King on b1 (7,1), Rook on a1 (7,0) -> queenside (c1/d1)
      const qRes = chessEngine.isValidVariantMove(
        CHESS960_CASTLING_CASES.kingOnB1Clear,
        [7, 1],
        [7, 0],
        "white",
        "chess960",
        null,
        { white: { queenside: 0, kingside: 5 } },
      );
      expect(qRes.valid).toBe(true);
      expect(qRes.isCastle).toBe(true);
      expect(qRes.kingDest).toEqual([7, 2]);
      expect(qRes.rookDest).toEqual([7, 3]);

      // King on b1 (7,1), Rook on f1 (7,5) -> kingside (g1/f1)
      const kRes = chessEngine.isValidVariantMove(
        CHESS960_CASTLING_CASES.kingOnB1Clear,
        [7, 1],
        [7, 5],
        "white",
        "chess960",
        null,
        { white: { queenside: 0, kingside: 5 } },
      );
      expect(kRes.valid).toBe(true);
      expect(kRes.kingDest).toEqual([7, 6]);
      expect(kRes.rookDest).toEqual([7, 5]);

      // King already on g1 (7,6), Rook on h1 (7,7) -> King stays on g1, Rook moves to f1
      const g1Res = chessEngine.isValidVariantMove(
        CHESS960_CASTLING_CASES.kingOnG1RookH1,
        [7, 6],
        [7, 7],
        "white",
        "chess960",
        null,
        { white: { queenside: 0, kingside: 7 } },
      );
      expect(g1Res.valid).toBe(true);
      expect(g1Res.kingDest).toEqual([7, 6]);
      expect(g1Res.rookDest).toEqual([7, 5]);

      // Transit square d1 under attack by black rook
      const checkRes = chessEngine.isValidVariantMove(
        CHESS960_CASTLING_CASES.kingOnB1TransitAttacked,
        [7, 1],
        [7, 5],
        "white",
        "chess960",
        null,
        { white: { kingside: 5 } },
      );
      expect(checkRes.valid).toBe(false);

      // Obstructed transit square e1
      const obstructedRes = chessEngine.isValidVariantMove(
        CHESS960_CASTLING_CASES.kingOnB1Obstructed,
        [7, 1],
        [7, 5],
        "white",
        "chess960",
        null,
        { white: { kingside: 5 } },
      );
      expect(obstructedRes.valid).toBe(false);

      // Revoked castling right after rook/king move
      const revokedRes = chessEngine.isValidVariantMove(
        CHESS960_CASTLING_CASES.kingOnB1Clear,
        [7, 1],
        [7, 5],
        "white",
        "chess960",
        null,
        { white: { queenside: 0, kingside: false } },
      );
      expect(revokedRes.valid).toBe(false);
    });
  });

  describe("King of the Hill Matrix", () => {
    test.each([
      ["white on d4", KOTH_CASES.whiteToD4],
      ["white on e4", KOTH_CASES.whiteToE4],
      ["black on d5", KOTH_CASES.blackToD5],
      ["black on e5", KOTH_CASES.blackToE5],
    ])("awards immediate victory for %s", (_label, scenario) => {
      const check = chessEngine.isValidVariantMove(
        scenario.board,
        scenario.from,
        scenario.to,
        scenario.color,
        "king_of_the_hill",
      );
      expect(check.valid).toBe(true);
      const nextBoard = chessEngine.makeMove(scenario.board, scenario.from, scenario.to);
      const victory = chessEngine.evaluateVariantVictory(nextBoard, "king_of_the_hill");
      expect(victory).toEqual({
        isOver: true,
        winner: scenario.color,
        endReason: "king_of_the_hill",
      });
    });

    test("rejects illegal king move onto an attacked hill square", () => {
      const { board, from, to, color } = KOTH_CASES.attackedHillSquare;
      const check = chessEngine.isValidVariantMove(board, from, to, color, "king_of_the_hill");
      expect(check.valid).toBe(false);
    });

    test("awards standard checkmate before either king reaches the hill", () => {
      const board = KOTH_CASES.checkmateBeforeHill;
      expect(chessEngine.evaluateVariantVictory(board, "king_of_the_hill")).toEqual({
        isOver: false,
        winner: null,
        endReason: null,
      });
      expect(chessEngine.isCheckmate(board, "black")).toBe(true);
    });
  });

  describe("Three-Check Matrix", () => {
    test("counts a discovered double check delivered in a single move as 1 check, not 2", () => {
      const { doubleCheckBoard, doubleCheckMove } = THREE_CHECK_CASES;
      const moveCheck = chessEngine.isValidVariantMove(
        doubleCheckBoard,
        doubleCheckMove.from,
        doubleCheckMove.to,
        doubleCheckMove.color,
        "three_check",
      );
      expect(moveCheck.valid).toBe(true);
      const nextBoard = chessEngine.makeMove(doubleCheckBoard, doubleCheckMove.from, doubleCheckMove.to);
      expect(chessEngine.isKingInCheck(nextBoard, "black")).toBe(true);

      const moveHistory = [{ player: "white", is_check: true }];
      expect(chessEngine.countChecksFromHistory(moveHistory)).toEqual({
        whiteChecks: 1,
        blackChecks: 0,
      });
      expect(chessEngine.evaluateVariantVictory(nextBoard, "three_check", { moveHistory })).toEqual({
        isOver: false,
        winner: null,
        endReason: null,
      });
    });

    test("wins immediately on the 3rd check even when the opponent has legal escapes", () => {
      const board = boardFromPieces([
        [0, 4, "k"],
        [7, 4, "R"],
        [7, 0, "K"],
      ]);
      expect(chessEngine.isCheckmate(board, "black")).toBe(false);

      const moveHistory = [
        { player: "white", is_check: true },
        { player: "black", is_check: false },
        { player: "white", is_check: true },
        { player: "black", is_check: false },
        { player: "white", is_check: true },
      ];
      expect(chessEngine.evaluateVariantVictory(board, "three_check", { moveHistory })).toEqual({
        isOver: true,
        winner: "white",
        endReason: "three_check",
      });
    });

    test("defers to checkmate when mate occurs on the 1st or 2nd check", () => {
      const board = THREE_CHECK_CASES.checkmateOnFirstCheck;
      const moveHistory = [{ player: "white", is_check: true }];
      expect(chessEngine.evaluateVariantVictory(board, "three_check", { moveHistory })).toEqual({
        isOver: false,
        winner: null,
        endReason: null,
      });
      expect(chessEngine.isCheckmate(board, "black")).toBe(true);
    });
  });

  describe("Fog of War & Blindfold Regression", () => {
    test("masks unseen enemy pieces in Fog of War FEN while preserving visible squares", () => {
      const board = chessEngine.initBoard();
      const visibleWhite = chessEngine.getVisibleSquares(board, "white");
      expect(visibleWhite.has("7,4")).toBe(true);
      expect(visibleWhite.has("5,4")).toBe(true);
      expect(visibleWhite.has("0,4")).toBe(false);

      const fogFen = chessEngine.generateFogOfWarFen(board, "white");
      const placement = fogFen.split(" ")[0];
      expect(placement.startsWith("8/8/")).toBe(true);
    });

    test("allows capturing the enemy king in blindfold and fog_of_war variants", () => {
      const board = boardFromPieces([
        [0, 4, "k"],
        [2, 4, "R"],
        [7, 4, "K"],
      ]);
      const fogRes = chessEngine.isValidVariantMove(board, [2, 4], [0, 4], "white", "fog_of_war");
      expect(fogRes.valid).toBe(true);
      expect(fogRes.kingCaptured).toBe(true);

      const blindRes = chessEngine.isValidVariantMove(board, [2, 4], [0, 4], "white", "blindfold");
      expect(blindRes.valid).toBe(true);
      expect(blindRes.kingCaptured).toBe(true);
    });
  });
});
