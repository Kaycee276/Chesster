import { describe, expect, it } from "vitest";
import {
  DRAG_SNAP_CLASSES,
  GHOST_SCALE,
  isLegalDragTarget,
  isSameSquare,
} from "../../src/utils/dragSnap";
import type { BoardSquare } from "../../src/types/chess";

// Squares are [row, column] in board coordinates with row 0 = rank 8, whichever
// colour is shown at the bottom of the screen.
const E2: BoardSquare = [6, 4];
const E4: BoardSquare = [4, 4];
const E7: BoardSquare = [1, 4];
const E5: BoardSquare = [3, 4];

describe("isSameSquare", () => {
  it("matches equal coordinates held in different arrays", () => {
    expect(isSameSquare([6, 4], [6, 4])).toBe(true);
  });

  it("rejects a different row or column", () => {
    expect(isSameSquare([6, 4], [5, 4])).toBe(false);
    expect(isSameSquare([6, 4], [6, 3])).toBe(false);
  });

  it("does not confuse swapped row and column", () => {
    expect(isSameSquare([4, 6], [6, 4])).toBe(false);
  });

  it("treats two missing squares as the same and one missing square as different", () => {
    expect(isSameSquare(null, null)).toBe(true);
    expect(isSameSquare(E2, null)).toBe(false);
    expect(isSameSquare(null, E2)).toBe(false);
  });
});

describe("isLegalDragTarget", () => {
  it.each([
    ["White", E2, E4],
    ["Black", E7, E5],
  ])("accepts a listed destination for a %s move", (_colour, source, target) => {
    expect(isLegalDragTarget(source, target, [target])).toBe(true);
  });

  it("rejects a square that is not in the legal move list", () => {
    expect(isLegalDragTarget(E2, E5, [E4])).toBe(false);
    expect(isLegalDragTarget(E2, E4, [])).toBe(false);
  });

  it("never treats the origin square as a destination", () => {
    expect(isLegalDragTarget(E2, E2, [E2, E4])).toBe(false);
  });

  it.each<BoardSquare>([
    [-1, 4],
    [8, 4],
    [4, -1],
    [4, 8],
  ])("rejects the off-board target [%i, %i]", (row, column) => {
    expect(isLegalDragTarget(E2, [row, column], [E4])).toBe(false);
  });
});

describe("drag presentation constants", () => {
  it("marks the snap target and enlarges the drag ghost", () => {
    expect(DRAG_SNAP_CLASSES.split(" ")).toContain("drag-snap-target");
    expect(GHOST_SCALE).toBeGreaterThan(1);
  });
});
