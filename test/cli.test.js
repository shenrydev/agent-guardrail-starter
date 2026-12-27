const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs, UsageError } = require("../lib/cli.js");
const { root, sample, guardrail, workspace, planText, DATA, RULES } = require("../support/helpers.js");
const { version } = require("../package.json");

const files = (t, rows, extra) => workspace(t, Object.assign({ "plan.csv": planText(rows), "data.csv": DATA, "rules.json": RULES }, extra));

test("--version prints the version and --help prints the usage", () => {
  assert.deepEqual(guardrail("--version"), { code: 0, out: version, err: "" });
  assert.equal(guardrail("-v").out, version);
  const help = guardrail("--help");
  assert.equal(help.code, 0);
  ["check", "preview", "approve", "apply", "undo", "init", "Exit codes"].forEach((word) => assert.match(help.out, new RegExp(word)));
  assert.equal(guardrail("-h").out, help.out);
});

test("no command prints the usage and exits with 2", () => {
  const result = guardrail();
  assert.equal(result.code, 2);
  assert.match(result.out, /Usage/);
});

test("an unknown command or option is refused with exit code 2", () => {
  assert.equal(guardrail("delete", "x").code, 2);
  assert.match(guardrail("delete", "x").err, /Unknown command delete/);
  assert.equal(guardrail("check", "x", "--bogus").code, 2);
  assert.match(guardrail("check", "x", "--bogus").err, /Unknown option --bogus/);
});

test("an option that needs a value refuses another option in its place", () => {
  assert.throws(() => parseArgs(["apply", "p.csv", "--out", "--force"]), UsageError);
  assert.throws(() => parseArgs(["apply", "p.csv", "--out"]), /needs a value/);
  assert.deepEqual(parseArgs(["apply", "p.csv", "--out=--odd.csv"]).options, { out: "--odd.csv" });
  assert.throws(() => parseArgs(["apply", "--force=yes"]), /does not take a value/);
  assert.throws(() => parseArgs(["apply", "--out", "a.csv", "--out", "b.csv"]), /given twice/);
});

test("an option that belongs to another command is refused, never ignored", () => {
  const result = guardrail("check", "plan.csv", "--rules", "r.json", "--data", "d.csv", "--force");
  assert.equal(result.code, 2);
  assert.match(result.err, /--force does not work with "check"/);
  assert.match(guardrail("preview", "p.csv", "--data", "d.csv", "--out", "x.csv").err, /--out does not work with "preview"/);
  assert.match(guardrail("undo", "r.json", "--data", "d.csv", "--out", "x.csv", "--dry-run").err, /--dry-run does not work with "undo"/);
});

test("check needs the plan, the rules and the data", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", ""]]);
  assert.match(guardrail("check").err, /check needs the plan file/);
  assert.match(guardrail("check", at("plan.csv"), "--data", at("data.csv")).err, /check needs --rules/);
  assert.match(guardrail("check", at("plan.csv"), "--rules", at("rules.json")).err, /check needs --data/);
  assert.match(guardrail("check", at("plan.csv"), at("data.csv"), "--rules", at("rules.json"), "--data", at("data.csv")).err, /takes one file/);
});

test("a missing file, a folder and a file that is not a plan all exit with 2", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", ""]], { "notplan.csv": "a,b\n1,2\n", "empty.csv": "", "bad.json": "{" });
  const run = (plan, rules, data) => guardrail("check", plan, "--rules", rules, "--data", data);
  assert.match(run(at("nope.csv"), at("rules.json"), at("data.csv")).err, /Cannot find/);
  assert.match(run(path.dirname(at("plan.csv")), at("rules.json"), at("data.csv")).err, /is not a file/);
  assert.match(run(at("notplan.csv"), at("rules.json"), at("data.csv")).err, /missing the columns/);
  assert.match(run(at("empty.csv"), at("rules.json"), at("data.csv")).err, /empty/);
  assert.match(run(at("plan.csv"), at("bad.json"), at("data.csv")).err, /not valid JSON/);
  assert.match(run(at("plan.csv"), at("rules.json"), at("empty.csv")).err, /empty/);
  [run(at("nope.csv"), at("rules.json"), at("data.csv")), run(at("plan.csv"), at("bad.json"), at("data.csv"))].forEach((result) => assert.equal(result.code, 2));
});

