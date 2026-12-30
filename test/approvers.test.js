// A plan that touches more records than "second_approver_over_records" needs
// two different approvers. Under the limit everything works as it did.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const plan = require("../lib/plan.js");
const rulesFile = require("../lib/rules.js");
const receiptFile = require("../lib/receipt.js");
const csv = require("../lib/csv.js");
const { guardrailAt, workspace, planText, DATA } = require("../support/helpers.js");

const HOUR = 60 * 60 * 1000;
const T0_TEXT = "2026-03-10T09:00:00.000Z";
const T0 = Date.parse(T0_TEXT);
const T1_TEXT = "2026-03-10T10:00:00.000Z";
const T1 = Date.parse(T1_TEXT);
const ESC = "\u001b";

// Three rows on three records.
const ROWS = [
  ["1", "Owner", "Dana", "Priya", "Territory change", ""],
  ["2", "Stage", "Customer", "Churned", "Contract ended", ""],
  ["4", "Owner", "Dana", "Marcus", "Territory change", ""],
];
const rulesWith = (more) => JSON.stringify(Object.assign({ id_column: "ID", protected_fields: ["Name"], require_reason: true }, more));

function files(t, over, more) {
  return workspace(t, Object.assign({ "plan.csv": planText(ROWS), "data.csv": DATA, "rules.json": rulesWith(over === undefined ? {} : { second_approver_over_records: over }) }, more));
}
const using = (at) => ["--rules", at("rules.json"), "--data", at("data.csv")];
const first = (at, time, ...more) => guardrailAt(time, "approve", at("plan.csv"), "--all", ...using(at), "--out", at("approved.csv"), ...more);
const second = (at, time, name, ...more) => guardrailAt(time, "approve", at("approved.csv"), "--second-approver", name, "--out", at("approved-2.csv"), ...more);
const apply = (at, time, file, ...more) => guardrailAt(time, "apply", at(file), ...using(at), "--out", at("new.csv"), "--receipt", at("receipt.json"), ...more);
const nothingWritten = (at) => {
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.equal(fs.existsSync(at("receipt.json")), false);
};
// The approved file with some cells of its approved rows replaced by hand.
function edit(at, from, to, change) {
  const table = csv.parse(fs.readFileSync(at(from), "utf8"));
  const rows = table.rows.map((row, index) => {
    const copy = row.slice();
    change((name, value) => (copy[table.headers.indexOf(name)] = value), index);
    return copy;
  });
  fs.writeFileSync(at(to), csv.serialize([table.headers].concat(rows)) + "\r\n");
}

test("the rule is a whole number, 0 or more, and a rules file without it asks for no second approver", () => {
  const parse = (value) => rulesFile.parse(`{"id_column":"ID","second_approver_over_records":${value}}`);
  assert.equal(rulesFile.parse('{"id_column":"ID"}').rules.secondApproverOverRecords, null);
  assert.equal(rulesFile.bare("ID").secondApproverOverRecords, null);
  assert.equal(parse("0").rules.secondApproverOverRecords, 0);
  assert.equal(parse("250").rules.secondApproverOverRecords, 250);
  ["-1", "1.5", '"5"', "null", "true", "false", "[]", "{}", "1e99"].forEach((value) => {
    const parsed = parse(value);
    assert.equal(parsed.ok, false, value);
    assert.match(parsed.message, /"second_approver_over_records" must be a whole number, 0 or more/);
  });
  assert.ok(rulesFile.KEYS.includes("second_approver_over_records"));
  assert.equal(JSON.parse(rulesFile.starter("ID")).second_approver_over_records, undefined);
});

test("at or under the limit, and with no limit, one approval with no name works exactly as before", (t) => {
  [undefined, 3, 100].forEach((over) => {
    const at = files(t, over);
    const approved = first(at, T0);
    assert.equal(approved.code, 0);
    assert.doesNotMatch(approved.out, /Two approvers|Approved by/);
    // The approved file has the columns it had before names existed, and no others.
    assert.equal(fs.readFileSync(at("approved.csv"), "utf8").split("\r\n")[0], "record_id,field,old_value,new_value,reason,approved,approved_at,approved_data_sha256");
    const applied = apply(at, T1, "approved.csv");
    assert.equal(applied.code, 0, applied.out);
    assert.match(applied.out, /^Approval: 2026-03-10T09:00:00\.000Z, 1 hour old\. Limit: 24 hours\.\nApplied: 3 changes to 3 records/);
    const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
    assert.deepEqual(Object.keys(receipt), ["tool", "tool_version", "receipt_version", "applied_at", "approved_at", "id_column", "data", "plan", "rules", "output", "changes", "skipped"]);
  });
});

