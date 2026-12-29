const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const csv = require("../lib/csv.js");
const hash = require("../lib/hash.js");
const { guardrail, workspace, planText, DATA, RULES } = require("../support/helpers.js");

const ROWS = [
  ["1", "Owner", "Dana", "Priya", "Territory change", ""],
  ["2", "Owner", "Marcus", "Priya", "Territory change", "yes"],
  ["2", "Stage", "Customer", "Churned", "Did not renew", ""],
  ["3", "Phone", "", "555-0103", "From the contract", ""],
];
const files = (t, rows) => workspace(t, { "plan.csv": planText(rows || ROWS), "data.csv": DATA, "rules.json": RULES });
const approvedColumn = (file) => csv.parse(fs.readFileSync(file, "utf8")).rows.map((row) => row[5]);

test("approve --all marks every row yes in a new file and leaves the plan as it was", (t) => {
  const at = files(t);
  const before = fs.readFileSync(at("plan.csv"));
  const result = guardrail("approve", at("plan.csv"), "--all", "--out", at("approved.csv"));
  assert.equal(result.code, 0);
  assert.match(result.out, /Approved: 4 of 4 rows/);
  assert.deepEqual(approvedColumn(at("approved.csv")), ["yes", "yes", "yes", "yes"]);
  assert.ok(fs.readFileSync(at("plan.csv")).equals(before));
});

test("approve --fields approves only rows that change those fields", (t) => {
  const at = files(t);
  const result = guardrail("approve", at("plan.csv"), "--fields", "owner, Phone", "--out", at("approved.csv"));
  assert.match(result.out, /Approved: 3 of 4 rows/);
  assert.deepEqual(approvedColumn(at("approved.csv")), ["yes", "yes", "no", "yes"]);
});

test("approve --records approves only rows that change those records", (t) => {
  const at = files(t);
  guardrail("approve", at("plan.csv"), "--records", "2", "--out", at("approved.csv"));
  assert.deepEqual(approvedColumn(at("approved.csv")), ["no", "yes", "yes", "no"]);
});

test("--fields and --records together approve only rows that match both", (t) => {
  const at = files(t);
  guardrail("approve", at("plan.csv"), "--records", "2,3", "--fields", "Owner", "--out", at("approved.csv"));
  assert.deepEqual(approvedColumn(at("approved.csv")), ["no", "yes", "no", "no"]);
});

test("a yes that was already in the plan does not survive unless the row is picked", (t) => {
  const at = files(t);
  guardrail("approve", at("plan.csv"), "--records", "1", "--out", at("approved.csv"));
  assert.deepEqual(approvedColumn(at("approved.csv")), ["yes", "no", "no", "no"]);
});

test("approve needs a choice, and --all cannot be mixed with a pick", (t) => {
  const at = files(t);
  assert.match(guardrail("approve", at("plan.csv"), "--out", at("a.csv")).err, /Say what to approve/);
  assert.match(guardrail("approve", at("plan.csv"), "--all", "--fields", "Owner", "--out", at("a.csv")).err, /not both/);
  assert.match(guardrail("approve", at("plan.csv"), "--all").err, /approve needs --out/);
  assert.match(guardrail("approve", at("plan.csv"), "--all", "--out", at("a.txt")).err, /ends in \.csv/);
  assert.equal(fs.existsSync(at("a.csv")), false);
});

test("a field or record that no row of the plan names is a mistake, not an empty approval", (t) => {
  const at = files(t);
  assert.match(guardrail("approve", at("plan.csv"), "--fields", "Onwer", "--out", at("a.csv")).err, /--fields names Onwer, and no row of the plan changes that field/);
  assert.match(guardrail("approve", at("plan.csv"), "--records", "2,99", "--out", at("a.csv")).err, /--records names 99/);
  assert.match(guardrail("approve", at("plan.csv"), "--fields", " , ", "--out", at("a.csv")).err, /needs at least one name/);
  assert.equal(fs.existsSync(at("a.csv")), false);
});

test("approve never writes over the plan or an existing file", (t) => {
  const at = files(t);
  const before = fs.readFileSync(at("plan.csv"), "utf8");
  const onPlan = guardrail("approve", at("plan.csv"), "--all", "--out", at("plan.csv"), "--force");
  assert.equal(onPlan.code, 2);
  assert.match(onPlan.err, /is a file being read/);
  assert.equal(fs.readFileSync(at("plan.csv"), "utf8"), before);
  fs.writeFileSync(at("taken.csv"), "keep me");
  assert.match(guardrail("approve", at("plan.csv"), "--all", "--out", at("taken.csv")).err, /already exists\. Use --force/);
  assert.equal(fs.readFileSync(at("taken.csv"), "utf8"), "keep me");
  assert.equal(guardrail("approve", at("plan.csv"), "--all", "--out", at("taken.csv"), "--force").code, 0);
});

