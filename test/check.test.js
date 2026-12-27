const test = require("node:test");
const assert = require("node:assert/strict");
const cells = require("../lib/cells.js");
const csv = require("../lib/csv.js");
const planFile = require("../lib/plan.js");
const rulesFile = require("../lib/rules.js");
const check = require("../lib/check.js");

const DATA = ["ID,Name,Owner,Stage,Phone", "1,Acme,Dana,Prospect,555-0101", "2,Bolt,Marcus,Customer,555-0102", "3,Crane,Priya,Churned,", "4,Delta,Dana,Customer,555-0104"].join("\n") + "\n";
const HEADER = "record_id,field,old_value,new_value,reason,approved\n";

// Runs a check and returns the outcome. rows: plan rows as CSV lines.
function run(rows, rules, options) {
  const table = cells.parse((options && options.data) || DATA);
  const plan = planFile.fromTable(csv.parse(HEADER + rows.join("\n") + "\n"));
  const parsed = rulesFile.parse(JSON.stringify(Object.assign({ id_column: "ID", require_reason: false }, rules)));
  assert.equal(parsed.ok, true, parsed.message);
  const bound = check.bind(parsed.rules, table.headers);
  assert.equal(bound.ok, true, bound.message);
  return check.verify(plan.changes, table, bound.bound, (options && options.scope) || (() => true));
}

const codes = (outcome, index) => outcome.results[index || 0].violations.map((violation) => violation.code);

test("a good row passes and knows where it lands", () => {
  const outcome = run(["2,Owner,Marcus,Priya,,"]);
  assert.deepEqual(codes(outcome), []);
  assert.equal(outcome.results[0].rowIndex, 1);
  assert.equal(outcome.results[0].col, 2);
  assert.equal(outcome.results[0].current, "Marcus");
  assert.equal(outcome.stats.passing, 1);
  assert.equal(outcome.stats.violations, 0);
});

test("a record that is not in the data is a violation", () => {
  assert.deepEqual(codes(run(["9,Owner,Marcus,Priya,,"])), ["record_not_found"]);
});

test("a row with no record ID is a violation", () => {
  assert.deepEqual(codes(run([",Owner,Marcus,Priya,,"])), ["missing_record_id"]);
});

test("a record ID on two rows of the data is a violation", () => {
  const outcome = run(["2,Owner,Marcus,Priya,,"], {}, { data: DATA + "2,Bolt Two,Marcus,Customer,\n" });
  assert.deepEqual(codes(outcome), ["record_not_unique"]);
  assert.match(outcome.results[0].violations[0].message, /on 2 rows/);
});

test("a field that is not a column is a violation, and so is a blank field", () => {
  assert.deepEqual(codes(run(["2,Region,x,y,,"])), ["unknown_field"]);
  assert.deepEqual(codes(run(["2,,x,y,,"])), ["unknown_field"]);
});

test("a field is found in any letter case when that points at one column", () => {
  assert.deepEqual(codes(run(["2,owner,Marcus,Priya,,"])), []);
  // Two headers that differ only in letter case: the second is renamed as it is read.
  const twin = "ID,Owner,owner\n1,a,b\n";
  assert.deepEqual(codes(run(["1,OWNER,a,c,,"], {}, { data: twin })), []);
  assert.deepEqual(codes(run(["1,owner (2),b,c,,"], {}, { data: twin })), []);
});

test("an old value that is not what the data holds is a stale row", () => {
  const outcome = run(["2,Owner,Dana,Priya,,"]);
  assert.deepEqual(codes(outcome), ["stale_old_value"]);
  assert.match(outcome.results[0].violations[0].message, /expects "Dana" but the data holds "Marcus"/);
});

test("old values are compared exactly, letter case and spaces included", () => {
  assert.deepEqual(codes(run(["2,Owner,marcus,Priya,,"])), ["stale_old_value"]);
  assert.deepEqual(codes(run(['2,Owner,"Marcus ",Priya,,'])), ["stale_old_value"]);
  assert.deepEqual(codes(run(["3,Phone,,555-0103,,"])), []);
  assert.deepEqual(codes(run(["3,Phone,none,555-0103,,"])), ["stale_old_value"]);
});

test("a change to the value already there is a violation", () => {
  assert.deepEqual(codes(run(["2,Owner,Marcus,Marcus,,"])), ["no_change"]);
});

test("two rows that change the same cell are a violation on the second row", () => {
  const outcome = run(["2,Owner,Marcus,Priya,,", "2,Owner,Marcus,Dana,,", "2,Stage,Customer,Churned,,"]);
  assert.deepEqual(codes(outcome, 0), []);
  assert.deepEqual(codes(outcome, 1), ["duplicate_cell"]);
  assert.match(outcome.results[1].violations[0].message, /Plan row 2 already changes this cell/);
  assert.deepEqual(codes(outcome, 2), []);
});

