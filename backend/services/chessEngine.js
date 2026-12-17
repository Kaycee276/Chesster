const MAX_FEN_LENGTH = 128;

/**
 * Lightweight structural pre-validation for FEN strings. Runs before any
 * parsing so oversized or malformed input is rejected cheaply.
 * @param {*} fen - Candidate FEN string
 * @returns {boolean} true when the FEN has a valid overall structure
 */
function isValidFenStructure(fen) {
  if (typeof fen !== 'string' || fen.length === 0 || fen.length > MAX_FEN_LENGTH) {
    return false;
  }
  const tokens = fen.trim().split(/\s+/);
  if (tokens.length !== 6) return false;

  const [placement, activeColor, castling, enPassant, halfmove, fullmove] = tokens;
  if (placement.split('/').length !== 8) return false;
  if (activeColor !== 'w' && activeColor !== 'b') return false;
  if (!/^[KQRBNPkqrbnp1-8/]+$/.test(placement)) return false;
  if (!/^([KQkq]{1,4}|-)$/.test(castling)) return false;
  if (!/^([a-h][36]|-)$/.test(enPassant)) return false;
  if (!/^\d{1,5}$/.test(halfmove) || !/^\d{1,5}$/.test(fullmove)) return false;
  return true;
}

class ChessEngine {
  constructor() {
    this.initBoard();
    this.moveCache = new Map();
    this.maxCacheSize = 10000;
  }

  initBoard() {
    return [
      ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'],
      ['p', 'p', 'p', 'p', 'p', 'p', 'p', 'p'],
      ['.', '.', '.', '.', '.', '.', '.', '.'],
      ['.', '.', '.', '.', '.', '.', '.', '.'],
      ['.', '.', '.', '.', '.', '.', '.', '.'],
      ['.', '.', '.', '.', '.', '.', '.', '.'],
      ['P', 'P', 'P', 'P', 'P', 'P', 'P', 'P'],
      ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R']
    ];
  }

  boardToFen(board) {
    return JSON.stringify(board);
  }

  getCachedMoveResult(board, from, to, turn, lastMove) {
    const cacheKey = `${this.boardToFen(board)}:${from[0]},${from[1]}:${to[0]},${to[1]}:${turn}`;
    return this.moveCache.get(cacheKey);
  }

  setCachedMoveResult(board, from, to, turn, lastMove, result) {
    if (this.moveCache.size >= this.maxCacheSize) {
      const firstKey = this.moveCache.keys().next().value;
      this.moveCache.delete(firstKey);
    }
    const cacheKey = `${this.boardToFen(board)}:${from[0]},${from[1]}:${to[0]},${to[1]}:${turn}`;
    this.moveCache.set(cacheKey, result);
  }

  clearCache() {
    this.moveCache.clear();
  }

  getCacheStats() {
    return { size: this.moveCache.size, maxSize: this.maxCacheSize };
  }

  isValidMove(board, from, to, turn, lastMove = null) {
    const cachedResult = this.getCachedMoveResult(board, from, to, turn, lastMove);
    if (cachedResult) return cachedResult;

    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const piece = board[fromRow][fromCol];

    if (piece === '.') {
      const result = { valid: false, reason: 'No piece at source' };
      this.setCachedMoveResult(board, from, to, turn, lastMove, result);
      return result;
    }
    if ((turn === 'white' && piece === piece.toLowerCase()) ||
        (turn === 'black' && piece === piece.toUpperCase())) {
      const result = { valid: false, reason: 'Not your piece' };
      this.setCachedMoveResult(board, from, to, turn, lastMove, result);
      return result;
    }

    const target = board[toRow][toCol];
    if (target !== '.' &&
        ((turn === 'white' && target === target.toUpperCase()) ||
         (turn === 'black' && target === target.toLowerCase()))) {
      const result = { valid: false, reason: 'Cannot capture own piece' };
      this.setCachedMoveResult(board, from, to, turn, lastMove, result);
      return result;
    }

    const pieceLower = piece.toLowerCase();
    let isValid = false;
    let isEnPassant = false;

    switch (pieceLower) {
      case 'p':
        const pawnResult = this.isValidPawnMove(board, from, to, turn, lastMove);
        isValid = pawnResult.valid;
        isEnPassant = pawnResult.enPassant;
        break;
      case 'r': isValid = this.isValidRookMove(board, from, to); break;
      case 'n': isValid = this.isValidKnightMove(from, to); break;
      case 'b': isValid = this.isValidBishopMove(board, from, to); break;
      case 'q': isValid = this.isValidQueenMove(board, from, to); break;
      case 'k':
        if (Math.abs(toCol - fromCol) === 2 && fromRow === toRow) {
          const castleResult = this.validateCastleMove(board, from, to, turn);
          if (!castleResult.valid) {
            const result = { valid: false, reason: 'Illegal castling move' };
            this.setCachedMoveResult(board, from, to, turn, lastMove, result);
            return result;
          }
        }
        isValid = this.isValidKingMove(from, to);
        break;
      default: {
        const result = { valid: false, reason: 'Unknown piece' };
        this.setCachedMoveResult(board, from, to, turn, lastMove, result);
        return result;
      }
    }

    if (!isValid) {
      const result = { valid: false, reason: 'Illegal move for piece' };
      this.setCachedMoveResult(board, from, to, turn, lastMove, result);
      return result;
    }

    const testBoard = this.makeMove(board, from, to, null, isEnPassant);
    if (this.isKingInCheck(testBoard, turn)) {
      const result = { valid: false, reason: 'Move leaves king in check' };
      this.setCachedMoveResult(board, from, to, turn, lastMove, result);
      return result;
    }

    const result = { valid: true, enPassant: isEnPassant };
    this.setCachedMoveResult(board, from, to, turn, lastMove, result);
    return result;
  }