test("an approved file saved by version 0.2.0 still applies, and a hand typed yes still applies when the rules turn the age limit off", (t) => {
  const sha = require("../lib/hash.js").sha256(Buffer.from(DATA));
  const old =
    "record_id,field,old_value,new_value,reason,approved,approved_at,approved_data_sha256\r\n" +
    `1,Owner,Dana,Priya,Territory change,yes,${T0_TEXT},${sha}\r\n` +
    `2,Stage,Customer,Churned,Contract ended,yes,${T0_TEXT},${sha}\r\n` +
    "4,Owner,Dana,Marcus,Territory change,no,,\r\n";
  const at = files(t, 2, { "approved.csv": old });
  const applied = apply(at, T1, "approved.csv");
  assert.equal(applied.code, 0, applied.out);
  assert.match(applied.out, /Applied: 2 changes to 2 records\nSkipped: 1 row not approved/);

  const typed = workspace(t, { "plan.csv": planText(ROWS.map((row) => row.slice(0, 5).concat("yes"))), "data.csv": DATA, "rules.json": rulesWith({ max_plan_age_hours: false }) });
  assert.equal(apply(typed, T1, "plan.csv").code, 0);
});

test("over the limit, a plan with one approval is refused at apply with the count and the limit, and nothing is written", (t) => {
  const at = files(t, 2);
  const unnamed = first(at, T0);
  assert.equal(unnamed.code, 0);
  assert.match(unnamed.out, /Two approvers needed: the approved rows touch 3 records, and the rules ask for a second approver above 2\. This approval names no one/);
  const refused = apply(at, T1, "approved.csv");
  assert.equal(refused.code, 1);
  assert.equal(
    refused.out,
    'Refused: The approved rows touch 3 records. The rules ask for two approvers above 2 ("second_approver_over_records"). Plan row 2 names no approver. Run "guardrail approve" with --approver and the name of the person who approves. After that, a second person runs it on the approved file with --second-approver and their own name. Nothing was written.'
  );
  nothingWritten(at);
  const json = JSON.parse(apply(at, T1, "approved.csv", "--json").out);
  assert.deepEqual([json.ok, json.refused, json.state], [false, "approver_missing", "approver_missing"]);
  assert.deepEqual(json.approvers, { approved_by: null, second_approved_by: null, second_approved_at: null, second_approver_required: true, records_touched_by_approved_rows: 3, second_approver_over_records: 2 });

  const named = first(at, T0, "--approver", "Dana Whitfield", "--force");
  assert.match(named.out, /\nApproved by: Dana Whitfield\n/);
  assert.match(named.out, /Two approvers needed: .* apply refuses this file until a second person runs: guardrail approve .*approved\.csv --second-approver <their name> --out <file>/);
  const half = apply(at, T1, "approved.csv");
  assert.equal(half.code, 1);
  assert.match(half.out, /touch 3 records\. The rules ask for two approvers above 2 .* Plan row 2 names no second approver\./);
  assert.equal(JSON.parse(apply(at, T1, "approved.csv", "--json").out).refused, "second_approver_missing");
  // The dry run is refused the same way, and so is the check that answers what apply would do.
  assert.equal(apply(at, T1, "approved.csv", "--dry-run").code, 1);
  const check = guardrailAt(T1, "check", at("approved.csv"), ...using(at), "--approved-only");
  assert.equal(check.code, 1);
  assert.match(check.out, /Approval: not usable\. The approved rows touch 3 records\./);
  assert.equal(guardrailAt(T1, "check", at("approved.csv"), ...using(at)).code, 0);
  nothingWritten(at);
});

