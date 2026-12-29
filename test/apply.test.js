const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cells = require("../lib/cells.js");
const hash = require("../lib/hash.js");
const receiptFile = require("../lib/receipt.js");
const { guardrail, workspace, planText, DATA, RULES, FIXED_TIME } = require("../support/helpers.js");
const { version } = require("../package.json");

const ROWS = [
  ["1", "Owner", "Dana", "Priya", "Territory change", "yes"],
  ["2", "Stage", "Customer", "Churned", "Did not renew", "yes"],
  ["3", "Phone", "", "555-0103", "From the contract", ""],
];
const files = (t, rows, extra) => workspace(t, Object.assign({ "plan.csv": planText(rows || ROWS), "data.csv": DATA, "rules.json": RULES }, extra));
const apply = (at, ...more) => guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"), ...more);

test("apply writes the approved changes to a copy and leaves the export as it was", (t) => {
  const at = files(t);
  const before = fs.readFileSync(at("data.csv"));
  const result = apply(at);
  assert.equal(result.code, 0);
  assert.match(result.out, /Applied: 2 changes to 2 records/);
  assert.match(result.out, /Skipped: 1 row not approved/);
  assert.ok(fs.readFileSync(at("data.csv")).equals(before));
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), DATA.replace("1,Acme,Dana,", "1,Acme,Priya,").replace("2,Bolt,Marcus,Customer", "2,Bolt,Marcus,Churned"));
});

test("the receipt records the hashes, the ID column, each change and each skipped row", (t) => {
  const at = files(t);
  apply(at);
  const parsed = receiptFile.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.equal(parsed.ok, true, parsed.message);
  const receipt = parsed.receipt;
  assert.equal(receipt.tool, "agent-guardrail-starter");
  assert.equal(receipt.tool_version, version);
  assert.equal(receipt.applied_at, FIXED_TIME.toISOString());
  assert.equal(receipt.id_column, "ID");
  assert.deepEqual(receipt.data, { file: "data.csv", sha256: hash.sha256(fs.readFileSync(at("data.csv"))), records: 4 });
  assert.deepEqual(receipt.plan, { file: "plan.csv", sha256: hash.sha256(fs.readFileSync(at("plan.csv"))), rows: 3 });
  assert.deepEqual(receipt.rules, { file: "rules.json", sha256: hash.sha256(fs.readFileSync(at("rules.json"))) });
  assert.deepEqual(receipt.output, { file: "new.csv", sha256: hash.sha256(fs.readFileSync(at("new.csv"))) });
  assert.deepEqual(receipt.changes[0], { plan_row: 2, record_id: "1", field: "Owner", old_value: "Dana", old_raw: "Dana", new_value: "Priya", written_value: "Priya", reason: "Territory change" });
  assert.equal(receipt.changes.length, 2);
  assert.deepEqual(receipt.skipped, [{ plan_row: 4, record_id: "3", field: "Phone", why: "not approved" }]);
});

test("the receipt holds file names only, never folders", (t) => {
  const at = files(t);
  apply(at);
  assert.equal(fs.readFileSync(at("receipt.json"), "utf8").includes(path.dirname(at("plan.csv"))), false);
});

test("apply refuses when no row is approved", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "Territory change", ""]]);
  const result = apply(at);
  assert.equal(result.code, 1);
  assert.match(result.out, /no row of the plan is approved/);
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.equal(fs.existsSync(at("receipt.json")), false);
});

test("apply writes nothing at all when one approved row fails", (t) => {
  const at = files(t, ROWS.concat([["4", "Name", "Delta", "Delta Ltd", "Rebrand", "yes"]]));
  const result = apply(at);
  assert.equal(result.code, 1);
  assert.match(result.out, /Row 5 {2}4 {2}Name {2}protected_field/);
  assert.match(result.out, /Refused: an approved row fails the check\. Nothing was written\./);
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.equal(fs.existsSync(at("receipt.json")), false);
});

test("a failing row that is not approved does not block the approved ones", (t) => {
  const at = files(t, ROWS.concat([["4", "Name", "Delta", "Delta Ltd", "Rebrand", ""]]));
  const result = apply(at);
  assert.equal(result.code, 0);
  assert.match(result.out, /Skipped: 2 rows not approved/);
});

test("a stale plan is refused: the data changed after the plan was written", (t) => {
  const at = files(t);
  fs.writeFileSync(at("data.csv"), DATA.replace("1,Acme,Dana,", "1,Acme,Marcus,"));
  const result = apply(at);
  assert.equal(result.code, 1);
  assert.match(result.out, /stale_old_value/);
  assert.equal(fs.existsSync(at("new.csv")), false);
});

test("the limits count approved rows only", (t) => {
  const at = files(t, null, { "rules.json": JSON.stringify({ id_column: "ID", max_changes: 2, max_plan_age_hours: false }) });
  assert.equal(apply(at).code, 0);
  const over = files(t, null, { "rules.json": JSON.stringify({ id_column: "ID", max_changes: 1, max_plan_age_hours: false }) });
  const result = apply(over);
  assert.equal(result.code, 1);
  assert.match(result.out, /Whole plan {2}too_many_changes/);
  assert.equal(fs.existsSync(over("new.csv")), false);
});

