import "./xiangqi.css";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import {
  BOARD_COLS,
  BOARD_ROWS,
  PIECE_NAMES,
  applyMove,
  createInitialState,
  findGeneralPosition,
  getLegalMovesForPiece,
  undoMove,
} from "./xiangqiEngine";
import type { GameState, Piece, Position, Side } from "./xiangqiEngine";
import { findBestMove } from "./xiangqiAI";
import type { AIDifficulty, AISearchStats } from "./xiangqiAI";

/* =======================
===================================================
 * 使用说明
 * 1. 将 xiangqiEngine.ts、xiangqiAI.ts、XiangqiGame.tsx、xiangqi.css 放进同一目录。
 * 2. 在页面里引入一次样式：
 *      import "./xiangqi.css";
 * 3. 渲染组件：
 *      <XiangqiGame />
 * 4. 默认人机对战：你执红方，AI 执黑方；可在侧栏切换双人对弈。
 * 5. 后排 API 默认地址：http://localhost:4000/api/games
 * ========================================================================== */

type GameMode = "ai" | "pvp";

interface XiangqiGameProps {
  /** 允许外部追加 className，便于放进自己的卡片或布局 */
  className?: string;
}

interface GameRecordSummary {
  id: number | string;
  winner: string | null;
  status: string;
  move_count: number;
  created_at: string;
}

interface ReplayMove {
  from: Position;
  to: Position;
}

const API_BASE_URL = "/api/games";

/* --------------------------------------------------------------------------
 * 棋盘绘制常量（SVG 坐标，和规则层的 row/col 独立）
 * -------------------------------------------------------------------------- */

const VIEW_WIDTH = 880;
const VIEW_HEIGHT = 1000;
const GRID_STEP = 84;
const GRID_X0 = 104;
const GRID_Y0 = 120;

const BOARD_LEFT = GRID_X0;
const BOARD_TOP = GRID_Y0;
const BOARD_WIDTH = (BOARD_COLS - 1) * GRID_STEP;
const BOARD_HEIGHT = (BOARD_ROWS - 1) * GRID_STEP;
const BOARD_RIGHT = BOARD_LEFT + BOARD_WIDTH;
const BOARD_BOTTOM = BOARD_TOP + BOARD_HEIGHT;
const RIVER_CENTER = (GRID_Y0 + 4 * GRID_STEP + GRID_Y0 + 5 * GRID_STEP) / 2;

const xOf = (col: number): number => GRID_X0 + col * GRID_STEP;
const yOf = (row: number): number => GRID_Y0 + row * GRID_STEP;

const GRID_STYLE: CSSProperties = {
  left: `${((GRID_X0 - GRID_STEP / 2) / VIEW_WIDTH) * 100}%`,
  top: `${((GRID_Y0 - GRID_STEP / 2) / VIEW_HEIGHT) * 100}%`,
  width: `${(((BOARD_COLS - 1) * GRID_STEP + GRID_STEP) / VIEW_WIDTH) * 100}%`,
  height: `${(((BOARD_ROWS - 1) * GRID_STEP + GRID_STEP) / VIEW_HEIGHT) * 100}%`,
};

const SIDE_LABEL: Record<Side, string> = { red: "红方", black: "黑方" };
const SIDE_SHORT: Record<Side, string> = { red: "红", black: "黑" };

const AI_MOVE_DELAY_MS = 180;

const DIFFICULTY_OPTIONS: ReadonlyArray<{ value: AIDifficulty; label: string }> = [
  { value: "easy", label: "入门" },
  { value: "normal", label: "进阶" },
  { value: "hard", label: "大师" },
];

const START_MARK_POINTS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [7, 2],
  [1, 7],
  [7, 7],
  [0, 3],
  [2, 3],
  [4, 3],
  [6, 3],
  [8, 3],
  [0, 6],
  [2, 6],
  [4, 6],
  [6, 6],
  [8, 6],
];

const FRAME_PINS: ReadonlyArray<readonly [number, number]> = [
  [58, 58],
  [822, 58],
  [58, 942],
  [822, 942],
];

/** 覆盖层 9×10 个点击区域，每个区域中心正好落在棋盘交点上 */
const ALL_CELLS: Position[] = [];
for (let row = 0; row < BOARD_ROWS; row += 1) {
  for (let col = 0; col < BOARD_COLS; col += 1) {
    ALL_CELLS.push({ row, col });
  }
}

/* --------------------------------------------------------------------------
 * 小工具
 * -------------------------------------------------------------------------- */

function keyOf(position: Position): string {
  return `${position.row}-${position.col}`;
}

/** 棋谱里使用简化坐标：a–i 自左向右，1–10 自红方底线向上 */
function coordinateOf(position: Position): string {
  const file = String.fromCharCode(97 + position.col);
  const rank = BOARD_ROWS - position.row;
  return `${file}${rank}`;
}

function isBoardPosition(value: unknown): value is Position {
  if (!value || typeof value !== "object") return false;

  const candidate = value as { row?: unknown; col?: unknown };

  return (
    typeof candidate.row === "number" &&
    typeof candidate.col === "number" &&
    Number.isInteger(candidate.row) &&
    Number.isInteger(candidate.col) &&
    candidate.row >= 0 &&
    candidate.row < BOARD_ROWS &&
    candidate.col >= 0 &&
    candidate.col < BOARD_COLS
  );
}

