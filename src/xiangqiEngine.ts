/* ==========================================================================
 * 中国象棋规则引擎（纯 TypeScript，不依赖 React）
 * --------------------------------------------------------------------------
 * 规则已覆盖：
 *   - 将/帅：九宫内一步；将帅照面
 *   - 士/仕：九宫内斜走一步
 *   - 象/相：走田，塞象眼，不能过河
 *   - 马：走日，蹩马腿
 *   - 车：直线任意格
 *   - 炮：移动同车，吃子必须隔一个炮架
 *   - 兵/卒：向前一步；过河后可左右一步，不可后退
 *   - 不能走出让己方将/帅被将军的棋
 *   - 将死、困毙（象棋中困毙也判负）
 *   - 吃子、悔棋
 *
 * 坐标约定：
 *   board[row][col]
 *   row = 0 在黑方底线，row = 9 在红方底线
 *   col = 0 在棋盘最左侧，col = 8 在棋盘最右侧
 * ========================================================================== */

export type Side = "red" | "black";

export type PieceType =
  | "general"
  | "advisor"
  | "elephant"
  | "horse"
  | "rook"
  | "cannon"
  | "soldier";

export interface Piece {
  /** 稳定 id，用于 React key，悔棋时不会改变 */
  id: string;
  side: Side;
  type: PieceType;
}

export interface Position {
  row: number;
  col: number;
}

export type Cell = Piece | null;
export type Board = Cell[][];

/**
 * playing   正常行棋
 * check     当前行棋方被将军，但仍有合法应手
 * checkmate 当前行棋方被将死
 * stalemate 当前行棋方无子可走（困毙）。中国象棋中困毙判负，不是和棋。
 */
export type GameStatus = "playing" | "check" | "checkmate" | "stalemate";

export interface MoveRecord {
  from: Position;
  to: Position;
  piece: Piece;
  captured: Piece | null;
}

export interface GameState {
  board: Board;
  turn: Side;
  history: MoveRecord[];
  status: GameStatus;
  /** 仅在 checkmate / stalemate 时有值 */
  winner: Side | null;
}

export const BOARD_ROWS = 10;
export const BOARD_COLS = 9;

export const PIECE_NAMES: Record<Side, Record<PieceType, string>> = {
  red: {
    general: "帥",
    advisor: "仕",
    elephant: "相",
    horse: "馬",
    rook: "車",
    cannon: "炮",
    soldier: "兵",
  },
  black: {
    general: "將",
    advisor: "士",
    elephant: "象",
    horse: "馬",
    rook: "車",
    cannon: "砲",
    soldier: "卒",
  },
};

const BACK_RANK: PieceType[] = [
  "rook",
  "horse",
  "elephant",
  "advisor",
  "general",
  "advisor",
  "elephant",
  "horse",
  "rook",
];

const PAWN_FILES = [0, 2, 4, 6, 8];
const CANNON_FILES = [1, 7];

/* --------------------------------------------------------------------------
 * 基础工具
 * -------------------------------------------------------------------------- */

export function oppositeSide(side: Side): Side {
  return side === "red" ? "black" : "red";
}

function emptyBoard(): Board {
  return Array.from({ length: BOARD_ROWS }, () => Array<Cell>(BOARD_COLS).fill(null));
}

function cloneBoard(board: Board): Board {
  return board.map((row) => row.slice());
}

function inBounds(row: number, col: number): boolean {
  return row >= 0 && row < BOARD_ROWS && col >= 0 && col < BOARD_COLS;
}

function isInsidePalace(side: Side, row: number, col: number): boolean {
  if (col < 3 || col > 5) return false;
  return side === "red" ? row >= 7 && row <= 9 : row >= 0 && row <= 2;
}

function createInitialBoard(): Board {
  const board = emptyBoard();
  let serial = 0;

  const put = (side: Side, type: PieceType, row: number, col: number) => {
    board[row][col] = {
      id: `${side}-${type}-${serial}`,
      side,
      type,
    };
    serial += 1;
  };

  // 黑方在上
  BACK_RANK.forEach((type, col) => put("black", type, 0, col));
  CANNON_FILES.forEach((col) => put("black", "cannon", 2, col));
  PAWN_FILES.forEach((col) => put("black", "soldier", 3, col));

  // 红方在下
  PAWN_FILES.forEach((col) => put("red", "soldier", 6, col));
  CANNON_FILES.forEach((col) => put("red", "cannon", 7, col));
  BACK_RANK.forEach((type, col) => put("red", type, 9, col));

  return board;
}

export function createInitialState(): GameState {
  return {
    board: createInitialBoard(),
    turn: "red",
    history: [],
    status: "playing",
    winner: null,
  };
}

export function findGeneralPosition(board: Board, side: Side): Position | null {
  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = board[row][col];
      if (piece && piece.side === side && piece.type === "general") {
        return { row, col };
      }
    }
  }
  return null;
}