test("--dry-run says what would change and writes nothing", (t) => {
  const at = files(t);
  const result = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--dry-run");
  assert.equal(result.code, 0);
  assert.match(result.out, /Dry run\. Would apply 2 changes to 2 records:/);
  assert.match(result.out, /Row 2 {2}1 {2}Owner: "Dana" -> "Priya"/);
  assert.match(result.out, /Would skip 1 row that is not approved\./);
  assert.match(result.out, /Nothing was written\./);
  const withNames = apply(at, "--dry-run");
  assert.equal(withNames.code, 0);
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.equal(fs.existsSync(at("receipt.json")), false);
});

test("--dry-run still refuses a plan that fails", (t) => {
  const at = files(t, [["4", "Name", "Delta", "Delta Ltd", "Rebrand", "yes"]]);
  assert.equal(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--dry-run").code, 1);
});

test("apply needs the rules, the data, --out and --receipt", (t) => {
  const at = files(t);
  assert.match(guardrail("apply", at("plan.csv"), "--data", at("data.csv"), "--out", at("n.csv"), "--receipt", at("r.json")).err, /apply needs --rules/);
  assert.match(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--out", at("n.csv"), "--receipt", at("r.json")).err, /apply needs --data/);
  assert.match(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--receipt", at("r.json")).err, /apply needs --out/);
  assert.match(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("n.csv")).err, /apply needs --receipt/);
  assert.equal(fs.existsSync(at("n.csv")), false);
});

test("--plan-sha256 lets apply run only on the exact file that was approved", (t) => {
  const at = files(t);
  const sha = hash.sha256(fs.readFileSync(at("plan.csv")));
  assert.equal(apply(at, "--plan-sha256", sha.toUpperCase()).code, 0);
  const again = files(t);
  fs.appendFileSync(again("plan.csv"), "4,Owner,Dana,Priya,Slipped in later,yes\n");
  const result = apply(again, "--plan-sha256", sha);
  assert.equal(result.code, 1);
  assert.match(result.out, /is not the file that was approved/);
  assert.equal(fs.existsSync(again("new.csv")), false);
  assert.match(apply(again, "--plan-sha256", "abc").err, /64 character SHA-256/);
});

test("every byte outside the changed cells is kept: quotes, spacing, line endings and the byte order mark", (t) => {
  const data = '\ufeffID;Name;Owner;Note\r\n1;"Acme; Inc.";"Dana";  spaced  \r\n\r\n2;Bolt;Marcus;"say ""hi"""\r\n3;Crane;Priya;last';
  const plan = planText([["1", "Owner", "Dana", "Priya", "why", "yes"], ["3", "Note", "last", "a;b", "why", "yes"]]);
  const at = files(t, null, { "plan.csv": plan, "data.csv": data, "rules.json": JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  assert.equal(apply(at).code, 0);
  const expected = data.replace('"Dana"', '"Priya"').replace(/last$/, '"a;b"');
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), expected);
});

test("a new value with a comma, a quote or a line break is written as one cell", (t) => {
  const plan = 'record_id,field,old_value,new_value,reason,approved\n1,Owner,Dana,"Raman, Priya ""PR""\nline two",why,yes\n';
  const at = files(t, null, { "plan.csv": plan });
  assert.equal(apply(at).code, 0);
  const table = cells.parse(fs.readFileSync(at("new.csv"), "utf8"));
  assert.equal(table.rows.length, 4);
  assert.equal(table.rows[0][2], 'Raman, Priya "PR"\nline two');
  assert.deepEqual(table.rows[1], ["2", "Bolt", "Marcus", "Customer", "555-0102"]);
});

test("apply --json prints the counts and hashes", (t) => {
  const at = files(t);
  const result = apply(at, "--json");
  const model = JSON.parse(result.out);
  assert.equal(model.ok, true);
  assert.equal(model.applied, 2);
  assert.equal(model.skipped, 1);
  assert.equal(model.output_sha256, hash.sha256(fs.readFileSync(at("new.csv"))));
});

test("apply --json reports a refusal as JSON too", (t) => {
  const at = files(t, [["4", "Name", "Delta", "Delta Ltd", "Rebrand", "yes"]]);
  const result = apply(at, "--json");
  assert.equal(result.code, 1);
  const model = JSON.parse(result.out);
  assert.equal(model.refused, "violations");
  assert.equal(model.ok, false);
});

test("a data file that is not valid UTF-8 is refused, because it could not be written back exactly", (t) => {
  const at = files(t);
  fs.writeFileSync(at("data.csv"), Buffer.concat([Buffer.from("ID,Name,Owner\n1,Acm"), Buffer.from([0xe9]), Buffer.from(",Dana\n")]));
  const result = apply(at);
  assert.equal(result.code, 2);
  assert.match(result.err, /not plain UTF-8 text/);
});

test("non-ASCII text in the data survives a run untouched", (t) => {
  const data = "ID,Name,Owner\n1,Café Zoë 東京,Dana\n2,Bolt,Marcus\n";
  const at = files(t, [["2", "Owner", "Marcus", "Zoë", "why", "yes"]], { "data.csv": data, "rules.json": JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  assert.equal(apply(at).code, 0);
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), data.replace("Marcus", "Zoë"));
});