function parseReplayMoves(raw: unknown): ReplayMove[] {
  const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;

  if (!Array.isArray(parsed)) {
    throw new Error("moves_json 不是数组");
  }

  return parsed.map((item: unknown) => {
    if (!item || typeof item !== "object") {
      throw new Error("着法格式错误");
    }

    const move = item as { from?: unknown; to?: unknown };

    if (!isBoardPosition(move.from) || !isBoardPosition(move.to)) {
      throw new Error("着法坐标错误");
    }

    return {
      from: { row: move.from.row, col: move.from.col },
      to: { row: move.to.row, col: move.to.col },
    };
  });
}

function buildReplayState(moves: ReplayMove[]): GameState {
  let state = createInitialState();

  for (const move of moves) {
    const nextState = applyMove(state, move.from, move.to);

    if (nextState === state) {
      throw new Error("棋谱包含非法着法");
    }

    state = nextState;
  }

  return state;
}

function normalizeRecordSummary(value: unknown): GameRecordSummary | null {
  if (!value || typeof value !== "object") return null;

  const raw = value as {
    id?: unknown;
    winner?: unknown;
    status?: unknown;
    move_count?: unknown;
    created_at?: unknown;
  };

  const { id } = raw;
  if (typeof id !== "number" && typeof id !== "string") return null;

  const moveCount = Number(raw.move_count);

  return {
    id,
    winner: typeof raw.winner === "string" ? raw.winner : null,
    status: typeof raw.status === "string" ? raw.status : "",
    move_count: Number.isFinite(moveCount) ? moveCount : 0,
    created_at: typeof raw.created_at === "string" ? raw.created_at : "",
  };
}

function winnerText(winner: string | null): string {
  if (winner === "red") return "红方胜";
  if (winner === "black") return "黑方胜";
  if (winner === "draw") return "和棋";
  return winner ? winner : "未分胜负";
}

function formatRecordTime(value: string): string {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/* --------------------------------------------------------------------------
 * SVG 子组件
 * -------------------------------------------------------------------------- */

function GridGeometry(): ReactElement {
  return (
    <>
      <rect
        x={BOARD_LEFT}
        y={BOARD_TOP}
        width={BOARD_WIDTH}
        height={BOARD_HEIGHT}
        className="xq-board-line xq-board-line--outer"
      />

      {Array.from({ length: BOARD_ROWS - 2 }, (_, index) => {
        const row = index + 1;
        return (
          <line
            key={`h-${row}`}
            x1={xOf(0)}
            y1={yOf(row)}
            x2={xOf(BOARD_COLS - 1)}
            y2={yOf(row)}
            className="xq-board-line xq-board-line--inner"
          />
        );
      })}

      {Array.from({ length: BOARD_COLS - 2 }, (_, index) => {
        const col = index + 1;
        return (
          <g key={`v-${col}`}>
            <line
              x1={xOf(col)}
              y1={yOf(0)}
              x2={xOf(col)}
              y2={yOf(4)}
              className="xq-board-line xq-board-line--inner"
            />
            <line
              x1={xOf(col)}
              y1={yOf(5)}
              x2={xOf(col)}
              y2={yOf(9)}
              className="xq-board-line xq-board-line--inner"
            />
          </g>
        );
      })}

      {/* 九宫斜线 */}
      <line
        x1={xOf(3)}
        y1={yOf(0)}
        x2={xOf(5)}
        y2={yOf(2)}
        className="xq-board-line xq-board-line--inner"
      />
      <line
        x1={xOf(5)}
        y1={yOf(0)}
        x2={xOf(3)}
        y2={yOf(2)}
        className="xq-board-line xq-board-line--inner"
      />
      <line
        x1={xOf(3)}
        y1={yOf(7)}
        x2={xOf(5)}
        y2={yOf(9)}
        className="xq-board-line xq-board-line--inner"
      />
      <line
        x1={xOf(5)}
        y1={yOf(7)}
        x2={xOf(3)}
        y2={yOf(9)}
        className="xq-board-line xq-board-line--inner"
      />
    </>
  );
}

function PositionMarks(): ReactElement {
  const paths: ReactNode[] = [];

  for (const [col, row] of START_MARK_POINTS) {
    const cx = xOf(col);
    const cy = yOf(row);

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const startX = cx + sx * 10;
        const startY = cy + sy * 10;
        const endX = startX + sx * 10;
        const endY = startY + sy * 10;

        if (
          endX < BOARD_LEFT - 1 ||
          endX > BOARD_RIGHT + 1 ||
          endY < BOARD_TOP - 1 ||
          endY > BOARD_BOTTOM + 1
        ) {
          continue;
        }

        paths.push(
          <path
            key={`${col}-${row}-${sx}-${sy}`}
            d={`M${startX} ${startY}L${endX} ${startY}M${startX} ${startY}L${startX} ${endY}`}
          />
        );
      }
    }
  }

  return <g className="xq-position-marks">{paths}</g>;
}

interface PieceGraphicProps {
  piece: Piece;
  row: number;
  col: number;
  faceId: string;
  shadeId: string;
}

