/* ==========================================================================
 * 中国象棋 AI 模块
 * --------------------------------------------------------------------------
 * 三个难度：
 *   easy   入门：随机合法着法
 *   normal 进阶：Minimax 2 层搜索（我方走 + 对手最佳回应）
 *   hard   大师：迭代加深 + Alpha-Beta 剪枝（最高 4 层，限时 700ms）
 *
 * 评估函数：子力价值 + 兵卒过河推进 + 中心控制 + 机动性微调
 *
 * 对外入口：
 *   const result = findBestMove(game, "normal");
 *   if (result) {
 *     setGame(applyMove(game, result.move.from, result.move.to));
 *   }
 * ========================================================================== */

import {
  BOARD_COLS,
  BOARD_ROWS,
  applyMoveOnBoard,
  generateLegalTargets,
  getAllLegalMoves,
  getPseudoTargets,
  isInCheck,
  oppositeSide,
} from "./xiangqiEngine";
import type {
  Board,
  GameState,
  MoveRecord,
  PieceType,
  Side,
} from "./xiangqiEngine";

export type AIDifficulty = "easy" | "normal" | "hard";

export interface AISearchStats {
  depth: number;
  nodes: number;
  pruned: number;
  elapsedMs: number;
  score: number;
  label: string;
}

export interface AIResult {
  move: MoveRecord;
  stats: AISearchStats;
}

const PIECE_VALUES: Record<PieceType, number> = {
  general: 100000,
  rook: 900,
  cannon: 450,
  horse: 400,
  elephant: 200,
  advisor: 200,
  soldier: 100,
};

const MATE_SCORE = 1_000_000;
const HARD_MAX_DEPTH = 4;
const HARD_TIME_LIMIT_MS = 700;
const MOBILITY_WEIGHT = 2;

class SearchTimeoutError extends Error {}

const SEARCH_TIMEOUT = new SearchTimeoutError("AI search timed out");

/* --------------------------------------------------------------------------
 * 生成某一方的全部合法着法
 * -------------------------------------------------------------------------- */

function generateMovesForSide(board: Board, side: Side): MoveRecord[] {
  const moves: MoveRecord[] = [];

  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.side !== side) continue;

      const targets = generateLegalTargets(board, { row, col });
      for (const to of targets) {
        moves.push({
          from: { row, col },
          to,
          piece,
          captured: board[to.row][to.col],
        });
      }
    }
  }

  return moves;
}

/* --------------------------------------------------------------------------
 * 局面评估：从 perspective 一方视角打分
 * -------------------------------------------------------------------------- */

function evaluateSide(board: Board, side: Side): number {
  let score = 0;

  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.side !== side) continue;

      // 1. 基础子力价值
      score += PIECE_VALUES[piece.type];

      // 2. 兵/卒过河与推进奖励
      if (piece.type === "soldier") {
        if (side === "red") {
          if (row <= 4) score += 100; // 已过河
          score += Math.max(0, 6 - row) * 12; // 越靠近黑方底线越有价值
        } else {
          if (row >= 5) score += 100;
          score += Math.max(0, row - 3) * 12;
        }
      }

      // 3. 车、马、炮占中路的轻微奖励
      if (piece.type === "rook" || piece.type === "horse" || piece.type === "cannon") {
        const centerBonus = (4 - Math.abs(col - 4)) * 4;
        score += centerBonus;
      }
    }
  }

  return score;
}

/**
 * 4. 机动性微调：用伪合法着法数量近似车、马、炮的活动空间。
 * 这里不做完整的合法性过滤，避免评估函数递归调用将军检测。
 */
function mobilityForSide(board: Board, side: Side): number {
  let mobility = 0;

  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (let col = 0; col < BOARD_COLS; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.side !== side) continue;
      if (piece.type !== "rook" && piece.type !== "horse" && piece.type !== "cannon") {
        continue;
      }

      mobility += getPseudoTargets(board, { row, col }).length;
    }
  }

  return mobility;
}

function evaluateBoard(board: Board, perspective: Side): number {
  const enemy = oppositeSide(perspective);

  return (
    evaluateSide(board, perspective) -
    evaluateSide(board, enemy) +
    (mobilityForSide(board, perspective) - mobilityForSide(board, enemy)) * MOBILITY_WEIGHT
  );
}