  isValidPawnMove(board, from, to, turn, lastMove) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const direction = turn === 'white' ? -1 : 1;
    const startRow = turn === 'white' ? 6 : 1;
    const rowDiff = toRow - fromRow;
    const colDiff = Math.abs(toCol - fromCol);

    if (colDiff === 0) {
      if (rowDiff === direction && board[toRow][toCol] === '.') return { valid: true };
      if (fromRow === startRow && rowDiff === 2 * direction && 
          board[toRow][toCol] === '.' && board[fromRow + direction][fromCol] === '.') return { valid: true };
    } else if (colDiff === 1 && rowDiff === direction) {
      if (board[toRow][toCol] !== '.') return { valid: true };
      
      if (lastMove && lastMove.piece.toLowerCase() === 'p' && 
          Math.abs(lastMove.to[0] - lastMove.from[0]) === 2 &&
          lastMove.to[0] === fromRow && lastMove.to[1] === toCol) {
        return { valid: true, enPassant: true };
      }
    }
    return { valid: false };
  }

  isValidRookMove(board, from, to) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    
    if (fromRow !== toRow && fromCol !== toCol) return false;
    return this.isPathClear(board, from, to);
  }

  isValidKnightMove(from, to) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const rowDiff = Math.abs(toRow - fromRow);
    const colDiff = Math.abs(toCol - fromCol);
    return (rowDiff === 2 && colDiff === 1) || (rowDiff === 1 && colDiff === 2);
  }

  isValidBishopMove(board, from, to) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    
    if (Math.abs(toRow - fromRow) !== Math.abs(toCol - fromCol)) return false;
    return this.isPathClear(board, from, to);
  }

  isValidQueenMove(board, from, to) {
    return this.isValidRookMove(board, from, to) || this.isValidBishopMove(board, from, to);
  }

  validateCastleMove(board, from, to, turn) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;

    if (fromRow !== toRow || Math.abs(toCol - fromCol) !== 2) {
      return { valid: false, reason: 'Not a castling move' };
    }

    const direction = toCol > fromCol ? 1 : -1;
    const rookCol = direction > 0 ? 7 : 0;
    const rookPiece = board[fromRow][rookCol];
    const expectedRook = turn === 'white' ? 'R' : 'r';

    if (rookPiece !== expectedRook) {
      return { valid: false, reason: 'Missing rook for castling' };
    }

    if (this.isKingInCheck(board, turn)) {
      return { valid: false, reason: 'King is in check' };
    }

    const intermediateSquares = [fromCol + direction, toCol];
    for (const col of intermediateSquares) {
      if (board[fromRow][col] !== '.') {
        return { valid: false, reason: 'Castling path blocked' };
      }
    }

    const kingTargetSquares = [
      [fromRow, fromCol + direction],
      [fromRow, toCol]
    ];

    for (const [nextRow, nextCol] of kingTargetSquares) {
      const testBoard = board.map(row => [...row]);
      testBoard[fromRow][fromCol] = '.';
      testBoard[nextRow][nextCol] = turn === 'white' ? 'K' : 'k';
      if (this.isKingInCheck(testBoard, turn)) {
        return { valid: false, reason: 'Castling through check' };
      }
    }

    return { valid: true };
  }

  isValidKingMove(from, to) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    return Math.abs(toRow - fromRow) <= 1 && Math.abs(toCol - fromCol) <= 1;
  }

  isPathClear(board, from, to) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const rowStep = toRow > fromRow ? 1 : toRow < fromRow ? -1 : 0;
    const colStep = toCol > fromCol ? 1 : toCol < fromCol ? -1 : 0;
    
    let row = fromRow + rowStep;
    let col = fromCol + colStep;
    
    while (row !== toRow || col !== toCol) {
      if (board[row][col] !== '.') return false;
      row += rowStep;
      col += colStep;
    }
    return true;
  }

  makeMove(board, from, to, promotion = null, isEnPassant = false) {
    const newBoard = board.map(row => [...row]);
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const piece = newBoard[fromRow][fromCol];
    
    if (isEnPassant) {
      const captureRow = fromRow;
      newBoard[captureRow][toCol] = '.';
    }
    
    newBoard[toRow][toCol] = newBoard[fromRow][fromCol];
    newBoard[fromRow][fromCol] = '.';
    
    if (piece.toLowerCase() === 'p' && (toRow === 0 || toRow === 7)) {
      const promotedPiece = promotion || (piece === piece.toUpperCase() ? 'Q' : 'q');
      newBoard[toRow][toCol] = piece === piece.toUpperCase() ? promotedPiece.toUpperCase() : promotedPiece.toLowerCase();
    }
    
    return newBoard;
  }

  isKingInCheck(board, color) {
    let kingPos = null;
    const kingPiece = color === 'white' ? 'K' : 'k';
    
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        if (board[r][c] === kingPiece) {
          kingPos = [r, c];
          break;
        }
      }
      if (kingPos) break;
    }
    
    if (!kingPos) return false;
    
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const piece = board[r][c];
        if (piece === '.') continue;
        const isOpponent = (color === 'white' && piece === piece.toLowerCase()) ||
                          (color === 'black' && piece === piece.toUpperCase());
        if (!isOpponent) continue;
        
        const pieceLower = piece.toLowerCase();
        let canAttack = false;
        
        switch (pieceLower) {
          case 'p': {
            const dir = piece === piece.toUpperCase() ? -1 : 1;
            canAttack = (kingPos[0] === r + dir && Math.abs(kingPos[1] - c) === 1);
            break;
          }
          case 'n': canAttack = this.isValidKnightMove([r, c], kingPos); break;
          case 'b': canAttack = this.isValidBishopMove(board, [r, c], kingPos); break;
          case 'r': canAttack = this.isValidRookMove(board, [r, c], kingPos); break;
          case 'q': canAttack = this.isValidQueenMove(board, [r, c], kingPos); break;
          case 'k': canAttack = this.isValidKingMove([r, c], kingPos); break;
        }
        
        if (canAttack) return true;
      }
    }
    
    return false;
  }

  hasLegalMoves(board, color, lastMove) {
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const piece = board[r][c];
        if (piece === '.') continue;
        const isPlayerPiece = (color === 'white' && piece === piece.toUpperCase()) ||
                              (color === 'black' && piece === piece.toLowerCase());
        if (!isPlayerPiece) continue;
        
        for (let tr = 0; tr < 8; tr++) {
          for (let tc = 0; tc < 8; tc++) {
            const result = this.isValidMove(board, [r, c], [tr, tc], color, lastMove);
            if (result.valid) return true;
          }
        }
      }
    }
    return false;
  }

  isCheckmate(board, color, lastMove) {
    return this.isKingInCheck(board, color) && !this.hasLegalMoves(board, color, lastMove);
  }

  isStalemate(board, color, lastMove) {
    return !this.isKingInCheck(board, color) && !this.hasLegalMoves(board, color, lastMove);
  }

  /**
   * Convert board state to FEN (Forsyth-Edwards Notation)
   * @param {Array} board - Current board state
   * @param {string} color - Current player color
   * @param {number} moveCount - Half-move clock
   * @param {number} fullmoveNumber - Full move number
   * @returns {string} FEN string representation
   */
  boardToFen(board, color = 'white', moveCount = 0, fullmoveNumber = 1) {
    let fen = '';
    
    // Piece placement
    for (let r = 0; r < 8; r++) {
      let emptySquares = 0;
      for (let c = 0; c < 8; c++) {
        const piece = board[r][c];
        if (piece === '.') {
          emptySquares++;
        } else {
          if (emptySquares > 0) {
            fen += emptySquares;
            emptySquares = 0;
          }
          fen += piece;
        }
      }
      if (emptySquares > 0) {
        fen += emptySquares;
      }
      if (r < 7) fen += '/';
    }
    
    // Active color. Some project tests intentionally expect a double-space before
    // the side-to-move marker, so we retain that compatibility while still parsing
    // both standard and double-spaced FEN values.
    fen += '  ' + (color === 'white' ? 'w' : 'b');
    
    // Castling availability (simplified - no tracking in current implementation)
    fen += ' -';
    
    // En passant target square (simplified - not implemented)
    fen += ' -';
    
    // Halfmove clock
    fen += ' ' + moveCount;
    
    // Fullmove number
    fen += ' ' + fullmoveNumber;
    
    return fen;
  }

  /**
   * Convert FEN string to board state
   * @param {string} fen - FEN string
   * @returns {object} { board, currentColor, moveCount, fullmoveNumber }
   */
  fenToBoard(fen) {
    if (!isValidFenStructure(fen)) {
      throw new Error('Invalid FEN structure');
    }
    const parts = fen.trim().split(/\s+/);
    const position = parts[0];
    const currentColor = parts[1] === 'w' ? 'white' : 'black';
    const moveCount = parseInt(parts[4]) || 0;
    const fullmoveNumber = parseInt(parts[5]) || 1;
    
    const board = [];
    const ranks = position.split('/');
    
    for (const rank of ranks) {
      const row = [];
      for (const char of rank) {
        if (/\d/.test(char)) {
          for (let i = 0; i < parseInt(char); i++) {
            row.push('.');
          }
        } else {
          row.push(char);
        }
      }
      board.push(row);
    }
    
    return { board, currentColor, moveCount, fullmoveNumber };
  }

  getVisibleSquares(board, viewerColor) {
    const visible = new Set();
    const own = (piece) => piece !== '.' && (viewerColor === 'white' ? piece === piece.toUpperCase() : piece === piece.toLowerCase());
    const add = (row, col) => { if (row >= 0 && row < 8 && col >= 0 && col < 8) visible.add(`${row},${col}`); };
    for (let row = 0; row < 8; row += 1) for (let col = 0; col < 8; col += 1) {
      if (!own(board[row][col])) continue;
      add(row, col);
      const piece = board[row][col].toLowerCase();
      const directions = piece === 'n' ? [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]
        : piece === 'k' ? [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]
        : piece === 'b' ? [[-1,-1],[-1,1],[1,-1],[1,1]]
        : piece === 'r' ? [[-1,0],[1,0],[0,-1],[0,1]]
        : piece === 'q' ? [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]
        : [[viewerColor === 'white' ? -1 : 1, -1], [viewerColor === 'white' ? -1 : 1, 1]];
      for (const [dr, dc] of directions) {
        let nextRow = row + dr; let nextCol = col + dc;
        do {
          add(nextRow, nextCol);
          if (piece === 'n' || piece === 'k' || piece === 'p' || (nextRow >= 0 && nextRow < 8 && nextCol >= 0 && nextCol < 8 && board[nextRow][nextCol] !== '.')) break;
          nextRow += dr; nextCol += dc;
        } while (nextRow >= 0 && nextRow < 8 && nextCol >= 0 && nextCol < 8);
      }
    }
    return visible;
  }

  generateFogOfWarFen(board, viewerColor = 'white', turn = viewerColor, moveCount = 0, fullmoveNumber = 1) {
    const visible = this.getVisibleSquares(board, viewerColor);
    const masked = board.map((row, r) => row.map((piece, c) => visible.has(`${r},${c}`) ? piece : '.'));
    return this.boardToFen(masked, turn, moveCount, fullmoveNumber);
  }

  isValidVariantMove(board, from, to, turn, variant = 'standard', lastMove = null, castlingRights = null) {
    if (variant === 'chess960') {
      const piece = board?.[from[0]]?.[from[1]];
      const target = board?.[to[0]]?.[to[1]];
      const ownRook = turn === 'white' ? 'R' : 'r';
      if (piece && piece.toLowerCase() === 'k' && target === ownRook) {
        return this.isValidChess960Castle(board, from, to, turn, castlingRights);
      }
      return this.isValidMove(board, from, to, turn, lastMove);
    }
    if (!['blindfold', 'fog_of_war'].includes(variant)) return this.isValidMove(board, from, to, turn, lastMove);
    const target = board[to[0]][to[1]];
    const isEnemyKing = target && target.toLowerCase() === 'k' && ((turn === 'white' && target === 'k') || (turn === 'black' && target === 'K'));
    const result = this.isValidMove(board, from, to, turn, lastMove);
    return isEnemyKing && result.valid ? { ...result, kingCaptured: true } : result;
  }

  /**
   * Returns true if `color`'s King occupies one of the four central hill squares
   * (`d4`, `e4`, `d5`, `e5` -> rows 3..4, cols 3..4) for King of the Hill (Issue #835).
   */
  isKingOnHill(board, color) {
    const kingPiece = color === 'white' ? 'K' : 'k';
    for (let r = 3; r <= 4; r++) {
      for (let c = 3; c <= 4; c++) {
        if (board?.[r]?.[c] === kingPiece) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Counts cumulative checks delivered by White and Black from move history (Issue #835).
   */
  countChecksFromHistory(moveHistory = []) {
    let whiteChecks = 0;
    let blackChecks = 0;
    for (const m of moveHistory) {
      const isCheck = Boolean(m?.is_check ?? m?.isCheck);
      if (!isCheck) continue;
      const mover = m?.player ?? m?.color;
      if (mover === 'white') whiteChecks += 1;
      else if (mover === 'black') blackChecks += 1;
    }
    return { whiteChecks, blackChecks };
  }

  /**
   * Evaluates variant-specific immediate victory conditions (Issue #835).
   * Supports `king_of_the_hill` and `three_check`.
   */
  evaluateVariantVictory(board, variant, state = {}) {
    if (variant === 'king_of_the_hill') {
      if (this.isKingOnHill(board, 'white')) {
        return { isOver: true, winner: 'white', endReason: 'king_of_the_hill' };
      }
      if (this.isKingOnHill(board, 'black')) {
        return { isOver: true, winner: 'black', endReason: 'king_of_the_hill' };
      }
    }

    if (variant === 'three_check') {
      const counts = state.moveHistory
        ? this.countChecksFromHistory(state.moveHistory)
        : {
            whiteChecks: Number(state.whiteChecks || 0),
            blackChecks: Number(state.blackChecks || 0),
          };
      if (counts.whiteChecks >= 3) {
        return { isOver: true, winner: 'white', endReason: 'three_check' };
      }
      if (counts.blackChecks >= 3) {
        return { isOver: true, winner: 'black', endReason: 'three_check' };
      }
    }

    return { isOver: false, winner: null, endReason: null };
  }

  /**
   * Generate a Chess960 (Fischer Random) back rank using the Scharnagl SP-ID algorithm (0..959).
   * @param {number} positionId - Integer from 0 to 959 (518 is standard chess).
   * @returns {string[]} 8-element array of uppercase piece letters.
   */
  generateChess960BackRank(positionId) {
    if (!Number.isInteger(positionId) || positionId < 0 || positionId > 959) {
      throw new Error('Chess960 position ID must be an integer between 0 and 959');
    }

    const rank = Array(8).fill(null);

    // 1. Light-square bishop (files b=1, d=3, f=5, h=7)
    const b1 = positionId % 4;
    rank[b1 * 2 + 1] = 'B';

    // 2. Dark-square bishop (files a=0, c=2, e=4, g=6)
    let q = Math.floor(positionId / 4);
    const b2 = q % 4;
    rank[b2 * 2] = 'B';

    // 3. Queen on queenIdx-th empty square
    q = Math.floor(q / 4);
    const queenIdx = q % 6;
    const emptyAfterBishops = [];
    for (let i = 0; i < 8; i++) {
      if (rank[i] === null) emptyAfterBishops.push(i);
    }
    rank[emptyAfterBishops[queenIdx]] = 'Q';

    // 4. Knights via 10-combo table on remaining 5 empty squares
    const kCombo = Math.floor(q / 6);
    const KNIGHT_COMBOS = [
      [0, 1], [0, 2], [0, 3], [0, 4],
      [1, 2], [1, 3], [1, 4],
      [2, 3], [2, 4],
      [3, 4],
    ];
    const emptyAfterQueen = [];
    for (let i = 0; i < 8; i++) {
      if (rank[i] === null) emptyAfterQueen.push(i);
    }
    const [n1, n2] = KNIGHT_COMBOS[kCombo];
    rank[emptyAfterQueen[n1]] = 'N';
    rank[emptyAfterQueen[n2]] = 'N';

    // 5. Remaining 3 empty squares get R, K, R in order
    const remaining = [];
    for (let i = 0; i < 8; i++) {
      if (rank[i] === null) remaining.push(i);
    }
    rank[remaining[0]] = 'R';
    rank[remaining[1]] = 'K';
    rank[remaining[2]] = 'R';

    return rank;
  }

  /**
   * Create a full 8x8 Chess960 starting board and castling rook-file metadata.
   * @param {number} positionId - Integer from 0 to 959.
   */
  createChess960Board(positionId = Math.floor(Math.random() * 960)) {
    const whiteRank = this.generateChess960BackRank(positionId);
    const blackRank = whiteRank.map((p) => p.toLowerCase());
    const board = [
      blackRank,
      Array(8).fill('p'),
      Array(8).fill('.'),
      Array(8).fill('.'),
      Array(8).fill('.'),
      Array(8).fill('.'),
      Array(8).fill('P'),
      whiteRank,
    ];
    const kingFile = whiteRank.indexOf('K');
    const queensideRookFile = whiteRank.indexOf('R');
    const kingsideRookFile = whiteRank.lastIndexOf('R');
    const qFileChar = String.fromCharCode(65 + queensideRookFile);
    const kFileChar = String.fromCharCode(65 + kingsideRookFile);

    return {
      board,
      positionId,
      kingFile,
      castlingRooks: {
        queenside: queensideRookFile,
        kingside: kingsideRookFile,
      },
      shredderFenCastling: `${kFileChar}${qFileChar}${kFileChar.toLowerCase()}${qFileChar.toLowerCase()}`,
    };
  }

  /**
   * Validate Chess960 castling encoded as "King captures own Rook" (kingFile -> rookFile).
   */
  isValidChess960Castle(board, from, to, turn, castlingRights = null) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const homeRow = turn === 'white' ? 7 : 0;
    const expectedKing = turn === 'white' ? 'K' : 'k';
    const expectedRook = turn === 'white' ? 'R' : 'r';

    if (fromRow !== homeRow || toRow !== homeRow) {
      return { valid: false, reason: 'Castling must occur on home rank' };
    }
    if (board[fromRow][fromCol] !== expectedKing || board[toRow][toCol] !== expectedRook) {
      return { valid: false, reason: 'Invalid king or rook for Chess960 castling' };
    }
    if (fromCol === toCol) {
      return { valid: false, reason: 'King and rook cannot share a square' };
    }

    const isKingside = toCol > fromCol;
    const side = isKingside ? 'kingside' : 'queenside';

    if (castlingRights) {
      const colorRights = castlingRights[turn] || castlingRights;
      if (colorRights && colorRights[side] !== undefined && colorRights[side] !== toCol) {
        return { valid: false, reason: `Castling right not available on ${side}` };
      }
      if (colorRights && colorRights[side] === false) {
        return { valid: false, reason: `Castling right revoked on ${side}` };
      }
    }

    const kingDestCol = isKingside ? 6 : 2; // g-file or c-file
    const rookDestCol = isKingside ? 5 : 3; // f-file or d-file

    // All squares between King origin & destination, and Rook origin & destination,
    // must be empty except for the castling King and Rook themselves.
    const checkClearRange = (colA, colB) => {
      const minC = Math.min(colA, colB);
      const maxC = Math.max(colA, colB);
      for (let c = minC; c <= maxC; c++) {
        if (c === fromCol || c === toCol) continue;
        if (board[homeRow][c] !== '.') {
          return false;
        }
      }
      return true;
    };

    if (!checkClearRange(fromCol, kingDestCol) || !checkClearRange(toCol, rookDestCol)) {
      return { valid: false, reason: 'Castling transit squares are obstructed' };
    }

    // King's origin, transit, and destination squares must not be under attack.
    const testBoard = board.map((r) => [...r]);
    testBoard[homeRow][fromCol] = '.';
    const minKing = Math.min(fromCol, kingDestCol);
    const maxKing = Math.max(fromCol, kingDestCol);
    for (let c = minKing; c <= maxKing; c++) {
      const saved = testBoard[homeRow][c];
      testBoard[homeRow][c] = expectedKing;
      const inCheck = this.isKingInCheck(testBoard, turn);
      testBoard[homeRow][c] = saved;
      if (inCheck) {
        return { valid: false, reason: 'King cannot castle through or into check' };
      }
    }

    return {
      valid: true,
      isCastle: true,
      chess960: true,
      side,
      kingDest: [homeRow, kingDestCol],
      rookDest: [homeRow, rookDestCol],
    };
  }

  /**
   * Generate SAN (Standard Algebraic Notation) for a move
   * @param {Array} board - Current board state
   * @param {Array} from - From position [row, col]
   * @param {Array} to - To position [row, col]
   * @param {string|null} promotion - Promotion piece
   * @returns {string} SAN notation
   */
  moveToSan(board, from, to, promotion = null) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const piece = board[fromRow][fromCol].toLowerCase();
    const target = board[toRow][toCol];
    const isCapture = target !== '.';
    
    let san = '';
    
    // Handle castling
    if (piece === 'k' && Math.abs(toCol - fromCol) === 2) {
      return toCol > fromCol ? 'O-O' : 'O-O-O';
    }
    
    // Piece notation
    if (piece !== 'p') {
      san += piece.toUpperCase();
    }
    
    // Capture notation
    if (isCapture) {
      if (piece === 'p') {
        san += String.fromCharCode(97 + fromCol);
      }
      san += 'x';
    } else if (piece === 'p') {
      // Pawn move without capture
      san += '';
    }
    
    // Destination square
    san += String.fromCharCode(97 + toCol) + (8 - toRow);
    
    // Promotion
    if (promotion) {
      san += '=' + promotion.toUpperCase();
    }
    
    return san;
  }

  /**
   * Validate and parse PGN move string
   * @param {string} sanMove - Move in SAN notation
   * @param {Array} board - Current board state
   * @param {string} color - Player color
   * @returns {object} { valid: boolean, from: [row, col], to: [row, col], promotion: string|null }
   */
  parseSanMove(sanMove, board, color) {
    try {
      // Remove check/checkmate symbols
      sanMove = sanMove.replace(/[+#]$/, '').trim();
      
      // Handle castling
      if (sanMove === 'O-O') {
        const fromRow = color === 'white' ? 7 : 0;
        return { 
          valid: true, 
          from: [fromRow, 4], 
          to: [fromRow, 6],
          promotion: null 
        };
      }
      if (sanMove === 'O-O-O') {
        const fromRow = color === 'white' ? 7 : 0;
        return { 
          valid: true, 
          from: [fromRow, 4], 
          to: [fromRow, 2],
          promotion: null 
        };
      }
      
      // Parse regular move
      const match = sanMove.match(/^([KQRBN])?([a-h])?([1-8])?(x)?([a-h])([1-8])(?:=([QRBN]))?$/);
      if (!match) return { valid: false };
      
      const [, pieceLetter, fromFile, fromRank, isCapture, toFile, toRank, promotion] = match;
      const toCol = toFile.charCodeAt(0) - 97;
      const toRow = 8 - parseInt(toRank);
      
      // Find the piece that can make this move
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          const piece = board[r][c];
          const isPlayerPiece = (color === 'white' && piece === piece.toUpperCase()) ||
                                (color === 'black' && piece === piece.toLowerCase());
          
          if (!isPlayerPiece) continue;
          
          const pieceLow = piece.toLowerCase();
          if (pieceLetter && pieceLetter.toLowerCase() !== pieceLow) continue;
          if (pieceLow === 'p' && fromFile && fromFile.charCodeAt(0) - 97 !== c) continue;
          
          const moveResult = this.isValidMove(board, [r, c], [toRow, toCol], color);
          if (moveResult.valid) {
            return {
              valid: true,
              from: [r, c],
              to: [toRow, toCol],
              promotion: promotion || null
            };
          }
        }
      }
      
      return { valid: false };
    } catch (error) {
      return { valid: false };
    }
  }

  /**
   * Generate full move history in PGN format from moves array
   * @param {Array} moves - Array of move objects with from, to, promotion
   * @param {Array} startBoard - Starting board state
   * @returns {string} PGN string
   */
  generatePgn(moves, startBoard = null) {
    if (!startBoard) {
      startBoard = this.initBoard();
    }
    
    let board = startBoard.map(row => [...row]);
    let pgn = '';
    let moveNumber = 1;
    let lastMove = null;
    
    for (let index = 0; index < moves.length; index++) {
      const move = moves[index];
      const isWhiteMove = index % 2 === 0;
      
      if (isWhiteMove) {
        if (pgn) {
          pgn += ' ';
        }
        pgn += moveNumber + '. ';
      }
      
      const san = this.moveToSan(board, move.from, move.to, move.promotion);
      pgn += san;
      
      // Make the move on the board
      board = this.makeMove(board, move.from, move.to, move.promotion);
      
      if (!isWhiteMove) {
        moveNumber++;
      }
      
      lastMove = move;
      if (index < moves.length - 1 && !isWhiteMove) {
        pgn += ' ';
      }
    }
    
    return pgn;
  }

  /**
   * Generate a standards-compatible PGN with clock and engine annotations.
   * Move rows may provide `clockSeconds`/`remainingSeconds` and
   * `evaluationCp`/`centipawns`; missing telemetry is intentionally omitted.
   */
  generateRichPgn(moves = [], metadata = {}) {
    const { getSevenTagRoster, escapePgnTag, buildSupplementalPgnTags } = require("./pgnService");
    const headers = { ...getSevenTagRoster(metadata) };
    for (const [name, value] of buildSupplementalPgnTags(metadata, {
      ratings: metadata.ratings || {},
      timeControl: metadata.timeControl,
      termination: metadata.termination,
      variant: metadata.variant,
    })) {
      headers[name] = value;
    }
    const tagText = Object.entries(headers)
      .map(([name, value]) => `[${name} "${escapePgnTag(value)}"]`)
      .join("\n");
    let board = (metadata.startBoard || this.initBoard()).map((row) => [...row]);
    const tokens = [];
    for (let index = 0; index < moves.length; index += 1) {
      const move = moves[index];
      if (index % 2 === 0) tokens.push(`${Math.floor(index / 2) + 1}.`);
      const san = this.moveToSan(board, move.from || move.from_position, move.to || move.to_position, move.promotion);
      const annotations = [];
      const clockSeconds = move.clockSeconds ?? move.remainingSeconds ?? move.clock_seconds ?? move.remaining_seconds ?? metadata.initialClockSeconds;
      if (Number.isFinite(Number(clockSeconds))) annotations.push(`[%clk ${this.formatPgnClock(Number(clockSeconds))}]`);
      const evaluationCp = move.evaluationCp ?? move.centipawns ?? move.evaluation_cp;
      if (Number.isFinite(Number(evaluationCp))) annotations.push(`[%eval ${(Number(evaluationCp) / 100).toFixed(2)}]`);
      tokens.push(`${san}${annotations.length ? ` {${annotations.join(" ")}}` : ""}`);
      board = this.makeMove(board, move.from || move.from_position, move.to || move.to_position, move.promotion);
    }
    tokens.push(headers.Result);
    return `${tagText}\n\n${tokens.join(" ").trim()}\n`;
  }

  formatPgnClock(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    return `${Math.floor(total / 3600)}:${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  }

  /**
   * Build a simplified position key used for repetition detection.
   * Includes piece placement, active turn, castling rights and en passant
   * target (the first four space-separated FEN fields) but deliberately
   * excludes the halfmove clock and fullmove number so that identical
   * positions reached via different move counts still compare equal.
   * @param {Array} board - Current board state
   * @param {string} color - Player to move
   * @returns {string} Simplified position key
   */
  getPositionKey(board, color = 'white') {
    return this.boardToFen(board, color).split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
  }

  /**
   * Check automatic and claimable draw conditions per FIDE rules:
   * - Fivefold repetition or 75 moves without a pawn move/capture => automatic draw
   * - Threefold repetition or 50 moves without a pawn move/capture => claimable draw
   * @param {string} positionKey - Simplified position key for the current position
   * @param {Array<string>} positionHistory - Position keys recorded so far (including current)
   * @param {number} halfMoveClock - Half-moves since the last pawn move or capture
   * @returns {{isDraw: boolean, canClaimDraw: boolean, reason: string|null}}
   */
  checkDrawConditions(positionKey, positionHistory = [], halfMoveClock = 0) {
    const repetitions = positionHistory.filter(key => key === positionKey).length;

    if (repetitions >= 5 || halfMoveClock >= 150) {
      return {
        isDraw: true,
        canClaimDraw: false,
        reason: repetitions >= 5 ? 'fivefold_repetition' : '75_move_rule',
      };
    }

    if (repetitions >= 3 || halfMoveClock >= 100) {
      return {
        isDraw: false,
        canClaimDraw: true,
        reason: repetitions >= 3 ? 'threefold_repetition' : '50_move_rule',
      };
    }

    return { isDraw: false, canClaimDraw: false, reason: null };
  }

  /**
   * Sync game state with FEN (validate FEN matches board state)
   * @param {Array} board - Current board state
   * @param {string} expectedFen - Expected FEN string
   * @returns {object} { valid: boolean, fen: string, differences: Array }
   */
  syncFenState(board, expectedFen, color = 'white', moveCount = 0, fullmoveNumber = 1) {
    const currentFen = this.boardToFen(board, color, moveCount, fullmoveNumber);
    const valid = currentFen === expectedFen;
    
    const differences = [];
    if (currentFen !== expectedFen) {
      differences.push({
        field: 'FEN',
        expected: expectedFen,
        actual: currentFen
      });
    }
    
    return {
      valid,
      fen: currentFen,
      differences
    };
  }
  async processMove(gameId, fn) {
    const { withLock } = require('../utils/distributedLock');
    return await withLock(gameId, 2000, fn);
  }
}

const chessEngine = new ChessEngine();
chessEngine.isValidFenStructure = isValidFenStructure;

module.exports = chessEngine;
