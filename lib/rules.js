// Reads a rules file. Pure logic: it takes text and returns checked rules.
// It never opens a file itself.
//
// A rules file sets limits. It cannot name a file to read or write, it cannot
// approve anything and it cannot turn on --force. The one check it can turn
// off is the age limit on an approval, and only by saying so in words:
// "max_plan_age_hours": false.
"use strict";

const { safeJson } = require("./text.js");
const { nameKey, agentName } = require("./plan.js");

const MAX_RULES_BYTES = 64 * 1024;
const MAX_LIST = 1000;
const MAX_TEXT = 500;
// The age limit on an approval when the rules do not set one, and the longest
// limit a rules file may set: one year.
const DEFAULT_MAX_AGE_HOURS = 24;
const MAX_AGE_HOURS = 8760;
const MAX_AGENTS = 100;

// Every key a rules file may use. Anything else is refused.
const KEYS = [
  "id_column",
  "max_changes",
  "max_records",
  "max_percent_of_records",
  "allowed_fields",
  "protected_fields",
  "forbid_blanking",
  "allowed_values",
  "require_reason",
  "min_reason_length",
  "max_plan_age_hours",
  "second_approver_over_records",
  "max_records_per_day",
  "require_agent",
  "agents",
];
// Every key the section of one agent may use. A section is added on top of
// the rules for everyone, so it can only make a run stricter for that agent.
const AGENT_KEYS = ["allowed_fields", "protected_fields", "max_changes", "max_records", "max_percent_of_records", "max_records_per_day"];

function fail(message) {
  return { ok: false, message };
}

function isName(value) {
  return typeof value === "string" && value.trim() !== "" && value.length <= MAX_TEXT;
}

function isCount(value, min) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= 1000000000;
}

// A list of column names: text only, no blanks, no repeats.
function nameList(value) {
  if (!Array.isArray(value) || value.length > MAX_LIST || !value.every(isName)) return null;
  const names = value.map((name) => name.trim());
  return new Set(names.map((name) => name.toLowerCase())).size === names.length ? names : null;
}

