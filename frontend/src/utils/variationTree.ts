import { Chess, type Move, type Square } from "chess.js";
import {
  algebraicToSquare,
  boardToFen,
  parseFen,
  squareToAlgebraic,
} from "./chessUtils";
import { toEngineFen } from "./engineEvaluation";
import { PgnParseError, type ReplayedMove } from "./pgnParser";

export const INITIAL_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
export const ROOT_NODE_ID = "root";

export interface MoveNode {
  id: string;
  ply: number;
  san: string;
  uci: string;
  fen: string;
  parentId: string | null;
  children: MoveNode[];
  comment?: string;
  nags?: number[];
}

export interface VariationTree extends MoveNode {
  headers: Record<string, string>;
  result: string;
}

export interface VariationMoveInput {
  san?: string;
  uci?: string;
  from?: string | [number, number];
  to?: string | [number, number];
  promotion?: string;
  comment?: string;
  nags?: number[];
}

export interface SiblingInfo {
  parent: MoveNode | null;
  siblings: MoveNode[];
  index: number;
}

const RESULT_TOKENS = new Set(["1-0", "0-1", "1/2-1/2", "*"]);
const SYMBOLIC_NAGS: Record<string, number> = {
  "!": 1,
  "?": 2,
  "!!": 3,
  "??": 4,
  "!?": 5,
  "?!": 6,
};

let nodeSequence = 0;

function nextNodeId(): string {
  nodeSequence += 1;
  return `move-${nodeSequence}`;
}

function updateNode<T extends MoveNode>(
  node: T,
  nodeId: string,
  updater: (current: MoveNode) => MoveNode,
): T {
  if (node.id === nodeId) {
    return updater(node) as T;
  }

  let changed = false;
  const children = node.children.map((child) => {
    const next = updateNode(child, nodeId, updater);
    if (next !== child) changed = true;
    return next;
  });

  return changed ? ({ ...node, children } as T) : node;
}

function normalizeSan(rawSan: string): string {
  return rawSan
    .trim()
    .replace(/^0-0-0/, "O-O-O")
    .replace(/^0-0/, "O-O");
}

function splitAnnotations(rawToken: string): { san: string; nags: number[] } {
  const match = rawToken.match(/^(.*?)([!?]+)?$/);
  const san = normalizeSan(match?.[1] ?? rawToken);
  const suffix = match?.[2] ?? "";
  const nag = SYMBOLIC_NAGS[suffix];
  return { san, nags: nag ? [nag] : [] };
}

function mergeComment(current: string | undefined, addition: string): string | undefined {
  const next = addition.trim();
  if (!next) return current;
  return current ? `${current} ${next}` : next;
}

function addUniqueNags(current: number[] | undefined, additions: number[]): number[] | undefined {
  if (additions.length === 0) return current;
  const merged = [...(current ?? [])];
  for (const nag of additions) {
    if (!merged.includes(nag)) merged.push(nag);
  }
  return merged;
}

function squareValue(value: string | [number, number] | undefined, label: string): Square {
  if (Array.isArray(value)) return squareToAlgebraic(value) as Square;
  if (typeof value === "string" && /^[a-h][1-8]$/.test(value)) return value as Square;
  throw new Error(`Invalid ${label} square`);
}

function applyInputToPosition(
  parent: MoveNode,
  input: VariationMoveInput,
): { position: Chess; move: Move } {
  const position = new Chess(parent.fen);
  let move: Move;

  try {
    if (typeof input.san === "string" && input.san.trim()) {
      const { san } = splitAnnotations(input.san);
      move = position.move(san, { strict: false });
    } else if (input.uci) {
      const match = input.uci.match(/^([a-h][1-8])([a-h][1-8])([qrbnQRBN])?$/);
      if (!match) throw new Error("Invalid UCI move");
      move = position.move({
        from: match[1],
        to: match[2],
        promotion: match[3]?.toLowerCase(),
      });
    } else {
      move = position.move({
        from: squareValue(input.from, "from"),
        to: squareValue(input.to, "to"),
        promotion: input.promotion?.toLowerCase(),
      });
    }
  } catch {
    throw new Error(`Illegal move from ${parent.san || "starting position"}`);
  }

  return { position, move };
}

export function createRootNode(
  fen = INITIAL_FEN,
  headers: Record<string, string> = {},
  result = "*",
): VariationTree {
  return {
    id: ROOT_NODE_ID,
    ply: 0,
    san: "",
    uci: "",
    fen,
    parentId: null,
    children: [],
    headers: { ...headers },
    result,
  };
}

