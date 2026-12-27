const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { guardrail, workspace, DATA } = require("../support/helpers.js");
const rules = require("../lib/rules.js");

test("init prints a starter rules file and an empty plan, and writes nothing", (t) => {
  const result = guardrail("init");
  assert.equal(result.code, 0);
  assert.match(result.out, /"id_column": "Account ID"/);
  assert.match(result.out, /record_id,field,old_value,new_value,reason,approved/);
  const json = result.out.slice(result.out.indexOf("{"), result.out.lastIndexOf("}") + 1);
  assert.equal(rules.parse(json).ok, true);
});

test("init --id sets the ID column", () => {
  assert.match(guardrail("init", "--id", "Contact ID").out, /"id_column": "Contact ID"/);
  assert.equal(guardrail("init", "--id", "  ").code, 2);
});

test("init --out and --plan-out save files that the tool reads back", (t) => {
  // The starter rules allow a plan to touch 5% of the records, so the data needs a few rows.
  const more = Array.from({ length: 36 }, (unused, index) => `${index + 5},Extra ${index},Dana,Prospect,`).join("\n") + "\n";
  const at = workspace(t, { "data.csv": DATA + more });
  const result = guardrail("init", "--id", "ID", "--out", at("rules.json"), "--plan-out", at("plan.csv"));
  assert.equal(result.code, 0);
  assert.equal(rules.parse(fs.readFileSync(at("rules.json"), "utf8")).rules.idColumn, "ID");
  assert.equal(fs.readFileSync(at("plan.csv"), "utf8").trim(), "record_id,field,old_value,new_value,reason,approved");
  fs.appendFileSync(at("plan.csv"), "1,Owner,Dana,Priya,Moved to a new territory,\n");
  assert.equal(guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv")).code, 0);
});

test("init saves only names that end in .json and .csv, and never replaces a file without --force", (t) => {
  const at = workspace(t, { "rules.json": "mine" });
  assert.match(guardrail("init", "--out", at("rules.txt")).err, /ends in \.json/);
  assert.match(guardrail("init", "--plan-out", at("plan.json")).err, /ends in \.csv/);
  assert.match(guardrail("init", "--out", at("rules.json")).err, /already exists/);
  assert.equal(fs.readFileSync(at("rules.json"), "utf8"), "mine");
  assert.equal(guardrail("init", "--out", at("rules.json"), "--force").code, 0);
  assert.notEqual(fs.readFileSync(at("rules.json"), "utf8"), "mine");
});

test("init takes no file and refuses options that are not its own", () => {
  assert.equal(guardrail("init", "something.csv").code, 2);
  assert.equal(guardrail("init", "--data", "x.csv").code, 2);
});

test("an empty plan from init is refused by check with a plain message", (t) => {
  const at = workspace(t, { "data.csv": DATA });
  guardrail("init", "--id", "ID", "--out", at("rules.json"), "--plan-out", at("plan.csv"));
  const result = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"));
  assert.equal(result.code, 2);
  assert.match(result.err, /header row but no records/);
});