// text: the content of the rules file.
// Returns { ok: true, rules } or { ok: false, message }.
function parse(text) {
  if (typeof text !== "string" || text.length > MAX_RULES_BYTES) return fail("The rules file is too large. The limit is 64 KB.");
  let data;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return fail("The rules file is not valid JSON.");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) return fail("The rules file must hold one JSON object.");

  for (const key of Object.keys(data)) {
    if (!KEYS.includes(key)) return fail(`"${key}" is not a rule this tool knows. The rules are: ${KEYS.join(", ")}.`);
  }
  const has = (key) => Object.hasOwn(data, key);

  if (!has("id_column")) return fail('The rules file needs "id_column", the column that holds each record\'s ID.');
  if (!isName(data.id_column)) return fail('"id_column" must be a column name in quotes.');

  const rules = {
    idColumn: data.id_column.trim(),
    maxChanges: null,
    maxRecords: null,
    maxPercent: null,
    allowedFields: null,
    protectedFields: [],
    forbidBlanking: false,
    allowedValues: new Map(),
    requireReason: true,
    minReasonLength: 0,
    maxPlanAgeHours: DEFAULT_MAX_AGE_HOURS,
    secondApproverOverRecords: null,
    maxRecordsPerDay: null,
    requireAgent: false,
    agents: new Map(),
  };

  if (has("max_changes")) {
    if (!isCount(data.max_changes, 1)) return fail('"max_changes" must be a whole number, 1 or more.');
    rules.maxChanges = data.max_changes;
  }
  if (has("max_records")) {
    if (!isCount(data.max_records, 1)) return fail('"max_records" must be a whole number, 1 or more.');
    rules.maxRecords = data.max_records;
  }
  if (has("max_percent_of_records")) {
    const percent = data.max_percent_of_records;
    if (typeof percent !== "number" || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
      return fail('"max_percent_of_records" must be a number above 0 and up to 100.');
    }
    rules.maxPercent = percent;
  }
  if (has("allowed_fields")) {
    const names = nameList(data.allowed_fields);
    if (names === null || names.length === 0) return fail('"allowed_fields" must be a list of column names, with no repeats and at least one name.');
    rules.allowedFields = names;
  }
  if (has("protected_fields")) {
    const names = nameList(data.protected_fields);
    if (names === null) return fail('"protected_fields" must be a list of column names, with no repeats.');
    rules.protectedFields = names;
  }
  if (has("forbid_blanking")) {
    const value = data.forbid_blanking;
    if (typeof value === "boolean") rules.forbidBlanking = value;
    else {
      const names = nameList(value);
      if (names === null) return fail('"forbid_blanking" must be true, false, or a list of column names with no repeats.');
      rules.forbidBlanking = names;
    }
  }
  if (has("allowed_values")) {
    const map = data.allowed_values;
    if (map === null || typeof map !== "object" || Array.isArray(map)) return fail('"allowed_values" must be an object of column names, each with a list of values.');
    const fields = Object.keys(map);
    if (fields.length > MAX_LIST) return fail('"allowed_values" names too many columns.');
    const seen = new Set();
    for (const field of fields) {
      const values = map[field];
      if (!isName(field)) return fail('"allowed_values" has a blank column name.');
      if (seen.has(field.trim().toLowerCase())) return fail(`"allowed_values" names the column "${field.trim()}" twice.`);
      seen.add(field.trim().toLowerCase());
      const fine = Array.isArray(values) && values.length > 0 && values.length <= MAX_LIST && values.every((value) => typeof value === "string" && value.length <= MAX_TEXT);
      if (!fine) return fail(`"allowed_values" for "${field.trim()}" must be a list of text values, with at least one value.`);
      // A Map, so a column called "__proto__" or "constructor" is only a name.
      rules.allowedValues.set(field.trim(), values.slice());
    }
  }
  if (has("require_reason")) {
    if (typeof data.require_reason !== "boolean") return fail('"require_reason" must be true or false.');
    rules.requireReason = data.require_reason;
  }
  if (has("min_reason_length")) {
    if (!isCount(data.min_reason_length, 0) || data.min_reason_length > 10000) return fail('"min_reason_length" must be a whole number from 0 to 10000.');
    rules.minReasonLength = data.min_reason_length;
  }
  if (has("max_plan_age_hours")) {
    const hours = data.max_plan_age_hours;
    // Only the word false turns the limit off. 0, null and "" do not.
    if (hours === false) rules.maxPlanAgeHours = null;
    else if (typeof hours === "number" && Number.isFinite(hours) && hours > 0 && hours <= MAX_AGE_HOURS) rules.maxPlanAgeHours = hours;
    else return fail(`"max_plan_age_hours" must be a number above 0 and up to ${MAX_AGE_HOURS}, or false to turn the age limit off.`);
  }
  if (has("second_approver_over_records")) {
    // 0 asks for two approvers on every plan. Leaving the rule out asks for
    // none, which is how a rules file from before this rule reads.
    if (!isCount(data.second_approver_over_records, 0)) return fail('"second_approver_over_records" must be a whole number, 0 or more. Leave it out to never ask for a second approver.');
    rules.secondApproverOverRecords = data.second_approver_over_records;
  }
  if (has("max_records_per_day")) {
    if (!isCount(data.max_records_per_day, 1)) return fail('"max_records_per_day" must be a whole number, 1 or more.');
    rules.maxRecordsPerDay = data.max_records_per_day;
  }
  if (has("agents")) {
    const map = data.agents;
    if (!isObject(map)) return fail('"agents" must be an object of agent names, each with its own rules.');
    const names = Object.keys(map);
    if (names.length > MAX_AGENTS) return fail(`"agents" names too many agents. The limit is ${MAX_AGENTS}.`);
    for (const typed of names) {
      const name = agentName(typed);
      if (name === null) return fail('"agents" has a name that is not a name: up to 100 characters of plain text that starts with a letter or a digit.');
      // Names are compared as approver names are, so "Bot A" and "bot-a" are
      // one agent and cannot have two sections.
      if (rules.agents.has(nameKey(name))) return fail(`"agents" names the agent "${name}" twice. Names are compared by their letters and digits only, in any letter case.`);
      const section = agentSection(map[typed], name);
      if (!section.ok) return section;
      rules.agents.set(nameKey(name), section.section);
    }
  }
  // With sections for agents, a plan must say which agent wrote it, or an
  // agent could leave its name out to get away from its section.
  rules.requireAgent = rules.agents.size > 0;
  if (has("require_agent")) {
    if (typeof data.require_agent !== "boolean") return fail('"require_agent" must be true or false.');
    rules.requireAgent = data.require_agent;
  }
  return { ok: true, rules };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// The rules of one agent, from its section of the rules file.