/* --------------------------------------------------------------------------
 * 伪合法走法：只按棋子自身规则走，不考虑“走后己方被将军”。
 * 真正的合法性在 generateLegalTargets 中过滤。
 * -------------------------------------------------------------------------- */

const ORTHOGONAL_DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const DIAGONAL_DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

// 马的 8 种走法，以及对应“蹩马腿”的位置
const HORSE_MOVES: ReadonlyArray<{ dr: number; dc: number; legR: number; legC: number }> = [
  { dr: -2, dc: -1, legR: -1, legC: 0 },
  { dr: -2, dc: 1, legR: -1, legC: 0 },
  { dr: 2, dc: -1, legR: 1, legC: 0 },
  { dr: 2, dc: 1, legR: 1, legC: 0 },
  { dr: -1, dc: -2, legR: 0, legC: -1 },
  { dr: 1, dc: -2, legR: 0, legC: -1 },
  { dr: -1, dc: 2, legR: 0, legC: 1 },
  { dr: 1, dc: 2, legR: 0, legC: 1 },
];

export function getPseudoTargets(board: Board, from: Position): Position[] {
  const piece = board[from.row][from.col];
  if (!piece) return [];

  const targets: Position[] = [];
  const { side } = piece;

  const addIfAvailable = (row: number, col: number): void => {
    if (!inBounds(row, col)) return;
    const target = board[row][col];
    if (!target || target.side !== side) {
      targets.push({ row, col });
    }
  };

  switch (piece.type) {
    case "general": {
      // 九宫内上下左右一步
      for (const [dr, dc] of ORTHOGONAL_DIRECTIONS) {
        const row = from.row + dr;
        const col = from.col + dc;
        if (isInsidePalace(side, row, col)) addIfAvailable(row, col);
      }

      // 将帅照面：同一直线上没有棋子时可以“飞将”
      const direction = side === "red" ? -1 : 1;
      let row = from.row + direction;
      while (inBounds(row, from.col)) {
        const target = board[row][from.col];
        if (target) {
          if (target.side !== side && target.type === "general") {
            targets.push({ row, col: from.col });
          }
          break;
        }
        row += direction;
      }
      break;
    }

    case "advisor": {
      for (const [dr, dc] of DIAGONAL_DIRECTIONS) {
        const row = from.row + dr;
        const col = from.col + dc;
        if (isInsidePalace(side, row, col)) addIfAvailable(row, col);
      }
      break;
    }

    case "elephant": {
      for (const [dr, dc] of DIAGONAL_DIRECTIONS) {
        const row = from.row + dr * 2;
        const col = from.col + dc * 2;
        if (!inBounds(row, col)) continue;

        // 象/相不能过河
        if (side === "red" && row < 5) continue;
        if (side === "black" && row > 4) continue;

        // 塞象眼
        if (board[from.row + dr][from.col + dc]) continue;

        addIfAvailable(row, col);
      }
      break;
    }

    case "horse": {
      for (const move of HORSE_MOVES) {
        const legRow = from.row + move.legR;
        const legCol = from.col + move.legC;

        // 蹩马腿
        if (!inBounds(legRow, legCol) || board[legRow][legCol]) continue;

        addIfAvailable(from.row + move.dr, from.col + move.dc);
      }
      break;
    }

    case "rook": {
      for (const [dr, dc] of ORTHOGONAL_DIRECTIONS) {
        let row = from.row + dr;
        let col = from.col + dc;

        while (inBounds(row, col)) {
          const target = board[row][col];
          if (!target) {
            targets.push({ row, col });
          } else {
            if (target.side !== side) targets.push({ row, col });
            break;
          }
          row += dr;
          col += dc;
        }
      }
      break;
    }

    case "cannon": {
      for (const [dr, dc] of ORTHOGONAL_DIRECTIONS) {
        let row = from.row + dr;
        let col = from.col + dc;
        let hasScreen = false;

        while (inBounds(row, col)) {
          const target = board[row][col];

          if (!hasScreen) {
            if (!target) {
              targets.push({ row, col });
            } else {
              // 找到炮架，继续向后找第一个棋子
              hasScreen = true;
            }
          } else if (target) {
            // 炮架之后只能吃第一个棋子，且必须是敌方
            if (target.side !== side) targets.push({ row, col });
            break;
          }

          row += dr;
          col += dc;
        }
      }
      break;
    }

    case "soldier": {
      const forward = side === "red" ? -1 : 1;
      addIfAvailable(from.row + forward, from.col);

      // 过河之后可以左右走，不能后退
      const crossedRiver = side === "red" ? from.row <= 4 : from.row >= 5;
      if (crossedRiver) {
        addIfAvailable(from.row, from.col - 1);
        addIfAvailable(from.row, from.col + 1);
      }
      break;
    }
  }

  return targets;
}

/* --------------------------------------------------------------------------
 * 将军与合法走法
 * -------------------------------------------------------------------------- */

/**
 * 判断 side 的将/帅是否正被攻击。
 * 将帅照面也视为被将军。
 */