test("two different approvers, each with a time, get a large plan through, and the receipt names both", (t) => {
  const at = files(t, 2);
  assert.equal(first(at, T0, "--approver", "Dana Whitfield").code, 0);
  const signed = second(at, T1, "Marcus Oyelaran", ...using(at));
  assert.equal(signed.code, 0, signed.out);
  assert.match(signed.out, /^Second approval: 3 of 3 rows, the rows Dana Whitfield approved\n/);
  assert.match(signed.out, /First approval: Dana Whitfield at 2026-03-10T09:00:00\.000Z\nSecond approval: Marcus Oyelaran at 2026-03-10T10:00:00\.000Z\napply refuses this file after 2026-03-11T09:00:00\.000Z, 24 hours from the first approval\./);
  assert.match(signed.out, /This tool cannot tell who typed them/);
  const table = csv.parse(fs.readFileSync(at("approved-2.csv"), "utf8"));
  assert.deepEqual(table.headers, ["record_id", "field", "old_value", "new_value", "reason", "approved", "approved_at", "approved_data_sha256", "approved_by", "second_approved_by", "second_approved_at"]);
  table.rows.forEach((row) => assert.deepEqual(row.slice(5, 7).concat(row.slice(8)), ["yes", T0_TEXT, "Dana Whitfield", "Marcus Oyelaran", T1_TEXT]));
  // The first approver's file was read, not changed.
  assert.doesNotMatch(fs.readFileSync(at("approved.csv"), "utf8"), /Marcus Oyelaran/);

  const applied = apply(at, T1 + HOUR, "approved-2.csv");
  assert.equal(applied.code, 0, applied.out);
  assert.match(applied.out, /^Approval: 2026-03-10T09:00:00\.000Z, 2 hours old\. Limit: 24 hours\. By: Dana Whitfield and Marcus Oyelaran, the two approvers the rules ask for\.\nApplied: 3 changes to 3 records/);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.deepEqual([receipt.approved_at, receipt.approved_by, receipt.second_approved_by, receipt.second_approved_at], [T0_TEXT, "Dana Whitfield", "Marcus Oyelaran", T1_TEXT]);
  assert.equal(receiptFile.parse(fs.readFileSync(at("receipt.json"), "utf8")).ok, true);
  const undone = guardrailAt(T1 + 2 * HOUR, "undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(undone.code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);

  const json = JSON.parse(guardrailAt(T1 + HOUR, "check", at("approved-2.csv"), ...using(at), "--json").out);
  assert.deepEqual(json.approvers, { approved_by: "Dana Whitfield", second_approved_by: "Marcus Oyelaran", second_approved_at: T1_TEXT, second_approver_required: true, records_touched_by_approved_rows: 3, second_approver_over_records: 2 });
  assert.match(guardrailAt(T1 + HOUR, "preview", at("approved-2.csv"), ...using(at)).out, /By: Dana Whitfield and Marcus Oyelaran, the two approvers the rules ask for\./);
});

test("one name twice is refused, however it is typed, by approve and by apply", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  ["Dana Whitfield", "dana whitfield", "  DANA   WHITFIELD ", "Dana Whitfield.", "Dana-Whitfield", "\uff24ana Whitfield", "Dana\u00a0Whitfield"].forEach((name) => {
    const again = second(at, T1, name);
    assert.equal(again.code, 1, name);
    assert.match(again.out, /^Refused: The first approval already names "Dana Whitfield"\. A second approver is a different person\. One name twice is one approver\. Nothing was written\.$/);
    assert.equal(fs.existsSync(at("approved-2.csv")), false);
  });
  // Typed into the file by hand, around approve.
  assert.equal(second(at, T1, "Marcus Oyelaran").code, 0);
  ["Dana Whitfield", "DANA WHITFIELD", "Dana  Whitfield!"].forEach((name) => {
    edit(at, "approved-2.csv", "forged.csv", (set) => set("second_approved_by", name));
    const refused = apply(at, T1, "forged.csv");
    assert.equal(refused.code, 1, name);
    assert.match(refused.out, /Both approvals name "Dana Whitfield"\. One name twice is one approver\./);
    assert.equal(JSON.parse(apply(at, T1, "forged.csv", "--json").out).refused, "second_approver_same");
  });
  nothingWritten(at);
});

