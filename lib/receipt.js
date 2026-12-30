// Builds and reads a receipt: the record of one "apply" run that "undo" works
// from. Pure logic: it takes values and text. It never opens a file.
"use strict";

const { isSha256 } = require("./hash.js");

const TOOL = "agent-guardrail-starter";
const RECEIPT_VERSION = 1;
const MAX_CHANGES = 500000;

function fail(message) {
  return { ok: false, message: "The receipt " + message };
}

// parts: { toolVersion, appliedAt, approvedAt, idColumn, data, plan, rules, output, changes, skipped }
// approvedAt is the approval time from the plan, or null when the plan has
// none. The key is left out then, as it is in receipts from version 0.1.0.
// approvedBy, secondApprovedBy and secondApprovedAt are the names in the plan
// and the time of the second approval. Each key is left out when the plan
// has no such value, as in receipts from before version 0.3.0.
function build(parts) {
  return {
    tool: TOOL,
    tool_version: parts.toolVersion,
    receipt_version: RECEIPT_VERSION,
    applied_at: parts.appliedAt,
    ...(parts.approvedAt ? { approved_at: parts.approvedAt } : {}),
    ...(parts.approvedBy ? { approved_by: parts.approvedBy } : {}),
    ...(parts.secondApprovedBy ? { second_approved_by: parts.secondApprovedBy } : {}),
    ...(parts.secondApprovedAt ? { second_approved_at: parts.secondApprovedAt } : {}),
    id_column: parts.idColumn,
    data: parts.data,
    plan: parts.plan,
    rules: parts.rules,
    output: parts.output,
    changes: parts.changes,
    skipped: parts.skipped,
  };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// True when the object has exactly these keys, each of the named kind.
function shaped(value, shape) {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  const names = Object.keys(shape);
  if (keys.length !== names.length) return false;
  return names.every((name) => {
    if (!Object.hasOwn(value, name)) return false;
    const item = value[name];
    const kind = shape[name];
    if (kind === "text") return typeof item === "string";
    if (kind === "name") return typeof item === "string" && item.trim() !== "";
    if (kind === "sha") return isSha256(item);
    if (kind === "count") return Number.isSafeInteger(item) && item >= 0;
    return false;
  });
}

const FILE_SHAPE = { file: "text", sha256: "sha" };
// approved_at is written since version 0.2.0 and the other three since 0.3.0.
// A receipt without them still reads.
const OPTIONAL = ["approved_at", "approved_by", "second_approved_by", "second_approved_at"];
const TOP = ["tool", "tool_version", "receipt_version", "applied_at", "id_column", "data", "plan", "rules", "output", "changes", "skipped"];
const CHANGE_SHAPE = {
  plan_row: "count",
  record_id: "name",
  field: "name",
  old_value: "text",
  old_raw: "text",
  new_value: "text",
  written_value: "text",
  reason: "text",
};
const SKIPPED_SHAPE = { plan_row: "count", record_id: "text", field: "text", why: "text" };

// text: the content of a receipt file. Every key and every kind of value is
// checked, so a file that is not a receipt from this tool is refused.
// Returns { ok: true, receipt } or { ok: false, message }.
function parse(text) {
  let data;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return fail("is not valid JSON.");
  }
  if (!isObject(data)) return fail("must hold one JSON object.");
  const keys = Object.keys(data);
  for (const key of keys) if (!TOP.includes(key) && !OPTIONAL.includes(key)) return fail("has a key this tool does not write.");
  for (const key of TOP) if (!Object.hasOwn(data, key)) return fail(`is missing "${key}".`);
  if (data.tool !== TOOL) return fail("was not written by this tool.");
  if (data.receipt_version !== RECEIPT_VERSION) return fail("is in a format this version of the tool does not read.");
  if (typeof data.tool_version !== "string" || typeof data.applied_at !== "string") return fail("has a version or time that is not text.");
  if (Object.hasOwn(data, "approved_at") && typeof data.approved_at !== "string") return fail("has an approval time that is not text.");
  for (const key of ["approved_by", "second_approved_by", "second_approved_at"]) {
    if (Object.hasOwn(data, key) && typeof data[key] !== "string") return fail("has an approver or a second approval time that is not text.");
  }
  if (typeof data.id_column !== "string" || data.id_column.trim() === "") return fail("does not name the ID column.");
  if (!shaped(data.data, { file: "text", sha256: "sha", records: "count" })) return fail('has a "data" entry that is not as this tool writes it.');
  if (!shaped(data.plan, { file: "text", sha256: "sha", rows: "count" })) return fail('has a "plan" entry that is not as this tool writes it.');
  if (!shaped(data.rules, FILE_SHAPE)) return fail('has a "rules" entry that is not as this tool writes it.');
  if (!shaped(data.output, FILE_SHAPE)) return fail('has an "output" entry that is not as this tool writes it.');
  if (!Array.isArray(data.changes) || data.changes.length === 0 || data.changes.length > MAX_CHANGES) return fail("lists no changes, or too many.");
  if (!data.changes.every((change) => shaped(change, CHANGE_SHAPE))) return fail("has a change that is not as this tool writes it.");
  if (!Array.isArray(data.skipped) || data.skipped.length > MAX_CHANGES) return fail('has a "skipped" list that is not as this tool writes it.');
  if (!data.skipped.every((row) => shaped(row, SKIPPED_SHAPE))) return fail("has a skipped row that is not as this tool writes it.");
  return { ok: true, receipt: data };
}

module.exports = { build, parse, TOOL, RECEIPT_VERSION };