test("check exits 0 on a clean plan and 1 on a plan with violations", (t) => {
  const good = files(t, [["1", "Owner", "Dana", "Priya", "why", ""]]);
  const clean = guardrail("check", good("plan.csv"), "--rules", good("rules.json"), "--data", good("data.csv"));
  assert.equal(clean.code, 0);
  assert.match(clean.out, /Result: clean\. 1 row checked, no violations\./);
  const bad = files(t, [["1", "Owner", "Dana", "Priya", "why", ""], ["2", "Name", "Bolt", "Bolt Ltd", "why", ""], ["9", "Owner", "x", "y", "", ""]]);
  const dirty = guardrail("check", bad("plan.csv"), "--rules", bad("rules.json"), "--data", bad("data.csv"));
  assert.equal(dirty.code, 1);
  assert.match(dirty.out, /Rows checked: 3\nPass: 1\nFail: 2/);
  assert.match(dirty.out, /Row 3 {2}2 {2}Name {2}protected_field/);
  assert.match(dirty.out, /Row 4 {2}9 {2}Owner {2}record_not_found/);
  assert.match(dirty.out, /Row 4 {2}9 {2}Owner {2}missing_reason/);
  assert.match(dirty.out, /Result: 3 violations in 2 rows\./);
});

test("check writes nothing", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", ""]]);
  const before = fs.readdirSync(path.dirname(at("plan.csv"))).sort();
  guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"));
  guardrail("preview", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"));
  assert.deepEqual(fs.readdirSync(path.dirname(at("plan.csv"))).sort(), before);
});

test("check --json prints one JSON document with every row and its violations", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", "yes"], ["2", "Name", "Bolt", "Bolt Ltd", "why", ""]]);
  const result = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--json");
  assert.equal(result.code, 1);
  const model = JSON.parse(result.out);
  assert.equal(model.ok, false);
  assert.deepEqual(model.summary, { rows_checked: 2, pass: 1, fail: 1, violations: 1, records_touched: 2, percent_of_records: 50, rows_approved: 1 });
  assert.equal(model.rows.length, 2);
  assert.equal(model.rows[0].ok, true);
  assert.equal(model.rows[0].approved, true);
  assert.deepEqual(model.rows[1].violations.map((violation) => violation.code), ["protected_field"]);
  assert.match(model.plan.sha256, /^[0-9a-f]{64}$/);
  assert.equal(model.data.records, 4);
  assert.deepEqual(model.changes_per_field, [{ field: "Name", changes: 1 }, { field: "Owner", changes: 1 }]);
});

test("check --format markdown prints a table of violations", (t) => {
  const at = files(t, [["2", "Name", "Bolt", "Bolt Ltd", "why", ""]]);
  const result = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--format", "markdown");
  assert.equal(result.code, 1);
  assert.match(result.out, /^## Plan check/);
  assert.match(result.out, /\| Plan row \| Record \| Field \| Violation \| Detail \|/);
  assert.match(result.out, /\| 2 \| 2 \| Name \| protected_field \| "Name" is a protected field\. \|/);
});

test("--format takes markdown or text and cannot be mixed with --json", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", ""]]);
  const base = ["check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv")];
  assert.match(guardrail(...base, "--format", "html").err, /--format takes markdown or text/);
  assert.match(guardrail(...base, "--format", "markdown", "--json").err, /not both/);
  assert.equal(guardrail(...base, "--format", "text").code, 0);
  assert.match(guardrail(...base, "--format", "md").out, /^## Plan check/);
});

test("check says when rows are already marked approved, and --approved-only checks only those", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", "yes"], ["2", "Name", "Bolt", "Bolt Ltd", "why", ""]]);
  const base = ["check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv")];
  assert.match(guardrail(...base).out, /1 row is already marked approved in this file\. This tool cannot tell who typed that\./);
  const only = guardrail(...base, "--approved-only");
  assert.equal(only.code, 0);
  assert.match(only.out, /Only the 1 approved row was checked, as apply does\./);
  assert.match(only.out, /Rows checked: 1/);
});

test("a rules file that names a column the data lacks stops the run", (t) => {
  const at = files(t, [["1", "Owner", "Dana", "Priya", "why", ""]], { "rules.json": JSON.stringify({ id_column: "ID", protected_fields: ["Nmae"] }) });
  const result = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"));
  assert.equal(result.code, 2);
  assert.match(result.err, /protected_fields names the column "Nmae", which is not in the data file/);
});

