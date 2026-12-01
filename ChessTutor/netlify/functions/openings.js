"use strict";

// GET /api/openings  (?kind=opening|gambit&color=w|b)
const { OPENINGS, KIND_LABEL_RU } = require("../../src/openings");

exports.handler = async (event) => {
  const q = (event && event.queryStringParameters) || {};
  const kind = q.kind || null;
  const color = q.color || null;
  let list = OPENINGS.slice();
  if (kind) list = list.filter((o) => o.kind === kind);
  if (color) list = list.filter((o) => o.color === color);
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" },
    body: JSON.stringify({
      count: list.length,
      kinds: KIND_LABEL_RU,
      openings: list.map((o) => ({ ...o, kindLabel: KIND_LABEL_RU[o.kind] || o.kind })),
    }),
  };
};
