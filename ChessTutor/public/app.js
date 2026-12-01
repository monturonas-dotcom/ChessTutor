"use strict";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const PIECE_UNICODE = {
  wK: "♔", wQ: "♕", wR: "♖", wB: "♗", wN: "♘", wP: "♙",
  bK: "♚", bQ: "♛", bR: "♜", bB: "♝", bN: "♞", bP: "♟",
};

function setStatus(msg, isErr) {
  const el = $("#status");
  el.textContent = msg || "";
  el.classList.toggle("err", !!isErr);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

$$(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    $$(".tab").forEach((b) => b.classList.remove("active"));
    $$(".tabpanel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $("#tab-" + btn.dataset.tab).classList.add("active");
  });
});

$$("input[name=mode]").forEach((r) => {
  r.addEventListener("change", () => {
    const pgn = document.querySelector("input[name=mode]:checked").value === "pgn";
    $("#mode-pgn").hidden = !pgn;
    $("#mode-chesscom").hidden = pgn;
  });
});

let currentFrom = null, currentTo = null;

function renderBoard(fen) {
  const boardEl = $("#board");
  boardEl.innerHTML = "";
  if (!fen) return;
  const placement = fen.split(" ")[0];
  const rows = placement.split("/");
  const squares = [];
  for (let r = 0; r < 8; r++) {
    const row = rows[r] || "";
    let expanded = "";
    for (const ch of row) {
      if (/\d/.test(ch)) expanded += ".".repeat(parseInt(ch, 10));
      else expanded += ch;
    }
    expanded = expanded.padEnd(8, ".").slice(0, 8);
    squares.push(expanded);
  }
  const fromIdx = squareToIndex(currentFrom);
  const toIdx = squareToIndex(currentTo);

  for (let i = 0; i < 64; i++) {
    const row = Math.floor(i / 8);
    const col = i % 8;
    const ch = squares[row][col];
    const sq = document.createElement("div");
    const light = (row + col) % 2 === 0;
    sq.className = "sq " + (light ? "light" : "dark");
    if (i === fromIdx) sq.classList.add("hl-from");
    if (i === toIdx) sq.classList.add("hl-to");
    if (ch !== ".") {
      const isWhite = ch === ch.toUpperCase();
      const key = (isWhite ? "w" : "b") + ch.toUpperCase();
      const span = document.createElement("span");
      span.className = "piece " + (isWhite ? "white" : "black");
      span.textContent = PIECE_UNICODE[key] || "";
      sq.appendChild(span);
    }
    boardEl.appendChild(sq);
  }
}

function squareToIndex(sqName) {
  if (!sqName || sqName.length < 2) return -1;
  const file = sqName.charCodeAt(0) - 97;
  const rank = parseInt(sqName[1], 10);
  if (file < 0 || file > 7 || !rank) return -1;
  const row = 8 - rank;
  return row * 8 + file;
}

function formatEval(cp) {
  if (cp === null || cp === undefined) return "—";
  if (cp >= 99000) return "мат";
  if (cp <= -99000) return "мат против";
  const p = (cp / 100).toFixed(1);
  return (cp > 0 ? "+" : "") + p;
}

let loadedGames = [];

$("#loadGames").addEventListener("click", async () => {
  const username = $("#username").value.trim();
  if (!username) { setStatus("Укажи ник на Chess.com.", true); return; }
  if (!$("#myname").value.trim()) $("#myname").value = username;
  setStatus("Загружаю партии с Chess.com…");
  $("#gamesList").innerHTML = "";
  try {
    const data = await api("/api/import/chesscom", {
      username,
      timeClass: $("#timeClass").value || null,
      max: 20,
    });
    loadedGames = data.games || [];
    if (!loadedGames.length) {
      setStatus("Партий не найдено. Проверь ник и что профиль публичный.", true);
      return;
    }
    setStatus(`Найдено партий: ${loadedGames.length}. Выбери партию.`);
    renderGames();
  } catch (e) {
    setStatus(e.message, true);
  }
});

function renderGames() {
  const el = $("#gamesList");
  el.innerHTML = "";
  loadedGames.forEach((g) => {
    const div = document.createElement("div");
    div.className = "game";
    const myColor = g.myColor === "w" ? "Белые" : "Чёрные";
    const res = resultLabel(g.myResult);
    div.innerHTML =
      `<div class="g-head"><span>${escapeHtml(g.white)} vs ${escapeHtml(g.black)}</span><span class="g-res">${res}</span></div>` +
      `<div class="g-meta">ты: ${myColor} · ${escapeHtml(g.timeClass || "")} · ${fmtTime(g.endTime)}</div>`;
    div.addEventListener("click", () => analyzePgnText(g.pgn));
    el.appendChild(div);
  });
}