function agentSection(data, name) {
  const where = `The rules for the agent "${name}"`;
  if (!isObject(data)) return fail(`${where} must be an object.`);
  for (const key of Object.keys(data)) {
    if (!AGENT_KEYS.includes(key)) return fail(`${where} use "${key}", which is not a rule an agent's section may hold. Those are: ${AGENT_KEYS.join(", ")}.`);
  }
  const has = (key) => Object.hasOwn(data, key);
  const section = { name, allowedFields: null, protectedFields: [], maxChanges: null, maxRecords: null, maxPercent: null, maxRecordsPerDay: null };
  if (has("allowed_fields")) {
    const names = nameList(data.allowed_fields);
    if (names === null || names.length === 0) return fail(`${where}: "allowed_fields" must be a list of column names, with no repeats and at least one name.`);
    section.allowedFields = names;
  }
  if (has("protected_fields")) {
    const names = nameList(data.protected_fields);
    if (names === null) return fail(`${where}: "protected_fields" must be a list of column names, with no repeats.`);
    section.protectedFields = names;
  }
  for (const [key, to] of [["max_changes", "maxChanges"], ["max_records", "maxRecords"], ["max_records_per_day", "maxRecordsPerDay"]]) {
    if (!has(key)) continue;
    if (!isCount(data[key], 1)) return fail(`${where}: "${key}" must be a whole number, 1 or more.`);
    section[to] = data[key];
  }
  if (has("max_percent_of_records")) {
    const percent = data.max_percent_of_records;
    if (typeof percent !== "number" || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
      return fail(`${where}: "max_percent_of_records" must be a number above 0 and up to 100.`);
    }
    section.maxPercent = percent;
  }
  return { ok: true, section };
}

// The rules used when a command is run without a rules file: only the checks
// against the data, with the ID column protected.
function bare(idColumn) {
  return {
    idColumn,
    maxChanges: null,
    maxRecords: null,
    maxPercent: null,
    allowedFields: null,
    protectedFields: [],
    forbidBlanking: false,
    allowedValues: new Map(),
    requireReason: false,
    minReasonLength: 0,
    maxPlanAgeHours: DEFAULT_MAX_AGE_HOURS,
    secondApproverOverRecords: null,
    maxRecordsPerDay: null,
    requireAgent: false,
    agents: new Map(),
  };
}

// The starter rules file printed by "guardrail init".
function starter(idColumn) {
  return (
    safeJson(
      {
        id_column: idColumn,
        max_changes: 50,
        max_records: 25,
        max_percent_of_records: 5,
        protected_fields: [],
        forbid_blanking: true,
        allowed_values: {},
        require_reason: true,
        min_reason_length: 10,
        max_plan_age_hours: DEFAULT_MAX_AGE_HOURS,
      }
    ) + "\n"
  );
}

module.exports = { parse, bare, starter, KEYS, AGENT_KEYS, MAX_RULES_BYTES, DEFAULT_MAX_AGE_HOURS, MAX_AGE_HOURS };