/* --------------------------------------------------------------------------
 * 着法排序（MVV-LVA + 推进 + 占中）：让 Alpha-Beta 剪枝更高效
 * -------------------------------------------------------------------------- */

function orderMoves(moves: MoveRecord[], side: Side): void {
  moves.sort((a, b) => scoreMoveForOrder(b, side) - scoreMoveForOrder(a, side));
}

function scoreMoveForOrder(move: MoveRecord, side: Side): number {
  let score = 0;

  if (move.captured) {
    // 优先吃价值高的子，且尽量用价值低的子去吃
    score += PIECE_VALUES[move.captured.type] * 10 - PIECE_VALUES[move.piece.type];
  }

  if (move.piece.type === "soldier") {
    const forward = side === "red" ? -1 : 1;
    const dr = (move.to.row - move.from.row) * forward;
    score += dr * 25;
  }

  score += (4 - Math.abs(move.to.col - 4)) * 2;
  return score;
}

/* --------------------------------------------------------------------------
 * Minimax + Alpha-Beta 剪枝
 * -------------------------------------------------------------------------- */

interface SearchCounters {
  nodes: number;
  pruned: number;
}

function checkDeadline(deadline?: number): void {
  if (deadline !== undefined && Date.now() >= deadline) {
    throw SEARCH_TIMEOUT;
  }
}

/**
 * 当前行棋方无子可走时的分数。
 * 中国象棋里将死和困毙都判负；depth 用来让 AI 更偏好“更快的胜利”。
 */
function terminalScore(sideToMove: Side, perspective: Side, depth: number): number {
  const value = MATE_SCORE + Math.max(0, depth);
  return sideToMove === perspective ? -value : value;
}

/**
 * 从 sideToMove 一方行棋的局面开始搜索。
 * 返回值始终从固定的 perspective 一方视角计算。
 *
 * deadline 仅在大师难度使用；到达时限时抛出 SEARCH_TIMEOUT，
 * 由上层迭代加深捕获，并回退到上一层已经完成的最佳着法。
 */
function minimax(
  board: Board,
  depth: number,
  alpha: number,
  beta: number,
  sideToMove: Side,
  perspective: Side,
  counters: SearchCounters,
  deadline?: number
): number {
  counters.nodes += 1;

  // 不必每个节点都读时钟，每 128 个节点检查一次即可
  if (deadline !== undefined && (counters.nodes & 127) === 0) {
    checkDeadline(deadline);
  }

  if (depth <= 0) {
    // 叶子节点也要识别“被将死”，否则 AI 可能看不到对手一步杀。
    // 仅在被将军时生成应手，避免每个叶子都做完整的着法生成。
    if (isInCheck(board, sideToMove)) {
      const replies = generateMovesForSide(board, sideToMove);
      if (replies.length === 0) {
        return terminalScore(sideToMove, perspective, 0);
      }
    }

    return evaluateBoard(board, perspective);
  }

  const moves = generateMovesForSide(board, sideToMove);

  if (moves.length === 0) {
    return terminalScore(sideToMove, perspective, depth);
  }

  orderMoves(moves, sideToMove);

  const maximizing = sideToMove === perspective;
  let best = maximizing ? -Infinity : Infinity;

  for (const move of moves) {
    const nextBoard = applyMoveOnBoard(board, move.from, move.to);
    const score = minimax(
      nextBoard,
      depth - 1,
      alpha,
      beta,
      oppositeSide(sideToMove),
      perspective,
      counters,
      deadline
    );

    if (maximizing) {
      if (score > best) best = score;
      if (best > alpha) alpha = best;
    } else {
      if (score < best) best = score;
      if (best < beta) beta = best;
    }

    if (alpha >= beta) {
      counters.pruned += 1;
      break;
    }
  }

  // moves.length 已保证大于 0，所以这里 best 一定是有限数
  return best;
}

interface RootSearchResult {
  move: MoveRecord;
  score: number;
}

/**
 * 搜索根节点：当前行棋方从 rootMoves 中选择最佳着法。
 * 根节点只需要更新 alpha，beta 固定为 +Infinity。
 */