test("a blank second approver is refused, on the command line and in the file", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  ["", "   ", "\t"].forEach((name) => {
    const result = guardrailAt(T1, "approve", at("approved.csv"), "--second-approver=" + name, "--out", at("approved-2.csv"));
    assert.equal(result.code, 2, JSON.stringify(name));
    assert.match(result.err, /--second-approver needs a name\. A blank name approves nothing\./);
  });
  ["...", "- -", "?!"].forEach((name) => {
    const result = guardrailAt(T1, "approve", at("approved.csv"), "--second-approver=" + name, "--out", at("approved-2.csv"));
    assert.equal(result.code, 2, name);
    assert.match(result.err, /needs a name with a letter or a digit in it/);
  });
  assert.equal(guardrailAt(T1, "approve", at("plan.csv"), "--all", "--approver=", "--out", at("x.csv")).code, 2);
  assert.equal(fs.existsSync(at("approved-2.csv")), false);

  assert.equal(second(at, T1, "Marcus Oyelaran").code, 0);
  ["", "   ", "...", "'"].forEach((name) => {
    edit(at, "approved-2.csv", "blanked.csv", (set, index) => index === 1 && set("second_approved_by", name));
    const refused = apply(at, T1, "blanked.csv");
    assert.equal(refused.code, 1, JSON.stringify(name));
    assert.match(refused.out, /Plan row 3 names no second approver\./);
  });
  edit(at, "approved-2.csv", "blanked.csv", (set) => set("approved_by", ""));
  assert.equal(JSON.parse(apply(at, T1, "blanked.csv", "--json").out).refused, "approver_missing");
  nothingWritten(at);
});

test("each approval has its own time, and both are held to the clock and the age limit", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  second(at, T0 + 23 * HOUR, "Marcus Oyelaran");
  // The second approval is an hour old, the first is over the limit.
  const late = apply(at, T0 + 25 * HOUR, "approved-2.csv");
  assert.equal(late.code, 1);
  assert.match(late.out, /^Refused: The plan was approved 25 hours ago, at 2026-03-10T09:00:00\.000Z\./);
  assert.equal(apply(at, T0 + 24 * HOUR, "approved-2.csv").code, 0);
  fs.rmSync(at("new.csv"));
  fs.rmSync(at("receipt.json"));

  const cases = [
    ["", 1, "second_approver_missing", /Plan row 2 has no time for its second approval/],
    ["yesterday", 1, "approval_malformed", /Plan row 2 has a second approval time that is not as approve writes it/],
    ["2026-03-10T10:00:00Z", 1, "approval_malformed", /second approval time/],
    ["2026-02-30T10:00:00.000Z", 1, "approval_malformed", /second approval time/],
    ["2999-01-01T00:00:00.000Z", 1, "approval_in_future", /later than this machine's clock/],
    // A second approval dated long ago makes the plan old.
    ["2026-01-01T00:00:00.000Z", 1, "plan_expired", /The plan was approved/],
  ];
  cases.forEach(([time, code, reason, message]) => {
    edit(at, "approved-2.csv", "edited.csv", (set) => set("second_approved_at", time));
    const result = apply(at, T1, "edited.csv");
    assert.equal(result.code, code, time);
    assert.match(result.out, message);
    assert.equal(JSON.parse(apply(at, T1, "edited.csv", "--json").out).refused, reason, time);
  });
  // A first approval with a name and no time is refused, also when the rules turn the age limit off.
  fs.writeFileSync(at("rules.json"), rulesWith({ second_approver_over_records: 2, max_plan_age_hours: false }));
  edit(at, "approved-2.csv", "edited.csv", (set) => {
    set("approved_at", "");
    set("approved_data_sha256", "none");
  });
  const untimed = apply(at, T0 + 23 * HOUR, "edited.csv");
  assert.equal(untimed.code, 1);
  assert.match(untimed.out, /Plan row 2 has no time for its approval/);
  nothingWritten(at);
});

