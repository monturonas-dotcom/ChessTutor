"use strict";

/**
 * Разбор партии: поиск ошибок, классификация, объяснения, оценка, план обучения.
 * Использует chess.js для легальности ходов и Stockfish для оценки.
 */

const { Chess } = require("chess.js");
const { scoreToCp, MATE } = require("./engine");

const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_NAME_RU = { p: "пешка", n: "конь", b: "слон", r: "ладья", q: "ферзь", k: "король" };

// Пороги классификации в сантипешках (потеря относительно лучшего хода).
const THRESHOLDS = { inaccuracy: 50, mistake: 100, blunder: 300 };

const CLASS_LABEL_RU = {
  best: "Лучший ход",
  good: "Хороший ход",
  inaccuracy: "Неточность",
  mistake: "Ошибка",
  blunder: "Грубая ошибка",
};

function classify(loss, playedBest) {
  if (playedBest) return "best";
  if (loss <= 25) return "good";
  if (loss < THRESHOLDS.inaccuracy) return "good";
  if (loss < THRESHOLDS.mistake) return "inaccuracy";
  if (loss < THRESHOLDS.blunder) return "mistake";
  return "blunder";
}

function materialBalance(chess, color) {
  // материал для `color` минус материал соперника, в пешках
  let score = 0;
  const board = chess.board();
  for (const row of board) {
    for (const sq of row) {
      if (!sq) continue;
      const v = PIECE_VALUE[sq.type] || 0;
      score += sq.color === color ? v : -v;
    }
  }
  return score;
}

function phaseOf(fullmoveNumber, materialTotal, ply) {
  // грубая оценка фазы
  if (fullmoveNumber <= 10) return "opening";
  if (materialTotal <= 14) return "endgame";
  return "middlegame";
}

function totalMaterial(chess) {
  let t = 0;
  for (const row of chess.board()) for (const sq of row) if (sq) t += PIECE_VALUE[sq.type] || 0;
  return t;
}

/** Конвертирует последовательность UCI-ходов (pv) в SAN от позиции fen. */
function pvToSan(fen, uciMoves, maxPlies = 6) {
  const out = [];
  const tmp = new Chess();
  try {
    tmp.load(fen);
  } catch (e) {
    return out;
  }
  for (const u of uciMoves.slice(0, maxPlies)) {
    if (!u || u.length < 4) break;
    const from = u.slice(0, 2);
    const to = u.slice(2, 4);
    const promotion = u.length > 4 ? u.slice(4, 5) : undefined;
    let mv;
    try {
      mv = tmp.move({ from, to, promotion });
    } catch (e) {
      mv = null;
    }
    if (!mv) break;
    out.push(mv.san);
  }
  return out;
}

function uciOf(move) {
  return move.from + move.to + (move.promotion ? move.promotion : "");
}

/** Проверяет, оставил ли ход свою фигуру под боем (можно взять). */
function leavesPieceEnPrise(fenAfter, movedTo, moverColor) {
  const tmp = new Chess();
  try {
    tmp.load(fenAfter);
  } catch (e) {
    return false;
  }
  // ходящий сейчас — соперник; смотрим, есть ли у него взятие на movedTo
  const oppMoves = tmp.moves({ verbose: true });
  for (const m of oppMoves) {
    if (m.to === movedTo && m.captured) {
      // можно забрать фигуру, которой только что походили
      return true;
    }
  }
  void moverColor;
  return false;
}

/** Строит текстовое объяснение ошибки/хода на русском. */
function explainMove(ctx) {
  const {
    classification,
    moverIsWhite,
    playedSan,
    bestSan,
    evalBeforeCp,
    evalAfterCp,
    mateBefore, // mate (сторона ходящего) до хода
    mateAfterOpp, // mate соперника после хода
    missedMate,
    allowsMate,
    hanging,
    lossCp,
    bestPvSan,
    pieceName,
    isCapture,
    gaveCheck,
  } = ctx;

  const me = moverIsWhite ? "Белые" : "Чёрные";
  void me;

  if (classification === "best") {
    let s = `Ход ${playedSan} — лучший по мнению движка.`;
    if (gaveCheck) s += " Даёт шах.";
    if (isCapture) s += " Берёт фигуру.";
    if (mateBefore) s += ` И даже ведёт к мату.`;
    return s;
  }

  const parts = [];

  // классификация + числовое изменение оценки
  const label = CLASS_LABEL_RU[classification] || classification;
  const before = formatEval(evalBeforeCp);
  const after = formatEval(evalAfterCp);
  parts.push(`${label}. Оценка для тебя меняется с ${before} на ${after} (потеря ~${(lossCp / 100).toFixed(1)} пешки).`);

  // конкретные мотивы
  if (missedMate) parts.push("Можно было поставить форсированный мат, а ход его упускает.");
  if (allowsMate) parts.push("После этого хода соперник получает форсированный мат.");
  if (hanging) parts.push(`Ты оставляешь ${pieceName} под боем — её можно взять.`);
  void mateAfterOpp;

  // лучший ход
  if (bestSan && bestSan !== playedSan) {
    parts.push(`Движок предлагает ${bestSan}.`);
    if (bestPvSan && bestPvSan.length) {
      parts.push(`Идея: ${bestPvSan.join(" ")}.`);
    }
  }

  return parts.join(" ");
}