test("a row of the data that ends before the column has no cell to change", () => {
  assert.deepEqual(codes(run(["5,Phone,,555-0105,,"], {}, { data: DATA + "5,Echo\n" })), ["short_row"]);
});

test("the ID column can never change, with or without a rule", () => {
  const outcome = run(["2,ID,2,22,,"]);
  assert.deepEqual(codes(outcome), ["protected_field"]);
  assert.match(outcome.results[0].violations[0].message, /ID column/);
});

test("a protected field cannot change", () => {
  assert.deepEqual(codes(run(["2,Name,Bolt,Bolt Ltd,,"], { protected_fields: ["Name"] })), ["protected_field"]);
  assert.deepEqual(codes(run(["2,name,Bolt,Bolt Ltd,,"], { protected_fields: ["NAME"] })), ["protected_field"]);
});

test("with allowed_fields, only those fields may change", () => {
  const rules = { allowed_fields: ["Owner"] };
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,,"], rules)), []);
  assert.deepEqual(codes(run(["2,Stage,Customer,Churned,,"], rules)), ["field_not_allowed"]);
});

test("a field that is both protected and not allowed is reported once, as protected", () => {
  assert.deepEqual(codes(run(["2,Name,Bolt,Bolt Ltd,,"], { allowed_fields: ["Owner"], protected_fields: ["Name"] })), ["protected_field"]);
});

test("forbid_blanking true stops any cell being emptied, spaces included", () => {
  assert.deepEqual(codes(run(["2,Owner,Marcus,,,"], { forbid_blanking: true })), ["blanking_forbidden"]);
  assert.deepEqual(codes(run(['2,Owner,Marcus,"   ",,'], { forbid_blanking: true })), ["blanking_forbidden"]);
  assert.deepEqual(codes(run(["2,Owner,Marcus,,,"], { forbid_blanking: false })), []);
});

test("forbid_blanking as a list covers only the fields it names", () => {
  const rules = { forbid_blanking: ["Owner"] };
  assert.deepEqual(codes(run(["2,Owner,Marcus,,,"], rules)), ["blanking_forbidden"]);
  assert.deepEqual(codes(run(["2,Phone,555-0102,,,"], rules)), []);
});

test("allowed_values limits what a field may be set to", () => {
  const rules = { allowed_values: { Stage: ["Prospect", "Customer", "Churned"] } };
  assert.deepEqual(codes(run(["2,Stage,Customer,Churned,,"], rules)), []);
  assert.deepEqual(codes(run(["2,Stage,Customer,Lost,,"], rules)), ["value_not_allowed"]);
  assert.deepEqual(codes(run(["2,Stage,Customer,churned,,"], rules)), ["value_not_allowed"]);
  assert.deepEqual(codes(run(["2,Owner,Marcus,Anyone,,"], rules)), []);
});

test("a blank is allowed by allowed_values only when the list holds a blank", () => {
  assert.deepEqual(codes(run(["2,Stage,Customer,,,"], { allowed_values: { Stage: ["Customer"] } })), ["value_not_allowed"]);
  assert.deepEqual(codes(run(["2,Stage,Customer,,,"], { allowed_values: { Stage: ["Customer", ""] } })), []);
});

test("a reason is needed by default and can be given a least length", () => {
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,,"], { require_reason: true })), ["missing_reason"]);
  assert.deepEqual(codes(run(['2,Owner,Marcus,Priya,"  ",'], { require_reason: true })), ["missing_reason"]);
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,ok,"], { require_reason: true, min_reason_length: 10 })), ["reason_too_short"]);
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,long enough reason,"], { require_reason: true, min_reason_length: 10 })), []);
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,,"], { require_reason: false, min_reason_length: 10 })), []);
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,ok,"], { require_reason: false, min_reason_length: 10 })), ["reason_too_short"]);
});

test("an approved cell that is not understood is a violation", () => {
  assert.deepEqual(codes(run(["2,Owner,Marcus,Priya,,maybe"])), ["bad_approved"]);
});

test("one row can carry more than one violation", () => {
  assert.deepEqual(codes(run(["2,Name,Wrong,,,"], { protected_fields: ["Name"], forbid_blanking: true, require_reason: true })), ["stale_old_value", "protected_field", "blanking_forbidden", "missing_reason"]);
});

test("max_changes counts rows", () => {
  const rows = ["1,Owner,Dana,Priya,,", "2,Owner,Marcus,Priya,,", "2,Stage,Customer,Churned,,"];
  assert.deepEqual(run(rows, { max_changes: 3 }).planViolations, []);
  const outcome = run(rows, { max_changes: 2 });
  assert.deepEqual(outcome.planViolations.map((violation) => violation.code), ["too_many_changes"]);
  assert.equal(outcome.stats.violations, 1);
  assert.equal(outcome.stats.failing, 0);
});