test("a second approval is refused when the first has run out or the data file has changed", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  const late = second(at, T0 + 25 * HOUR, "Marcus Oyelaran", ...using(at));
  assert.equal(late.code, 1);
  assert.match(late.out, /^Refused: The plan was approved 25 hours ago/);
  fs.writeFileSync(at("data.csv"), DATA + "5,Echo,Dana,Prospect,555-0105\n");
  const moved = second(at, T1, "Marcus Oyelaran", ...using(at));
  assert.equal(moved.code, 1);
  assert.match(moved.out, /^Refused: The data file is not the one the plan was approved against/);
  assert.equal(fs.existsSync(at("approved-2.csv")), false);
  // A row that no longer passes the check is not approved a second time.
  fs.writeFileSync(at("data.csv"), DATA.replace("1,Acme,Dana", "1,Acme,Tom"));
  fs.writeFileSync(at("plan.csv"), planText(ROWS));
  const unbound = workspace(t, { "plan.csv": planText(ROWS), "data.csv": DATA, "rules.json": rulesWith({ second_approver_over_records: 2 }) });
  guardrailAt(T0, "approve", unbound("plan.csv"), "--all", "--approver", "Dana Whitfield", "--out", unbound("approved.csv"));
  fs.writeFileSync(unbound("data.csv"), DATA.replace("1,Acme,Dana", "1,Acme,Tom"));
  const stale = second(unbound, T1, "Marcus Oyelaran", ...using(unbound));
  assert.equal(stale.code, 1);
  assert.match(stale.out, /stale_old_value/);
  assert.match(stale.out, /Refused: An approved row fails the check, so the plan was not approved a second time\. Nothing was written\.$/);
  assert.equal(fs.existsSync(unbound("approved-2.csv")), false);
});

test("--second-approver only adds to an approval that names its approver, and picks no rows of its own", (t) => {
  const at = files(t, 2);
  const none = guardrailAt(T1, "approve", at("plan.csv"), "--second-approver", "Marcus Oyelaran", "--out", at("approved-2.csv"));
  assert.equal(none.code, 1);
  assert.match(none.out, /^Refused: No row of this file is approved/);
  first(at, T0);
  const unnamed = second(at, T1, "Marcus Oyelaran");
  assert.equal(unnamed.code, 1);
  assert.match(unnamed.out, /Plan row 2 is approved but names no approver/);
  first(at, T0, "--approver", "Dana Whitfield", "--force");
  [["--all"], ["--fields", "Owner"], ["--records", "1"], ["--approver", "Tom Halloran"]].forEach((extra) => {
    const result = second(at, T1, "Marcus Oyelaran", ...extra);
    assert.equal(result.code, 2, extra[0]);
    assert.match(result.err, new RegExp(`--second-approver adds to an approval that is already there, so it does not take ${extra[0]}\\.`));
  });
  assert.equal(second(at, T1, "Marcus Oyelaran", "--rules", at("rules.json")).code, 2);
  assert.equal(guardrailAt(T1, "check", at("plan.csv"), ...using(at), "--approver", "x").code, 2);
  assert.equal(guardrailAt(T1, "apply", at("plan.csv"), ...using(at), "--second-approver", "x", "--dry-run").code, 2);
  assert.equal(fs.existsSync(at("approved-2.csv")), false);

  // A partial approval: the second approver signs the rows the first picked, no more.
  guardrailAt(T0, "approve", at("plan.csv"), "--records", "1,2", ...using(at), "--approver", "Dana Whitfield", "--out", at("approved.csv"), "--force");
  assert.equal(second(at, T1, "Marcus Oyelaran").code, 0);
  const rows = csv.parse(fs.readFileSync(at("approved-2.csv"), "utf8")).rows;
  assert.deepEqual(rows.map((row) => [row[5], row[8], row[9], row[10]]), [["yes", "Dana Whitfield", "Marcus Oyelaran", T1_TEXT], ["yes", "Dana Whitfield", "Marcus Oyelaran", T1_TEXT], ["no", "", "", ""]]);
});

