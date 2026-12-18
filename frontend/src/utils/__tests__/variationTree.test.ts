import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { parseFen } from "../chessUtils";
import { PgnParseError } from "../pgnParser";
import {
  addMove,
  createRootNode,
  createTreeFromReplayedMoves,
  deleteVariation,
  findChildByUci,
  findNode,
  getAncestors,
  getMainline,
  getSiblingInfo,
  INITIAL_FEN,
  isMainlineNode,
  parsePgnToTree,
  promoteVariation,
  ROOT_NODE_ID,
  serializeTreeToPgn,
  toReplayedMoves,
  updateComment,
  type MoveNode,
} from "../variationTree";

const NESTED_PGN = `[Event "Variation Test"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

{Opening note} 1. e4 {King pawn} $1 (1. d4 d5 (1... Nf6 2. c4) 2. c4) 1... e5 (1... c5 2. Nf3) 2. Nf3 Nc6 1-0`;

const SCHOLARS_MATE = `[Event "Mate"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 (1... c5 2. Nf3) 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0`;

function treeShape(node: MoveNode): unknown {
  return {
    ply: node.ply,
    san: node.san,
    uci: node.uci,
    fen: node.fen,
    comment: node.comment,
    nags: node.nags,
    children: node.children.map(treeShape),
  };
}

describe("variation tree PGN parser", () => {
  it("parses nested variations, comments, NAGs, headers, and results", () => {
    const tree = parsePgnToTree(NESTED_PGN);

    expect(tree.headers).toEqual({ Event: "Variation Test", White: "Alice", Black: "Bob", Result: "1-0" });
    expect(tree.result).toBe("1-0");
    expect(tree.comment).toBe("Opening note");
    expect(tree.children.map((node) => node.san)).toEqual(["e4", "d4"]);

    const e4 = tree.children[0];
    expect(e4.comment).toBe("King pawn");
    expect(e4.nags).toEqual([1]);
    expect(e4.children.map((node) => node.san)).toEqual(["e5", "c5"]);

    const d4 = tree.children[1];
    expect(d4.children.map((node) => node.san)).toEqual(["d5", "Nf6"]);
    expect(d4.children[0].children[0].san).toBe("c4");
    expect(d4.children[1].children[0].san).toBe("c4");
    expect(e4.children[0].children[0].san).toBe("Nf3");
    expect(e4.children[1].children[0].san).toBe("Nf3");
    expect(getMainline(tree).map((node) => node.san)).toEqual(["e4", "e5", "Nf3", "Nc6"]);
  });

  it("handles compact move numbers, symbolic annotations, castling, and checkmate", () => {
    const annotated = parsePgnToTree("1.e4! e5?? 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7# 1-0");
    const moves = getMainline(annotated);

    expect(moves[0].nags).toEqual([1]);
    expect(moves[1].nags).toEqual([4]);
    expect(moves.at(-1)?.san).toBe("Qxf7#");
    expect(annotated.result).toBe("1-0");

    const castled = parsePgnToTree("1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O *");
    expect(getMainline(castled).at(-1)?.san).toBe("O-O");

    const ignoredBrace = parsePgnToTree("1. e4 } e5 *");
    expect(getMainline(ignoredBrace)).toHaveLength(2);
  });

  it("uses a FEN header as the root position", () => {
    const fen = "8/6P1/8/8/8/8/2k5/K7 w - - 0 1";
    const tree = parsePgnToTree(`[FEN "${fen}"]\n[SetUp "1"]\n\n1. g8=Q 1-0`);

    expect(tree.fen).toBe(fen);
    expect(tree.children[0].san).toBe("g8=Q");
    expect(tree.children[0].uci).toBe("g7g8q");
  });

  it("rejects missing moves, illegal moves, and malformed variations", () => {
    expect(() => parsePgnToTree("")).toThrow(PgnParseError);
    expect(() => parsePgnToTree("1-0")).toThrow(PgnParseError);
    expect(() => parsePgnToTree("1. e4 e5 2. Bc4 3. nonsense")).toThrow(PgnParseError);
    expect(() => parsePgnToTree("1. e4 )")).toThrow(PgnParseError);
    expect(() => parsePgnToTree("1. e4 (1. d4")).toThrow(PgnParseError);
  });
});

