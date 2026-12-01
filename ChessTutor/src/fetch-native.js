"use strict";

/**
 * Захватываем нативный fetch ДО загрузки stockfish.js:
 * Stockfish (Emscripten) перезаписывает globalThis.fetch своим объектом,
 * из-за чего обычный `fetch(...)` перестаёт быть функцией.
 * Этот модуль нужно подключать первым.
 */
const nativeFetch = (typeof globalThis.fetch === "function") ? globalThis.fetch.bind(globalThis) : null;

module.exports = { nativeFetch };