export function findNode(tree: MoveNode, nodeId: string): MoveNode | null {
  if (tree.id === nodeId) return tree;
  for (const child of tree.children) {
    const found = findNode(child, nodeId);
    if (found) return found;
  }
  return null;
}

export function getMainline(tree: MoveNode): MoveNode[] {
  const mainline: MoveNode[] = [];
  let cursor: MoveNode | undefined = tree.children[0];
  while (cursor) {
    mainline.push(cursor);
    cursor = cursor.children[0];
  }
  return mainline;
}

export function getAncestors(tree: MoveNode, nodeId: string): MoveNode[] {
  const node = findNode(tree, nodeId);
  if (!node?.parentId) return [];
  const ancestors: MoveNode[] = [];
  let parentId: string | null = node.parentId;
  while (parentId) {
    const parent = findNode(tree, parentId);
    if (!parent) break;
    ancestors.push(parent);
    parentId = parent.parentId;
  }
  return ancestors;
}

export function getSiblingInfo(tree: MoveNode, nodeId: string): SiblingInfo {
  const node = findNode(tree, nodeId);
  if (!node?.parentId) return { parent: null, siblings: [], index: -1 };
  const parent = findNode(tree, node.parentId);
  if (!parent) return { parent: null, siblings: [], index: -1 };
  return {
    parent,
    siblings: parent.children,
    index: parent.children.findIndex((child) => child.id === nodeId),
  };
}

export function isMainlineNode(tree: MoveNode, nodeId: string): boolean {
  if (tree.id === nodeId) return true;
  let cursor: MoveNode | undefined = tree.children[0];
  while (cursor) {
    if (cursor.id === nodeId) return true;
    cursor = cursor.children[0];
  }
  return false;
}

export function findChildByUci(parent: MoveNode, uci: string): MoveNode | null {
  return parent.children.find((child) => child.uci === uci) ?? null;
}

export function addMove(
  tree: VariationTree,
  parentId: string,
  input: VariationMoveInput,
): VariationTree {
  const parent = findNode(tree, parentId);
  if (!parent) throw new Error("Parent move not found");

  const { position, move } = applyInputToPosition(parent, input);
  const existing = findChildByUci(parent, move.lan);
  if (existing) return tree;

  const child: MoveNode = {
    id: nextNodeId(),
    ply: parent.ply + 1,
    san: move.san,
    uci: move.lan,
    fen: position.fen(),
    parentId: parent.id,
    children: [],
    ...(input.comment?.trim() ? { comment: input.comment.trim() } : {}),
    ...(input.nags?.length ? { nags: [...input.nags] } : {}),
  };

  return updateNode(tree, parentId, (current) => ({
    ...current,
    children: [...current.children, child],
  }));
}

export function promoteVariation(tree: VariationTree, nodeId: string): VariationTree {
  const { parent, siblings, index } = getSiblingInfo(tree, nodeId);
  if (!parent || index <= 0) return tree;

  const reordered = [siblings[index], ...siblings.slice(0, index), ...siblings.slice(index + 1)];
  return updateNode(tree, parent.id, (current) => ({ ...current, children: reordered }));
}

export function deleteVariation(tree: VariationTree, nodeId: string): VariationTree {
  const { parent, index } = getSiblingInfo(tree, nodeId);
  if (!parent || index <= 0) return tree;

  return updateNode(tree, parent.id, (current) => ({
    ...current,
    children: current.children.filter((child) => child.id !== nodeId),
  }));
}

export function updateComment(
  tree: VariationTree,
  nodeId: string,
  comment: string,
): VariationTree {
  const trimmed = comment.trim();
  return updateNode(tree, nodeId, (current) => {
    const next = { ...current };
    if (trimmed) next.comment = trimmed;
    else delete next.comment;
    return next;
  });
}

interface ParsedToken {
  type: "word" | "comment" | "nag" | "lparen" | "rparen";
  value: string;
}

