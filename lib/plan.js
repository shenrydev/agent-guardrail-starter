// Reads a plan: a table where one row is one cell change. Pure logic.
"use strict";

const COLUMNS = ["record_id", "field", "old_value", "new_value", "reason", "approved"];
const REQUIRED = ["record_id", "field", "old_value", "new_value"];
const HEADER = COLUMNS.join(",");
// The two columns "approve" adds: when the approval happened, and the SHA-256
// of the data file the rows were checked against. An approval made without a
// data file gets the word in NOT_BOUND there, so a blank cell never means
// "any data file". Both columns are optional when a plan is read.
const STAMP_COLUMNS = ["approved_at", "approved_data_sha256"];
const NOT_BOUND = "none";
// The three columns "approve" adds when people are named: who approved, and
// for a plan that needs two approvers, who approved second and when. All
// optional when a plan is read. A plan without them reads as it always did.
const APPROVER_COLUMNS = ["approved_by", "second_approved_by", "second_approved_at"];
// The column a plan may have to say which agent wrote it. Optional. Every row
// holds the same name, or the column is blank on every row.
const AGENT_COLUMN = "agent";
const MAX_NAME = 100;
// Characters that are never shown as they are. The same list as lib/text.js.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const HOUR_MS = 60 * 60 * 1000;
// How far ahead of this machine's clock an approval time may be before it is
// refused. Two machines rarely agree to the second.
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SHA = /^[0-9a-f]{64}$/;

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
  const columns = new Map(COLUMNS.concat(STAMP_COLUMNS, APPROVER_COLUMNS, [AGENT_COLUMN]).map((name) => [name, -1]));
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
      approvedAt: at(row, "approved_at").trim(),
      approvedDataSha: at(row, "approved_data_sha256").trim(),
      approvedBy: at(row, "approved_by").trim(),
      secondApprovedBy: at(row, "second_approved_by").trim(),
      secondApprovedAt: at(row, "second_approved_at").trim(),
      agent: at(row, AGENT_COLUMN).replace(/\s+/g, " ").trim(),
    };
  });
  return { ok: true, headers: table.headers, rows: table.rows, columns, changes };
}

// The rows of a copy of the plan with the approved column set. `approve`
// answers yes or no for each change. A row that is not chosen gets "no", so a
// "yes" that was already in the plan does not survive.
// stamp: { at, dataSha, by }. Approved rows get the time of the approval and
// the SHA-256 of the data file they were checked against, or the word "none"
// when there was no data file. Every other row gets blanks there, so a time
// or a hash that was already in the plan does not survive either.
// by: the approver's name, or "" when none was given. The approved_by column
// is added only when a name was given, so an approval without one is the
// same file as before names existed. A name or a second approval that was
// already in the plan does not survive: a new approval starts again.
function withApproval(plan, approve, stamp) {
  const headers = plan.headers.slice();
  const place = (name, wanted) => {
    let column = plan.columns.get(name);
    if (column === -1 && wanted) {
      column = headers.length;
      headers.push(name);
    }
    return column;
  };
  const column = place("approved", true);
  const timeColumn = place("approved_at", true);
  const shaColumn = place("approved_data_sha256", true);
  const byColumn = place("approved_by", Boolean(stamp.by));
  const secondColumns = [place("second_approved_by", false), place("second_approved_at", false)];
  const rows = plan.rows.map((row, index) => {
    const copy = row.slice();
    while (copy.length < headers.length) copy.push("");
    const yes = approve(plan.changes[index]);
    copy[column] = yes ? "yes" : "no";
    copy[timeColumn] = yes ? stamp.at : "";
    copy[shaColumn] = yes ? stamp.dataSha || NOT_BOUND : "";
    if (byColumn !== -1) copy[byColumn] = yes ? stamp.by || "" : "";
    secondColumns.forEach((at) => {
      if (at !== -1) copy[at] = "";
    });
    return copy;
  });
  return [headers].concat(rows);
}

