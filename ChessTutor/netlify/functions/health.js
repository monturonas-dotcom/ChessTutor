"use strict";

// GET /api/health
exports.handler = async () => {
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify({ ok: true, engine: "Stockfish.js lite-single", ready: true, platform: "netlify-functions" }),
  };
};