function tokenizeMovetext(movetext: string): ParsedToken[] {
  const tokens: ParsedToken[] = [];
  let index = 0;

  while (index < movetext.length) {
    const char = movetext[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === "{") {
      const end = movetext.indexOf("}", index + 1);
      const stop = end === -1 ? movetext.length : end;
      tokens.push({ type: "comment", value: movetext.slice(index + 1, stop) });
      index = end === -1 ? movetext.length : end + 1;
      continue;
    }

    if (char === "(" || char === ")") {
      tokens.push({ type: char === "(" ? "lparen" : "rparen", value: char });
      index += 1;
      continue;
    }

    if (char === "$") {
      let end = index + 1;
      while (end < movetext.length && /\d/.test(movetext[end])) end += 1;
      if (end > index + 1) {
        tokens.push({ type: "nag", value: movetext.slice(index + 1, end) });
        index = end;
        continue;
      }
    }

    let end = index;
    while (
      end < movetext.length &&
      !/\s/.test(movetext[end]) &&
      !["{", "}", "(", ")"].includes(movetext[end])
    ) {
      end += 1;
    }
    if (end > index) {
      tokens.push({ type: "word", value: movetext.slice(index, end) });
      index = end;
    } else {
      index += 1;
    }
  }

  return tokens;
}