function PieceGraphic({ piece, row, col, faceId, shadeId }: PieceGraphicProps): ReactElement {
  const glyph = PIECE_NAMES[piece.side][piece.type];

  return (
    <g
      className={`xq-piece xq-piece--${piece.side}`}
      transform={`translate(${xOf(col)} ${yOf(row)})`}
    >
      <circle className="xq-piece__side" cx={0} cy={2.6} r={38} />
      <circle className="xq-piece__edge" cx={0} cy={0} r={38} />
      <circle cx={0} cy={0} r={35.2} fill={`url(#${faceId})`} />
      <circle cx={0} cy={0} r={35.2} fill={`url(#${shadeId})`} />
      <circle className="xq-piece__ring" cx={0} cy={0} r={30.8} />
      <circle className="xq-piece__ring xq-piece__ring--thin" cx={0} cy={0} r={28} />
      <path className="xq-piece__sheen" d="M-21.8 -17A29.1 29.1 0 0 1 10.5 -25.9" />
      <text className="xq-piece__ghost" x={0} y={16.9} textAnchor="middle">
        {glyph}
      </text>
      <text className="xq-piece__glyph" x={0} y={15.5} textAnchor="middle">
        {glyph}
      </text>
    </g>
  );
}

interface BoardIds {
  woodSurface: string;
  woodSheen: string;
  boardVignette: string;
  frameGold: string;
  woodGrain: string;
  pieceFace: string;
  pieceShade: string;
}

function BoardDefs({ ids }: { ids: BoardIds }): ReactElement {
  return (
    <defs>
      <radialGradient id={ids.woodSurface} cx="46%" cy="36%" r="86%">
        <stop offset="0" stopColor="#e1b57e" />
        <stop offset="0.4" stopColor="#d0a067" />
        <stop offset="0.76" stopColor="#bd8a54" />
        <stop offset="1" stopColor="#aa7946" />
      </radialGradient>

      <linearGradient id={ids.woodSheen} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff1d1" stopOpacity="0.3" />
        <stop offset="0.34" stopColor="#fff1d1" stopOpacity="0.04" />
        <stop offset="0.7" stopColor="#42250e" stopOpacity="0.07" />
        <stop offset="1" stopColor="#2a1608" stopOpacity="0.3" />
      </linearGradient>

      <radialGradient id={ids.boardVignette} cx="50%" cy="44%" r="78%">
        <stop offset="0.48" stopColor="#351e0c" stopOpacity="0" />
        <stop offset="1" stopColor="#281507" stopOpacity="0.4" />
      </radialGradient>

      <linearGradient id={ids.frameGold} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#ffe3ad" stopOpacity="0.85" />
        <stop offset="0.48" stopColor="#c79657" stopOpacity="0.35" />
        <stop offset="1" stopColor="#ffdca2" stopOpacity="0.7" />
      </linearGradient>

      {/* 木纹：横向拉伸的分形噪声，正片叠底到木面上 */}
      <filter
        id={ids.woodGrain}
        x="0"
        y="0"
        width="100%"
        height="100%"
        colorInterpolationFilters="sRGB"
      >
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.004 0.13"
          numOctaves={4}
          seed={17}
          stitchTiles="stitch"
          result="noise"
        />
        <feColorMatrix
          in="noise"
          type="matrix"
          values="0.38 0 0 0 0.16  0.30 0 0 0 0.10  0.20 0 0 0 0.05  0 0 0 0.52 0"
        />
      </filter>

      {/* 象牙棋子表面 */}
      <radialGradient id={ids.pieceFace} cx="34%" cy="27%" r="78%">
        <stop offset="0" stopColor="#fffaf0" />
        <stop offset="0.3" stopColor="#f6e8cf" />
        <stop offset="0.68" stopColor="#e7cda3" />
        <stop offset="0.88" stopColor="#d4b17c" />
        <stop offset="1" stopColor="#c39a62" />
      </radialGradient>

      <linearGradient id={ids.pieceShade} x1="0.12" y1="0" x2="0.85" y2="1">
        <stop offset="0" stopColor="#ffffff" stopOpacity="0.18" />
        <stop offset="0.36" stopColor="#ffffff" stopOpacity="0" />
        <stop offset="0.72" stopColor="#70451a" stopOpacity="0.06" />
        <stop offset="1" stopColor="#5c3814" stopOpacity="0.25" />
      </linearGradient>
    </defs>
  );
}

/* ==========================================================================
 * 主组件
 * ========================================================================== */

