"use strict";

// POST /api/import/chesscom  { username, timeClass?, max? }
// Сохраняем нативный fetch (на случай, если что-то его перезаписывает).
require("../../src/fetch-native");
const chesscom = require("../../src/chesscom");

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
    const username = (body.username || "").trim();
    if (!username) {
      return { statusCode: 400, headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify({ error: "Укажи ник на Chess.com." }) };
    }
    const max = Math.min(parseInt(body.max || "20", 10) || 20, 50);
    const games = await chesscom.getRecentGames(username, { timeClass: body.timeClass || null, max });
    return {
      statusCode: 200,
      headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ username, count: games.length, games }),
    };
  } catch (e) {
    return { statusCode: 502, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ error: String(e.message || e) }) };
  }
};