function unescapeHeaderValue(value: string): string {
  return value.replace(/\\(["\\])/g, "$1");
}

function escapeHeaderValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function parsePgnToTree(pgnText: string): VariationTree {
  const headers: Record<string, string> = {};
  const headerRegex = /^\s*\[(\w+)\s+"((?:\\.|[^"\\])*)"\]\s*$/gm;
  let headerMatch: RegExpExecArray | null;
  while ((headerMatch = headerRegex.exec(pgnText))) {
    headers[headerMatch[1]] = unescapeHeaderValue(headerMatch[2]);
  }

  const movetext = pgnText.replace(/^\s*\[[^\n]*\]\s*$/gm, " ");
  const root = createRootNode(headers.FEN || INITIAL_FEN, headers, headers.Result || "*");
  const nodesById = new Map<string, MoveNode>([[root.id, root]]);
  const stack: Array<{ resumeNodeId: string }> = [];
  let currentNode: MoveNode = root;
  let result: string | null = null;
  let moveAttempt = 0;

  for (const token of tokenizeMovetext(movetext)) {
    if (token.type === "comment") {
      currentNode.comment = mergeComment(currentNode.comment, token.value);
      continue;
    }

    if (token.type === "nag") {
      const nag = Number(token.value);
      if (Number.isFinite(nag)) currentNode.nags = addUniqueNags(currentNode.nags, [nag]);
      continue;
    }

    if (token.type === "lparen") {
      const baseId = currentNode.parentId ?? root.id;
      stack.push({ resumeNodeId: currentNode.id });
      currentNode = nodesById.get(baseId) ?? root;
      continue;
    }

    if (token.type === "rparen") {
      const frame = stack.pop();
      if (!frame) throw new PgnParseError("Unexpected closing variation parenthesis", moveAttempt, ")");
      currentNode = nodesById.get(frame.resumeNodeId) ?? root;
      continue;
    }

    let raw = token.value;
    if (RESULT_TOKENS.has(raw)) {
      if (stack.length === 0) result = raw;
      continue;
    }

    const moveNumberMatch = raw.match(/^\d+(\.+)(.*)$/);
    if (moveNumberMatch) {
      raw = moveNumberMatch[2];
      if (!raw) continue;
    }
    if (/^\.+$/.test(raw) || /^e\.p\.$/i.test(raw)) continue;

    const { san, nags } = splitAnnotations(raw);
    if (!san) continue;

    const position = new Chess(currentNode.fen);
    let move: Move;
    try {
      move = position.move(san, { strict: false });
    } catch {
      throw new PgnParseError(
        `No legal move matches "${raw}" (ply ${moveAttempt + 1})`,
        moveAttempt,
        raw,
      );
    }
    moveAttempt += 1;

    const node: MoveNode = {
      id: nextNodeId(),
      ply: currentNode.ply + 1,
      san: move.san,
      uci: move.lan,
      fen: position.fen(),
      parentId: currentNode.id,
      children: [],
      ...(nags.length ? { nags } : {}),
    };
    currentNode.children.push(node);
    nodesById.set(node.id, node);
    currentNode = node;
  }

  if (root.children.length === 0) {
    throw new PgnParseError("No moves found in PGN text", 0, "");
  }
  if (stack.length > 0) {
    throw new PgnParseError("Unclosed variation parenthesis", moveAttempt, "(");
  }

  return { ...root, result: result ?? headers.Result ?? "*" };
}

function appendSerializedMove(node: MoveNode, state: { lastPly: number; atStart: boolean }, parts: string[]) {
  const moveNumber = Math.ceil(node.ply / 2);
  if (node.ply % 2 === 1) {
    parts.push(`${moveNumber}.`);
  } else if (state.atStart || state.lastPly !== node.ply - 1) {
    parts.push(`${moveNumber}...`);
  }

  parts.push(node.san);
  if (node.nags?.length) parts.push(...node.nags.map((nag) => `$${nag}`));
  if (node.comment) parts.push(`{${node.comment}}`);
  state.lastPly = node.ply;
  state.atStart = false;
}

function serializeContinuation(
  parent: MoveNode,
  state: { lastPly: number; atStart: boolean },
  parts: string[],
) {
  const [mainline, ...variations] = parent.children;
  if (!mainline) return;

  appendSerializedMove(mainline, state, parts);

  for (const variation of variations) {
    const variationParts: string[] = [];
    const variationState = { lastPly: parent.ply, atStart: true };
    appendSerializedMove(variation, variationState, variationParts);
    serializeContinuation(variation, variationState, variationParts);
    parts.push(`(${variationParts.join(" ")})`);
  }

  serializeContinuation(mainline, state, parts);
}

export function serializeTreeToPgn(
  tree: VariationTree,
  options: { headers?: Record<string, string>; result?: string } = {},
): string {
  const headers = { ...(options.headers ?? tree.headers) };
  if (tree.fen !== INITIAL_FEN) {
    if (!headers.FEN) headers.FEN = tree.fen;
    if (!headers.SetUp) headers.SetUp = "1";
  }
  const result = options.result ?? tree.result ?? "*";
  const headerLines = Object.entries(headers)
    .filter(([key, value]) => Boolean(key) && value !== undefined)
    .map(([key, value]) => `[${key} "${escapeHeaderValue(String(value))}"]`);

  const parts: string[] = [];
  if (tree.comment) parts.push(`{${tree.comment}}`);
  serializeContinuation(tree, { lastPly: 0, atStart: true }, parts);
  parts.push(result || "*");

  const movetext = parts.join(" ");
  return headerLines.length > 0 ? `${headerLines.join("\n")}\n\n${movetext}` : movetext;
}

function promotionFromMove(move: ReplayedMove, boardAfter: string[][]): string {
  const [row, col] = move.to;
  const target = boardAfter[row]?.[col]?.toLowerCase();
  const isPawnMove = move.piece.toLowerCase() === "p" && (row === 0 || row === 7);
  return isPawnMove && target && "qrbn".includes(target) ? target : "";
}

export function createTreeFromReplayedMoves(
  moves: readonly ReplayedMove[],
  options: { headers?: Record<string, string>; result?: string; fen?: string } = {},
): VariationTree {
  const root = createRootNode(options.fen ?? INITIAL_FEN, options.headers ?? {}, options.result ?? "*");
  let parent: MoveNode = root;

  for (const move of moves) {
    const nextTurn: "white" | "black" = move.color === "white" ? "black" : "white";
    const fen = toEngineFen(move.boardAfter, nextTurn) ?? boardToFen(move.boardAfter, nextTurn);
    const uci = `${squareToAlgebraic(move.from)}${squareToAlgebraic(move.to)}${promotionFromMove(move, move.boardAfter)}`;
    const node: MoveNode = {
      id: nextNodeId(),
      ply: parent.ply + 1,
      san: move.san,
      uci,
      fen,
      parentId: parent.id,
      children: [],
    };
    parent.children.push(node);
    parent = node;
  }

  return root;
}

export function toReplayedMoves(tree: VariationTree): ReplayedMove[] {
  const mainline = getMainline(tree);
  const replays: ReplayedMove[] = [];
  let parent: MoveNode = tree;

  for (const node of mainline) {
    const parentBoard = parseFen(parent.fen).board;
    const boardAfter = parseFen(node.fen).board;
    const fromSquare = node.uci.slice(0, 2);
    const toSquare = node.uci.slice(2, 4);
    const from = algebraicToSquare(fromSquare);
    const to = algebraicToSquare(toSquare);
    const piece = parentBoard[from[0]]?.[from[1]] ?? ".";
    const target = parentBoard[to[0]]?.[to[1]] ?? ".";
    const isEnPassant =
      piece.toLowerCase() === "p" && from[1] !== to[1] && target === ".";
    const position = new Chess(node.fen);

    replays.push({
      moveNumber: Math.ceil(node.ply / 2),
      color: node.ply % 2 === 1 ? "white" : "black",
      san: node.san,
      from,
      to,
      piece,
      isCapture: target !== "." || isEnPassant,
      isCheck: position.isCheck(),
      isCheckmate: position.isCheckmate(),
      boardAfter,
    });
    parent = node;
  }

  return replays;
}