function searchRoot(
  board: Board,
  rootMoves: MoveRecord[],
  perspective: Side,
  depth: number,
  counters: SearchCounters,
  deadline?: number
): RootSearchResult {
  let alpha = -Infinity;
  let bestScore = -Infinity;
  let bestMove = rootMoves[0];
  const opponent = oppositeSide(perspective);

  for (const move of rootMoves) {
    checkDeadline(deadline);

    const nextBoard = applyMoveOnBoard(board, move.from, move.to);
    const score = minimax(
      nextBoard,
      depth - 1,
      alpha,
      Infinity,
      opponent,
      perspective,
      counters,
      deadline
    );

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }

    if (score > alpha) alpha = score;
  }

  return { move: bestMove, score: bestScore };
}

interface DeepSearchResult extends RootSearchResult {
  depth: number;
}

/**
 * 迭代加深：从 1 层开始逐层加深，完成一层就把该层最佳着法排到最前面。
 * 超时后使用上一次完整完成的结果，避免出现“想到一半”的着法。
 */
function iterativeDeepening(
  board: Board,
  rootMoves: MoveRecord[],
  perspective: Side,
  startedAt: number,
  counters: SearchCounters
): DeepSearchResult {
  let ordered = rootMoves.slice();
  orderMoves(ordered, perspective);

  let result: DeepSearchResult = {
    move: ordered[0],
    score: evaluateBoard(board, perspective),
    depth: 0,
  };

  const deadline = startedAt + HARD_TIME_LIMIT_MS;

  for (let depth = 1; depth <= HARD_MAX_DEPTH; depth += 1) {
    try {
      const current = searchRoot(board, ordered, perspective, depth, counters, deadline);

      result = {
        move: current.move,
        score: current.score,
        depth,
      };

      // 下一层优先搜索上一层的最佳着法，提高剪枝效率
      if (depth < HARD_MAX_DEPTH) {
        ordered = [current.move, ...ordered.filter((move) => move !== current.move)];
      }
    } catch (error) {
      if (error instanceof SearchTimeoutError) break;
      throw error;
    }
  }

  return result;
}

/* --------------------------------------------------------------------------
 * 对外入口
 * -------------------------------------------------------------------------- */

/**
 * 为当前行棋方计算一步棋。
 * 对局已经结束 / 没有合法着法时返回 null。
 */
export function findBestMove(state: GameState, difficulty: AIDifficulty): AIResult | null {
  const startedAt = Date.now();
  const perspective = state.turn;
  const rootMoves = getAllLegalMoves(state);

  if (rootMoves.length === 0) return null;

  // 入门：完全随机，不进行搜索
  if (difficulty === "easy") {
    const move = rootMoves[Math.floor(Math.random() * rootMoves.length)];

    return {
      move,
      stats: {
        depth: 0,
        nodes: 0,
        pruned: 0,
        elapsedMs: Date.now() - startedAt,
        score: evaluateBoard(state.board, perspective),
        label: "入门 · 随机合法着法",
      },
    };
  }

  const counters: SearchCounters = { nodes: 0, pruned: 0 };

  // 进阶：固定搜索 2 层
  if (difficulty === "normal") {
    orderMoves(rootMoves, perspective);
    const result = searchRoot(state.board, rootMoves, perspective, 2, counters);

    return {
      move: result.move,
      stats: {
        depth: 2,
        nodes: counters.nodes,
        pruned: counters.pruned,
        elapsedMs: Date.now() - startedAt,
        score: result.score,
        label: "进阶 · 2 层 Minimax",
      },
    };
  }

  // 大师：迭代加深 + 限时 Alpha-Beta
  const result = iterativeDeepening(state.board, rootMoves, perspective, startedAt, counters);

  return {
    move: result.move,
    stats: {
      depth: result.depth,
      nodes: counters.nodes,
      pruned: counters.pruned,
      elapsedMs: Date.now() - startedAt,
      score: result.score,
      label:
        result.depth > 0
          ? `大师 · ${result.depth} 层迭代加深`
          : "大师 · 限时保底着法",
    },
  };
}

/** 对外入口的兼容别名 */
export const chooseAIMove = findBestMove;