function formatEval(cp) {
  if (cp === null || cp === undefined) return "?";
  if (cp >= MATE - 1000) return "мат";
  if (cp <= -(MATE - 1000)) return "мат против тебя";
  const pawns = (cp / 100).toFixed(1);
  return (cp > 0 ? "+" : "") + pawns;
}

/**
 * Разбирает PGN.
 * @param {string} pgn
 * @param {object} opts { username?:string, depth?:number, engine }
 */
async function analyzeGame(pgn, opts) {
  const depth = opts.depth || 14;
  const engine = opts.engine;
  const username = (opts.username || "").trim();

  const loaded = new Chess();
  try {
    loaded.loadPgn(pgn);
  } catch (e) {
    throw new Error("Не удалось разобрать PGN: " + e.message);
  }

  const headers = loaded.header() || {};
  const sanList = loaded.history(); // SAN-ходы
  if (!sanList.length) throw new Error("В партии нет ходов");

  const whiteName = headers.White || "";
  const blackName = headers.Black || "";
  const white = headers.White || "Белые";
  const black = headers.Black || "Чёрные";

  // определяем, какой цвет — «мой»
  let myColor = null; // 'w' | 'b'
  if (username) {
    if (white.toLowerCase() === username.toLowerCase()) myColor = "w";
    else if (black.toLowerCase() === username.toLowerCase()) myColor = "b";
  }

  // стартовая позиция
  let startFen = null;
  const fenHeader = headers.FEN || headers.Fen || headers.fen;
  if (fenHeader) startFen = fenHeader;

  // replay и сбор позиций
  const replay = new Chess(startFen || undefined);
  const fens = [replay.fen()];
  const moves = []; // verbose move info + fenBefore/fenAfter
  let fullmoveNumber = replay.fullMoveNumber ? replay.fullMoveNumber() : 1;

  for (const san of sanList) {
    const fenBefore = replay.fen();
    const fullBefore = typeof replay.fullMoveNumber === "function" ? replay.fullMoveNumber() : fullmoveNumber;
    let mv;
    try {
      mv = replay.move(san);
    } catch (e) {
      mv = null;
    }
    if (!mv) break; // не должно случаться после loadPgn
    const fenAfter = replay.fen();
    moves.push({ ...mv, san, fenBefore, fenAfter, fullBefore });
    fens.push(fenAfter);
    fullmoveNumber = fullBefore + (mv.color === "b" ? 1 : 0);
  }

  // анализ каждой позиции один раз (fens.length = moves+1)
  const evals = [];
  for (const fen of fens) {
    const tmp = new Chess();
    tmp.load(fen);
    const noMoves = tmp.moves().length === 0;
    let terminalKind = null;
    if (noMoves) terminalKind = tmp.isCheckmate() ? "checkmate" : "draw";
    const res = await engine.analyzePosition(fen, depth, noMoves, terminalKind);
    evals.push(res);
  }

  // построение отчёта по ходам
  const moveReports = [];
  const stats = {
    w: emptyStats(),
    b: emptyStats(),
  };

  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    const before = evals[i];
    const after = evals[i + 1];
    const mover = mv.color; // 'w'|'b'

    const evalBeforeCp = before.scoreCpSideToMove; // для ходящего
    const evalAfterCp = -after.scoreCpSideToMove; // для ходящего после его хода
    const bestEvalCp = before.scoreCpSideToMove; // лучший ход движка даёт эту оценку
    const lossCp = Math.max(0, bestEvalCp - evalAfterCp);

    const playedBest =
      before.bestmove && uciOf(mv) === before.bestmove ? true : false;
    const classification = classify(lossCp, playedBest);

    // мат
    const mateBefore = before.scoreMate !== null && before.scoreMate !== undefined && before.scoreMate > 0;
    const allowsMate = after.scoreMate !== null && after.scoreMate !== undefined && after.scoreMate > 0; // соперник ходит и имеет мат
    // был мат, но не довёл (и не поставил мат другим ходом; scoreMate===0 у соперника = ему поставили мат)
    const deliveredMate = after.scoreMate === 0;
    const missedMate = mateBefore && !playedBest && !deliveredMate;

    // hanging: оставил фигуру под боем
    const hanging = leavesPieceEnPrise(mv.fenAfter, mv.to, mover);

    // лучший ход в SAN
    let bestSan = null;
    if (before.bestmove) {
      const tmp = new Chess();
      tmp.load(mv.fenBefore);
      try {
        const bm = tmp.move({
          from: before.bestmove.slice(0, 2),
          to: before.bestmove.slice(2, 4),
          promotion: before.bestmove.length > 4 ? before.bestmove.slice(4, 5) : undefined,
        });
        bestSan = bm ? bm.san : null;
      } catch (e) {
        bestSan = null;
      }
    }
    const bestPvSan = pvToSan(mv.fenBefore, before.pv || [], 6);

    // фаза
    const tmpBefore = new Chess();
    tmpBefore.load(mv.fenBefore);
    const phase = phaseOf(mv.fullBefore || 1, totalMaterial(tmpBefore), i);

    const pieceName = PIECE_NAME_RU[mv.piece] || "фигура";

    const explanation = explainMove({
      classification,
      moverIsWhite: mover === "w",
      playedSan: mv.san,
      bestSan,
      evalBeforeCp,
      evalAfterCp,
      mateBefore,
      mateAfterOpp: allowsMate,
      missedMate,
      allowsMate,
      hanging,
      lossCp,
      bestPvSan,
      pieceName,
      isCapture: !!mv.captured,
      gaveCheck: mv.san.includes("+") || mv.san.includes("#"),
    });

    // eval from white perspective after move, for UI
    const sideToMoveAfter = mover === "w" ? "b" : "w";
    const evalWhiteCp = sideToMoveAfter === "w" ? after.scoreCpSideToMove : -after.scoreCpSideToMove;

    const report = {
      ply: i,
      moveNumber: mv.fullBefore,
      color: mover,
      mine: myColor ? mover === myColor : null,
      san: mv.san,
      uci: uciOf(mv),
      from: mv.from,
      to: mv.to,
      piece: mv.piece,
      captured: mv.captured || null,
      promotion: mv.promotion || null,
      fenBefore: mv.fenBefore,
      fenAfter: mv.fenAfter,
      evalBeforeCp,
      evalAfterCp,
      evalWhiteCp,
      lossCp,
      classification,
      classificationLabel: CLASS_LABEL_RU[classification],
      playedBest,
      bestmoveUci: before.bestmove || null,
      bestSan,
      bestPvSan,
      missedMate,
      allowsMate,
      hanging,
      phase,
      explanation,
    };

    moveReports.push(report);

    // статистика
    const st = stats[mover];
    st.moves += 1;
    st.lossSum += lossCp;
    st[classification] += 1;
    if (missedMate) st.missedMate += 1;
    if (hanging) st.hanging += 1;
    if (phase === "opening" && (classification === "mistake" || classification === "blunder")) st.openingErrors += 1;
    if (phase === "middlegame" && (classification === "mistake" || classification === "blunder")) st.middlegameErrors += 1;
    if (phase === "endgame" && (classification === "mistake" || classification === "blunder")) st.endgameErrors += 1;
  }

  finalizeStats(stats.w);
  finalizeStats(stats.b);

  const myStats = myColor ? stats[myColor] : null;
  const studyPlan = myStats ? buildStudyPlan(myStats, { username, myColor }) : null;

  return {
    headers: {
      white, black,
      whiteElo: headers.WhiteElo || null,
      blackElo: headers.BlackElo || null,
      result: headers.Result || null,
      event: headers.Event || null,
      date: headers.Date || headers.UTCDate || null,
      opening: headers.Opening || null,
      eco: headers.ECO || null,
      timeControl: headers.TimeControl || null,
    },
    whiteName, blackName,
    myColor,
    username: username || null,
    totalPlies: moves.length,
    stats,
    moves: moveReports,
    studyPlan,
    engineDepth: depth,
  };
}