function resultLabel(r) {
  if (!r) return "—";
  if (r === "win") return "✓ победа";
  const draw = ["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient", "draw"];
  if (draw.includes(r)) return "= ничья";
  return "✗ поражение";
}

function fmtTime(t) {
  if (!t) return "";
  return new Date(t * 1000).toLocaleDateString("ru-RU");
}

function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

$("#analyzePgn").addEventListener("click", () => {
  const pgn = $("#pgn").value.trim();
  if (!pgn) { setStatus("Вставь PGN партии.", true); return; }
  analyzePgnText(pgn);
});

async function analyzePgnText(pgn) {
  const username = ($("#myname").value.trim() || $("#username").value.trim());
  const depth = $("#depth").value;
  setStatus("Анализирую партию… (Stockfish считает, это может занять несколько секунд)");
  try {
    const analysis = await api("/api/analyze", { pgn, username, depth });
    renderAnalysis(analysis);
    setStatus("Готово.");
  } catch (e) {
    setStatus(e.message, true);
  }
}

let analysisData = null;
let filterMode = "all";
let selectedPly = -1;

function renderAnalysis(a) {
  analysisData = a;
  $("#result").hidden = false;

  const h = a.headers || {};
  const myColorTxt = a.myColor ? (a.myColor === "w" ? "ты белыми" : "ты чёрными") : "цвет не определён";
  $("#summary").innerHTML =
    `<span class="pill">${escapeHtml(h.white)} vs ${escapeHtml(h.black)}</span>` +
    `<span class="pill">результат: ${escapeHtml(h.result || "—")}</span>` +
    (h.opening ? `<span class="pill">дебют: ${escapeHtml(h.opening)}</span>` : "") +
    (h.eco ? `<span class="pill">ECO ${escapeHtml(h.eco)}</span>` : "") +
    `<span class="pill">${myColorTxt}</span>` +
    `<span class="pill">глубина ${a.engineDepth}</span>`;

  const w = a.stats.w, b = a.stats.b;
  $("#accuracy").innerHTML =
    `<span class="acc">Белые (${escapeHtml(h.white)}): <b>${w.accuracy}%</b> · ошибок ${w.mistake + w.blunder}</span>` +
    `<span class="acc">Чёрные (${escapeHtml(h.black)}): <b>${b.accuracy}%</b> · ошибок ${b.mistake + b.blunder}</span>`;

  renderMoveList();
  renderPlan(a.studyPlan);

  selectedPly = -1;
  currentFrom = null; currentTo = null;
  renderBoard(a.moves.length ? a.moves[0].fenBefore : null);
  $("#moveInfo").textContent = "Нажми на ход в списке.";
  $("#explain").innerHTML = "Нажми на ход в списке слева.";
}

function renderMoveList() {
  const el = $("#movelist");
  el.innerHTML = "";
  if (!analysisData) return;
  const moves = analysisData.moves;

  const rows = [];
  for (const m of moves) {
    if (!rows.length || rows[rows.length - 1].num !== m.moveNumber) rows.push({ num: m.moveNumber, w: null, b: null });
    const row = rows[rows.length - 1];
    if (m.color === "w") row.w = m; else row.b = m;
  }

  const visible = (m) => {
    if (!m) return false;
    if (filterMode === "mine") return m.mine === true;
    if (filterMode === "errors") return m.classification === "mistake" || m.classification === "blunder" || m.classification === "inaccuracy";
    return true;
  };

  for (const row of rows) {
    const wVis = visible(row.w), bVis = visible(row.b);
    if (!wVis && !bVis) continue;
    const r = document.createElement("div");
    r.className = "move-row";
    const num = document.createElement("div");
    num.className = "num";
    num.textContent = row.num + ".";
    r.appendChild(num);
    r.appendChild(cellFor(row.w, wVis));
    r.appendChild(cellFor(row.b, bVis));
    el.appendChild(r);
  }
}