test("approve prints the SHA-256 of the file it saved", (t) => {
  const at = files(t);
  const result = guardrail("approve", at("plan.csv"), "--all", "--out", at("approved.csv"));
  const printed = /SHA-256: ([0-9a-f]{64})/.exec(result.out)[1];
  assert.equal(printed, hash.sha256(fs.readFileSync(at("approved.csv"))));
});

test("with --rules and --data, rows that fail the check are left unapproved and listed", (t) => {
  const at = files(t, ROWS.concat([["4", "Name", "Delta", "Delta Ltd", "Rebrand", ""], ["4", "Owner", "Wrong", "Priya", "Stale", ""]]));
  const result = guardrail("approve", at("plan.csv"), "--all", "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("approved.csv"));
  assert.equal(result.code, 1);
  assert.match(result.out, /Approved: 4 of 6 rows/);
  assert.match(result.out, /Not approved because they fail the check: 2/);
  assert.match(result.out, /Row 6 {2}4 {2}Name {2}protected_field/);
  assert.match(result.out, /Row 7 {2}4 {2}Owner {2}stale_old_value/);
  assert.deepEqual(approvedColumn(at("approved.csv")), ["yes", "yes", "yes", "yes", "no", "no"]);
});

test("with --rules and --data, a plan over a limit is not approved at all", (t) => {
  const at = files(t);
  fs.writeFileSync(at("rules.json"), JSON.stringify({ id_column: "ID", max_changes: 2 }));
  const result = guardrail("approve", at("plan.csv"), "--all", "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("approved.csv"));
  assert.equal(result.code, 1);
  assert.match(result.out, /too_many_changes/);
  assert.match(result.out, /Nothing was approved and nothing was written/);
  assert.equal(fs.existsSync(at("approved.csv")), false);
});

test("the limits count only the rows picked for approval", (t) => {
  const at = files(t);
  fs.writeFileSync(at("rules.json"), JSON.stringify({ id_column: "ID", max_changes: 2 }));
  const result = guardrail("approve", at("plan.csv"), "--records", "2", "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("approved.csv"));
  assert.equal(result.code, 0);
  assert.deepEqual(approvedColumn(at("approved.csv")), ["no", "yes", "yes", "no"]);
});

test("when every picked row fails, nothing is written", (t) => {
  const at = files(t, [["4", "Name", "Delta", "Delta Ltd", "Rebrand", ""]]);
  const result = guardrail("approve", at("plan.csv"), "--all", "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("approved.csv"));
  assert.equal(result.code, 1);
  assert.match(result.out, /nothing was approved and nothing was written/);
  assert.equal(fs.existsSync(at("approved.csv")), false);
});

test("--rules and --data go together on approve", (t) => {
  const at = files(t);
  assert.match(guardrail("approve", at("plan.csv"), "--all", "--rules", at("rules.json"), "--out", at("a.csv")).err, /give both --rules and --data/);
});

test("a plan with no approved column gets one", (t) => {
  const at = workspace(t, { "plan.csv": "record_id,field,old_value,new_value,reason\n1,Owner,Dana,Priya,why\n" });
  assert.equal(guardrail("approve", at("plan.csv"), "--all", "--out", at("approved.csv")).code, 0);
  assert.deepEqual(csv.parse(fs.readFileSync(at("approved.csv"), "utf8")).headers, ["record_id", "field", "old_value", "new_value", "reason", "approved", "approved_at", "approved_data_sha256"]);
});

test("formula-like cells in a plan are made safe in the approved copy, and the copy still checks and applies", (t) => {
  const data = "ID,Note,Owner\n1,=old(),Dana\n2,x,Marcus\n";
  const plan = 'record_id,field,old_value,new_value,reason,approved\n1,Note,=old(),"=HYPERLINK(""http://bad.example"")",@why,\n2,Owner,Marcus,-none-,+plus,\n';
  const at = workspace(t, { "plan.csv": plan, "data.csv": data, "rules.json": JSON.stringify({ id_column: "ID" }) });
  assert.equal(guardrail("approve", at("plan.csv"), "--all", "--out", at("approved.csv")).code, 0);
  const saved = csv.parse(fs.readFileSync(at("approved.csv"), "utf8")).rows;
  saved.forEach((row) => row.forEach((cell) => assert.doesNotMatch(cell, /^[=+\-@\t\r]/, cell)));
  assert.equal(saved[0][2], "'=old()");
  assert.equal(guardrail("check", at("approved.csv"), "--rules", at("rules.json"), "--data", at("data.csv")).code, 0);
  const applied = guardrail("apply", at("approved.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  const written = csv.parse(fs.readFileSync(at("new.csv"), "utf8")).rows;
  assert.equal(written[0][1], "'=HYPERLINK(\"http://bad.example\")");
  assert.equal(written[1][2], "'-none-");
});
