// Pins the numbers the README shows for the sample files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const cells = require("../lib/cells.js");
const hash = require("../lib/hash.js");
const { sample, guardrail, workspace } = require("../support/helpers.js");

const files = ["--rules", sample("rules.json"), "--data", sample("accounts.csv")];

test("the sample export has 30 made-up accounts", () => {
  const table = cells.parse(fs.readFileSync(sample("accounts.csv"), "utf8"));
  assert.equal(table.rows.length, 30);
  assert.deepEqual(table.headers, ["Account ID", "Account Name", "Website", "Phone", "Owner", "Stage", "Industry", "Annual Revenue", "Billing Email"]);
});

test("the sample plan has 12 rows: 7 pass and 5 fail, each for its own reason", () => {
  const result = guardrail("check", sample("plan.csv"), ...files, "--json");
  assert.equal(result.code, 1);
  const model = JSON.parse(result.out);
  assert.deepEqual(model.summary, { rows_checked: 12, pass: 7, fail: 5, violations: 5, records_touched: 11, percent_of_records: 36.7, rows_approved: 0 });
  const failing = model.rows.filter((row) => !row.ok).map((row) => [row.plan_row, row.record_id, row.violations.map((violation) => violation.code).join()]);
  assert.deepEqual(failing, [
    [6, "A-1009", "protected_field"],
    [7, "A-1007", "stale_old_value"],
    [8, "A-1019", "value_not_allowed"],
    [9, "A-1021", "blanking_forbidden"],
    [10, "A-1026", "missing_reason"],
  ]);
});

test("the clean sample plan passes: 8 changes to 7 records", () => {
  const result = guardrail("check", sample("plan-clean.csv"), ...files);
  assert.equal(result.code, 0);
  assert.match(result.out, /Rows checked: 8\nPass: 8\nFail: 0\nRecords touched: 7 of 30 \(23\.3%\)/);
});

test("approving the whole sample plan and applying it is refused, and writes nothing", (t) => {
  const at = workspace(t);
  assert.equal(guardrail("approve", sample("plan.csv"), "--all", "--out", at("approved.csv")).code, 0);
  const result = guardrail("apply", at("approved.csv"), ...files, "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(result.code, 1);
  assert.match(result.out, /Result: 5 violations in 5 rows\./);
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.equal(fs.existsSync(at("receipt.json")), false);
});

test("approving the sample plan with the check on approves the 7 rows that pass", (t) => {
  const at = workspace(t);
  const result = guardrail("approve", sample("plan.csv"), "--all", ...files, "--out", at("approved.csv"));
  assert.equal(result.code, 1);
  assert.match(result.out, /Approved: 7 of 12 rows/);
  const applied = guardrail("apply", at("approved.csv"), ...files, "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  assert.match(applied.out, /Applied: 7 changes to 7 records\nSkipped: 5 rows not approved/);
});

test("the sample walkthrough: approve, apply 8 changes, then undo gives back the original export byte for byte", (t) => {
  const at = workspace(t);
  const original = fs.readFileSync(sample("accounts.csv"));
  assert.match(guardrail("approve", sample("plan-clean.csv"), "--all", "--out", at("approved.csv")).out, /Approved: 8 of 8 rows/);
  const applied = guardrail("apply", at("approved.csv"), ...files, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  assert.match(applied.out, /Applied: 8 changes to 7 records\nSkipped: 0 rows not approved/);
  const changed = fs.readFileSync(at("accounts-new.csv"));
  assert.equal(changed.equals(original), false);
  assert.ok(fs.readFileSync(sample("accounts.csv")).equals(original), "the export itself was not touched");

  const undone = guardrail("undo", at("receipt.json"), "--data", at("accounts-new.csv"), "--out", at("accounts-restored.csv"));
  assert.equal(undone.code, 0);
  assert.match(undone.out, /Restored: 8 of 8 changes/);
  assert.match(undone.out, /byte for byte the original export/);
  const restored = fs.readFileSync(at("accounts-restored.csv"));
  assert.ok(restored.equals(original));
  assert.equal(hash.sha256(restored), hash.sha256(original));
});

test("the sample rules file reads back with every rule in it", () => {
  const rules = JSON.parse(fs.readFileSync(sample("rules.json"), "utf8"));
  assert.deepEqual(Object.keys(rules), ["id_column", "max_changes", "max_records", "max_percent_of_records", "allowed_fields", "protected_fields", "forbid_blanking", "allowed_values", "require_reason", "min_reason_length", "max_plan_age_hours"]);
});
