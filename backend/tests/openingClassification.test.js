const { classifyOpening, OPENING_PREFIX_PLIES } = require("../services/openingClassification");

function makeMove(moveNumber, from, to) {
  return {
    move_number: moveNumber,
    player: moveNumber % 2 === 1 ? "white" : "black",
    from_position: from,
    to_position: to,
  };
}

describe("openingClassification", () => {
  test("exports OPENING_PREFIX_PLIES = 6", () => {
    expect(OPENING_PREFIX_PLIES).toBe(6);
  });

  test("returns unknown for non-array or empty moves", () => {
    expect(classifyOpening(null)).toEqual({ openingName: null, openingEco: null });
    expect(classifyOpening(undefined)).toEqual({ openingName: null, openingEco: null });
    expect(classifyOpening([])).toEqual({ openingName: null, openingEco: null });
  });

  test("classifies standard opening families", () => {
    // Ruy Lopez: 1. e4 e5 2. Nf3 Nc6 3. Bb5
    expect(
      classifyOpening([
        makeMove(1, [6, 4], [4, 4]),
        makeMove(2, [1, 4], [3, 4]),
        makeMove(3, [7, 6], [5, 5]),
        makeMove(4, [0, 1], [2, 2]),
        makeMove(5, [7, 5], [3, 1]),
      ]),
    ).toEqual({ openingName: "Ruy Lopez", openingEco: null });

    // Italian Game: 1. e4 e5 2. Nf3 Nc6 3. Bc4
    expect(
      classifyOpening([
        makeMove(1, [6, 4], [4, 4]),
        makeMove(2, [1, 4], [3, 4]),
        makeMove(3, [7, 6], [5, 5]),
        makeMove(4, [0, 1], [2, 2]),
        makeMove(5, [7, 5], [4, 2]),
      ]),
    ).toEqual({ openingName: "Italian Game", openingEco: null });

    // Scotch Game: 1. e4 e5 2. Nf3 Nc6 3. d4
    expect(
      classifyOpening([
        makeMove(1, [6, 4], [4, 4]),
        makeMove(2, [1, 4], [3, 4]),
        makeMove(3, [7, 6], [5, 5]),
        makeMove(4, [0, 1], [2, 2]),
        makeMove(5, [6, 3], [4, 3]),
      ]),
    ).toEqual({ openingName: "Scotch Game", openingEco: null });

    // Queen's Gambit: 1. d4 d5 2. c4
    expect(
      classifyOpening([
        makeMove(1, [6, 3], [4, 3]),
        makeMove(2, [1, 3], [3, 3]),
        makeMove(3, [6, 2], [4, 2]),
      ]),
    ).toEqual({ openingName: "Queen's Gambit", openingEco: null });

    // Sicilian Defense: 1. e4 c5
    expect(
      classifyOpening([makeMove(1, [6, 4], [4, 4]), makeMove(2, [1, 2], [3, 2])]),
    ).toEqual({ openingName: "Sicilian Defense", openingEco: null });

    // French Defense: 1. e4 e6
    expect(
      classifyOpening([makeMove(1, [6, 4], [4, 4]), makeMove(2, [1, 4], [2, 4])]),
    ).toEqual({ openingName: "French Defense", openingEco: null });

    // Caro-Kann Defense: 1. e4 c6
    expect(
      classifyOpening([makeMove(1, [6, 4], [4, 4]), makeMove(2, [1, 2], [2, 2])]),
    ).toEqual({ openingName: "Caro-Kann Defense", openingEco: null });

    // English Opening: 1. c4 (also tests out-of-order input sorting)
    expect(
      classifyOpening([makeMove(2, [1, 4], [3, 4]), makeMove(1, [6, 2], [4, 2])]),
    ).toEqual({ openingName: "English Opening", openingEco: null });
  });

  test("returns unknown for unrecognized openings", () => {
    expect(
      classifyOpening([makeMove(1, [6, 0], [4, 0]), makeMove(2, [1, 0], [3, 0])]),
    ).toEqual({ openingName: null, openingEco: null });
  });

  test("returns unknown for malformed moves, gaps, or invalid board coordinates", () => {
    // Missing move_number 1
    expect(classifyOpening([makeMove(2, [1, 4], [3, 4])])).toEqual({
      openingName: null,
      openingEco: null,
    });
    // Null move entries (exercises sort fallback when move_number is missing)
    expect(classifyOpening([null, {}])).toEqual({ openingName: null, openingEco: null });
    // Invalid from_position / to_position
    expect(
      classifyOpening([{ move_number: 1, from_position: [8, 0], to_position: [4, 4] }]),
    ).toEqual({ openingName: null, openingEco: null });
    expect(
      classifyOpening([{ move_number: 1, from_position: [6, 4], to_position: [4] }]),
    ).toEqual({ openingName: null, openingEco: null });
    expect(
      classifyOpening([{ move_number: 1, from_position: [6, 4], to_position: [-1, 4] }]),
    ).toEqual({ openingName: null, openingEco: null });
  });
});
