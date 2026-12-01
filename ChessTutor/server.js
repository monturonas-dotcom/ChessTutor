"use strict";

// подключаем ПЕРВЫМ, чтобы сохранить нативный fetch до загрузки stockfish
require("./src/fetch-native");

const path = require("path");
const express = require("express");

const { StockfishEngine } = require("./src/engine");
const { analyzeGame } = require("./src/analyze");
const chesscom = require("./src/chesscom");
const { OPENINGS, KIND_LABEL_RU } = require("./src/openings");

const PORT = process.env.PORT || 3000;
const DEFAULT_DEPTH = parseInt(process.env.ANALYSIS_DEPTH || "14", 10);

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

// один общий движок на сервер
const engine = new StockfishEngine("lite-single");
let engineReady = null;

async function getEngine() {
  if (!engineReady) {
    engineReady = engine.init().catch((e) => { engineReady = null; throw e; });
  }
  await engineReady;
  return engine;
}

app.get("/api/health", async (req, res) => {
  try {
    await getEngine();
    res.json({ ok: true, engine: "Stockfish.js lite-single", ready: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

// Импорт партий с Chess.com
app.post("/api/import/chesscom", async (req, res) => {
  try {
    const { username, timeClass, max } = req.body || {};
    if (!username || !String(username).trim()) {
      return res.status(400).json({ error: "Укажи ник на Chess.com." });
    }
    const games = await chesscom.getRecentGames(String(username).trim(), {
      timeClass: timeClass || null,
      max: Math.min(parseInt(max || "20", 10) || 20, 50),
    });
    res.json({ username: String(username).trim(), count: games.length, games });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
});

// Анализ партии по PGN
app.post("/api/analyze", async (req, res) => {
  try {
    const { pgn, username, depth } = req.body || {};
    if (!pgn || !String(pgn).trim()) {
      return res.status(400).json({ error: "Нужен PGN партии." });
    }
    const eng = await getEngine();
    const d = Math.min(Math.max(parseInt(depth || DEFAULT_DEPTH, 10) || DEFAULT_DEPTH, 8), 22);
    const analysis = await analyzeGame(String(pgn), {
      username: username ? String(username) : "",
      depth: d,
      engine: eng,
    });
    res.json(analysis);
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) });
  }
});

// Библиотека дебютов и гамбитов
app.get("/api/openings", (req, res) => {
  const kind = req.query.kind || null;
  const color = req.query.color || null;
  let list = OPENINGS.slice();
  if (kind) list = list.filter((o) => o.kind === kind);
  if (color) list = list.filter((o) => o.color === color);
  res.json({
    count: list.length,
    kinds: KIND_LABEL_RU,
    openings: list.map((o) => ({ ...o, kindLabel: KIND_LABEL_RU[o.kind] || o.kind })),
  });
});

app.listen(PORT, async () => {
  try {
    await getEngine();
    console.log(`ChessTutor запущен: http://localhost:${PORT} (движок Stockfish готов)`);
  } catch (e) {
    console.error("Не удалось инициализировать движок:", e);
    console.log(`ChessTutor запущен: http://localhost:${PORT}`);
  }
});