// The rows of a copy of an approved plan with a second approval on it.
// stamp: { by, at }. Only the two second approval cells change: rows that are
// approved get the name and the time, every other row gets blanks. Which rows
// are approved, by whom, when and against which data file stay as they are.
function withSecondApproval(plan, stamp) {
  const headers = plan.headers.slice();
  const place = (name) => {
    let column = plan.columns.get(name);
    if (column === -1) {
      column = headers.length;
      headers.push(name);
    }
    return column;
  };
  const byColumn = place("second_approved_by");
  const timeColumn = place("second_approved_at");
  const rows = plan.rows.map((row, index) => {
    const copy = row.slice();
    while (copy.length < headers.length) copy.push("");
    const yes = plan.changes[index].approved;
    copy[byColumn] = yes ? stamp.by : "";
    copy[timeColumn] = yes ? stamp.at : "";
    return copy;
  });
  return [headers].concat(rows);
}

// What two names are compared by: their letters and digits, in one letter
// case and one Unicode form. "Dana Whitfield", "dana  whitfield" and
// "Dana Whitfield." are one name. A name with no letter or digit is blank.
function nameKey(name) {
  return String(name === undefined || name === null ? "" : name).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

// The name of an agent as this tool takes it, or null: up to 100 characters
// of plain text that starts with a letter or a digit. The same rule as for an
// approver's name, so a name is never something a spreadsheet would run.
function agentName(text) {
  if (typeof text !== "string") return null;
  const name = text.replace(/\s+/g, " ").trim();
  if (name === "" || name.length > MAX_NAME || UNSAFE.test(name)) return null;
  if (!/^[\p{L}\p{N}]/u.test(name)) return null;
  return name;
}

// Which agent a plan says wrote it.
// Returns { name, problem }. name is null when the plan names no agent.
// problem is "" or "mixed" (the rows do not agree, or some are blank) or
// "malformed" (the name is not a name as agentName takes it).
// The name is text in the plan. It is not proof of which program wrote it.
function agentOf(changes) {
  const named = changes.filter((change) => change.agent !== "");
  if (named.length === 0) return { name: null, problem: "" };
  const name = agentName(named[0].agent);
  if (name === null) return { name: null, problem: "malformed" };
  if (named.length !== changes.length || new Set(named.map((change) => nameKey(change.agent))).size > 1) return { name: null, problem: "mixed" };
  return { name, problem: "" };
}

// An approval time as approve writes it, in milliseconds, or null. Only the
// one form is read: 2026-01-02T03:04:05.000Z. A date that does not exist,
// such as the 30th of February, is refused.
function readTime(text) {
  if (typeof text !== "string" || !TIME.test(text)) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== text) return null;
  return ms;
}

