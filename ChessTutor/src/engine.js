"use strict";

/**
 * Обёртка над Stockfish.js (WASM, однопоточная сборка "lite-single").
 * Говорит с движком по протоколу UCI и сериализует запросы через очередь,
 * чтобы не смешивать ответы разных анализов.
 */

const stockfish = require("stockfish");
const fs = require("fs");
const path = require("path");

const MATE = 100000; // условное значение «мат» в сантипешках

const ENGINE_FILE = "stockfish-19-lite-single.js";

/**
 * Надёжно находим файл движка на диске (для окружений с бандлингом, напр. Netlify Functions),
 * где внутренний поиск stockfish.js по __dirname может не сработать.
 * Возвращает абсолютный путь или null.
 */
function resolveEnginePath() {
  const candidates = [];
  try {
    const pkg = require.resolve("stockfish/package.json");
    candidates.push(path.join(path.dirname(pkg), "bin", ENGINE_FILE));
  } catch (e) { /* ignore */ }
  candidates.push(path.join(process.cwd(), "node_modules", "stockfish", "bin", ENGINE_FILE));
  // поиск вверх от __dirname
  let d = __dirname;
  for (let i = 0; i < 8; i++) {
    candidates.push(path.join(d, "node_modules", "stockfish", "bin", ENGINE_FILE));
    const parent = path.dirname(d);
    if (parent === d) break;
    d = parent;
  }
  // рядом с __dirname (случай скопированного бандла)
  candidates.push(path.join(__dirname, "bin", ENGINE_FILE));
  candidates.push(path.join(__dirname, ENGINE_FILE));
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ }
  }
  return null;
}

/** Приводит оценку UCI к сантипешкам со стороны игрока, которому ходить. */
function scoreToCp(scoreCp, scoreMate) {
  if (scoreMate !== null && scoreMate !== undefined) {
    if (scoreMate === 0) return -MATE; // ходящему поставлен мат
    const sign = scoreMate > 0 ? 1 : -1;
    return sign * (MATE - Math.abs(scoreMate));
  }
  return scoreCp || 0;
}

class StockfishEngine {
  constructor(engineKeyword = "lite-single") {
    this.handlers = [];
    const explicitPath = resolveEnginePath();
    this.engine = stockfish(explicitPath || engineKeyword, (line) => {
      // отправляем строку всем подписчикам
      for (const h of this.handlers.slice()) h(line);
    });
    this.queue = Promise.resolve();
  }

  send(cmd) {
    this.engine.processCommand(cmd);
  }

  once(predicate, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let timer = null;
      const h = (line) => {
        if (predicate(line)) {
          remove();
          if (timer) clearTimeout(timer);
          resolve(line);
        }
      };
      const remove = () => {
        this.handlers = this.handlers.filter((x) => x !== h);
      };
      this.handlers.push(h);
      timer = setTimeout(() => {
        remove();
        reject(new Error("Таймаут ответа движка"));
      }, timeoutMs);
    });
  }

  async init() {
    // регистрируем ожидание ДО отправки команды, чтобы не пропустить ответ
    const uciokPromise = this.once((l) => l.trim() === "uciok");
    this.send("uci");
    await uciokPromise;

    this.send("setoption name Threads value 1");
    this.send("setoption name Hash value 64");

    const readyokPromise = this.once((l) => l.trim() === "readyok");
    this.send("isready");
    await readyokPromise;
  }

  /**
   * Анализирует позицию.
   * @param {string} fen
   * @param {number} depth
   * @param {boolean} terminal  true, если у позиции нет легальных ходов
   * @param {string} terminalKind "checkmate" | "draw"
   * @returns {Promise<{bestmove:?string, scoreCp:?number, scoreMate:?number, pv:string[], scoreCpSideToMove:number}>}
   */
  async analyzePosition(fen, depth = 14, terminal = false, terminalKind = null) {
    // Сериализация: выполняем по одному анализу за раз.
    const run = async () => {
      if (terminal) {
        if (terminalKind === "checkmate") {
          // ходящему поставлен мат
          return { bestmove: null, scoreCp: null, scoreMate: 0, pv: [], scoreCpSideToMove: scoreToCp(null, 0) };
        }
        return { bestmove: null, scoreCp: 0, scoreMate: null, pv: [], scoreCpSideToMove: 0 };
      }

      let scoreCp = null;
      let scoreMate = null;
      let pv = [];

      const infoHandler = (line) => {
        if (!line.startsWith("info")) return;
        if (!line.includes(" score ")) return;
        if (line.includes("lowerbound") || line.includes("upperbound")) return;
        // игнорируем info-строки про currmove и т.п. без pv-оценки глубины
        const depthMatch = line.match(/\bdepth (\d+)/);
        const scoreCpMatch = line.match(/score cp (-?\d+)/);
        const scoreMateMatch = line.match(/score mate (-?\d+)/);
        const pvMatch = line.match(/ pv (.+)$/);
        if (scoreCpMatch) {
          scoreCp = parseInt(scoreCpMatch[1], 10);
          scoreMate = null;
        } else if (scoreMateMatch) {
          scoreMate = parseInt(scoreMateMatch[1], 10);
          scoreCp = null;
        } else {
          return;
        }
        if (pvMatch) pv = pvMatch[1].trim().split(/\s+/);
        void depthMatch;
      };

      this.handlers.push(infoHandler);
      const bestmovePromise = this.once((l) => l.startsWith("bestmove"), 30000);
      this.send("position fen " + fen);
      this.send("go depth " + depth);
      let bestLine;
      try {
        bestLine = await bestmovePromise;
      } finally {
        this.handlers = this.handlers.filter((h) => h !== infoHandler);
      }

      const m = bestLine.match(/bestmove (\S+)/);
      let bestmove = m ? m[1] : null;
      if (bestmove === "(none)") bestmove = null;

      return {
        bestmove,
        scoreCp,
        scoreMate,
        pv,
        scoreCpSideToMove: scoreToCp(scoreCp, scoreMate),
      };
    };

    const result = this.queue.then(run, run);
    // не даём очереди «зависнуть» на ошибке
    this.queue = result.catch(() => {});
    return result;
  }

  terminate() {
    try {
      this.engine.terminate();
    } catch (e) {
      /* ignore */
    }
  }
}

module.exports = { StockfishEngine, scoreToCp, MATE };
