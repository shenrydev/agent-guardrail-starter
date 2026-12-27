// Reads a plan: a table where one row is one cell change. Pure logic.
"use strict";

const COLUMNS = ["record_id", "field", "old_value", "new_value", "reason", "approved"];
const REQUIRED = ["record_id", "field", "old_value", "new_value"];
const HEADER = COLUMNS.join(",");

function fail(message) {
  return { ok: false, message };
}

// "Record ID" and "record-id" are read as record_id.
function keyOf(header) {
  return header.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

// table: { headers, rows } from lib/csv.js.
// Returns { ok, headers, rows, columns, changes } or { ok: false, message }.
// columns maps each plan column to its position, or -1 when the file lacks it.
// A change's `row` is its row in the file as a spreadsheet numbers it: the
// header is row 1 and the first change is row 2. Blank lines are not counted.
function fromTable(table) {
  const columns = new Map(COLUMNS.map((name) => [name, -1]));
  table.headers.forEach((header, index) => {
    const key = keyOf(header);
    if (columns.has(key) && columns.get(key) === -1) columns.set(key, index);
  });
  const missing = REQUIRED.filter((name) => columns.get(name) === -1);
  if (missing.length > 0) {
    return fail(`The plan is missing ${missing.length === 1 ? "the column" : "the columns"} ${missing.join(", ")}. A plan needs: ${COLUMNS.join(", ")}.`);
  }
  const at = (row, name) => (columns.get(name) === -1 ? "" : row[columns.get(name)]);
  const changes = table.rows.map((row, index) => {
    const word = at(row, "approved").trim().toLowerCase();
    return {
      row: index + 2,
      recordId: at(row, "record_id").trim(),
      field: at(row, "field").trim(),
      oldValue: at(row, "old_value"),
      newValue: at(row, "new_value"),
      reason: at(row, "reason").trim(),
      approved: word === "yes",
      // Anything but yes, no or blank is not understood. It never approves.
      approvedBad: word !== "" && word !== "yes" && word !== "no",
    };
  });
  return { ok: true, headers: table.headers, rows: table.rows, columns, changes };
}

// The rows of a copy of the plan with the approved column set. `approve`
// answers yes or no for each change. A row that is not chosen gets "no", so a
// "yes" that was already in the plan does not survive.
function withApproval(plan, approve) {
  let column = plan.columns.get("approved");
  const headers = plan.headers.slice();
  if (column === -1) {
    column = headers.length;
    headers.push("approved");
  }
  const rows = plan.rows.map((row, index) => {
    const copy = row.slice();
    while (copy.length < headers.length) copy.push("");
    copy[column] = approve(plan.changes[index]) ? "yes" : "no";
    return copy;
  });
  return [headers].concat(rows);
}

module.exports = { fromTable, withApproval, COLUMNS, HEADER };