// Says whether the approval in a plan can still be used.
// changes: from fromTable. now: the time in milliseconds.
// maxAgeHours: the limit from the rules, or null when the rules turn it off.
// dataSha256: the SHA-256 of the data file in this run.
// hasDataColumn: whether the plan has an approved_data_sha256 column.
//
// The rules, in order:
//   1. An approval time or data hash that is not as approve writes it is
//      refused, and so are approved rows whose data hashes differ. The data
//      cell of an approved row holds a SHA-256 or the word "none". A blank
//      one is refused when the plan has the column or the row has an approval
//      time, because approve fills it whenever it writes a time. So blanking
//      the cells, or removing the column, does not unbind an approval.
//   2. An approval time ahead of the clock by more than five minutes is refused.
//   3. With an age limit, every approved row needs an approval time. A plan
//      approved before this field existed has none, so it is refused until it
//      is approved again. With the limit turned off, it is used as before.
//   4. The age is counted from the oldest approval time. Over the limit, the
//      plan is expired. The message gives the time the approval ran out, and
//      says "just over" when the age in words would read the same as the limit.
//   5. When a data hash was recorded, the data file must still have it.
//      With the word "none", or in a plan from before the column existed
//      that rule 3 lets through, the approval is not bound to a data file.
//
// Returns { state, ok, approvedAt, expiresAt, ageMs, maxAgeHours, dataSha256,
// dataBound, message }. expiresAt is the last moment the approval can be
// used, or null when there is no limit or no approval time.
// state is none, fresh, untimed, malformed, data_missing, future, missing,
// expired or data_changed.
function approvalOf(changes, now, maxAgeHours, dataSha256, hasDataColumn) {
  const info = { state: "none", ok: true, approvedAt: null, expiresAt: null, ageMs: null, maxAgeHours, dataSha256: null, dataBound: false, message: "" };
  const refuse = (state, message) => Object.assign(info, { state, ok: false, message });
  const again = 'Check the plan against the data and run "guardrail approve" again.';
  const approved = changes.filter((change) => change.approved);
  if (approved.length === 0) return info;

  let oldest = Infinity;
  let newest = -Infinity;
  let untimed = null;
  for (const change of approved) {
    if (change.approvedAt === "") {
      if (untimed === null) untimed = change;
      continue;
    }
    const ms = readTime(change.approvedAt);
    if (ms === null) return refuse("malformed", `Plan row ${change.row} has an approval time that is not as approve writes it. ${again}`);
    oldest = Math.min(oldest, ms);
    newest = Math.max(newest, ms);
  }
  // A second approval has its own time. It is read the same strict way and it
  // counts for the age and for the clock check like the first.
  for (const change of approved) {
    if (!change.secondApprovedAt) continue;
    const ms = readTime(change.secondApprovedAt);
    if (ms === null) return refuse("malformed", `Plan row ${change.row} has a second approval time that is not as approve writes it. ${again}`);
    oldest = Math.min(oldest, ms);
    newest = Math.max(newest, ms);
  }
  // A row with no approval time and no data cell is a yes typed by hand, or a
  // plan from before these columns. With an age limit, rule 3 refuses it and
  // says why, so it is not counted here.
  const counted = approved.filter((change) => maxAgeHours === null || change.approvedAt !== "" || change.approvedDataSha !== "");
  const hashes = new Set(counted.map((change) => change.approvedDataSha));
  for (const change of approved) {
    if (change.approvedDataSha !== "" && change.approvedDataSha !== NOT_BOUND && !SHA.test(change.approvedDataSha)) {
      return refuse("malformed", `Plan row ${change.row} has a data file SHA-256 that is not as approve writes it. ${again}`);
    }
  }
  if (hashes.size > 1) return refuse("malformed", `The approved rows do not agree on the data file they were approved against. ${again}`);
  const cell = counted.length > 0 ? counted[0].approvedDataSha : "";
  if (counted.length > 0 && cell === "") {
    const stripped = counted.find((change) => change.approvedAt !== "");
    if (hasDataColumn) {
      return refuse(
        "data_missing",
        `Plan row ${counted[0].row} is approved but its approved_data_sha256 cell is blank. approve writes the SHA-256 of the data file there, or the word ${NOT_BOUND}, so a blank cell means it was removed. ${again}`
      );
    }
    if (stripped) {
      return refuse(
        "data_missing",
        `Plan row ${stripped.row} has an approval time but the plan has no approved_data_sha256 column. approve writes both, so the column was removed. ${again}`
      );
    }
  }
  const recorded = cell === NOT_BOUND ? "" : cell;
  if (recorded !== "") {
    info.dataSha256 = recorded;
    info.dataBound = true;
  }

  if (newest !== -Infinity) {
    info.approvedAt = new Date(oldest).toISOString();
    if (newest > now + CLOCK_SLACK_MS) {
      return refuse("future", `The approval time ${new Date(newest).toISOString()} is later than this machine's clock, ${new Date(now).toISOString()}. Check the clock, then run "guardrail approve" again.`);
    }
    info.ageMs = Math.max(0, now - oldest);
    if (maxAgeHours !== null) info.expiresAt = new Date(oldest + maxAgeHours * HOUR_MS).toISOString();
  }
  if (maxAgeHours !== null) {
    if (untimed !== null) {
      return refuse(
        "missing",
        `Plan row ${untimed.row} is approved but has no approval time, so the age of the approval is not known. ${again} To use plans with no approval time, set "max_plan_age_hours" to false in the rules.`
      );
    }
    if (info.ageMs > maxAgeHours * HOUR_MS) {
      // An age is rounded down when it is put in words, so just past the
      // limit it would read the same as the limit.
      const age = ageText(info.ageMs);
      const over = age === ageText(maxAgeHours * HOUR_MS) ? "just over " : "";
      return refuse(
        "expired",
        `The plan was approved ${over}${age} ago, at ${info.approvedAt}. The rules allow ${hoursText(maxAgeHours)}, so the approval ran out at ${info.expiresAt}. ${again}`
      );
    }
  }
  if (recorded !== "" && recorded !== dataSha256) {
    return refuse("data_changed", `The data file is not the one the plan was approved against. The approval recorded SHA-256 ${recorded} and the file has ${dataSha256}. ${again}`);
  }
  info.state = newest === -Infinity ? "untimed" : "fresh";
  return info;
}