describe("immutable variation operations", () => {
  it("adds moves from coordinates, SAN, and UCI without mutating the source tree", () => {
    const root = createRootNode();
    expect(root.fen).toBe(INITIAL_FEN);

    const withE4 = addMove(root, ROOT_NODE_ID, { from: [6, 4], to: [4, 4] });
    expect(root.children).toHaveLength(0);
    expect(withE4.children[0]).toMatchObject({ san: "e4", uci: "e2e4", ply: 1 });

    const e4Id = withE4.children[0].id;
    const withE5 = addMove(withE4, e4Id, { san: "e5", comment: "  Solid  ", nags: [1] });
    const withC5 = addMove(withE5, e4Id, { uci: "c7c5" });

    expect(withC5.children[0].children.map((node) => node.san)).toEqual(["e5", "c5"]);
    expect(withC5.children[0].children[0]).toMatchObject({ comment: "Solid", nags: [1] });
    expect(addMove(withC5, e4Id, { uci: "e7e5" })).toBe(withC5);
    expect(findChildByUci(findNode(withC5, e4Id)!, "c7c5")?.san).toBe("c5");
  });

  it("rejects missing parents and illegal moves", () => {
    const root = createRootNode();
    const fromStrings = addMove(root, ROOT_NODE_ID, { from: "e2", to: "e4" });
    expect(fromStrings.children[0].san).toBe("e4");
    expect(() => addMove(root, ROOT_NODE_ID, { from: "z9", to: "e4" })).toThrow("Illegal move");
    expect(() => addMove(root, "missing", { uci: "e2e4" })).toThrow("Parent move not found");
    expect(() => addMove(root, ROOT_NODE_ID, { from: [6, 4], to: [1, 4] })).toThrow("Illegal move");
    expect(() => addMove(root, ROOT_NODE_ID, { uci: "e2e5" })).toThrow("Illegal move");
    expect(() => addMove(root, ROOT_NODE_ID, { from: [0, 0], to: [1, 1] })).toThrow("Illegal move");
  });

  it("promotes and deletes variation branches purely", () => {
    const withE4 = addMove(createRootNode(), ROOT_NODE_ID, { uci: "e2e4" });
    const e4Id = withE4.children[0].id;
    const withE5 = addMove(withE4, e4Id, { uci: "e7e5" });
    const withC5 = addMove(withE5, e4Id, { uci: "c7c5" });
    const c5Id = withC5.children[0].children[1].id;

    const promoted = promoteVariation(withC5, c5Id);
    expect(withC5.children[0].children.map((node) => node.san)).toEqual(["e5", "c5"]);
    expect(promoted.children[0].children.map((node) => node.san)).toEqual(["c5", "e5"]);
    expect(isMainlineNode(promoted, c5Id)).toBe(true);
    expect(isMainlineNode(withC5, c5Id)).toBe(false);
    expect(promoteVariation(withC5, e4Id)).toBe(withC5);
    expect(promoteVariation(withC5, ROOT_NODE_ID)).toBe(withC5);

    const deleted = deleteVariation(withC5, c5Id);
    expect(deleted.children[0].children.map((node) => node.san)).toEqual(["e5"]);
    expect(withC5.children[0].children).toHaveLength(2);
    expect(deleteVariation(withC5, withC5.children[0].children[0].id)).toBe(withC5);
    expect(deleteVariation(withC5, "missing")).toBe(withC5);
  });

  it("updates and removes comments without touching the source tree", () => {
    const withE4 = addMove(createRootNode(), ROOT_NODE_ID, { uci: "e2e4" });
    const e4Id = withE4.children[0].id;

    const commented = updateComment(withE4, e4Id, "  Best by test  ");
    expect(findNode(commented, e4Id)?.comment).toBe("Best by test");
    expect(findNode(withE4, e4Id)?.comment).toBeUndefined();

    const cleared = updateComment(commented, e4Id, "");
    expect(findNode(cleared, e4Id)?.comment).toBeUndefined();
    expect(updateComment(withE4, "missing", "nope")).toBe(withE4);
  });

  it("exposes navigation helpers for paths, siblings, and mainline status", () => {
    const tree = parsePgnToTree(NESTED_PGN);
    const e4 = tree.children[0];
    const c5 = e4.children[1];

    expect(findNode(tree, "missing")).toBeNull();
    expect(getAncestors(tree, c5.id).map((node) => node.san)).toEqual(["e4", ""]);
    expect(getSiblingInfo(tree, c5.id)).toMatchObject({ index: 1 });
    expect(getSiblingInfo(tree, ROOT_NODE_ID)).toEqual({ parent: null, siblings: [], index: -1 });
    expect(isMainlineNode(tree, c5.id)).toBe(false);
    expect(isMainlineNode(tree, e4.id)).toBe(true);
    expect(getMainline(createRootNode())).toEqual([]);
  });
});

