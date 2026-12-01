"use strict";

/**
 * Smoke-тесты разбора партии (без HTTP). Запуск: npm test
 */
const assert = require("assert");
const { StockfishEngine } = require("../src/engine");
const { analyzeGame } = require("../src/analyze");

const SCHOLARS_MATE =
  '[White "TestWhite"]\n[Black "TestBlack"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';

// белые выводят ферзя на e5 (шах), чёрный конь его бьёт -> белые теряют ферзя
const QUEEN_HANG =
  '[White "TestWhite"]\n[Black "TestBlack"]\n[Result "*"]\n\n1. e4 e5 2. Qh5 Nc6 3. Qxe5+ Nxe5 *';

async function main() {
  const engine = new StockfishEngine("lite-single");
  await engine.init();

  // --- тест 1: мат Ферзём ---
  const a = await analyzeGame(SCHOLARS_MATE, { username: "TestWhite", depth: 12, engine });
  assert.strictEqual(a.totalPlies, 7, "всего 7 полуходов");
  const last = a.moves[a.moves.length - 1];
  assert.strictEqual(last.san, "Qxf7#", "последний ход — Qxf7#");
  assert.strictEqual(last.color, "w");
  assert.strictEqual(a.myColor, "w", "мой цвет определён по нику");
  assert.strictEqual(last.mine, true, "мой ход помечен");
  assert.ok(a.stats.w.moves === 4, "у белых 4 хода");
  assert.ok(a.stats.b.moves === 3, "у чёрных 3 хода");
  assert.ok(a.studyPlan, "программа обучения сформирована");
  // evalWhiteCp финального мата должен быть большим плюсом для белых
  assert.ok(last.evalWhiteCp > 50000, "мат даёт огромное преимущество белых");

  // --- тест 2: ферзь под боем ---
  const b = await analyzeGame(QUEEN_HANG, { username: "TestWhite", depth: 12, engine });
  assert.ok(b.totalPlies >= 4, "ходов не меньше 4");
  const myMoves = b.moves.filter((m) => m.color === "w");
  // где-то у белых должна быть грубая ошибка/потеря
  const hasBlunder = myMoves.some((m) => m.classification === "blunder" || m.classification === "mistake" || m.lossCp >= 200);
  assert.ok(hasBlunder, "потеря ферзя обнаружена как ошибка");
  const qmove = myMoves.find((m) => m.san === "Qxe5+");
  assert.ok(qmove, "есть ход Qxe5+");
  assert.ok(qmove.lossCp >= 200, "Qxe5+ теряет материал");

  console.log("✓ Все smoke-тесты прошли");
  console.log("  Тест1 (мат):", last.classificationLabel, "· accuracy белых", a.stats.w.accuracy + "%");
  console.log("  Тест2 (ферзь): Qxe5+ lossCp =", qmove.lossCp, "·", qmove.classificationLabel);

  engine.terminate();
}

main().catch((e) => {
  console.error("✗ Тест упал:", e.message);
  process.exit(1);
});