// Says whether the plan has the approvers the rules ask for.
// changes: from fromTable. records: how many records the approved rows touch.
// over: "second_approver_over_records" from the rules, or null when not set.
//
// At or under the limit, or with no limit, nothing is asked: the names in
// the plan are reported and that is all. Over it, every approved row needs
//   1. a first approver and the time of that approval,
//   2. a second approver and the time of that approval,
//   3. the same two names on every approved row, as approve writes them,
//   4. two names that differ. One name twice is one approver.
// The times themselves are checked by approvalOf: their form, the clock and
// the age limit.
//
// Returns { required, ok, state, message, approvedBy, secondApprovedBy,
// secondApprovedAt, records, over }. The names and the time are null unless
// every approved row agrees on them. state is "", approver_missing,
// second_missing, second_same or approvers_malformed.
function approversOf(changes, records, over) {
  const approved = changes.filter((change) => change.approved);
  const one = (values) => (new Set(values).size === 1 && values[0] ? values[0] : null);
  const info = {
    required: over !== null && approved.length > 0 && records > over,
    ok: true,
    state: "",
    message: "",
    approvedBy: one(approved.map((change) => change.approvedBy)),
    secondApprovedBy: one(approved.map((change) => change.secondApprovedBy)),
    secondApprovedAt: one(approved.map((change) => change.secondApprovedAt)),
    records,
    over,
  };
  if (!info.required) return info;
  const refuse = (state, message) =>
    Object.assign(info, {
      state,
      ok: false,
      message: `The approved rows touch ${records} ${records === 1 ? "record" : "records"}. The rules ask for two approvers above ${over} ("second_approver_over_records"). ${message}`,
    });
  const first = 'Run "guardrail approve" with --approver and the name of the person who approves.';
  const second = 'A second person runs "guardrail approve" on the approved file with --second-approver and their own name.';
  const both = `${first} After that, a second person runs it on the approved file with --second-approver and their own name.`;
  const blank = (pick) => approved.find((change) => nameKey(pick(change)) === "");
  const split = (pick) => new Set(approved.map((change) => nameKey(pick(change)))).size > 1;

  let row = blank((change) => change.approvedBy);
  if (row) return refuse("approver_missing", `Plan row ${row.row} names no approver. ${both}`);
  row = approved.find((change) => !change.approvedAt);
  if (row) return refuse("approver_missing", `Plan row ${row.row} has no time for its approval. ${both}`);
  if (split((change) => change.approvedBy)) return refuse("approvers_malformed", `The approved rows do not agree on who approved them. ${both}`);
  row = blank((change) => change.secondApprovedBy);
  if (row) return refuse("second_missing", `Plan row ${row.row} names no second approver. ${second}`);
  row = approved.find((change) => !change.secondApprovedAt);
  if (row) return refuse("second_missing", `Plan row ${row.row} has no time for its second approval. ${second}`);
  if (split((change) => change.secondApprovedBy)) return refuse("approvers_malformed", `The approved rows do not agree on who approved them second. ${second}`);
  if (nameKey(approved[0].approvedBy) === nameKey(approved[0].secondApprovedBy)) {
    return refuse("second_same", `Both approvals name "${approved[0].approvedBy.slice(0, 80)}". One name twice is one approver. ${second}`);
  }
  return info;
}

function hoursText(hours) {
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

// An age in plain words: minutes under an hour, hours under two days, then days.
function ageText(ms) {
  const part = (number, one) => `${number} ${one}${number === 1 ? "" : "s"}`;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return part(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return part(hours, "hour") + (minutes % 60 === 0 ? "" : " " + part(minutes % 60, "minute"));
  return part(Math.floor(hours / 24), "day") + (hours % 24 === 0 ? "" : " " + part(hours % 24, "hour"));
}

module.exports = {
  fromTable,
  withApproval,
  withSecondApproval,
  approvalOf,
  approversOf,
  nameKey,
  agentName,
  agentOf,
  AGENT_COLUMN,
  readTime,
  ageText,
  hoursText,
  COLUMNS,
  STAMP_COLUMNS,
  APPROVER_COLUMNS,
  HEADER,
  CLOCK_SLACK_MS,
  NOT_BOUND,
};