describe("serialization and replay conversion", () => {
  it("round-trips nested variations, comments, NAGs, headers, and results", () => {
    const tree = parsePgnToTree(NESTED_PGN);
    const pgn = serializeTreeToPgn(tree);

    expect(pgn).toContain('[Event "Variation Test"]');
    expect(pgn).toContain("{Opening note}");
    expect(pgn).toContain("$1 {King pawn}");
    expect(pgn).toContain("(1. d4 d5");
    expect(pgn).toContain("(1... c5 2. Nf3)");
    expect(pgn.endsWith("1-0")).toBe(true);

    const reparsed = parsePgnToTree(pgn);
    expect(treeShape(reparsed)).toEqual(treeShape(tree));
  });

  it("round-trips a promoted variation as the new main line", () => {
    const tree = parsePgnToTree(SCHOLARS_MATE);
    const c5 = tree.children[0].children[1];
    expect(c5.san).toBe("c5");

    const promoted = promoteVariation(tree, c5.id);
    const pgn = serializeTreeToPgn(promoted);
    expect(pgn).toContain("1. e4 c5 (1... e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#) 2. Nf3");

    const reparsed = parsePgnToTree(pgn);
    expect(getMainline(reparsed).map((node) => node.san)).toEqual(["e4", "c5", "Nf3"]);
    expect(treeShape(reparsed)).toEqual(treeShape(promoted));
  });

  it("supports header/result overrides, escaping, and empty trees", () => {
    const tree = parsePgnToTree("1. e4 e5 *");
    const overridden = serializeTreeToPgn(tree, {
      headers: { White: 'A "B"', Black: "C\\D" },
      result: "0-1",
    });
    const reparsed = parsePgnToTree(overridden);

    expect(reparsed.headers).toEqual({ White: 'A "B"', Black: "C\\D" });
    expect(reparsed.result).toBe("0-1");
    expect(serializeTreeToPgn(createRootNode())).toBe("*");
  });

  it("adds FEN and SetUp headers when serializing a custom root position", () => {
    const fen = "8/6P1/8/8/8/8/2k5/K7 w - - 0 1";
    const tree = addMove(createRootNode(fen), ROOT_NODE_ID, { san: "g8=Q" });
    const pgn = serializeTreeToPgn(tree);

    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain(`[FEN "${fen}"]`);
    const reparsed = parsePgnToTree(pgn);
    expect(reparsed.fen).toBe(fen);
    expect(reparsed.children[0].san).toBe("g8=Q");
  });

  it("converts the mainline to ReplayedMove records with captures and mate flags", () => {
    const tree = parsePgnToTree(SCHOLARS_MATE);
    const replays = toReplayedMoves(tree);
    const last = replays.at(-1)!;

    expect(replays).toHaveLength(7);
    expect(replays[0]).toMatchObject({ san: "e4", color: "white", moveNumber: 1, from: [6, 4], to: [4, 4] });
    expect(last).toMatchObject({ san: "Qxf7#", isCapture: true, isCheck: true, isCheckmate: true });
    expect(last.boardAfter).toHaveLength(8);
  });

  it("builds a tree from replay records and preserves promotion UCI", () => {
    const parsed = parsePgnToTree(SCHOLARS_MATE);
    const rebuilt = createTreeFromReplayedMoves(toReplayedMoves(parsed), {
      headers: { White: "Generated" },
      result: "1-0",
    });
    expect(getMainline(rebuilt).map((node) => node.san)).toEqual(getMainline(parsed).map((node) => node.san));
    expect(rebuilt.headers).toEqual({ White: "Generated" });
    expect(rebuilt.result).toBe("1-0");

    const rootFen = "8/6P1/8/8/8/8/2k5/K7 w - - 0 1";
    const position = new Chess(rootFen);
    const promotion = position.move("g8=Q");
    const promoted = createTreeFromReplayedMoves(
      [
        {
          moveNumber: 1,
          color: "white",
          san: promotion.san,
          from: [1, 6],
          to: [0, 6],
          piece: "P",
          isCapture: false,
          isCheck: false,
          isCheckmate: false,
          boardAfter: parseFen(position.fen()).board,
        },
      ],
      { fen: rootFen },
    );
    expect(promoted.children[0].uci).toBe("g7g8q");
  });
});