export function XiangqiGame({ className = "" }: XiangqiGameProps) {
  const [game, setGame] = useState<GameState>(createInitialState);
  const [selected, setSelected] = useState<Position | null>(null);

  const [mode, setMode] = useState<GameMode>("ai");
  const [difficulty, setDifficulty] = useState<AIDifficulty>("normal");
  const [aiThinking, setAiThinking] = useState(false);
  const [aiStats, setAiStats] = useState<AISearchStats | null>(null);

  const [replayGame, setReplayGame] = useState<GameState | null>(null);
  const [replayId, setReplayId] = useState<GameRecordSummary["id"] | null>(null);

  const [historyRecords, setHistoryRecords] = useState<GameRecordSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<GameRecordSummary["id"] | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"info" | "success" | "error">("info");

  const aiRunIdRef = useRef(0);
  const historyListRef = useRef<HTMLOListElement | null>(null);
  const autoSavedRef = useRef(false);
  const replayRequestIdRef = useRef(0);

  // 防止同页出现多个棋盘时 SVG 渐变 / 滤镜 id 冲突
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const ids: BoardIds = {
    woodSurface: `xq-wood-surface-${uid}`,
    woodSheen: `xq-wood-sheen-${uid}`,
    boardVignette: `xq-board-vignette-${uid}`,
    frameGold: `xq-frame-gold-${uid}`,
    woodGrain: `xq-wood-grain-${uid}`,
    pieceFace: `xq-piece-face-${uid}`,
    pieceShade: `xq-piece-shade-${uid}`,
  };

  const isOver = game.status === "checkmate" || game.status === "stalemate";
  const isAiTurn = mode === "ai" && game.turn === "black";
  const isReplay = replayGame !== null;
  const isBoardLocked = isOver || aiThinking || isAiTurn || isReplay;

  // 棋盘显示实时对局或复盘局面；原对局 game 在复盘期间保持不变
  const displayGame = replayGame ?? game;
  const displayIsOver =
    displayGame.status === "checkmate" || displayGame.status === "stalemate";
  const displayWinner: Side =
    displayGame.winner ?? (displayGame.turn === "red" ? "black" : "red");
  const displaySide: Side = displayIsOver ? displayWinner : displayGame.turn;

  const selectedPiece = selected ? displayGame.board[selected.row][selected.col] : null;

  // 选中棋子后，计算它所有合法落点（已过滤送将、将帅照面等）
  const legalMoves = useMemo(
    () => (selected ? getLegalMovesForPiece(displayGame, selected) : []),
    [displayGame, selected]
  );

  const legalTargetKeys = useMemo(
    () => new Set(legalMoves.map((move) => keyOf(move.to))),
    [legalMoves]
  );

  const lastMove =
    displayGame.history.length > 0
      ? displayGame.history[displayGame.history.length - 1]
      : null;

  const checkedGeneral =
    displayGame.status === "check" || displayGame.status === "checkmate"
      ? findGeneralPosition(displayGame.board, displayGame.turn)
      : null;

  // 棋谱 / 吃子统计
  const redCaptures: Piece[] = [];
  const blackCaptures: Piece[] = [];

  for (const move of displayGame.history) {
    if (!move.captured) continue;
    if (move.piece.side === "red") redCaptures.push(move.captured);
    else blackCaptures.push(move.captured);
  }

  /* ----------------------------- 后端读取 ----------------------------- */

  const loadHistoryList = useCallback(async (): Promise<void> => {
    setHistoryLoading(true);
    setHistoryError(null);

    try {
      const response = await fetch(API_BASE_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error("invalid history response");

      const rawRecords = data as unknown[];
      const records = rawRecords
        .map((item) => normalizeRecordSummary(item))
        .filter((item): item is GameRecordSummary => item !== null);

      setHistoryRecords(records);
    } catch {
      setHistoryError("历史对局加载失败，请确认后端服务是否已启动。");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const saveGameToBackend = useCallback(
    async (gameToSave: GameState, source: "auto" | "manual"): Promise<void> => {
      setIsSaving(true);

      try {
        const response = await fetch(API_BASE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            winner: gameToSave.winner,
            status: gameToSave.status,
            moves: gameToSave.history,
          }),
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        setNoticeTone("success");
        setNotice(
          source === "auto" ? "对局结束，棋谱已自动保存。" : "棋谱保存成功。"
        );

        await loadHistoryList();
      } catch {
        setNoticeTone("error");
        setNotice(
          source === "auto"
            ? "自动保存失败，请检查后端服务。"
            : "保存失败，请检查后端服务。"
        );
      } finally {
        setIsSaving(false);
      }
    },
    [loadHistoryList]
  );

  /* ----------------------------- 副作用 ----------------------------- */

  // 新的一手落下后，让着法列表滚到最底部
  useEffect(() => {
    const list = historyListRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [displayGame.history.length]);

  // 挂载时读取历史对局
  useEffect(() => {
    void loadHistoryList();
  }, [loadHistoryList]);

  // AI 走棋：人机模式、轮到黑方、对局尚未结束且不在复盘时自动触发
  useEffect(() => {
    if (mode !== "ai" || game.turn !== "black" || isOver || isReplay) {
      setAiThinking(false);
      return;
    }

    const runId = aiRunIdRef.current + 1;
    aiRunIdRef.current = runId;
    setAiThinking(true);

    let cancelled = false;
    const isCurrentRun = (): boolean => !cancelled && aiRunIdRef.current === runId;

    const timer = window.setTimeout(() => {
      if (!isCurrentRun()) return;

      try {
        const result = findBestMove(game, difficulty);
        if (!isCurrentRun()) return;

        if (result) {
          const nextGame = applyMove(game, result.move.from, result.move.to);
          if (!isCurrentRun()) return;

          setGame(nextGame);
          setAiStats(result.stats);
        }
      } finally {
        if (isCurrentRun()) setAiThinking(false);
      }
    }, AI_MOVE_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (aiRunIdRef.current === runId) {
        aiRunIdRef.current += 1;
      }
    };
  }, [mode, game, difficulty, isOver, isReplay]);

  // 对局结束自动保存一次；ref 防止重复提交，非终局时重新允许下一次保存
  useEffect(() => {
    if (!isOver) {
      autoSavedRef.current = false;
      return;
    }

    if (autoSavedRef.current) return;

    autoSavedRef.current = true;
    void saveGameToBackend(game, "auto");
  }, [game, isOver, saveGameToBackend]);

  /* ----------------------------- 状态文案 ----------------------------- */

  let statusTone: "normal" | "check" | "over" = "normal";
  let statusEyebrow = "当前行棋";
  let statusTitle = `${SIDE_LABEL[displayGame.turn]}走棋`;
  let statusDetail = "点击己方棋子，再点击棋盘上的落点。";

  const selectedHint = selectedPiece
    ? `已选中${PIECE_NAMES[selectedPiece.side][selectedPiece.type]}，请点击高亮落点。`
    : null;

  if (isReplay) {
    statusTone = displayIsOver
      ? "over"
      : displayGame.status === "check"
        ? "check"
        : "normal";
    statusEyebrow = replayId !== null ? `历史对局 #${replayId}` : "历史对局";
    statusTitle = "复盘中";

    if (displayIsOver) {
      statusDetail = `${SIDE_LABEL[displayWinner]}胜，共 ${displayGame.history.length} 手，棋盘只读。`;
    } else if (displayGame.status === "check") {
      statusDetail = `${SIDE_LABEL[displayGame.turn]}被将军，共 ${displayGame.history.length} 手，棋盘只读。`;
    } else {
      statusDetail = `共 ${displayGame.history.length} 手，棋盘只读，点击“退出复盘”返回当前对局。`;
    }
  } else if (game.status === "checkmate") {
    statusTone = "over";
    statusEyebrow = "对局结束";
    statusTitle = `${SIDE_LABEL[displayWinner]}胜`;
    statusDetail = `${SIDE_LABEL[game.turn]}被将死，无子可解。`;
  } else if (game.status === "stalemate") {
    statusTone = "over";
    statusEyebrow = "对局结束";
    statusTitle = `${SIDE_LABEL[displayWinner]}胜`;
    statusDetail = `${SIDE_LABEL[game.turn]}无子可走，困毙判负。`;
  } else if (mode === "ai") {
    if (isAiTurn) {
      statusTone = game.status === "check" ? "check" : "normal";
      statusEyebrow = "黑方行棋";

      if (aiThinking) {
        statusTitle = "AI 正在思考";
        statusDetail =
          game.status === "check"
            ? "黑方被将军，AI 正在计算应将着法，请稍候…"
            : "AI 正在计算最佳着法，请稍候…";
      } else {
        statusTitle = "黑方走棋（AI）";
        statusDetail =
          game.status === "check" ? "黑方被将军，AI 即将应将，请稍候…" : "AI 即将落子，请稍候…";
      }
    } else {
      statusTone = game.status === "check" ? "check" : "normal";
      statusEyebrow = game.status === "check" ? "注意 · 红方被将军" : "轮到你了";
      statusTitle = "红方走棋（你）";
      statusDetail =
        game.status === "check"
          ? "你被将军，必须应将：走出让己方将/帅不再被将军的棋。"
          : selectedHint ?? "点击己方棋子，再点击棋盘上的落点。";
    }
  } else if (game.status === "check") {
    statusTone = "check";
    statusEyebrow = "注意";
    statusTitle = `${SIDE_LABEL[game.turn]}被将军`;
    statusDetail = "必须应将，不能走出让己方将/帅继续被将军的棋。";
  } else {
    statusEyebrow = "当前行棋";
    statusTitle = `${SIDE_LABEL[game.turn]}走棋`;
    statusDetail = selectedHint ?? "点击己方棋子，再点击棋盘上的落点。";
  }

  /* ----------------------------- 交互 ----------------------------- */

  const handleCellClick = (position: Position): void => {
    if (isBoardLocked) return;

    const clickedPiece = game.board[position.row][position.col];

    if (selected) {
      // 再次点击已选中的棋子：取消选中
      if (selected.row === position.row && selected.col === position.col) {
        setSelected(null);
        return;
      }

      // 点中合法落点：走子 / 吃子
      if (legalTargetKeys.has(keyOf(position))) {
        const nextGame = applyMove(game, selected, position);
        if (nextGame !== game) {
          setGame(nextGame);
          setSelected(null);
        }
        return;
      }

      // 点击另一枚己方棋子：切换选中
      if (clickedPiece && clickedPiece.side === game.turn) {
        setSelected(position);
        return;
      }

      // 点击非法位置：取消选中
      setSelected(null);
      return;
    }

    // 没有选中棋子时，只能选择己方棋子
    if (clickedPiece && clickedPiece.side === game.turn) {
      setSelected(position);
    }
  };

  const handleModeChange = (nextMode: GameMode): void => {
    if (isReplay || nextMode === mode) return;

    // 取消尚未执行的 AI 回调
    aiRunIdRef.current += 1;
    setAiThinking(false);
    setMode(nextMode);
    setSelected(null);
  };

  const handleDifficultyChange = (nextDifficulty: AIDifficulty): void => {
    if (isReplay || nextDifficulty === difficulty) return;

    // 如果 AI 正在等待延迟，切换难度后取消旧任务并重新搜索
    aiRunIdRef.current += 1;
    setAiThinking(false);
    setDifficulty(nextDifficulty);
  };

  const handleUndo = (): void => {
    if (isReplay) return;

    aiRunIdRef.current += 1;
    autoSavedRef.current = false;
    setAiThinking(false);
    setSelected(null);
    setNotice(null);

    setGame((previous) => {
      if (previous.history.length === 0) return previous;

      let nextGame = undoMove(previous);

      // 人机模式下，撤回到黑方行棋时再撤一步，确保回到玩家回合
      if (mode === "ai" && nextGame.turn === "black" && nextGame.history.length > 0) {
        nextGame = undoMove(nextGame);
      }

      return nextGame;
    });
  };

  const handleRestart = (): void => {
    if (isReplay) return;

    aiRunIdRef.current += 1;
    autoSavedRef.current = false;
    setAiThinking(false);
    setAiStats(null);
    setNotice(null);
    setGame(createInitialState());
    setSelected(null);
  };

  const handleSave = (): void => {
    if (isReplay || isSaving) return;
    void saveGameToBackend(game, "manual");
  };

  /* ----------------------------- 复盘 ----------------------------- */

  const handleOpenReplay = async (recordId: GameRecordSummary["id"]): Promise<void> => {
    const requestId = replayRequestIdRef.current + 1;
    replayRequestIdRef.current = requestId;

    setDetailLoadingId(recordId);
    setHistoryError(null);

    try {
      const response = await fetch(
        `${API_BASE_URL}/${encodeURIComponent(String(recordId))}`
      );

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data: unknown = await response.json();
      if (!data || typeof data !== "object") {
        throw new Error("invalid replay response");
      }

      const raw = data as { moves_json?: unknown };
      const moves = parseReplayMoves(raw.moves_json);
      const nextReplayGame = buildReplayState(moves);

      if (replayRequestIdRef.current !== requestId) return;

      // 暂停正在等待的 AI；原对局 game 保持不变，退出复盘后继续
      aiRunIdRef.current += 1;
      setAiThinking(false);
      setSelected(null);
      setReplayGame(nextReplayGame);
      setReplayId(recordId);
    } catch {
      if (replayRequestIdRef.current === requestId) {
        setHistoryError("棋谱读取失败，请稍后重试。");
      }
    } finally {
      if (replayRequestIdRef.current === requestId) {
        setDetailLoadingId(null);
      }
    }
  };

  const handleExitReplay = (): void => {
    replayRequestIdRef.current += 1;
    setDetailLoadingId(null);
    setReplayGame(null);
    setReplayId(null);
    setSelected(null);
  };

  /* ----------------------------- 渲染 ----------------------------- */

  const rootClassName = ["xq-game", className].filter(Boolean).join(" ");
  const historyCountLabel = historyLoading
    ? "加载中…"
    : detailLoadingId !== null
      ? "读取中…"
      : `${historyRecords.length} 局`;

  return (
    <section className={rootClassName} aria-label="中国象棋对局">
      {/* ============================ 棋盘 ============================ */}
      <div className="xq-stage">
        <div className="xq-board">
          <div className="xq-board__surface">
            <svg
              className="xq-board__svg"
              viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
              aria-hidden="true"
              focusable="false"
            >
              <BoardDefs ids={ids} />

              {/* 木面 */}
              <rect
                width={VIEW_WIDTH}
                height={VIEW_HEIGHT}
                rx={20}
                fill={`url(#${ids.woodSurface})`}
              />
              <rect
                width={VIEW_WIDTH}
                height={VIEW_HEIGHT}
                rx={20}
                filter={`url(#${ids.woodGrain})`}
                opacity={0.58}
                style={{ mixBlendMode: "multiply" }}
              />
              <rect
                width={VIEW_WIDTH}
                height={VIEW_HEIGHT}
                rx={20}
                fill={`url(#${ids.woodSheen})`}
                style={{ mixBlendMode: "soft-light" }}
              />
              <rect
                width={VIEW_WIDTH}
                height={VIEW_HEIGHT}
                rx={20}
                fill={`url(#${ids.boardVignette})`}
              />

              {/* 木框与铜钉 */}
              <rect
                x={22}
                y={22}
                width={836}
                height={956}
                rx={18}
                fill="none"
                stroke={`url(#${ids.frameGold})`}
                strokeWidth={1.3}
                opacity={0.55}
              />
              <rect
                x={33}
                y={33}
                width={814}
                height={934}
                rx={13}
                fill="none"
                stroke="#3c2412"
                strokeWidth={2.4}
                opacity={0.42}
              />
              <rect
                x={45}
                y={45}
                width={790}
                height={910}
                rx={8}
                fill="none"
                stroke="#ffe0a8"
                strokeWidth={1}
                opacity={0.14}
              />
              {FRAME_PINS.map(([cx, cy]) => (
                <circle
                  key={`${cx}-${cy}`}
                  className="xq-board-pin"
                  cx={cx}
                  cy={cy}
                  r={4.4}
                />
              ))}

              {/* 明暗两层线：浅色副本下移，形成凹刻效果 */}
              <g
                className="xq-board-lines xq-board-lines--light"
                transform="translate(0 1.2)"
                opacity={0.85}
              >
                <GridGeometry />
              </g>
              <g className="xq-board-lines">
                <GridGeometry />
              </g>
              <PositionMarks />

              {/* 楚河汉界 */}
              <text
                x={xOf(4) - 166}
                y={RIVER_CENTER + 22}
                textAnchor="middle"
                className="xq-river-text"
              >
                楚河
              </text>
              <text
                x={xOf(4) + 166}
                y={RIVER_CENTER + 22}
                textAnchor="middle"
                className="xq-river-text"
              >
                漢界
              </text>
              <g transform={`translate(${xOf(4)} ${RIVER_CENTER}) rotate(-4)`}>
                <circle
                  r={22}
                  fill="#9d2b1e"
                  stroke="rgba(64,14,8,.5)"
                  strokeWidth={1.2}
                />
                <circle r={17} className="xq-river-seal-ring" />
                <text y={8.2} textAnchor="middle" className="xq-river-seal-text">
                  弈
                </text>
              </g>

              {/* 棋子 */}
              {displayGame.board.map((rowPieces, row) =>
                rowPieces.map((piece, col) =>
                  piece ? (
                    <PieceGraphic
                      key={piece.id}
                      piece={piece}
                      row={row}
                      col={col}
                      faceId={ids.pieceFace}
                      shadeId={ids.pieceShade}
                    />
                  ) : null
                )
              )}

              {/* 标记层：上一步、选中、将军提示、合法落点 */}
              <g className="xq-markers">
                {lastMove && (
                  <>
                    <circle
                      className="xq-marker xq-marker--last-from"
                      cx={xOf(lastMove.from.col)}
                      cy={yOf(lastMove.from.row)}
                      r={7}
                    />
                    <circle
                      className="xq-marker xq-marker--last-to"
                      cx={xOf(lastMove.to.col)}
                      cy={yOf(lastMove.to.row)}
                      r={40}
                    />
                  </>
                )}

                {selected && (
                  <circle
                    className="xq-marker xq-marker--selected"
                    cx={xOf(selected.col)}
                    cy={yOf(selected.row)}
                    r={41}
                  />
                )}

                {checkedGeneral && (
                  <circle
                    className="xq-marker xq-marker--check"
                    cx={xOf(checkedGeneral.col)}
                    cy={yOf(checkedGeneral.row)}
                    r={42}
                  />
                )}

                {legalMoves.map((move) => {
                  const target = displayGame.board[move.to.row][move.to.col];
                  const cx = xOf(move.to.col);
                  const cy = yOf(move.to.row);

                  return target ? (
                    <circle
                      key={`capture-${keyOf(move.to)}`}
                      className="xq-marker xq-marker--capture"
                      cx={cx}
                      cy={cy}
                      r={41}
                    />
                  ) : (
                    <circle
                      key={`move-${keyOf(move.to)}`}
                      className="xq-marker xq-marker--move"
                      cx={cx}
                      cy={cy}
                      r={7.5}
                    />
                  );
                })}
              </g>
            </svg>

            {/* 9×10 点击层：透明按钮，落在交点上 */}
            <div
              className="xq-board__grid"
              style={GRID_STYLE}
              role="group"
              aria-label="棋盘落点"
            >
              {ALL_CELLS.map((position) => {
                const { row, col } = position;
                const piece = displayGame.board[row][col];
                const isSelected =
                  selected !== null && selected.row === row && selected.col === col;
                const isLegalTarget = legalTargetKeys.has(keyOf(position));

                let label = `第${row + 1}行第${col + 1}列，`;
                label += piece
                  ? `${SIDE_LABEL[piece.side]}${PIECE_NAMES[piece.side][piece.type]}，${coordinateOf(position)}`
                  : "空位";

                if (isSelected) label += "，已选中";
                if (isLegalTarget) label += piece ? "，可以吃子" : "，可以落子";

                return (
                  <button
                    key={keyOf(position)}
                    type="button"
                    className="xq-cell"
                    data-row={row}
                    data-col={col}
                    aria-label={label}
                    aria-pressed={isSelected || undefined}
                    disabled={isBoardLocked}
                    onClick={() => handleCellClick(position)}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* ============================ 侧栏 ============================ */}
      <aside className="xq-panel" aria-label="对局信息">
        <header className="xq-header">
          <p className="xq-kicker">中国象棋 · 对局</p>
          <h2 className="xq-title">
            楚河<span>汉界</span>
          </h2>
          <p className="xq-lead">点击棋子选择，再点击落点完成走子。</p>
        </header>

        <div className="xq-controls">
          <div className="xq-seg" role="group" aria-label="对战模式">
            <button
              type="button"
              className={`xq-seg__btn${mode === "ai" ? " is-active" : ""}`}
              aria-pressed={mode === "ai"}
              disabled={isReplay}
              onClick={() => handleModeChange("ai")}
            >
              人机对战
            </button>
            <button
              type="button"
              className={`xq-seg__btn${mode === "pvp" ? " is-active" : ""}`}
              aria-pressed={mode === "pvp"}
              disabled={isReplay}
              onClick={() => handleModeChange("pvp")}
            >
              双人对弈
            </button>
          </div>

          {mode === "ai" && (
            <div className="xq-seg" role="group" aria-label="AI 难度">
              {DIFFICULTY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`xq-seg__btn${difficulty === option.value ? " is-active" : ""}`}
                  aria-pressed={difficulty === option.value}
                  disabled={isReplay}
                  onClick={() => handleDifficultyChange(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}

          {mode === "ai" && aiStats && (
            <div className="xq-ai-meta" aria-label="AI 搜索信息">
              <span>{aiStats.label}</span>
              <span>深度 {aiStats.depth}</span>
              <span>节点 {aiStats.nodes}</span>
              <span>剪枝 {aiStats.pruned}</span>
              <span>{aiStats.elapsedMs} ms</span>
            </div>
          )}
        </div>

        {replayGame && (
          <div className="xq-replay-bar" role="status">
            <span>
              复盘中{replayId !== null ? ` · 对局 #${replayId}` : ""}
            </span>
            <button type="button" onClick={handleExitReplay}>
              退出复盘
            </button>
          </div>
        )}

        <div className={`xq-status xq-status--${statusTone}`} role="status" aria-live="polite">
          <div className="xq-status__main">
            <div className={`xq-turn xq-turn--${displaySide}`} aria-hidden="true">
              {PIECE_NAMES[displaySide].general}
            </div>
            <div className="xq-status__copy">
              <span className="xq-status__eyebrow">{statusEyebrow}</span>
              <strong className="xq-status__title">
                <span
                  className={`xq-status__dot xq-status__dot--${displaySide}`}
                  aria-hidden="true"
                />
                {statusTitle}
              </strong>
            </div>
            <span className="xq-status__count">{displayGame.history.length} 手</span>
          </div>
          <p className="xq-status__detail">{statusDetail}</p>
        </div>

        <div className="xq-actions">
          <button
            type="button"
            className="xq-btn xq-btn--ghost"
            onClick={handleUndo}
            disabled={isReplay || game.history.length === 0}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M9 7H4V2" />
              <path d="M4 7a8.5 8.5 0 0 1 1.8 8.1" />
            </svg>
            <span>悔棋</span>
          </button>

          <button
            type="button"
            className="xq-btn xq-btn--primary"
            onClick={handleRestart}
            disabled={isReplay}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M3.5 12a8.5 8.5 0 1 0 2.8-6.3" />
              <path d="M3.5 4.5v5h5" />
            </svg>
            <span>重新开始</span>
          </button>

          <button
            type="button"
            className="xq-btn xq-btn--ghost"
            onClick={handleSave}
            disabled={isReplay || isSaving}
            style={{ gridColumn: "1 / -1" }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 3v12" />
              <path d="M7 10l5 5 5-5" />
              <path d="M4 20h16" />
            </svg>
            <span>{isSaving ? "保存中…" : "保存棋谱"}</span>
          </button>
        </div>

        {notice && (
          <p
            className="xq-history__note"
            role="status"
            style={{
              color:
                noticeTone === "error"
                  ? "#e39a83"
                  : noticeTone === "success"
                    ? "#e0bd84"
                    : undefined,
            }}
          >
            {notice}
          </p>
        )}

        <div className="xq-captured" aria-label="双方吃子">
          <div className="xq-captured__group">
            <span className="xq-captured__label">红方已吃</span>
            <div className="xq-chips">
              {redCaptures.length === 0 ? (
                <span className="xq-empty">—</span>
              ) : (
                redCaptures.map((piece) => (
                  <span
                    key={piece.id}
                    className={`xq-chip xq-chip--${piece.side}`}
                    title={`${SIDE_LABEL[piece.side]}${PIECE_NAMES[piece.side][piece.type]}`}
                  >
                    {PIECE_NAMES[piece.side][piece.type]}
                  </span>
                ))
              )}
            </div>
          </div>

          <div className="xq-captured__group">
            <span className="xq-captured__label">黑方已吃</span>
            <div className="xq-chips">
              {blackCaptures.length === 0 ? (
                <span className="xq-empty">—</span>
              ) : (
                blackCaptures.map((piece) => (
                  <span
                    key={piece.id}
                    className={`xq-chip xq-chip--${piece.side}`}
                    title={`${SIDE_LABEL[piece.side]}${PIECE_NAMES[piece.side][piece.type]}`}
                  >
                    {PIECE_NAMES[piece.side][piece.type]}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="xq-history">
          <div className="xq-history__head">
            <h3 className="xq-history__title">着法记录</h3>
            <span className="xq-history__count">{displayGame.history.length} 手</span>
          </div>
          <p className="xq-history__note">a–i 自左向右 · 1–10 自红方底线向上</p>

          {displayGame.history.length === 0 ? (
            <p className="xq-history__empty">尚未落子，红方先行。</p>
          ) : (
            <ol className="xq-history__list" ref={historyListRef}>
              {displayGame.history.map((move, index) => (
                <li key={`${move.piece.id}-${index}`} className="xq-history__item">
                  <span className="xq-history__index">{index + 1}.</span>
                  <span className={`xq-history__side xq-history__side--${move.piece.side}`}>
                    {SIDE_SHORT[move.piece.side]}
                  </span>
                  <span className={`xq-history__piece xq-history__piece--${move.piece.side}`}>
                    {PIECE_NAMES[move.piece.side][move.piece.type]}
                  </span>
                  <span className="xq-history__route">
                    {coordinateOf(move.from)} → {coordinateOf(move.to)}
                  </span>
                  {move.captured && (
                    <span className="xq-history__capture">
                      吃 {PIECE_NAMES[move.captured.side][move.captured.type]}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>

        <section className="xq-history xq-history-games" aria-label="历史对局">
          <div className="xq-history__head">
            <h3 className="xq-history__title">历史对局</h3>
            <span className="xq-history__count">{historyCountLabel}</span>
          </div>
          <p className="xq-history__note">点击任意对局可进入复盘</p>

          {historyLoading && historyRecords.length === 0 && (
            <p className="xq-history__empty">历史对局加载中…</p>
          )}

          {historyError && (
            <p
              className="xq-history__empty"
              role="alert"
              style={{ color: "#e39a83" }}
            >
              {historyError}
            </p>
          )}

          {!historyLoading && historyRecords.length === 0 && !historyError && (
            <p className="xq-history__empty">暂无历史对局。</p>
          )}

          {historyRecords.length > 0 && (
            <div className="xq-history__list">
              {historyRecords.map((record) => (
                <button
                  key={String(record.id)}
                  type="button"
                  aria-current={replayId === record.id ? "true" : undefined}
                  disabled={detailLoadingId === record.id}
                  onClick={() => void handleOpenReplay(record.id)}
                >
                  <span className="xq-history__index">#{record.id}</span>
                  <span
                    className="xq-history__side"
                    style={{
                      color:
                        record.winner === "red"
                          ? "#dd8a72"
                          : record.winner === "black"
                            ? "#bdb19d"
                            : undefined,
                    }}
                  >
                    {winnerText(record.winner)}
                  </span>
                  <span className="xq-history__route">{record.move_count} 手</span>
                  <span className="xq-history__capture">
                    {formatRecordTime(record.created_at)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </aside>
    </section>
  );
}

export default XiangqiGame;

