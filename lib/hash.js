// SHA-256 of bytes, as lowercase hex. The only file that loads node:crypto,
// and it uses it for nothing but hashing.
"use strict";

const crypto = require("node:crypto");

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function isSha256(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

module.exports = { sha256, isSha256 };
