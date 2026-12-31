// Checks every row of a plan against the data and the rules. Pure logic.
"use strict";

const csv = require("./csv.js");
const { quoted, count } = require("./text.js");
const { nameKey } = require("./plan.js");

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
// agent: { name, problem } from agentOf in lib/plan.js, the agent the plan
// names. When the rules have a section for that agent, it is added on top of
// the rules for everyone: a change must pass both. Every section's columns
// are checked against the file, whichever agent the plan names.
// Returns { ok, bound } or { ok: false, message }.
function bind(rules, headers, agent) {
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
  const sections = new Map();
  for (const [key, section] of rules.agents || []) {
    const mine = { name: section.name, protectedCols: new Set(), allowedCols: null, maxChanges: section.maxChanges, maxRecords: section.maxRecords, maxPercent: section.maxPercent, maxRecordsPerDay: section.maxRecordsPerDay };
    for (const name of section.protectedFields) {
      const col = findColumn(headers, name);
      if (col === -1) return missing(`protected_fields for the agent ${quoted(section.name)}`, name);
      mine.protectedCols.add(col);
    }
    if (section.allowedFields !== null) {
      mine.allowedCols = new Set();
      for (const name of section.allowedFields) {
        const col = findColumn(headers, name);
        if (col === -1) return missing(`allowed_fields for the agent ${quoted(section.name)}`, name);
        mine.allowedCols.add(col);
      }
    }
    sections.set(key, mine);
  }
  // Which agent the plan names, and what the rules say about that.
  const named = agent || { name: null, problem: "" };
  const who = { name: named.name, problem: named.problem, section: null };
  if (who.problem === "") {
    if (who.name === null) who.problem = rules.requireAgent ? "missing" : "";
    else {
      who.section = sections.get(nameKey(who.name)) || null;
      // With sections in the rules, a name that has none is a typing mistake
      // or a way around a section. It is refused, not waved through.
      if (who.section === null && sections.size > 0) who.problem = "unknown";
    }
  }
  return {
    ok: true,
    bound: {
      agent: who,
      agentNames: Array.from(sections.values(), (section) => section.name),
      maxRecordsPerDay: rules.maxRecordsPerDay === undefined ? null : rules.maxRecordsPerDay,
      // Set by the command line program when it has read a receipts folder.
      daily: null,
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

function plural(number) {
  return `${count(number)} ${number === 1 ? "record" : "records"}`;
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
  const section = bound.agent ? bound.agent.section : null;
  const forAgent = section ? ` for the agent ${quoted(section.name)}` : "";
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
      else if (section && section.protectedCols.has(col)) add("protected_field", `${quoted(fieldName)} is a protected field${forAgent}.`);
      else if (bound.allowedCols !== null && !bound.allowedCols.has(col)) add("field_not_allowed", `${quoted(fieldName)} is not in allowed_fields.`);
      else if (section && section.allowedCols !== null && !section.allowedCols.has(col)) add("field_not_allowed", `${quoted(fieldName)} is not in allowed_fields${forAgent}.`);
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
  const whole = (code, message) => planViolations.push({ code, message });
  const who = bound.agent || { name: null, problem: "" };
  if (who.problem === "mixed") whole("bad_agent", "The rows of the plan do not all name the same agent. One plan is the work of one agent: every row holds the same name in the agent column, or none does.");
  else if (who.problem === "malformed") whole("bad_agent", "The agent column holds something that is not a name. A name is up to 100 characters of plain text that starts with a letter or a digit.");
  else if (who.problem === "missing") whole("agent_missing", 'The plan names no agent, and the rules ask for one ("require_agent", which is on when the rules have sections for agents). Add an agent column with the same name on every row.');
  else if (who.problem === "unknown") whole("agent_unknown", `The plan names the agent ${quoted(who.name)}, and the rules have no section for it. The agents in the rules are: ${bound.agentNames.map((name) => quoted(name)).join(", ")}.`);

  // Each limit is checked for everyone first, then for the agent.
  if (bound.maxChanges !== null && scoped.length > bound.maxChanges) {
    whole("too_many_changes", `The plan has ${scoped.length} changes. The rules allow ${bound.maxChanges}.`);
  } else if (section && section.maxChanges !== null && scoped.length > section.maxChanges) {
    whole("too_many_changes", `The plan has ${scoped.length} changes. The rules allow ${section.maxChanges}${forAgent}.`);
  }
  if (bound.maxRecords !== null && touched.size > bound.maxRecords) {
    whole("too_many_records", `The plan touches ${touched.size} records. The rules allow ${bound.maxRecords}.`);
  } else if (section && section.maxRecords !== null && touched.size > section.maxRecords) {
    whole("too_many_records", `The plan touches ${touched.size} records. The rules allow ${section.maxRecords}${forAgent}.`);
  }
  if (bound.maxPercent !== null && percent > bound.maxPercent) {
    whole("too_large_share", `The plan touches ${round1(percent)}% of the records. The rules allow ${bound.maxPercent}%.`);
  } else if (section && section.maxPercent !== null && percent > section.maxPercent) {
    whole("too_large_share", `The plan touches ${round1(percent)}% of the records. The rules allow ${section.maxPercent}%${forAgent}.`);
  }
  // Limits across runs. daily: { broken, limits } from the receipts folder.
  // Each limit is { limit, used, runs, agent }: what the receipts of the last
  // 24 hours already hold, for everyone or for one agent.
  const daily = bound.daily;
  if (daily && daily.broken) {
    whole("receipts_chain_broken", `The receipts folder cannot be used, so apply would refuse. ${daily.broken}`);
  } else if (daily) {
    daily.limits.forEach((entry) => {
      if (entry.used + touched.size <= entry.limit) return;
      const by = entry.agent === null ? "" : ` by the agent ${quoted(entry.agent)}`;
      const total = entry.used + touched.size;
      // The code and its message start on one line, where the documents test looks for the code.
      whole("too_many_records_per_day", `This plan touches ${plural(touched.size)}. The receipts in the folder show ${plural(entry.used)} changed${by} in the last 24 hours, in ${entry.runs === 1 ? "1 run" : count(entry.runs) + " runs"}. Together that is ${count(total)}. The rules allow ${count(entry.limit)} in 24 hours${entry.agent === null ? "" : " for that agent"}.`);
    });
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
