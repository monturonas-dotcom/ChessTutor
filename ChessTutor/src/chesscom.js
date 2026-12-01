"use strict";

/**
 * Импорт партий с Chess.com через публичный API (только чтение публичных партий).
 * Документация: https://www.chess.com/news/view/published-data-api
 */

const https = require("https");

const USER_AGENT = "ChessTutor/1.0 (free chess tutor; +https://localhost)";

/**
 * GET JSON через встроенный Node `https` — не зависит от наличия/работоспособности
 * глобального `fetch` (в serverless-средах он может быть перезаписан или отсутствовать;
 * stockfish.js тоже перезаписывает globalThis.fetch).
 */
function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      { method: "GET", headers: { "User-Agent": USER_AGENT, Accept: "application/json" } },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => { data += c; });
        res.on("end", () => {
          const status = res.statusCode || 0;
          if (status === 404) return reject(new Error("Игрок или архив не найден на Chess.com (404). Проверь ник и что профиль публичный."));
          if (status === 429) return reject(new Error("Chess.com ограничил запросы (429). Подожди немного и попробуй снова."));
          if (status < 200 || status >= 300) return reject(new Error(`Chess.com API вернул ${status}`));
          try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("Некорректный JSON от Chess.com")); }
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function chesscomFetch(url) {
  return httpsGetJson(url);
}

/** Список доступных месяцев (архивов) партий. */
async function getArchives(username) {
  const u = encodeURIComponent(username.trim());
  const data = await chesscomFetch(`https://api.chess.com/pub/player/${u}/games/archives`);
  return data.archives || [];
}

/**
 * Партии за месяц.
 * @param {string} username
 * @param {string} yearMonth "YYYY/MM"; если пусто — последний доступный месяц
 */
async function getGamesForMonth(username, yearMonth) {
  const u = encodeURIComponent(username.trim());
  let ym = yearMonth;
  if (!ym) {
    const archives = await getArchives(username);
    if (!archives.length) return { yearMonth: null, games: [] };
    const last = archives[archives.length - 1];
    ym = last.split("/").slice(-2).join("/"); // .../YYYY/MM -> YYYY/MM
  }
  const data = await chesscomFetch(`https://api.chess.com/pub/player/${u}/games/${ym}`);
  return { yearMonth: ym, games: data.games || [] };
}

/**
 * Получить последние партии игрока (по умолчанию из последнего месяца).
 * @returns {Promise<Array>} нормализованные партии
 */
async function getRecentGames(username, opts = {}) {
  const max = opts.max || 20;
  const timeClass = opts.timeClass || null; // "bullet"|"blitz"|"rapid"|"daily"
  const usernameLc = username.trim().toLowerCase();

  // пробуем последний месяц; если пусто — предыдущий
  const archives = await getArchives(username);
  if (!archives.length) return [];

  const monthsToCheck = [archives[archives.length - 1]];
  if (archives.length >= 2) monthsToCheck.push(archives[archives.length - 2]);

  let collected = [];
  for (const archiveUrl of monthsToCheck) {
    const data = await chesscomFetch(archiveUrl);
    const games = data.games || [];
    collected = collected.concat(games);
    if (collected.length >= max * 3) break;
  }

  // нормализация
  let normalized = collected
    .filter((g) => g.pgn) // нужен PGN
    .filter((g) => !timeClass || g.time_class === timeClass)
    .map((g) => {
      const white = (g.white && g.white.username) || "";
      const black = (g.black && g.black.username) || "";
      const whiteResult = g.white ? g.white.result : null;
      const blackResult = g.black ? g.black.result : null;
      let myColor = null;
      if (white.toLowerCase() === usernameLc) myColor = "w";
      else if (black.toLowerCase() === usernameLc) myColor = "b";
      let myResult = null;
      if (myColor === "w") myResult = whiteResult;
      else if (myColor === "b") myResult = blackResult;
      return {
        pgn: g.pgn,
        white, black, whiteResult, blackResult,
        myColor, myResult,
        rated: !!g.rated,
        timeClass: g.time_class || null,
        timeControl: g.time_control || null,
        url: g.url || null,
        endTime: g.end_time || null,
        eco: g.eco || null,
      };
    })
    // только партии, где игрок участвует
    .filter((g) => g.myColor !== null);

  // сортировка: новые сверху
  normalized.sort((a, b) => (b.endTime || 0) - (a.endTime || 0));
  return normalized.slice(0, max);
}

module.exports = { getArchives, getGamesForMonth, getRecentGames };