test("a new first approval starts again: the second approval and the old name do not survive it", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  second(at, T1, "Marcus Oyelaran");
  const again = guardrailAt(T1 + HOUR, "approve", at("approved-2.csv"), "--all", ...using(at), "--out", at("approved-3.csv"));
  assert.equal(again.code, 0);
  const table = csv.parse(fs.readFileSync(at("approved-3.csv"), "utf8"));
  table.rows.forEach((row) => assert.deepEqual(row.slice(8), ["", "", ""]));
  assert.equal(JSON.parse(apply(at, T1 + HOUR, "approved-3.csv", "--json").out).refused, "approver_missing");
  // An agent that types both names into a plan does not get them through approve.
  const typed = "record_id,field,old_value,new_value,reason,approved,approved_by,second_approved_by,second_approved_at\n" + ROWS.map((row) => row.slice(0, 5).concat("yes", "Dana Whitfield", "Marcus Oyelaran", T0_TEXT).join(",")).join("\n") + "\n";
  fs.writeFileSync(at("typed.csv"), typed);
  guardrailAt(T1, "approve", at("typed.csv"), "--all", ...using(at), "--approver", "Tom Halloran", "--out", at("approved-4.csv"));
  csv.parse(fs.readFileSync(at("approved-4.csv"), "utf8")).rows.forEach((row) => assert.deepEqual(row.slice(6, 9), ["Tom Halloran", "", ""]));
  nothingWritten(at);
});

test("the count is of records the approved rows touch, not of rows and not of rows left unapproved", (t) => {
  const rows = [
    ["1", "Owner", "Dana", "Priya", "Territory change", ""],
    ["1", "Stage", "Prospect", "Customer", "Signed", ""],
    ["2", "Stage", "Customer", "Churned", "Contract ended", ""],
    ["4", "Owner", "Dana", "Marcus", "Territory change", ""],
  ];
  const at = workspace(t, { "plan.csv": planText(rows), "data.csv": DATA, "rules.json": rulesWith({ second_approver_over_records: 2 }) });
  // Three rows on two records: at the limit, so one approver is enough.
  guardrailAt(T0, "approve", at("plan.csv"), "--records", "1,2", ...using(at), "--out", at("approved.csv"));
  assert.equal(apply(at, T1, "approved.csv").code, 0);
  // All four rows touch three records: over the limit.
  guardrailAt(T0, "approve", at("plan.csv"), "--all", ...using(at), "--out", at("approved.csv"), "--force");
  const refused = apply(at, T1, "approved.csv", "--force");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /The approved rows touch 3 records\. The rules ask for two approvers above 2 /);
  // With the rule at 0, a plan of one record needs two approvers.
  fs.writeFileSync(at("rules.json"), rulesWith({ second_approver_over_records: 0 }));
  guardrailAt(T0, "approve", at("plan.csv"), "--records", "4", ...using(at), "--approver", "Dana Whitfield", "--out", at("approved.csv"), "--force");
  const one = apply(at, T1, "approved.csv", "--force");
  assert.equal(one.code, 1);
  assert.match(one.out, /The approved rows touch 1 record\. The rules ask for two approvers above 0 /);
  second(at, T1, "Marcus Oyelaran");
  assert.equal(apply(at, T1, "approved-2.csv", "--force").code, 0);
});

test("approved rows that do not agree on their approvers are refused", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  second(at, T1, "Marcus Oyelaran");
  edit(at, "approved-2.csv", "mixed.csv", (set, index) => index === 2 && set("approved_by", "Tom Halloran"));
  assert.equal(JSON.parse(apply(at, T1, "mixed.csv", "--json").out).refused, "approvers_malformed");
  edit(at, "approved-2.csv", "mixed.csv", (set, index) => index === 2 && set("second_approved_by", "Tom Halloran"));
  const refused = apply(at, T1, "mixed.csv");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /The approved rows do not agree on who approved them second/);
  // Swapped names on one row: each row has two different names, but the rows disagree.
  edit(at, "approved-2.csv", "mixed.csv", (set, index) => {
    if (index !== 0) return;
    set("approved_by", "Marcus Oyelaran");
    set("second_approved_by", "Dana Whitfield");
  });
  assert.equal(apply(at, T1, "mixed.csv").code, 1);
  edit(at, "approved.csv", "mixed.csv", (set, index) => index === 0 && set("approved_by", "Marcus Oyelaran"));
  const signed = guardrailAt(T1, "approve", at("mixed.csv"), "--second-approver", "Priya Raman", "--out", at("mixed-2.csv"));
  assert.equal(signed.code, 1);
  assert.match(signed.out, /do not agree on who approved them/);
  nothingWritten(at);
});