test("preview groups changes by record and counts them per field", (t) => {
  const at = files(t, [["2", "Owner", "Marcus", "Priya", "Territory", ""], ["1", "Stage", "Prospect", "Customer", "Signed", "yes"], ["2", "Stage", "Customer", "Churned", "Left", ""]]);
  const result = guardrail("preview", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--label", "Name");
  assert.equal(result.code, 0);
  assert.match(result.out, /Changes: 3 to 2 records \(50% of 4\)/);
  assert.match(result.out, /Approved so far: 1 of 3/);
  assert.match(result.out, /2 {2}Bolt\n {2}Row 2 {2}Owner: "Marcus" -> "Priya"\n {4}Reason: Territory\n {4}Approved: no {3}Check: ok\n {2}Row 4 {2}Stage: "Customer" -> "Churned"/);
  assert.match(result.out, /1 {2}Acme\n {2}Row 3 {2}Stage: "Prospect" -> "Customer"\n {4}Reason: Signed\n {4}Approved: yes/);
  assert.match(result.out, /Changes per field:\n {2}Stage {2}2\n {2}Owner {2}1/);
});

test("preview shows a problem next to the row and still exits 0", (t) => {
  const at = files(t, [["2", "Name", "Bolt", "Bolt Ltd", "", ""]]);
  const result = guardrail("preview", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"));
  assert.equal(result.code, 0);
  assert.match(result.out, /Check: protected_field, missing_reason/);
  assert.match(result.out, /Rows with a problem: 1/);
});

test("preview works with --id in place of a rules file, and needs one of the two", (t) => {
  const at = files(t, [["2", "Name", "Bolt", "Bolt Ltd", "", ""], ["2", "Owner", "Wrong", "Priya", "", ""]]);
  const result = guardrail("preview", at("plan.csv"), "--id", "ID", "--data", at("data.csv"));
  assert.equal(result.code, 0);
  assert.match(result.out, /Rules: none given/);
  assert.match(result.out, /Row 2 {2}Name: "Bolt" -> "Bolt Ltd"\n.*\n {4}Approved: no {3}Check: ok/);
  assert.match(result.out, /Check: stale_old_value/);
  assert.match(guardrail("preview", at("plan.csv"), "--data", at("data.csv")).err, /preview needs --rules, or --id/);
  assert.match(guardrail("preview", at("plan.csv"), "--id", "ID", "--rules", at("rules.json"), "--data", at("data.csv")).err, /not both/);
  assert.match(guardrail("preview", at("plan.csv"), "--id", "Nope", "--data", at("data.csv")).err, /ID column "Nope" is not in the data file/);
  assert.match(guardrail("preview", at("plan.csv"), "--id", "ID", "--data", at("data.csv"), "--label", "Nope").err, /--label names the column Nope/);
});

test("preview --format markdown prints one table of changes and one of counts", (t) => {
  const at = files(t, [["2", "Owner", "Marcus", "Priya", "Territory | change", ""]]);
  const result = guardrail("preview", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--format", "markdown", "--label", "Name");
  assert.match(result.out, /^## Proposed changes/);
  assert.match(result.out, /\| 2 Bolt \| 2 \| Owner \| Marcus \| Priya \| Territory \\\| change \| no \| ok \|/);
  assert.match(result.out, /\| Field \| Changes \|\n\|---\|---\|\n\| Owner \| 1 \|/);
});

test("preview --json prints the same model as check", (t) => {
  const at = files(t, [["2", "Owner", "Marcus", "Priya", "Territory", ""]]);
  const model = JSON.parse(guardrail("preview", at("plan.csv"), "--id", "ID", "--data", at("data.csv"), "--json").out);
  assert.equal(model.rules, null);
  assert.equal(model.rows[0].written_value, "Priya");
});

test("the program runs from the command line and sets the exit code", () => {
  const bin = path.join(root, "bin", "guardrail.js");
  const clean = spawnSync(process.execPath, [bin, "check", sample("plan-clean.csv"), "--rules", sample("rules.json"), "--data", sample("accounts.csv")], { encoding: "utf8" });
  assert.equal(clean.status, 0);
  assert.match(clean.stdout, /Result: clean/);
  const dirty = spawnSync(process.execPath, [bin, "check", sample("plan.csv"), "--rules", sample("rules.json"), "--data", sample("accounts.csv")], { encoding: "utf8" });
  assert.equal(dirty.status, 1);
  const usage = spawnSync(process.execPath, [bin, "check"], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /check needs the plan file/);
});
