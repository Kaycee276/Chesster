const zlib = require("node:zlib");
const chessEngine = require("../services/chessEngine");
const { prepareMoveArchive, restoreArchivedMoves } = require("../services/moveArchive");

function buildPlayedGame(gameId, plies) {
  let board = chessEngine.initBoard();
  const moves = [];
  // Deterministic legal move cycle: 1. e4 e5, then shuttle knights Nf3<->Ng1 and Nc6<->Nb8
  const cycle = [
    { from: [6, 4], to: [4, 4] }, // 1. e4
    { from: [1, 4], to: [3, 4] }, // 1... e5
    { from: [7, 6], to: [5, 5] }, // 2. Nf3
    { from: [0, 1], to: [2, 2] }, // 2... Nc6
    { from: [5, 5], to: [7, 6] }, // 3. Ng1
    { from: [2, 2], to: [0, 1] }, // 3... Nb8
  ];
  for (let i = 0; i < plies; i++) {
    const color = i % 2 === 0 ? "white" : "black";
    const step = i < 2 ? cycle[i] : cycle[2 + ((i - 2) % 4)];
    const piece = board[step.from[0]][step.from[1]];
    board = chessEngine.makeMove(board, step.from, step.to, null, false);
    moves.push({
      game_id: gameId,
      move_number: i + 1,
      player: color,
      from_position: step.from,
      to_position: step.to,
      piece,
      promotion: null,
      board_state_after: board,
    });
  }
  const game = {
    id: gameId,
    move_count: moves.length,
    board_state: board,
    player_white_address: "GWHITE",
    player_black_address: "GBLACK",
  };
  return { game, moves };
}

describe("moveArchive", () => {
  test("round-trips a played move sequence losslessly", async () => {
    const { game, moves } = buildPlayedGame("game-1", 4);
    const prepared = await prepareMoveArchive(game, moves);
    expect(prepared).not.toBeNull();
    expect(prepared.moveArchive.startsWith("gzip:")).toBe(true);

    const restored = restoreArchivedMoves({
      ...game,
      moves_archived_at: new Date(),
      move_archive: prepared.moveArchive,
    });
    expect(restored).toEqual(moves);
  });

  test("handles large 150-ply game archival and restoration", async () => {
    const { game, moves } = buildPlayedGame("game-150", 150);
    expect(moves.length).toBeGreaterThanOrEqual(40);
    const prepared = await prepareMoveArchive(game, moves);
    expect(prepared).not.toBeNull();

    const restored = restoreArchivedMoves({
      ...game,
      moves_archived_at: new Date(),
      move_archive: prepared.moveArchive,
    });
    expect(restored).toEqual(moves);
  });

  test("returns null for invalid move sequences or mismatched board/PGN", async () => {
    const { game, moves } = buildPlayedGame("game-bad", 2);

    expect(await prepareMoveArchive({ ...game, move_count: 0 }, [])).toBeNull();
    expect(await prepareMoveArchive(game, moves.slice(0, 1))).toBeNull();
    expect(
      await prepareMoveArchive(game, [
        moves[0],
        { ...moves[1], move_number: 3 },
      ]),
    ).toBeNull();
    expect(
      await prepareMoveArchive({ ...game, board_state: chessEngine.initBoard() }, moves),
    ).toBeNull();

    const valid = await prepareMoveArchive(game, moves);
    expect(await prepareMoveArchive({ ...game, pgn: 123 }, moves)).toBeNull();
    expect(
      await prepareMoveArchive({ ...game, pgn: `${valid.pgn}\n\n${valid.pgn}` }, moves),
    ).toBeNull();
    expect(
      await prepareMoveArchive(
        { ...game, pgn: valid.pgn.replace("1. ", "1. a3 ") },
        moves,
      ),
    ).toBeNull();
  });

  test("restoreArchivedMoves handles unarchived and live-move paths", async () => {
    const { game, moves } = buildPlayedGame("game-live", 2);
    expect(restoreArchivedMoves({ ...game, moves_archived_at: null }, moves)).toEqual(moves);
    expect(restoreArchivedMoves({ ...game, moves_archived_at: new Date() }, moves)).toEqual(moves);
    expect(() =>
      restoreArchivedMoves({ ...game, moves_archived_at: new Date() }, moves.slice(0, 1)),
    ).toThrow("Archived game has an incomplete live move sequence");
  });

  test("restoreArchivedMoves rejects corrupt, malformed, or mismatched archive payloads", async () => {
    const { game, moves } = buildPlayedGame("game-corrupt", 2);
    const encode = (obj) => "gzip:" + zlib.gzipSync(JSON.stringify(obj)).toString("base64");

    expect(() =>
      restoreArchivedMoves({ ...game, moves_archived_at: new Date(), move_archive: "not-gzip" }),
    ).toThrow("Stored move archive is corrupt or incomplete");

    expect(() =>
      restoreArchivedMoves({
        ...game,
        moves_archived_at: new Date(),
        move_archive: "gzip:" + Buffer.from("corrupt").toString("base64"),
      }),
    ).toThrow("Stored move archive is corrupt or incomplete");

    expect(() =>
      restoreArchivedMoves({
        ...game,
        moves_archived_at: new Date(),
        move_archive: encode({ version: 2, gameId: game.id, moves }),
      }),
    ).toThrow("Stored move archive is corrupt or incomplete");

    expect(() =>
      restoreArchivedMoves({
        ...game,
        moves_archived_at: new Date(),
        move_archive: encode({ version: 1, gameId: "other-game", moves }),
      }),
    ).toThrow("Stored move archive is corrupt or incomplete");
  });
});
