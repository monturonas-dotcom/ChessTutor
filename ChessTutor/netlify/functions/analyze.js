"use strict";

/**
 * POST /api/analyze  { pgn, username?, depth? }
 * Анализ партии серверным Stockfish (WASM) внутри Netlify Function.
 *
 * ВАЖНО про serverless:
 *  - холодный старт переинициализирует движок;
 *  - у бесплатного Netlify ограниченный таймаут функции (порядка 10 с),
 *    поэтому глубина по умолчанию снижена (SERVERLESS_DEPTH), а длинные партии
 *    могут не уложиться в один вызов. Для надёжности используйте локальный
 *    сервер или Node-хостинг; либо см. README (клиентский Stockfish).
 *  - нужно включить в бандл файлы движка: netlify.toml [functions] included_files.
 */

// нативный fetch до загрузки stockfish (он перезаписывает globalThis.fetch)
require("../../src/fetch-native");

const { StockfishEngine } = require("../../src/engine");
const { analyzeGame } = require("../../src/analyze");

const SERVERLESS_DEPTH = parseInt(process.env.ANALYSIS_DEPTH || "10", 10);

// переиспользуем движок в пределах «тёплого» экземпляра функции
let engine = null;
let engineReady = null;
async function getEngine() {
  if (!engine) engine = new StockfishEngine("lite-single");
  if (!engineReady) engineReady = engine.init().catch((e) => { engineReady = null; throw e; });
  await engineReady;
  return engine;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: CORS, body: "" };
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify({ error: "Метод не поддерживается" }) };
  }
  try {
    const body = JSON.parse(event.body || "{}");
    const pgn = (body.pgn || "").trim();
    if (!pgn) {
      return { statusCode: 400, headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify({ error: "Нужен PGN партии." }) };
    }
    const depth = Math.min(Math.max(parseInt(body.depth || SERVERLESS_DEPTH, 10) || SERVERLESS_DEPTH, 8), 16);
    const eng = await getEngine();
    const analysis = await analyzeGame(pgn, { username: body.username ? String(body.username) : "", depth, engine: eng });
    return { statusCode: 200, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(analysis) };
  } catch (e) {
    return { statusCode: 400, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ error: String(e.message || e) }) };
  }
};
