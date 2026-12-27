// Checks every row of a plan against the data and the rules. Pure logic.
"use strict";

const csv = require("./csv.js");
const { quoted } = require("./text.js");

// A plan cell matches a value in the data when the two are equal, or when the
// plan holds the value the way this tool saves it, with a leading apostrophe
// in front of a formula-like cell. A plan that went through "approve" has its
// cells saved that way.
function same(planCell, actual) {
  return planCell === actual || planCell === csv.safeCell(actual);
}

// Finds a column by its header: the exact text first, then any letter case
// when that points at one column only. Returns its position or -1.
function findColumn(headers, wanted) {
  const name = String(wanted).trim();
  if (name === "") return -1;
  let index = headers.findIndex((header) => same(name, header));
  if (index !== -1) return index;
  const lower = name.toLowerCase();
  const hits = [];
  headers.forEach((header, at) => {
    if (header.toLowerCase() === lower) hits.push(at);
  });
  return hits.length === 1 ? hits[0] : -1;
}

// Ties the rules to the columns of one data file. A rule that names a column
// the file does not have is refused: a misspelled protected field would
// otherwise protect nothing without saying so.
// Returns { ok, bound } or { ok: false, message }.
function bind(rules, headers) {
  const missing = (rule, name) => ({ ok: false, message: `${rule} names the column ${quoted(name)}, which is not in the data file.` });
  const idCol = findColumn(headers, rules.idColumn);
  if (idCol === -1) return { ok: false, message: `The ID column ${quoted(rules.idColumn)} is not in the data file.` };

  const protectedCols = new Set([idCol]);
  for (const name of rules.protectedFields) {
    const col = findColumn(headers, name);
    if (col === -1) return missing("protected_fields", name);
    protectedCols.add(col);
  }
  let allowedCols = null;
  if (rules.allowedFields !== null) {
    allowedCols = new Set();
    for (const name of rules.allowedFields) {
      const col = findColumn(headers, name);
      if (col === -1) return missing("allowed_fields", name);
      allowedCols.add(col);
    }
  }
  let blankCols = null;
  if (rules.forbidBlanking === true) blankCols = "all";
  else if (Array.isArray(rules.forbidBlanking)) {
    blankCols = new Set();
    for (const name of rules.forbidBlanking) {
      const col = findColumn(headers, name);
      if (col === -1) return missing("forbid_blanking", name);
      blankCols.add(col);
    }
  }
  const allowedValues = new Map();
  for (const [name, values] of rules.allowedValues) {
    const col = findColumn(headers, name);
    if (col === -1) return missing("allowed_values", name);
    if (allowedValues.has(col)) return { ok: false, message: `allowed_values names the column ${quoted(headers[col])} twice.` };
    allowedValues.set(col, values);
  }
  return {
    ok: true,
    bound: {
      idCol,
      protectedCols,
      allowedCols,
      blankCols,
      allowedValues,
      requireReason: rules.requireReason,
      minReasonLength: rules.minReasonLength,
      maxChanges: rules.maxChanges,
      maxRecords: rules.maxRecords,
      maxPercent: rules.maxPercent,
    },
  };
}

// Where each record ID sits in the data. A value of -1 means the ID is on
// more than one row.
function indexIds(table, idCol) {
  const index = new Map();
  const counts = new Map();
  table.rows.forEach((row, at) => {
    const id = row[idCol].trim();
    if (id === "") return;
    counts.set(id, (counts.get(id) || 0) + 1);
    index.set(id, counts.get(id) === 1 ? at : -1);
  });
  // The same IDs as this tool saves them, so an approved copy of a plan still
  // finds its records. A real ID always wins over one of these.
  const saved = new Map();
  for (const [id, at] of index) {
    const safe = csv.safeCell(id);
    if (safe !== id && !index.has(safe)) saved.set(safe, at);
  }
  return {
    find: (id) => (index.has(id) ? index.get(id) : saved.has(id) ? saved.get(id) : undefined),
    count: (id) => counts.get(id) || (saved.has(id) ? 1 : 0),
  };
}

function round1(number) {
  return Math.round(number * 10) / 10;
}