test("a name is plain short text: nothing a terminal or a spreadsheet would act on gets into the file or onto the screen", (t) => {
  const at = files(t, 2);
  [`Dana${ESC}[31m`, "Dana\u202eWhitfield", "Dana\u0007", "x".repeat(101)].forEach((name) => {
    const result = guardrailAt(T0, "approve", at("plan.csv"), "--all", "--approver", name, "--out", at("approved.csv"));
    assert.equal(result.code, 2, JSON.stringify(name));
    assert.doesNotMatch(result.err, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
  });
  ["=HYPERLINK(1)", "@dana", "+dana", "-dana"].forEach((name) => {
    const result = guardrailAt(T0, "approve", at("plan.csv"), "--all", "--approver=" + name, "--out", at("approved.csv"));
    assert.equal(result.code, 2, name);
    assert.match(result.err, /starts with a letter or a digit/);
  });
  assert.equal(fs.existsSync(at("approved.csv")), false);

  // A comma, a quote and a line break in a name stay inside one cell.
  const odd = 'Whitfield, Dana "DW"';
  assert.equal(first(at, T0, "--approver", odd).code, 0);
  assert.equal(second(at, T1, "O'Laran,\nMarcus").code, 0);
  const table = csv.parse(fs.readFileSync(at("approved-2.csv"), "utf8"));
  assert.equal(table.rows.length, 3);
  table.rows.forEach((row) => assert.deepEqual([row[8], row[9]], [odd, "O'Laran, Marcus"]));
  assert.equal(apply(at, T1, "approved-2.csv").code, 0);

  // Names typed into the file by hand are never printed raw.
  const bad = `Dana${ESC}[2J\u202e\u009b31m`;
  edit(at, "approved-2.csv", "hostile.csv", (set) => {
    set("approved_by", bad);
    set("second_approved_by", bad);
  });
  const outputs = [
    apply(at, T1, "hostile.csv", "--force"),
    guardrailAt(T1, "check", at("hostile.csv"), ...using(at)),
    guardrailAt(T1, "check", at("hostile.csv"), ...using(at), "--format", "markdown"),
    guardrailAt(T1, "preview", at("hostile.csv"), ...using(at)),
    guardrailAt(T1, "approve", at("hostile.csv"), "--second-approver", "Priya Raman", "--out", at("x.csv")),
    guardrailAt(T1, "approve", at("hostile.csv"), "--second-approver", "Dana", "--out", at("y.csv")),
  ];
  outputs.forEach((result, index) => assert.doesNotMatch(result.out + result.err, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/, String(index)));
  assert.equal(outputs[0].code, 1);
  // A very long name typed into the file does not flood the message.
  edit(at, "approved-2.csv", "hostile.csv", (set) => {
    set("approved_by", "n".repeat(5000));
    set("second_approved_by", "N".repeat(5000));
  });
  assert.ok(apply(at, T1, "hostile.csv", "--force").out.length < 800);
});

test("names of object internals are only names", (t) => {
  const at = files(t, 2);
  assert.equal(first(at, T0, "--approver", "__proto__").code, 0);
  assert.equal(second(at, T1, "__PROTO__").code, 1);
  assert.equal(second(at, T1, "constructor").code, 0);
  assert.equal(apply(at, T1, "approved-2.csv").code, 0);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.deepEqual([receipt.approved_by, receipt.second_approved_by], ["__proto__", "constructor"]);
  assert.equal({}.polluted, undefined);
});

test("a receipt from before names existed still undoes, and a receipt with a name that is not text is refused", (t) => {
  const at = files(t, 2);
  first(at, T0, "--approver", "Dana Whitfield");
  second(at, T1, "Marcus Oyelaran");
  apply(at, T1, "approved-2.csv");
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  const old = Object.assign({}, receipt, { tool_version: "0.2.0" });
  ["approved_by", "second_approved_by", "second_approved_at"].forEach((key) => delete old[key]);
  assert.deepEqual(Object.keys(old), ["tool", "tool_version", "receipt_version", "applied_at", "approved_at", "id_column", "data", "plan", "rules", "output", "changes", "skipped"]);
  fs.writeFileSync(at("old.json"), JSON.stringify(old));
  assert.equal(guardrailAt(T1, "undo", at("old.json"), "--data", at("new.csv"), "--out", at("restored.csv")).code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
  ["approved_by", "second_approved_by", "second_approved_at"].forEach((key) => {
    [5, null, ["x"], { name: "x" }].forEach((value) => {
      const parsed = receiptFile.parse(JSON.stringify(Object.assign({}, receipt, { [key]: value })));
      assert.equal(parsed.ok, false, key);
    });
  });
  assert.equal(receiptFile.parse(JSON.stringify(Object.assign({}, receipt, { third_approved_by: "x" }))).ok, false);
});

test("approversOf asks for nothing at or under the limit and states its rules in order over it", () => {
  const change = (row, by, at, by2, at2) => ({ row, approved: true, approvedBy: by, approvedAt: at, secondApprovedBy: by2, secondApprovedAt: at2 });
  const state = (changes, records, over) => plan.approversOf(changes, records, over).state;
  const full = change(2, "A", T0_TEXT, "B", T1_TEXT);
  assert.deepEqual(plan.approversOf([], 0, 0), { required: false, ok: true, state: "", message: "", approvedBy: null, secondApprovedBy: null, secondApprovedAt: null, records: 0, over: 0 });
  assert.equal(plan.approversOf([change(2, "", "", "", "")], 500, null).required, false);
  assert.equal(plan.approversOf([change(2, "", "", "", "")], 5, 5).required, false);
  assert.equal(plan.approversOf([Object.assign({}, full, { approved: false })], 6, 5).required, false);
  assert.equal(state([full], 6, 5), "");
  assert.equal(state([change(2, "", "", "", "")], 6, 5), "approver_missing");
  assert.equal(state([change(2, "A", "", "B", T1_TEXT)], 6, 5), "approver_missing");
  assert.equal(state([full, change(3, "C", T0_TEXT, "", "")], 6, 5), "approvers_malformed");
  assert.equal(state([change(2, "A", T0_TEXT, "", "")], 6, 5), "second_missing");
  assert.equal(state([change(2, "A", T0_TEXT, "B", "")], 6, 5), "second_missing");
  assert.equal(state([full, change(3, "A", T0_TEXT, "C", T1_TEXT)], 6, 5), "approvers_malformed");
  assert.equal(state([change(2, "A", T0_TEXT, "a", T1_TEXT)], 6, 5), "second_same");
  // Changes from before these fields existed have none of them.
  assert.equal(state([{ row: 2, approved: true, approvedAt: T0_TEXT }], 6, 5), "approver_missing");
  assert.equal(plan.nameKey("  Dana  WHITFIELD. "), plan.nameKey("dana whitfield"));
  assert.notEqual(plan.nameKey("Dana Whitfield"), plan.nameKey("Dana Whitfeld"));
  assert.equal(plan.nameKey("\u200b . - "), "");
});

test("the limit on records in one plan is held when the plan is checked, when it is approved and again when it is applied", (t) => {
  const at = workspace(t, { "plan.csv": planText(ROWS), "data.csv": DATA, "rules.json": rulesWith({ max_records: 5 }) });
  assert.equal(first(at, T0).code, 0);
  // The rules get stricter after the approval. apply checks again.
  fs.writeFileSync(at("rules.json"), rulesWith({ max_records: 2 }));
  const message = /Whole plan  too_many_records\n    The plan touches 3 records\. The rules allow 2\./;
  const checked = guardrailAt(T1, "check", at("plan.csv"), ...using(at));
  assert.equal(checked.code, 1);
  assert.match(checked.out, message);
  const approved = guardrailAt(T1, "approve", at("plan.csv"), "--all", ...using(at), "--out", at("again.csv"));
  assert.equal(approved.code, 1);
  assert.match(approved.out, /Whole plan: too_many_records\. The plan touches 3 records\. The rules allow 2\.\nNothing was approved and nothing was written\./);
  assert.equal(fs.existsSync(at("again.csv")), false);
  const applied = apply(at, T1, "approved.csv");
  assert.equal(applied.code, 1);
  assert.match(applied.out, message);
  assert.match(applied.out, /Refused: an approved row fails the check\. Nothing was written\.$/);
  nothingWritten(at);
  // A rules file without the rule has no such limit.
  fs.writeFileSync(at("rules.json"), rulesWith({}));
  assert.equal(apply(at, T1, "approved.csv").code, 0);
});