function emptyStats() {
  return {
    moves: 0, lossSum: 0,
    best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0,
    missedMate: 0, hanging: 0,
    openingErrors: 0, middlegameErrors: 0, endgameErrors: 0,
    avgLossCp: 0, accuracy: 100,
  };
}

function finalizeStats(st) {
  st.avgLossCp = st.moves ? Math.round(st.lossSum / st.moves) : 0;
  // грубая оценка точности (не официальная формула Chess.com), 0..100
  const perMove = st.moves ? st.lossSum / st.moves : 0;
  st.accuracy = Math.max(0, Math.min(100, Math.round(100 - perMove / 3)));
  return st;
}

/** Формирует персональную программу обучения на русском. */
function buildStudyPlan(st, ctx) {
  const recommendations = [];

  const totalErrors = st.mistake + st.blunder;
  const totalAll = st.mistake + st.blunder + st.inaccuracy;

  // тактика
  if (st.blunder + st.missedMate + st.hanging > 0) {
    recommendations.push({
      area: "Тактика",
      why: `Грубых ошибок: ${st.blunder}, упущенных матов: ${st.missedMate}, фигур оставлено под боем: ${st.hanging}.`,
      action: "Каждый день 10–15 минут тактических задач (начни с распознавания взятий и матовых узоров). Перед каждым своим ходом спрашивай себя: «что может соперник взять или атаковать?»",
      practice: "Тактические задачи + разбор собственных блундеров",
    });
  }

  // дебют
  if (st.openingErrors > 0) {
    recommendations.push({
      area: "Дебют",
      why: `Ошибок/неточностей в дебюте: ${st.openingErrors}.`,
      action: "Собери простой репертуар (1 дебют за белых + 1–2 за чёрных) и выучи первые 8–10 ходов. Развивай фигуры, безопасность короля, не трать ходы на одну фигуру.",
      practice: "Дебютный тренажёр (раздел «Дебюты и гамбиты»)",
    });
  }

  // миттельшпиль
  if (st.middlegameErrors > 0) {
    recommendations.push({
      area: "Миттельшпиль",
      why: `Ошибок в миттельшпиле: ${st.middlegameErrors}.`,
      action: "Учись выбирать план: атаковать слабости, улучшать худшую фигуру, создавать угрозы. Разбирай партии мастеров того же дебюта.",
      practice: "Разбор партий + стратегические упражнения",
    });
  }

  // эндшпиль
  if (st.endgameErrors > 0) {
    recommendations.push({
      area: "Эндшпиль",
      why: `Ошибок в эндшпиле: ${st.endgameErrors}.`,
      action: "Изучи базовые эндшпили: король+ферзь против короля, две ладьи, пешечные окончания, правило квадрата, оппозиция.",
      practice: "Эндшпильные таблицы/упражнения",
    });
  }

  // если ошибок мало
  if (recommendations.length === 0) {
    recommendations.push({
      area: "Поддержание формы",
      why: "Явных системных слабостей в этой партии не найдено.",
      action: "Поднимай сложность: играй с более сильными соперниками, учи один новый дебют или гамбит в неделю, решай сложные задачи.",
      practice: "Игра + теория + задачи",
    });
  }

  // недельный план
  const weekly = [
    "Пн: 15 мин тактики + 1 разобранная своя партия",
    "Вт: 15 мин дебютный тренажёр",
    "Ср: 15 мин тактики + разбор ошибок",
    "Чт: сыграть 1–2 партии",
    "Пт: 15 мин эндшпиль/стратегия",
    "Сб: разобрать свои партии за неделю",
    "Вс: отдых или лёгкие задачи",
  ];

  return {
    summary:
      `Точность (грубая оценка): ${st.accuracy}%. ` +
      `Всего твоих ходов: ${st.moves}. ` +
      `Лучших/хороших: ${st.best + st.good}, неточностей: ${st.inaccuracy}, ошибок: ${st.mistake}, грубых: ${st.blunder}. ` +
      `Средняя потеря: ${(st.avgLossCp / 100).toFixed(1)} пешки за ход.` +
      (totalAll ? `` : ``),
    recommendations,
    weeklyPlan: weekly,
    focusAreas: recommendations.map((r) => r.area),
    _totals: { totalErrors, totalAll },
    _ctx: ctx || {},
  };
}

module.exports = { analyzeGame, CLASS_LABEL_RU, THRESHOLDS };