function cellFor(m, visible) {
  const cell = document.createElement("div");
  cell.className = "cell" + (m ? "" : " empty");
  if (!m || !visible) return cell;
  const badge = `<span class="badge ${m.classification}">${escapeHtml(shortLabel(m.classification))}</span>`;
  cell.innerHTML = `<span class="san">${escapeHtml(m.san)}</span>` +
    `<span>${badge} <span class="eval">${formatEval(m.evalWhiteCp)}</span></span>`;
  cell.addEventListener("click", () => selectMove(m.ply));
  if (m.ply === selectedPly) cell.classList.add("selected");
  return cell;
}

function shortLabel(c) {
  return { best: "лучший", good: "хор.", inaccuracy: "неточн.", mistake: "ошибка", blunder: "блундер" }[c] || c;
}

function selectMove(ply) {
  if (!analysisData) return;
  const m = analysisData.moves[ply];
  if (!m) return;
  selectedPly = ply;
  currentFrom = m.from; currentTo = m.to;
  renderBoard(m.fenAfter);
  renderMoveList();
  $("#evalText").textContent = "Оценка (белые): " + formatEval(m.evalWhiteCp);
  $("#moveInfo").textContent = `${m.moveNumber}${m.color === "w" ? "." : "…"} ${m.san} · ${m.classificationLabel}`;

  const who = m.color === "w" ? "Белые" : "Чёрные";
  const mine = m.mine === true ? " (ты)" : m.mine === false ? " (соперник)" : "";
  $("#explain").innerHTML =
    `<p class="who">${m.moveNumber}${m.color === "w" ? "." : "…"} ${escapeHtml(m.san)} — ${who}${mine} · <span class="badge ${m.classification}">${escapeHtml(m.classificationLabel)}</span></p>` +
    `<p>${escapeHtml(m.explanation)}</p>` +
    (m.bestPvSan && m.bestPvSan.length ? `<p class="muted">Линия движка: ${escapeHtml(m.bestPvSan.join(" "))}</p>` : "") +
    `<p class="muted">Оценка для ходящего: было ${formatEval(m.evalBeforeCp)} → стало ${formatEval(m.evalAfterCp)} · потеря ~${(m.lossCp / 100).toFixed(1)}</p>`;
}