export function isInCheck(board: Board, side: Side): boolean {
  const general = findGeneralPosition(board, side);
  if (!general) return true;

  const enemy = oppositeSide(side);

  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.side !== enemy) continue;

      const targets = getPseudoTargets(board, { row, col });
      if (targets.some((target) => target.row === general.row && target.col === general.col)) {
        return true;
      }
    }
  }

  return false;
}

export function applyMoveOnBoard(board: Board, from: Position, to: Position): Board {
  const next = cloneBoard(board);
  next[to.row][to.col] = next[from.row][from.col];
  next[from.row][from.col] = null;
  return next;
}

/**
 * 某枚棋子的所有合法目标格（已过滤“走后己方被将军”）。
 */
export function generateLegalTargets(board: Board, from: Position): Position[] {
  const piece = board[from.row][from.col];
  if (!piece) return [];

  const pseudo = getPseudoTargets(board, from);

  return pseudo.filter((target) => {
    const nextBoard = applyMoveOnBoard(board, from, target);
    return !isInCheck(nextBoard, piece.side);
  });
}

function hasAnyLegalMove(board: Board, side: Side): boolean {
  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.side !== side) continue;
      if (generateLegalTargets(board, { row, col }).length > 0) return true;
    }
  }
  return false;
}

function isGameOver(status: GameStatus): boolean {
  return status === "checkmate" || status === "stalemate";
}

/**
 * 获取当前行棋方某一枚棋子的全部合法走法。
 * 返回的每个 MoveRecord 都包含被吃棋子（没有吃子时为 null）。
 */
export function getLegalMovesForPiece(state: GameState, from: Position): MoveRecord[] {
  if (isGameOver(state.status)) return [];
  if (!inBounds(from.row, from.col)) return [];

  const piece = state.board[from.row][from.col];
  if (!piece || piece.side !== state.turn) return [];

  return generateLegalTargets(state.board, from).map((to) => ({
    from: { row: from.row, col: from.col },
    to,
    piece,
    captured: state.board[to.row][to.col],
  }));
}

/**
 * 获取当前行棋方的全部合法走法（可用于 AI、提示、测试）。
 */
export function getAllLegalMoves(state: GameState): MoveRecord[] {
  if (isGameOver(state.status)) return [];

  const moves: MoveRecord[] = [];

  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = state.board[row][col];
      if (!piece || piece.side !== state.turn) continue;

      for (const to of generateLegalTargets(state.board, { row, col })) {
        moves.push({
          from: { row, col },
          to,
          piece,
          captured: state.board[to.row][to.col],
        });
      }
    }
  }

  return moves;
}

/* --------------------------------------------------------------------------
 * 执行走子与悔棋
 * -------------------------------------------------------------------------- */

/**
 * 执行一步棋。若走法不合法会原样返回旧状态。
 * 函数不可变：不会修改传入的 state。
 */
export function applyMove(state: GameState, from: Position, to: Position): GameState {
  if (isGameOver(state.status)) return state;
  if (!inBounds(from.row, from.col) || !inBounds(to.row, to.col)) return state;

  const piece = state.board[from.row][from.col];
  if (!piece || piece.side !== state.turn) return state;

  const legalTargets = generateLegalTargets(state.board, from);
  if (!legalTargets.some((target) => target.row === to.row && target.col === to.col)) {
    return state;
  }

  const captured = state.board[to.row][to.col];
  const board = applyMoveOnBoard(state.board, from, to);
  const nextTurn = oppositeSide(state.turn);

  const nextInCheck = isInCheck(board, nextTurn);
  const nextHasMoves = hasAnyLegalMove(board, nextTurn);

  let status: GameStatus;
  let winner: Side | null = null;

  if (!nextHasMoves) {
    status = nextInCheck ? "checkmate" : "stalemate";
    winner = state.turn;
  } else {
    status = nextInCheck ? "check" : "playing";
  }

  const record: MoveRecord = {
    from: { row: from.row, col: from.col },
    to: { row: to.row, col: to.col },
    piece,
    captured,
  };

  return {
    board,
    turn: nextTurn,
    history: [...state.history, record],
    status,
    winner,
  };
}

/**
 * 悔棋一步（撤销上一手，包括吃子）。
 */
export function undoMove(state: GameState): GameState {
  if (state.history.length === 0) return state;

  const last = state.history[state.history.length - 1];
  const board = cloneBoard(state.board);

  board[last.from.row][last.from.col] = last.piece;
  board[last.to.row][last.to.col] = last.captured;

  const turn = last.piece.side;
  const history = state.history.slice(0, -1);

  const inCheck = isInCheck(board, turn);
  const hasMoves = hasAnyLegalMove(board, turn);

  let status: GameStatus;
  let winner: Side | null = null;

  if (!hasMoves) {
    status = inCheck ? "checkmate" : "stalemate";
    winner = oppositeSide(turn);
  } else {
    status = inCheck ? "check" : "playing";
  }

  return {
    board,
    turn,
    history,
    status,
    winner,
  };
}