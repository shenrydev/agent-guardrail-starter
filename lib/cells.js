// Reads a CSV file while remembering where every cell sits in the text, so a
// change can replace one cell and leave every other byte of the file alone.
// Pure logic: it takes text and returns text. It never opens a file.
"use strict";

const csv = require("./csv.js");

function fail(message) {
  return { ok: false, message };
}

function isBlank(value) {
  return value.trim() === "";
}

// text: the whole file, with its byte order mark if it has one.
// Returns { ok, headers, rows, spans, delimiter, bom, truncated } or { ok: false, message }.
// rows[i] holds the values of record i, made the same width as the header.
// spans[i] holds start and end offsets in `text` for each cell that is really
// in the file: cell c runs from spans[i][2 * c] to spans[i][2 * c + 1].
// The values are the same ones lib/csv.js reads from the same text.
function parse(text, options) {
  const maxRows = (options && options.maxRows) || 500000;
  if (typeof text !== "string") return fail("That file could not be read as text.");
  if (text.indexOf("\u0000") !== -1) return fail("That does not look like a CSV file. Export it from your CRM as CSV and try again.");
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const delimiter = csv.detectDelimiter(bom ? text.slice(1) : text);

  const rows = [];
  const spans = [];
  let row = [];
  let span = [];
  let cell = "";
  let inQuotes = false;
  let start = bom;
  let truncated = false;

  const endCell = (end) => {
    row.push(cell);
    span.push(start, end);
    cell = "";
  };
  const endRow = (end) => {
    endCell(end);
    if (!row.every(isBlank)) {
      rows.push(row);
      spans.push(span);
    }
    row = [];
    span = [];
  };

  for (let i = bom; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += char;
    } else if (char === '"' && cell === "") inQuotes = true;
    else if (char === delimiter) {
      endCell(i);
      start = i + 1;
    } else if (char === "\n" || char === "\r") {
      endRow(i);
      if (char === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
      // One header row plus maxRows records is the most that is kept.
      if (rows.length > maxRows + 1) {
        truncated = true;
        break;
      }
    } else cell += char;
  }
  if (!truncated) {
    if (inQuotes) return fail("A quoted cell is never closed, so the rows cannot be told apart. Fix the file and try again.");
    if (cell !== "" || row.length > 0) endRow(text.length);
    if (rows.length > maxRows + 1) truncated = true;
  }
  if (truncated) {
    rows.length = maxRows + 1;
    spans.length = maxRows + 1;
  }

  if (rows.length === 0) return fail("That file is empty.");
  if (rows.length === 1) return fail("That file has a header row but no records.");
  const headers = csv.cleanHeaders(rows[0]);
  const width = headers.length;
  const records = rows.slice(1).map((values) => {
    const padded = values.slice(0, width);
    while (padded.length < width) padded.push("");
    return padded;
  });
  return { ok: true, headers, rows: records, spans: spans.slice(1), delimiter, bom: bom === 1, truncated };
}

// The start and end of cell `column` of record `index`, or null when the row
// is too short to have that cell in the file.
function spanOf(table, index, column) {
  const span = table.spans[index];
  if (!span || 2 * column + 1 >= span.length) return null;
  return { start: span[2 * column], end: span[2 * column + 1] };
}

// Reads text that should be exactly one cell. Returns its value, or null when
// the text would spill into another cell or another row.
function readSingle(raw, delimiter) {
  if (typeof raw !== "string") return null;
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (inQuotes) {
      if (char === '"') {
        if (raw[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += char;
    } else if (char === '"' && cell === "") inQuotes = true;
    else if (char === delimiter || char === "\n" || char === "\r" || char === "\u0000") return null;
    else cell += char;
  }
  return inQuotes ? null : cell;
}

// The text to put in the file for a value this tool writes. A formula-like
// value gets a leading apostrophe, the way lib/csv.js does it. `keepQuotes`
// keeps a cell quoted when the cell it replaces was quoted.
function encode(value, delimiter, keepQuotes) {
  const text = csv.safeCell(value);
  const needsQuotes = keepQuotes || text.indexOf('"') !== -1 || text.indexOf(delimiter) !== -1 || /[\r\n]/.test(text) || text !== text.trim();
  return needsQuotes ? '"' + text.replace(/"/g, '""') + '"' : text;
}

// Replaces cells in the text. edits: [{ start, end, raw }]. Every byte outside
// the edited cells is copied as it is. Returns null when two edits overlap.
function splice(text, edits) {
  const sorted = edits.slice().sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at || edit.end < edit.start || edit.end > text.length) return null;
    out += text.slice(at, edit.start) + edit.raw;
    at = edit.end;
  }
  return out + text.slice(at);
}

module.exports = { parse, spanOf, readSingle, encode, splice };