$$(".fbtn").forEach((b) => {
  b.addEventListener("click", () => {
    $$(".fbtn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    filterMode = b.dataset.filter;
    renderMoveList();
  });
});

function renderPlan(plan) {
  const planTab = document.querySelector("#tab-plan .card");
  if (!planTab) return;
  if (!plan) {
    planTab.innerHTML = "<h2>Твоя личная программа обучения</h2><p class='muted'>Не удалось определить твой цвет. Укажи свой ник в поле «Мой ник».</p>";
    return;
  }
  let html = `<p>${escapeHtml(plan.summary)}</p><div class="grid2">`;
  html += `<div class="card"><h3>На чём сосредоточиться</h3><ul>`;
  for (const r of plan.recommendations) {
    html += `<li><b>${escapeHtml(r.area)}.</b> ${escapeHtml(r.why)}<br><span class="muted">${escapeHtml(r.action)}</span><br><i>Тренировка: ${escapeHtml(r.practice)}</i></li>`;
  }
  html += `</ul></div>`;
  html += `<div class="card"><h3>План на неделю</h3><ul>`;
  for (const day of plan.weeklyPlan) html += `<li>${escapeHtml(day)}</li>`;
  html += `</ul></div></div>`;
  planTab.innerHTML = `<h2>Твоя личная программа обучения</h2>` + html;
}

let openings = [];
let okind = "all";

async function loadOpenings() {
  try {
    const data = await api("/api/openings");
    openings = data.openings || [];
    renderOpenings();
  } catch (e) { /* ignore */ }
}

function renderOpenings() {
  const el = $("#openings");
  el.innerHTML = "";
  const list = openings.filter((o) => okind === "all" || o.kind === okind);
  for (const o of list) {
    const div = document.createElement("div");
    div.className = "o-card";
    div.innerHTML =
      `<h3>${escapeHtml(o.name)}</h3>` +
      `<span class="tag ${o.kind === "gambit" ? "g" : ""}">${escapeHtml(o.kindLabel || o.kind)}</span>` +
      `<span class="tag" style="background:#555">${o.color === "w" ? "белые" : "чёрные"}</span>` +
      (o.eco ? `<span class="tag" style="background:#999">${escapeHtml(o.eco)}</span>` : "") +
      `<div class="moves">${escapeHtml(o.firstMoves)}</div>` +
      `<p>${escapeHtml(o.idea)}</p>` +
      `<p class="muted">Ключевые идеи:</p><ul>${(o.keyIdeas || []).map((k) => `<li>${escapeHtml(k)}</li>`).join("")}</ul>` +
      `<p class="muted">Основные варианты:</p><ul>${(o.mainVariations || []).map((k) => `<li>${escapeHtml(k)}</li>`).join("")}</ul>` +
      `<p class="lvl">Уровень: ${escapeHtml(o.level || "")}</p>` +
      `<button class="btn ghost" data-o="${escapeHtml(o.id)}">Тренировать этот дебют</button>`;
    el.appendChild(div);
  }
  $$("[data-o]").forEach((b) => b.addEventListener("click", () => startTrainer(b.dataset.o)));
}

$$(".obtn").forEach((b) => {
  b.addEventListener("click", () => {
    $$(".obtn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    okind = b.dataset.okind;
    renderOpenings();
  });
});

const RU_TO_EN = { "К": "N", "С": "B", "Ф": "Q", "Л": "R" };
function ruSanToEn(s) {
  let out = s.replace(/[+#!?]/g, "");
  for (const k in RU_TO_EN) out = out.split(k).join(RU_TO_EN[k]);
  return out;
}

function tokenizeMoves(firstMoves) {
  const tokens = [];
  for (let tok of firstMoves.split(/\s+/)) {
    tok = tok.trim();
    if (!tok) continue;
    tok = tok.replace(/^\d+\.+/, "");
    if (!tok) continue;
    tok = ruSanToEn(tok);
    if (/[a-hA-Z]/.test(tok) || /^O-O/.test(tok)) tokens.push(tok);
  }
  return tokens;
}

let trainer = { tokens: [], idx: 0, name: "" };

function startTrainer(id) {
  const o = openings.find((x) => x.id === id);
  if (!o) return;
  trainer = { tokens: tokenizeMoves(o.firstMoves), idx: 0, name: o.name };
  $("#trainerCard").hidden = false;
  $("#trainerTitle").textContent = o.name + " · " + (o.color === "w" ? "за белых" : "за чёрных") + ". Вспоминай ходы по порядку.";
  $("#trainerFeedback").textContent = "";
  $("#trainerFeedback").className = "feedback";
  $("#trainerInput").value = "";
  renderTrainer();
  $("#trainerCard").scrollIntoView({ behavior: "smooth" });
}

function renderTrainer() {
  const t = trainer;
  const shown = t.tokens.slice(0, t.idx).join(" ");
  $("#trainerProgress").textContent = shown || "(начало партии)";
  if (t.idx >= t.tokens.length) {
    $("#trainerAsk").textContent = "Готово! Ты выучил стартовую последовательность.";
  } else {
    const moveNo = Math.floor(t.idx / 2) + 1;
    const side = t.idx % 2 === 0 ? "белые" : "чёрные";
    $("#trainerAsk").textContent = `Ход ${moveNo}, ${side}. Какой следующий ход?`;
  }
}

function normalizeSan(s) {
  return s.replace(/[+#!?]/g, "").replace(/0/g, "O").toLowerCase();
}

function checkTrainer() {
  const t = trainer;
  if (t.idx >= t.tokens.length) return;
  const raw = $("#trainerInput").value.trim();
  if (!raw) return;
  const answer = ruSanToEn(raw);
  const expected = t.tokens[t.idx];
  const ok = normalizeSan(answer) === normalizeSan(expected);
  if (ok) {
    $("#trainerFeedback").textContent = "Верно!";
    $("#trainerFeedback").className = "feedback ok";
    t.idx += 1;
    $("#trainerInput").value = "";
    renderTrainer();
  } else {
    $("#trainerFeedback").textContent = `Не совсем. Правильный ход: ${expected}. Попробуй ещё раз.`;
    $("#trainerFeedback").className = "feedback no";
  }
}

$("#trainerCheck").addEventListener("click", checkTrainer);
$("#trainerInput").addEventListener("keydown", (e) => { if (e.key === "Enter") checkTrainer(); });
$("#trainerHint").addEventListener("click", () => {
  if (trainer.idx < trainer.tokens.length) {
    $("#trainerFeedback").textContent = "Подсказка: " + trainer.tokens[trainer.idx];
    $("#trainerFeedback").className = "feedback";
  }
});
$("#trainerReset").addEventListener("click", () => {
  trainer.idx = 0;
  $("#trainerFeedback").textContent = "";
  $("#trainerInput").value = "";
  renderTrainer();
});

renderBoard("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
loadOpenings();
