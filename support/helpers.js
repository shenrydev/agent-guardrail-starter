// Shared by the tests. Not part of the published package.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { run } = require("../lib/cli.js");

const root = path.join(__dirname, "..");
const sample = (name) => path.join(root, "sample", name);
const FIXED_TIME = new Date("2026-01-02T03:04:05.000Z");

// Runs the program in this process and collects what it prints.
function guardrail(...argv) {
  const out = [];
  const err = [];
  const code = run(argv, { out: (line) => out.push(line), err: (line) => err.push(line), now: () => FIXED_TIME });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guardrail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Writes files into a new temp folder and returns a function that gives their paths.
function workspace(t, files) {
  const dir = tempDir(t);
  Object.keys(files || {}).forEach((name) => fs.writeFileSync(path.join(dir, name), files[name]));
  return (name) => path.join(dir, name);
}

const PLAN_HEADER = "record_id,field,old_value,new_value,reason,approved";

// A plan file from rows of cells. Cells are written as they are, so a test
// that needs quotes or commas adds them itself.
function planText(rows) {
  return [PLAN_HEADER].concat(rows.map((row) => row.join(","))).join("\n") + "\n";
}

const DATA = ["ID,Name,Owner,Stage,Phone", "1,Acme,Dana,Prospect,555-0101", "2,Bolt,Marcus,Customer,555-0102", "3,Crane,Priya,Churned,", "4,Delta,Dana,Customer,555-0104"].join("\n") + "\n";

// Most tests type "yes" into a plan by hand, which carries no approval time,
// so these rules turn the age limit off. The tests of the limit itself, in
// test/expiry.test.js, use TIMED_RULES and plans saved by "approve".
const RULES = JSON.stringify({ id_column: "ID", protected_fields: ["Name"], require_reason: true, max_plan_age_hours: false });
const TIMED_RULES = JSON.stringify({ id_column: "ID", protected_fields: ["Name"], require_reason: true });

// The same as guardrail, with the clock set to the given time.
function guardrailAt(time, ...argv) {
  const out = [];
  const err = [];
  const code = run(argv, { out: (line) => out.push(line), err: (line) => err.push(line), now: () => new Date(time) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

// The names in a folder, sorted, so a test can show nothing was added.
function listing(dir) {
  return fs.readdirSync(dir).sort();
}

function everyFile(dir, found) {
  found = found || [];
  fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    if (entry.name === ".git" || entry.name === "node_modules") return;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) everyFile(full, found);
    else found.push(full);
  });
  return found;
}

module.exports = { root, sample, guardrail, tempDir, workspace, planText, PLAN_HEADER, DATA, RULES, TIMED_RULES, FIXED_TIME, everyFile, guardrailAt, listing };