// changes: from lib/plan.js. table: from lib/cells.js. bound: from bind().
// inScope: says which changes count. "check" passes every row, "apply" only
// the approved ones.
// Returns { results, planViolations, stats }. Each result holds the change,
// where it lands (rowIndex, col), the current value, the value that would be
// written, and its violations. Messages are already safe to print.
function verify(changes, table, bound, inScope) {
  const ids = indexIds(table, bound.idCol);
  const firstFor = new Map();
  const touched = new Set();
  const perField = new Map();

  const results = changes.map((change) => {
    const result = {
      change,
      inScope: inScope(change),
      rowIndex: -1,
      col: -1,
      current: null,
      written: csv.safeCell(change.newValue),
      violations: [],
    };
    const add = (code, message) => result.violations.push({ code, message });

    if (change.recordId === "") add("missing_record_id", "The row has no record ID.");
    else {
      const at = ids.find(change.recordId);
      if (at === undefined) add("record_not_found", `Record ${quoted(change.recordId)} is not in the data file.`);
      else if (at === -1) add("record_not_unique", `Record ${quoted(change.recordId)} is on ${ids.count(change.recordId)} rows of the data file. A change needs exactly one.`);
      else result.rowIndex = at;
    }

    const col = findColumn(table.headers, change.field);
    if (change.field === "") add("unknown_field", "The row names no field.");
    else if (col === -1) add("unknown_field", `The data file has no column named ${quoted(change.field)}.`);
    else result.col = col;
    const fieldName = col === -1 ? change.field : table.headers[col];

    if (result.rowIndex !== -1 && col !== -1) {
      const span = table.spans[result.rowIndex];
      if (2 * col + 1 >= span.length) add("short_row", `That row of the data file ends before the column ${quoted(fieldName)}, so there is no cell to change.`);
      else {
        result.current = table.rows[result.rowIndex][col];
        if (!same(change.oldValue, result.current)) {
          add("stale_old_value", `The plan expects ${quoted(change.oldValue)} but the data holds ${quoted(result.current)}. The plan is out of date for this cell.`);
        } else if (change.newValue === result.current || result.written === result.current) {
          add("no_change", "The new value is the same as the current value.");
        }
        if (result.inScope) {
          const key = result.rowIndex + ":" + col;
          if (firstFor.has(key)) add("duplicate_cell", `Plan row ${firstFor.get(key)} already changes this cell.`);
          else firstFor.set(key, change.row);
        }
      }
    }

    if (col !== -1) {
      if (col === bound.idCol) add("protected_field", `${quoted(fieldName)} is the ID column. It can never change.`);
      else if (bound.protectedCols.has(col)) add("protected_field", `${quoted(fieldName)} is a protected field.`);
      else if (bound.allowedCols !== null && !bound.allowedCols.has(col)) add("field_not_allowed", `${quoted(fieldName)} is not in allowed_fields.`);
      const blanks = bound.blankCols === "all" || (bound.blankCols !== null && bound.blankCols.has(col));
      if (blanks && change.newValue.trim() === "") add("blanking_forbidden", `${quoted(fieldName)} may not be blanked.`);
      else if (bound.allowedValues.has(col) && !bound.allowedValues.get(col).some((value) => same(change.newValue, value))) {
        add("value_not_allowed", `${quoted(change.newValue)} is not an allowed value for ${quoted(fieldName)}.`);
      }
    }

    if (bound.requireReason && change.reason === "") add("missing_reason", "The row has no reason.");
    else if (change.reason.length < bound.minReasonLength && (bound.requireReason || change.reason !== "")) {
      add("reason_too_short", `The reason is shorter than ${bound.minReasonLength} characters.`);
    }
    if (change.approvedBad) add("bad_approved", "The approved cell must be yes, no or blank.");

    if (result.inScope) {
      touched.add(result.rowIndex !== -1 ? "row:" + result.rowIndex : "id:" + change.recordId);
      if (col !== -1) perField.set(col, (perField.get(col) || 0) + 1);
    }
    return result;
  });

  const scoped = results.filter((result) => result.inScope);
  const records = table.rows.length;
  const percent = records === 0 ? 0 : (touched.size / records) * 100;
  const planViolations = [];
  if (bound.maxChanges !== null && scoped.length > bound.maxChanges) {
    planViolations.push({ code: "too_many_changes", message: `The plan has ${scoped.length} changes. The rules allow ${bound.maxChanges}.` });
  }
  if (bound.maxRecords !== null && touched.size > bound.maxRecords) {
    planViolations.push({ code: "too_many_records", message: `The plan touches ${touched.size} records. The rules allow ${bound.maxRecords}.` });
  }
  if (bound.maxPercent !== null && percent > bound.maxPercent) {
    planViolations.push({ code: "too_large_share", message: `The plan touches ${round1(percent)}% of the records. The rules allow ${bound.maxPercent}%.` });
  }

  const failing = scoped.filter((result) => result.violations.length > 0);
  const stats = {
    planRows: changes.length,
    checked: scoped.length,
    passing: scoped.length - failing.length,
    failing: failing.length,
    violations: failing.reduce((sum, result) => sum + result.violations.length, 0) + planViolations.length,
    recordsTouched: touched.size,
    records,
    percent: round1(percent),
    approved: changes.filter((change) => change.approved).length,
    perField: Array.from(perField, ([col, changesToField]) => ({ field: table.headers[col], changes: changesToField })).sort(
      (a, b) => b.changes - a.changes || (a.field < b.field ? -1 : 1)
    ),
  };
  return { results, planViolations, stats };
}

module.exports = { bind, verify, findColumn, indexIds, same };