test("max_records counts records, not rows", () => {
  const rows = ["1,Owner,Dana,Priya,,", "2,Owner,Marcus,Priya,,", "2,Stage,Customer,Churned,,"];
  assert.deepEqual(run(rows, { max_records: 2 }).planViolations, []);
  assert.deepEqual(run(rows, { max_records: 1 }).planViolations.map((violation) => violation.code), ["too_many_records"]);
});

test("max_percent_of_records is the share of records the plan touches", () => {
  const rows = ["1,Owner,Dana,Priya,,", "2,Owner,Marcus,Priya,,"];
  assert.deepEqual(run(rows, { max_percent_of_records: 50 }).planViolations, []);
  const outcome = run(rows, { max_percent_of_records: 49.9 });
  assert.deepEqual(outcome.planViolations.map((violation) => violation.code), ["too_large_share"]);
  assert.equal(outcome.stats.percent, 50);
  assert.equal(outcome.stats.recordsTouched, 2);
  assert.equal(outcome.stats.records, 4);
});

test("rows out of scope are not counted, not limited and never clash with rows in scope", () => {
  const rows = ["1,Owner,Dana,Priya,,yes", "2,Owner,Marcus,Priya,,", "1,Owner,Dana,Marcus,,"];
  const outcome = run(rows, { max_changes: 1 }, { scope: (change) => change.approved });
  assert.equal(outcome.stats.checked, 1);
  assert.deepEqual(outcome.planViolations, []);
  assert.deepEqual(codes(outcome, 2), []);
  assert.equal(outcome.stats.violations, 0);
});

test("the counts per field are sorted, largest first", () => {
  const outcome = run(["1,Stage,Prospect,Customer,,", "1,Owner,Dana,Priya,,", "2,Owner,Marcus,Priya,,"]);
  assert.deepEqual(outcome.stats.perField, [{ field: "Owner", changes: 2 }, { field: "Stage", changes: 1 }]);
});

test("a rule that names a column the data does not have is refused, not ignored", () => {
  const table = cells.parse(DATA);
  [{ protected_fields: ["Nmae"] }, { allowed_fields: ["Onwer"] }, { forbid_blanking: ["Fone"] }, { allowed_values: { Stagee: ["x"] } }, { id_column: "Record" }].forEach((extra) => {
    const parsed = rulesFile.parse(JSON.stringify(Object.assign({ id_column: "ID" }, extra)));
    const bound = check.bind(parsed.rules, table.headers);
    assert.equal(bound.ok, false, JSON.stringify(extra));
    assert.match(bound.message, /not in the data file/);
  });
});

test("columns named after object internals are only column names", () => {
  const data = "ID,__proto__,constructor,prototype\n1,a,b,c\n2,d,e,f\n";
  const rules = { protected_fields: ["prototype"], allowed_values: { constructor: ["x", "y"] }, forbid_blanking: ["__proto__"] };
  const outcome = run(["1,__proto__,a,z,,", "1,constructor,b,x,,", "2,constructor,e,nope,,", "1,prototype,c,z,,", "2,__proto__,d,,,"], rules, { data });
  assert.deepEqual(outcome.results.map((result) => result.violations.map((violation) => violation.code)), [[], [], ["value_not_allowed"], ["protected_field"], ["blanking_forbidden"]]);
  assert.deepEqual(outcome.stats.perField.map((entry) => entry.field).sort(), ["__proto__", "constructor", "prototype"]);
  assert.equal({}.a, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test("a plan saved by this tool, with apostrophes on formula-like cells, still matches the data", () => {
  const data = "ID,Note,Owner\n-7x,=old,Dana\n";
  const outcome = run(["'-7x,Note,'=old,plain,,"], {}, { data });
  assert.deepEqual(codes(outcome), []);
  assert.equal(outcome.results[0].rowIndex, 0);
});

test("a formula-like new value is planned to be written with an apostrophe", () => {
  const outcome = run(["2,Owner,Marcus,=cmd|x,,", "1,Phone,555-0101,+1 555 010 0142,,", "4,Phone,555-0104,-40,,"]);
  assert.deepEqual(outcome.results.map((result) => result.written), ["'=cmd|x", "+1 555 010 0142", "-40"]);
});

test("a new value that would be saved as the value already there is no change", () => {
  const data = "ID,Note\n1,'=x\n";
  assert.deepEqual(codes(run(["1,Note,'=x,=x,,"], {}, { data })), ["no_change"]);
});

test("messages built from file content hold no control characters", () => {
  const outcome = run(["2,Owner,\u001b[31mred,\u202ex,,", "\u0007bell,Own\u001ber,a,b,,"], { allowed_values: { Owner: ["Dana"] } });
  outcome.results.forEach((result) => {
    result.violations.forEach((violation) => assert.doesNotMatch(violation.message, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/));
  });
  assert.ok(outcome.stats.violations >= 3);
});
