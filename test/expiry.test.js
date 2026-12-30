// An approval is good for a limited time, and only for the data file it was
// given on. Every test here sets the clock itself, so none depends on the
// real time.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const csv = require("../lib/csv.js");
const hash = require("../lib/hash.js");
const plan = require("../lib/plan.js");
const rules = require("../lib/rules.js");
const receiptFile = require("../lib/receipt.js");
const { guardrailAt, workspace, planText, PLAN_HEADER, DATA, RULES, TIMED_RULES } = require("../support/helpers.js");

const T0 = Date.parse("2026-03-10T09:00:00.000Z");
const T0_TEXT = "2026-03-10T09:00:00.000Z";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const ROWS = [
  ["1", "Owner", "Dana", "Priya", "Territory change", ""],
  ["2", "Stage", "Customer", "Churned", "Did not renew", ""],
  ["3", "Phone", "", "555-0103", "From the contract", ""],
];
const files = (t, extra) => workspace(t, Object.assign({ "plan.csv": planText(ROWS), "data.csv": DATA, "rules.json": TIMED_RULES }, extra));
const withRules = (at) => ["--rules", at("rules.json"), "--data", at("data.csv")];
const approveAt = (time, at, ...more) => guardrailAt(time, "approve", at("plan.csv"), "--out", at("approved.csv"), ...(more.length ? more : ["--all"]));
const applyAt = (time, at, ...more) => guardrailAt(time, "apply", at("approved.csv"), ...withRules(at), "--out", at("new.csv"), "--receipt", at("receipt.json"), ...more);
const wroteNothing = (at) => assert.deepEqual([fs.existsSync(at("new.csv")), fs.existsSync(at("receipt.json"))], [false, false]);
const table = (file) => csv.parse(fs.readFileSync(file, "utf8"));
const rulesWith = (limit) => JSON.stringify({ id_column: "ID", protected_fields: ["Name"], max_plan_age_hours: limit });
// A plan as approve would save it, with any text in the approval cells.
const stamped = (rows) => [PLAN_HEADER + ",approved_at,approved_data_sha256"].concat(rows.map((row) => row.join(","))).join("\n") + "\n";
// With no second argument the data cell holds the word none: approved without a data file.
const stampedRow = (time, sha) => ["1", "Owner", "Dana", "Priya", "Territory change", "yes", time, sha === undefined ? "none" : sha];

test("the rules: the age limit is 24 hours unless the rules say otherwise, and only the word false turns it off", () => {
  const parse = (value) => rules.parse(JSON.stringify(value));
  assert.equal(rules.DEFAULT_MAX_AGE_HOURS, 24);
  assert.equal(parse({ id_column: "ID" }).rules.maxPlanAgeHours, 24);
  assert.equal(rules.bare("ID").maxPlanAgeHours, 24);
  assert.equal(parse({ id_column: "ID", max_plan_age_hours: false }).rules.maxPlanAgeHours, null);
  [0.5, 1, 24, 72, 8760].forEach((hours) => assert.equal(parse({ id_column: "ID", max_plan_age_hours: hours }).rules.maxPlanAgeHours, hours));
  [0, -1, true, "24", "false", null, 8760.5, 1e9, [], [24], {}, ""].forEach((value) => {
    const parsed = parse({ id_column: "ID", max_plan_age_hours: value });
    assert.equal(parsed.ok, false, JSON.stringify(value));
    assert.match(parsed.message, /"max_plan_age_hours" must be a number above 0 and up to 8760, or false to turn the age limit off\./);
  });
  ["NaN", "Infinity", "-Infinity", "1e999"].forEach((value) => assert.equal(rules.parse(`{"id_column":"ID","max_plan_age_hours":${value}}`).ok, false, value));
  assert.ok(rules.KEYS.includes("max_plan_age_hours"));
  assert.equal(JSON.parse(rules.starter("ID")).max_plan_age_hours, 24);
});

test("an approval time is read in one form only, and a date that does not exist is refused", () => {
  assert.equal(plan.readTime(T0_TEXT), T0);
  assert.equal(plan.readTime("2024-02-29T23:59:59.999Z"), Date.UTC(2024, 1, 29, 23, 59, 59, 999));
  [
    "",
    "yesterday",
    "now",
    "2026-03-10",
    "2026-03-10T09:00:00Z",
    "2026-03-10T09:00:00.000",
    "2026-03-10T09:00:00.000+00:00",
    "2026-03-10 09:00:00.000Z",
    "2026-03-10t09:00:00.000z",
    " 2026-03-10T09:00:00.000Z",
    "2026-03-10T09:00:00.000Z\n",
    "2026-02-30T00:00:00.000Z",
    "2025-02-29T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z",
    "2026-00-10T00:00:00.000Z",
    "2026-03-10T24:00:00.000Z",
    "2026-03-10T09:60:00.000Z",
    "2026-03-10T09:00:60.000Z",
    "1773133200000",
    "+002026-03-10T09:00:00.000Z",
    "=NOW()",
    "2026-03-10T09:00:00.000Z,2026-03-10T09:00:00.000Z",
  ].forEach((text) => assert.equal(plan.readTime(text), null, JSON.stringify(text)));
  [null, undefined, 0, T0, new Date(T0), {}, [T0_TEXT]].forEach((value) => assert.equal(plan.readTime(value), null));
});

test("an age is said in plain words", () => {
  assert.equal(plan.ageText(0), "less than a minute");
  assert.equal(plan.ageText(59999), "less than a minute");
  assert.equal(plan.ageText(MINUTE), "1 minute");
  assert.equal(plan.ageText(59 * MINUTE), "59 minutes");
  assert.equal(plan.ageText(HOUR), "1 hour");
  assert.equal(plan.ageText(25 * HOUR + 30 * MINUTE), "25 hours 30 minutes");
  assert.equal(plan.ageText(48 * HOUR), "2 days");
  assert.equal(plan.ageText(73 * HOUR + 5 * MINUTE), "3 days 1 hour");
  assert.equal(plan.hoursText(1), "1 hour");
  assert.equal(plan.hoursText(0.5), "0.5 hours");
});

test("approve stamps the approved rows with the time on the clock, and the other rows with nothing", (t) => {
  const at = files(t);
  const result = approveAt(T0, at, "--records", "1,3");
  assert.equal(result.code, 0);
  assert.match(result.out, /^Approved at: 2026-03-10T09:00:00\.000Z$/m);
  assert.match(result.out, /apply refuses this file once the approval is older than "max_plan_age_hours" in the rules, 24 hours unless the rules say otherwise\./);
  const saved = table(at("approved.csv"));
  assert.deepEqual(saved.headers, ["record_id", "field", "old_value", "new_value", "reason", "approved", "approved_at", "approved_data_sha256"]);
  assert.deepEqual(saved.rows.map((row) => row.slice(5)), [["yes", T0_TEXT, "none"], ["no", "", ""], ["yes", T0_TEXT, "none"]]);
});

test("approve with --rules and --data also records the SHA-256 of the data file, and says when the approval runs out", (t) => {
  const at = files(t);
  const result = approveAt(T0, at, "--all", ...withRules(at));
  const sha = hash.sha256(fs.readFileSync(at("data.csv")));
  assert.match(result.out, new RegExp(`^Approved against data SHA-256: ${sha}$`, "m"));
  assert.match(result.out, /^apply refuses this file after 2026-03-11T09:00:00\.000Z, 24 hours from the approval\.$/m);
  assert.match(result.out, /apply also refuses it if the data file is no longer the one it was approved against\./);
  const saved = table(at("approved.csv"));
  assert.deepEqual(saved.headers.slice(5), ["approved", "approved_at", "approved_data_sha256"]);
  saved.rows.forEach((row) => assert.deepEqual(row.slice(5), ["yes", T0_TEXT, sha]));

  fs.writeFileSync(at("rules.json"), rulesWith(1.5));
  assert.match(guardrailAt(T0, "approve", at("plan.csv"), "--all", ...withRules(at), "--out", at("b.csv")).out, /after 2026-03-10T10:30:00\.000Z, 1\.5 hours from the approval\./);
  fs.writeFileSync(at("rules.json"), rulesWith(false));
  assert.match(guardrailAt(T0, "approve", at("plan.csv"), "--all", ...withRules(at), "--out", at("c.csv")).out, /The rules turn the age limit off, so this approval does not expire\./);
});

test("a time, a hash or a formula typed into the plan before approval does not survive it", (t) => {
  const planned = stamped([
    ["1", "Owner", "Dana", "Priya", "Territory change", "yes", "2099-01-01T00:00:00.000Z", "a".repeat(64)],
    ["2", "Stage", "Customer", "Churned", "Did not renew", "yes", "=NOW()", "=HYPERLINK(1)"],
  ]);
  const at = files(t, { "plan.csv": planned });
  assert.equal(approveAt(T0, at, "--records", "1").code, 0);
  const saved = table(at("approved.csv"));
  assert.deepEqual(saved.rows.map((row) => row.slice(5)), [["yes", T0_TEXT, "none"], ["no", "", ""]]);
  assert.equal(applyAt(T0 + HOUR, at).code, 0);
});

test("approving an approved file again without a data file gives it the new time, writes the word none and says the binding is gone", (t) => {
  const at = files(t);
  approveAt(T0, at, "--all", ...withRules(at));
  const again = guardrailAt(T0 + 30 * HOUR, "approve", at("approved.csv"), "--all", "--out", at("again.csv"));
  assert.equal(again.code, 0);
  table(at("again.csv")).rows.forEach((row) => assert.deepEqual(row.slice(5), ["yes", "2026-03-11T15:00:00.000Z", "none"]));
  assert.match(again.out, /^Not bound to a data file: the plan named one before, and this approval does not\. apply will take any data file that passes the check\. To bind it, run approve with --rules and --data\.$/m);
  assert.doesNotMatch(again.out, /Approved against data SHA-256|apply also refuses it if the data file/);
  // Approved once more with the data file, it is bound again and the line is gone.
  const bound = guardrailAt(T0 + 31 * HOUR, "approve", at("again.csv"), "--all", ...withRules(at), "--out", at("bound.csv"));
  assert.doesNotMatch(bound.out, /Not bound/);
  const sha = hash.sha256(fs.readFileSync(at("data.csv")));
  table(at("bound.csv")).rows.forEach((row) => assert.equal(row[7], sha));
});

test("approve without a data file always writes the data column, with the word none, and says the approval is not bound", (t) => {
  const at = files(t);
  const result = approveAt(T0, at, "--records", "1");
  assert.equal(result.code, 0);
  assert.match(result.out, /^Not bound to a data file: no --data was given\. apply will take any data file that passes the check\. To bind it, run approve with --rules and --data\.$/m);
  const saved = table(at("approved.csv"));
  assert.equal(saved.headers[7], "approved_data_sha256");
  assert.deepEqual(saved.rows.map((row) => row[7]), ["none", "", ""]);

  const applied = applyAt(T0 + HOUR, at);
  assert.equal(applied.code, 0);
  assert.match(applied.out, /^Approval: 2026-03-10T09:00:00\.000Z, 1 hour old\. Limit: 24 hours\. Not bound to a data file: the approval names none, so any data file that passes the check is accepted\.$/m);
  const json = JSON.parse(applyAt(T0 + HOUR, at, "--json", "--force").out);
  assert.deepEqual([json.approval.data_bound, json.approval.data_sha256], [false, null]);
  const checked = guardrailAt(T0 + HOUR, "check", at("approved.csv"), ...withRules(at));
  assert.match(checked.out, /Limit: 24 hours\. Not bound to a data file:/);
  assert.match(guardrailAt(T0 + HOUR, "preview", at("approved.csv"), ...withRules(at), "--format", "markdown").out, /Not bound to a data file:/);
});

test("a bound approval says nothing about being unbound, and --json says it is bound", (t) => {
  const at = files(t);
  approveAt(T0, at, "--all", ...withRules(at));
  const applied = applyAt(T0 + HOUR, at);
  assert.equal(applied.code, 0);
  assert.match(applied.out, /^Approval: 2026-03-10T09:00:00\.000Z, 1 hour old\. Limit: 24 hours\.$/m);
  assert.doesNotMatch(applied.out, /Not bound/);
  const json = JSON.parse(applyAt(T0 + HOUR, at, "--json", "--force").out);
  assert.deepEqual([json.approval.data_bound, json.approval.data_sha256], [true, hash.sha256(fs.readFileSync(at("data.csv")))]);
});

// The header and rows of a saved plan, with one change made to them.
const edited = (file, change) => {
  const saved = table(file);
  const rows = [saved.headers].concat(saved.rows);
  return csv.serialize(change(rows)) + "\n";
};
// A different export: one record more, and no cell the plan touches is changed.
const OTHER_DATA = DATA + "5,Echo,Dana,Prospect,555-0105\n";

test("blanking the data hash cells does not unbind an approval: apply refuses the plan, with or without an age limit", (t) => {
  [TIMED_RULES, RULES].forEach((rulesText) => {
    const at = files(t, { "rules.json": rulesText });
    assert.equal(approveAt(T0, at, "--all", ...withRules(at)).code, 0);
    const column = table(at("approved.csv")).headers.indexOf("approved_data_sha256");
    assert.equal(column, 7);
    fs.writeFileSync(at("approved.csv"), edited(at("approved.csv"), (rows) => rows.map((row, index) => (index === 0 ? row : row.map((cell, place) => (place === column ? "" : cell))))));
    fs.writeFileSync(at("data.csv"), OTHER_DATA);
    const result = applyAt(T0 + MINUTE, at);
    assert.equal(result.code, 1);
    assert.equal(
      result.out,
      'Refused: Plan row 2 is approved but its approved_data_sha256 cell is blank. approve writes the SHA-256 of the data file there, or the word none, so a blank cell means it was removed. Check the plan against the data and run "guardrail approve" again. Nothing was written.'
    );
    wroteNothing(at);
    const json = JSON.parse(applyAt(T0 + MINUTE, at, "--json").out);
    assert.deepEqual([json.ok, json.refused, json.state, json.data_bound], [false, "approval_data_missing", "data_missing", false]);
    wroteNothing(at);
    assert.equal(guardrailAt(T0 + MINUTE, "apply", at("approved.csv"), ...withRules(at), "--dry-run").code, 1);
    assert.equal(guardrailAt(T0 + MINUTE, "check", at("approved.csv"), ...withRules(at), "--approved-only").code, 1);
    assert.match(guardrailAt(T0 + MINUTE, "check", at("approved.csv"), ...withRules(at)).out, /Approval: not usable\. Plan row 2 is approved but its approved_data_sha256 cell is blank\./);
    // Blanking only some of the cells is refused too.
    fs.writeFileSync(at("data.csv"), DATA);
    assert.equal(approveAt(T0, at, "--all", ...withRules(at), "--force").code, 0);
    fs.writeFileSync(at("approved.csv"), edited(at("approved.csv"), (rows) => rows.map((row, index) => (index === 2 ? row.map((cell, place) => (place === column ? "" : cell)) : row))));
    assert.match(applyAt(T0 + MINUTE, at).out, /^Refused: The approved rows do not agree on the data file they were approved against\./);
    wroteNothing(at);
  });
});

test("removing the data hash column from an approved plan does not unbind it either", (t) => {
  [TIMED_RULES, RULES].forEach((rulesText) => {
    const at = files(t, { "rules.json": rulesText });
    assert.equal(approveAt(T0, at, "--all", ...withRules(at)).code, 0);
    fs.writeFileSync(at("approved.csv"), edited(at("approved.csv"), (rows) => rows.map((row) => row.slice(0, 7))));
    assert.deepEqual(table(at("approved.csv")).headers.slice(5), ["approved", "approved_at"]);
    fs.writeFileSync(at("data.csv"), OTHER_DATA);
    const result = applyAt(T0 + MINUTE, at);
    assert.equal(result.code, 1);
    assert.equal(
      result.out,
      'Refused: Plan row 2 has an approval time but the plan has no approved_data_sha256 column. approve writes both, so the column was removed. Check the plan against the data and run "guardrail approve" again. Nothing was written.'
    );
    assert.equal(JSON.parse(applyAt(T0 + MINUTE, at, "--json").out).refused, "approval_data_missing");
    wroteNothing(at);
  });
});

test("a plan with neither approval column goes by the age limit rule, and when it is used the run says it is not bound", (t) => {
  // What version 0.1.0 saved, or a yes typed by hand: no time and no data hash.
  const old = planText([["1", "Owner", "Dana", "Priya", "Territory change", "yes"]]);
  const at = files(t, { "approved.csv": old });
  const refused = applyAt(T0, at);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /^Refused: Plan row 2 is approved but has no approval time/);
  wroteNothing(at);
  fs.writeFileSync(at("rules.json"), RULES);
  const applied = applyAt(T0, at);
  assert.equal(applied.code, 0);
  assert.match(applied.out, /^Approval: no approval time in the plan\. No age limit: the rules turn it off\. Not bound to a data file: the approval names none, so any data file that passes the check is accepted\.$/m);
  // With the data column there and blank, the same plan is refused even with the limit off.
  const blank = files(t, { "approved.csv": stamped([["1", "Owner", "Dana", "Priya", "Territory change", "yes", "", ""]]), "rules.json": RULES });
  assert.match(applyAt(T0, blank).out, /^Refused: Plan row 2 is approved but its approved_data_sha256 cell is blank\./);
  wroteNothing(blank);
});

test("the word none is read exactly, and what an editor of the approved file can still do is only what the security notes say", (t) => {
  const sha = hash.sha256(Buffer.from(DATA, "utf8"));
  ["None", "NONE", "no", "null", "-", "none.", "'none"].forEach((word) => {
    const at = files(t, { "approved.csv": stamped([stampedRow(T0_TEXT, word)]) });
    const result = applyAt(T0, at);
    assert.equal(result.code, 1, word);
    assert.match(result.out, /Plan row 2 has a data file SHA-256 that is not as approve writes it/, word);
    wroteNothing(at);
  });
  // none on one approved row and a hash on another do not agree.
  const mixed = files(t, { "approved.csv": stamped([stampedRow(T0_TEXT, sha), ["2", "Stage", "Customer", "Churned", "Did not renew", "yes", T0_TEXT, "none"]]) });
  assert.match(applyAt(T0, mixed).out, /The approved rows do not agree on the data file/);
  wroteNothing(mixed);
  // Typing none over every hash does unbind the plan. The run says so, and --plan-sha256 catches the edit.
  const at = files(t);
  const approved = approveAt(T0, at, "--all", ...withRules(at));
  const planSha = /^SHA-256: ([0-9a-f]{64})$/m.exec(approved.out)[1];
  fs.writeFileSync(at("approved.csv"), fs.readFileSync(at("approved.csv"), "utf8").split(sha).join("none"));
  fs.writeFileSync(at("data.csv"), OTHER_DATA);
  const caught = applyAt(T0 + MINUTE, at, "--plan-sha256", planSha);
  assert.equal(caught.code, 1);
  assert.match(caught.out, /is not the file that was approved/);
  wroteNothing(at);
  const result = applyAt(T0 + MINUTE, at);
  assert.equal(result.code, 0);
  assert.match(result.out, /Not bound to a data file: the approval names none/);
});

test("apply takes an approval up to the limit and refuses it one millisecond later, writing nothing", (t) => {
  const at = files(t);
  approveAt(T0, at);
  const expired = applyAt(T0 + 24 * HOUR + 1, at);
  assert.equal(expired.code, 1);
  assert.equal(expired.err, "");
  assert.match(expired.out, /^Refused: The plan was approved just over 24 hours ago, at 2026-03-10T09:00:00\.000Z\. The rules allow 24 hours, so the approval ran out at 2026-03-11T09:00:00\.000Z\. Check the plan against the data and run "guardrail approve" again\. Nothing was written\.$/);
  wroteNothing(at);
  const days = applyAt(T0 + 49 * HOUR + 10 * MINUTE, at);
  assert.match(days.out, /approved 2 days 1 hour ago, at 2026-03-10T09:00:00\.000Z\. The rules allow 24 hours, so the approval ran out at 2026-03-11T09:00:00\.000Z\./);
  assert.doesNotMatch(days.out, /just over/);
  wroteNothing(at);

  const onTime = applyAt(T0 + 24 * HOUR, at);
  assert.equal(onTime.code, 0);
  assert.match(onTime.out, /^Approval: 2026-03-10T09:00:00\.000Z, 24 hours old\. Limit: 24 hours\. Not bound to a data file: the approval names none, so any data file that passes the check is accepted\.\nApplied: 3 changes to 3 records$/m);
});

test("just past the limit the refusal says just over, never an age that reads the same as the limit, and it gives the time the approval ran out", (t) => {
  const at = files(t);
  approveAt(T0, at);
  // One millisecond, one second and 59 seconds over: the age in words is still "24 hours".
  [1, 1000, 59 * 1000].forEach((over) => {
    const result = applyAt(T0 + 24 * HOUR + over, at);
    assert.equal(result.code, 1);
    assert.match(result.out, /approved just over 24 hours ago, at 2026-03-10T09:00:00\.000Z\. The rules allow 24 hours, so the approval ran out at 2026-03-11T09:00:00\.000Z\./);
    assert.doesNotMatch(result.out, /approved 24 hours ago/);
    wroteNothing(at);
  });
  // A minute over, the words differ by themselves.
  const minute = applyAt(T0 + 24 * HOUR + MINUTE, at);
  assert.match(minute.out, /approved 24 hours 1 minute ago,/);
  assert.doesNotMatch(minute.out, /just over/);
  const json = JSON.parse(applyAt(T0 + 24 * HOUR + 1, at, "--json").out);
  assert.deepEqual([json.refused, json.expires_at], ["plan_expired", "2026-03-11T09:00:00.000Z"]);
  assert.match(json.message, /just over 24 hours ago/);
  assert.match(guardrailAt(T0 + 24 * HOUR + 1, "check", at("approved.csv"), ...withRules(at)).out, /Approval: expired\. The plan was approved just over 24 hours ago/);

  // Other limits: part of an hour, and days, where an age is said in whole hours.
  fs.writeFileSync(at("rules.json"), rulesWith(0.5));
  assert.match(applyAt(T0 + 30 * MINUTE + 1, at).out, /approved just over 30 minutes ago, .*The rules allow 0\.5 hours, so the approval ran out at 2026-03-10T09:30:00\.000Z\./);
  fs.writeFileSync(at("rules.json"), rulesWith(72));
  assert.match(applyAt(T0 + 72 * HOUR + 20 * MINUTE, at).out, /approved just over 3 days ago, .*The rules allow 72 hours, so the approval ran out at 2026-03-13T09:00:00\.000Z\./);
  assert.match(applyAt(T0 + 73 * HOUR, at).out, /approved 3 days 1 hour ago,/);
  wroteNothing(at);

  // A fresh approval carries the same time in --json, and none when the rules turn the limit off.
  fs.writeFileSync(at("rules.json"), TIMED_RULES);
  assert.equal(JSON.parse(applyAt(T0 + HOUR, at, "--json").out).approval.expires_at, "2026-03-11T09:00:00.000Z");
  fs.writeFileSync(at("rules.json"), rulesWith(false));
  assert.equal(JSON.parse(applyAt(T0 + HOUR, at, "--json", "--force").out).approval.expires_at, null);
});

test("the limit comes from the rules file, in whole hours or part of one", (t) => {
  const at = files(t, { "rules.json": rulesWith(2) });
  approveAt(T0, at);
  assert.match(applyAt(T0 + 2 * HOUR + MINUTE, at).out, /approved 2 hours 1 minute ago.*The rules allow 2 hours, so the approval ran out at 2026-03-10T11:00:00\.000Z\./);
  wroteNothing(at);
  fs.writeFileSync(at("rules.json"), rulesWith(0.5));
  assert.match(applyAt(T0 + 31 * MINUTE, at).out, /approved 31 minutes ago.*The rules allow 0\.5 hours, so the approval ran out at 2026-03-10T09:30:00\.000Z\./);
  wroteNothing(at);
  assert.equal(applyAt(T0 + 30 * MINUTE, at).code, 0);
  fs.writeFileSync(at("rules.json"), rulesWith(1));
  assert.match(applyAt(T0 + 3 * HOUR, at, "--force").out, /The rules allow 1 hour, so the approval ran out at 2026-03-10T10:00:00\.000Z\./);
});

test("with the limit turned off in the rules, an old approval is applied, and the run says there is no limit", (t) => {
  const at = files(t, { "rules.json": rulesWith(false) });
  approveAt(T0, at);
  const result = applyAt(T0 + 400 * 24 * HOUR, at);
  assert.equal(result.code, 0);
  assert.match(result.out, /^Approval: 2026-03-10T09:00:00\.000Z, 400 days old\. No age limit: the rules turn it off\. Not bound to a data file: the approval names none, so any data file that passes the check is accepted\.$/m);
});

test("a plan approved before approval times existed is refused while there is an age limit, and applied when the rules turn the limit off", (t) => {
  // What version 0.1.0 saved: yes and no, and nothing else.
  const old = planText([["1", "Owner", "Dana", "Priya", "Territory change", "yes"], ["2", "Stage", "Customer", "Churned", "Did not renew", "no"]]);
  const at = files(t, { "approved.csv": old });
  const refused = applyAt(T0, at);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /^Refused: Plan row 2 is approved but has no approval time, so the age of the approval is not known\. Check the plan against the data and run "guardrail approve" again\. To use plans with no approval time, set "max_plan_age_hours" to false in the rules\. Nothing was written\.$/);
  wroteNothing(at);
  const json = JSON.parse(applyAt(T0, at, "--json").out);
  assert.deepEqual([json.ok, json.refused, json.state, json.approved_at, json.age_hours, json.max_age_hours], [false, "approval_time_missing", "missing", null, null, 24]);
  wroteNothing(at);

  fs.writeFileSync(at("rules.json"), RULES);
  const applied = applyAt(T0, at);
  assert.equal(applied.code, 0);
  assert.match(applied.out, /^Approval: no approval time in the plan\. No age limit: the rules turn it off\. Not bound to a data file: the approval names none, so any data file that passes the check is accepted\.$/m);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(at("receipt.json"), "utf8")), "approved_at"), false);

  // Approving it again with this version is all it takes.
  fs.writeFileSync(at("rules.json"), TIMED_RULES);
  assert.equal(guardrailAt(T0, "approve", at("approved.csv"), "--records", "1", "--out", at("fresh.csv")).code, 0);
  assert.equal(guardrailAt(T0 + HOUR, "apply", at("fresh.csv"), ...withRules(at), "--dry-run").code, 0);
});

test("a yes typed into the approved file afterwards has no approval time, so it is refused even without the plan hash", (t) => {
  const at = files(t);
  approveAt(T0, at, "--records", "1");
  const text = fs.readFileSync(at("approved.csv"), "utf8");
  assert.ok(text.includes("Did not renew,no,"));
  fs.writeFileSync(at("approved.csv"), text.replace("Did not renew,no,", "Did not renew,yes,"));
  const result = applyAt(T0 + MINUTE, at);
  assert.equal(result.code, 1);
  assert.match(result.out, /Plan row 3 is approved but has no approval time/);
  wroteNothing(at);
});

test("an approval time that is not as approve writes it is refused, with or without an age limit, and is never printed", (t) => {
  const bad = ["yesterday", "2026-03-10", "2026-03-10T09:00:00Z", "2026-02-30T00:00:00.000Z", "2026-03-10T24:00:00.000Z", "1773133200000", "2026-03-10T09:00:00.000+00:00", "'=NOW()", "\u001b[2JWIPED\u202e", "9".repeat(5000)];
  bad.forEach((time) => {
    [TIMED_RULES, RULES].forEach((rulesText) => {
      const at = files(t, { "approved.csv": stamped([stampedRow(time)]), "rules.json": rulesText });
      const result = applyAt(T0, at);
      assert.equal(result.code, 1, time.slice(0, 40));
      assert.equal(result.out, 'Refused: Plan row 2 has an approval time that is not as approve writes it. Check the plan against the data and run "guardrail approve" again. Nothing was written.');
      wroteNothing(at);
      assert.equal(JSON.parse(applyAt(T0, at, "--json").out).refused, "approval_malformed");
      assert.equal(guardrailAt(T0, "check", at("approved.csv"), ...withRules(at), "--approved-only").code, 1);
      const preview = guardrailAt(T0, "preview", at("approved.csv"), ...withRules(at), "--format", "markdown");
      assert.match(preview.out, /Approval: not usable\./);
      assert.doesNotMatch(preview.out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]|WIPED/);
    });
  });
});

test("spaces around an approval time or a data hash are ignored, as the security notes say, and nothing else about their form is", (t) => {
  const sha = hash.sha256(Buffer.from(DATA, "utf8"));
  const padded = stamped([stampedRow("  " + T0_TEXT + " ", " " + sha + "  "), ["2", "Stage", "Customer", "Churned", "Did not renew", "yes", T0_TEXT + "\t", " " + sha]]);
  const at = files(t, { "approved.csv": padded });
  const applied = applyAt(T0 + HOUR, at);
  assert.equal(applied.code, 0);
  assert.match(applied.out, /^Approval: 2026-03-10T09:00:00\.000Z, 1 hour old\. Limit: 24 hours\.$/m);
  // The padding does not move the limit.
  assert.equal(applyAt(T0 + 24 * HOUR + 1, at, "--force").code, 1);
  // A space inside the time is not padding.
  const inside = files(t, { "approved.csv": stamped([stampedRow("2026-03-10 09:00:00.000Z", sha)]) });
  assert.match(applyAt(T0 + HOUR, inside).out, /has an approval time that is not as approve writes it/);
  wroteNothing(inside);

  const security = fs.readFileSync(require("node:path").join(__dirname, "..", "SECURITY.md"), "utf8");
  assert.doesNotMatch(security, /not exactly as `approve` writes it/);
  assert.match(security, /A stamp is read in one form only, the one `approve` writes, such as `2026-03-10T09:00:00\.000Z`\. Spaces before or after it in the cell are ignored/);
});

test("an approval time ahead of the clock is refused, with five minutes allowed for two clocks that disagree", (t) => {
  const at = files(t);
  approveAt(T0, at);
  assert.equal(applyAt(T0 - 5 * MINUTE, at).code, 0);
  const result = applyAt(T0 - 5 * MINUTE - 1, at, "--force");
  assert.equal(result.code, 1);
  assert.match(result.out, /^Refused: The approval time 2026-03-10T09:00:00\.000Z is later than this machine's clock, 2026-03-10T08:54:59\.999Z\. Check the clock, then run "guardrail approve" again\. Nothing was written\.$/);
  assert.equal(JSON.parse(applyAt(T0 - HOUR, at, "--json", "--force").out).refused, "approval_in_future");

  // A far future time cannot be used to keep an approval young for ever, limit or no limit.
  [TIMED_RULES, RULES].forEach((rulesText) => {
    const far = files(t, { "approved.csv": stamped([stampedRow("2999-01-01T00:00:00.000Z")]), "rules.json": rulesText });
    assert.equal(applyAt(T0, far).code, 1);
    wroteNothing(far);
  });
});

test("the age is counted from the oldest approved row, and one future row refuses the whole plan", (t) => {
  const rows = [
    ["1", "Owner", "Dana", "Priya", "Territory change", "yes", "2026-03-09T08:00:00.000Z", "none"],
    ["2", "Stage", "Customer", "Churned", "Did not renew", "yes", T0_TEXT, "none"],
    ["3", "Phone", "", "555-0103", "From the contract", "no", "2020-01-01T00:00:00.000Z", ""],
  ];
  const at = files(t, { "approved.csv": stamped(rows) });
  assert.match(applyAt(T0 + HOUR, at).out, /approved 26 hours ago, at 2026-03-09T08:00:00\.000Z/);
  assert.equal(applyAt(T0 - 2 * HOUR, at).code, 1);
  wroteNothing(at);
  // The row that is not approved carries a very old time, and that changes nothing.
  rows[0][6] = T0_TEXT;
  fs.writeFileSync(at("approved.csv"), stamped(rows));
  assert.equal(applyAt(T0 + HOUR, at).code, 0);
});

test("apply refuses a plan approved against a data file that has since changed, even in a cell the plan does not touch", (t) => {
  const at = files(t);
  approveAt(T0, at, "--all", ...withRules(at));
  const before = hash.sha256(fs.readFileSync(at("data.csv")));
  // Record 4 is in no row of the plan, so no old value check would notice.
  fs.writeFileSync(at("data.csv"), DATA.replace("4,Delta,Dana", "4,Delta,Marcus"));
  const after = hash.sha256(fs.readFileSync(at("data.csv")));
  const result = applyAt(T0 + MINUTE, at);
  assert.equal(result.code, 1);
  assert.equal(result.out, `Refused: The data file is not the one the plan was approved against. The approval recorded SHA-256 ${before} and the file has ${after}. Check the plan against the data and run "guardrail approve" again. Nothing was written.`);
  wroteNothing(at);
  const json = JSON.parse(applyAt(T0 + MINUTE, at, "--json").out);
  assert.deepEqual([json.refused, json.state, json.data_sha256], ["data_changed_since_approval", "data_changed", before]);
  assert.equal(guardrailAt(T0 + MINUTE, "apply", at("approved.csv"), ...withRules(at), "--dry-run").code, 1);

  // The hash check holds when the rules turn the age limit off.
  fs.writeFileSync(at("rules.json"), RULES);
  assert.equal(applyAt(T0 + MINUTE, at).code, 1);
  wroteNothing(at);

  // Back on the file it was approved against, it applies.
  fs.writeFileSync(at("data.csv"), DATA);
  assert.equal(applyAt(T0 + MINUTE, at).code, 0);
});

test("an approval made without a data file records no hash, so only the old value checks guard the data, and they still do", (t) => {
  const at = files(t);
  approveAt(T0, at);
  fs.writeFileSync(at("data.csv"), DATA.replace("4,Delta,Dana", "4,Delta,Marcus"));
  assert.equal(guardrailAt(T0 + MINUTE, "apply", at("approved.csv"), ...withRules(at), "--dry-run").code, 0);

  // A cell the plan does change moved on: the row is stale, fresh approval or not.
  fs.writeFileSync(at("data.csv"), DATA.replace("1,Acme,Dana", "1,Acme,Marcus"));
  const result = applyAt(T0 + MINUTE, at);
  assert.equal(result.code, 1);
  assert.match(result.out, /Row 2 {2}1 {2}Owner {2}stale_old_value/);
  assert.match(result.out, /Refused: an approved row fails the check\. Nothing was written\./);
  wroteNothing(at);
});

test("a data hash that is not a SHA-256, or approved rows that name different data files, are refused", (t) => {
  const sha = hash.sha256(Buffer.from(DATA, "utf8"));
  const cases = [
    [[stampedRow(T0_TEXT, "abc123")], /Plan row 2 has a data file SHA-256 that is not as approve writes it/],
    [[stampedRow(T0_TEXT, sha.toUpperCase())], /Plan row 2 has a data file SHA-256 that is not as approve writes it/],
    [[stampedRow(T0_TEXT, sha + "0")], /not as approve writes it/],
    [[stampedRow(T0_TEXT, "\u001b]0;x\u0007")], /not as approve writes it/],
    [[stampedRow(T0_TEXT, sha), ["2", "Stage", "Customer", "Churned", "Did not renew", "yes", T0_TEXT, "b".repeat(64)]], /The approved rows do not agree on the data file/],
    [[stampedRow(T0_TEXT, sha), ["2", "Stage", "Customer", "Churned", "Did not renew", "yes", T0_TEXT, ""]], /The approved rows do not agree on the data file/],
  ];
  cases.forEach(([rows, message]) => {
    [TIMED_RULES, RULES].forEach((rulesText) => {
      const at = files(t, { "approved.csv": stamped(rows), "rules.json": rulesText });
      const result = applyAt(T0, at);
      assert.equal(result.code, 1);
      assert.match(result.out, message);
      assert.doesNotMatch(result.out, /[\u0000-\u0009\u000b-\u001f]/);
      wroteNothing(at);
    });
  });
  const good = files(t, { "approved.csv": stamped([stampedRow(T0_TEXT, sha)]) });
  assert.equal(applyAt(T0, good).code, 0);
});

test("an expired approval is refused before the rows are looked at, in a dry run too, and --json names the reason", (t) => {
  const at = files(t);
  approveAt(T0, at);
  fs.writeFileSync(at("data.csv"), DATA.replace("1,Acme,Dana", "1,Acme,Marcus"));
  const late = T0 + 30 * HOUR;
  const result = applyAt(late, at);
  assert.match(result.out, /^Refused: The plan was approved 30 hours ago/);
  assert.doesNotMatch(result.out, /stale_old_value/);
  const dry = guardrailAt(late, "apply", at("approved.csv"), ...withRules(at), "--dry-run");
  assert.equal(dry.code, 1);
  assert.match(dry.out, /Nothing was written\.$/);
  const json = JSON.parse(applyAt(late, at, "--json").out);
  assert.deepEqual(
    { ok: json.ok, refused: json.refused, state: json.state, approved_at: json.approved_at, age_hours: json.age_hours, max_age_hours: json.max_age_hours, data_sha256: json.data_sha256 },
    { ok: false, refused: "plan_expired", state: "expired", approved_at: T0_TEXT, age_hours: 30, max_age_hours: 24, data_sha256: null }
  );
  wroteNothing(at);
});

test("the plan hash is still checked first, and a plan with no approved row is still refused as before", (t) => {
  const at = files(t);
  const sha = /SHA-256: ([0-9a-f]{64})/.exec(approveAt(T0, at).out)[1];
  assert.equal(applyAt(T0 + HOUR, at, "--plan-sha256", sha).code, 0);
  assert.match(applyAt(T0 + 90 * HOUR, at, "--plan-sha256", "0".repeat(64), "--force").out, /is not the file that was approved/);
  assert.match(applyAt(T0 + 90 * HOUR, at, "--plan-sha256", sha, "--force").out, /approved 3 days 18 hours ago/);
  const none = files(t, { "approved.csv": planText(ROWS) });
  assert.match(applyAt(T0, none).out, /no row of the plan is approved/);
});

test("check reports the age of the approval, and fails on an expired one only when asked what apply would do", (t) => {
  const at = files(t);
  approveAt(T0, at);
  const check = (time, ...more) => guardrailAt(time, "check", at("approved.csv"), ...withRules(at), ...more);
  const fresh = check(T0 + 3 * HOUR + 20 * MINUTE);
  assert.equal(fresh.code, 0);
  assert.match(fresh.out, /Result: clean\. 3 rows checked, no violations\.\nApproval: 2026-03-10T09:00:00\.000Z, 3 hours 20 minutes old\. Limit: 24 hours\. Not bound to a data file: the approval names none, so any data file that passes the check is accepted\.$/);
  assert.equal(check(T0 + 3 * HOUR, "--approved-only").code, 0);

  const late = T0 + 25 * HOUR;
  const told = check(late);
  assert.equal(told.code, 0);
  assert.match(told.out, /\nApproval: expired\. The plan was approved 25 hours ago, at 2026-03-10T09:00:00\.000Z\. The rules allow 24 hours, so the approval ran out at 2026-03-11T09:00:00\.000Z\./);
  const gated = check(late, "--approved-only");
  assert.equal(gated.code, 1);
  assert.match(gated.out, /Approval: expired\./);
  assert.match(check(late, "--format", "markdown").out, /\n\nApproval: expired\. The plan was approved 25 hours ago, at 2026-03-10T09:00:00\.000Z\./);

  const json = JSON.parse(check(late, "--json").out);
  assert.equal(json.ok, true);
  assert.deepEqual(json.approval, {
    state: "expired",
    ok: false,
    approved_at: T0_TEXT,
    age_hours: 25,
    expires_at: "2026-03-11T09:00:00.000Z",
    max_age_hours: 24,
    data_sha256: null,
    data_bound: false,
    message: 'The plan was approved 25 hours ago, at 2026-03-10T09:00:00.000Z. The rules allow 24 hours, so the approval ran out at 2026-03-11T09:00:00.000Z. Check the plan against the data and run "guardrail approve" again.',
  });
  const gatedJson = check(late, "--json", "--approved-only");
  assert.equal(gatedJson.code, 1);
  assert.equal(JSON.parse(gatedJson.out).ok, false);
});

test("check on a plan with no approved row says nothing about an approval, as before", (t) => {
  const at = files(t);
  const result = guardrailAt(T0, "check", at("plan.csv"), ...withRules(at));
  assert.equal(result.code, 0);
  assert.doesNotMatch(result.out, /Approval/);
  assert.deepEqual(JSON.parse(guardrailAt(T0, "check", at("plan.csv"), ...withRules(at), "--json").out).approval, { state: "none", ok: true, approved_at: null, age_hours: null, expires_at: null, max_age_hours: 24, data_sha256: null, data_bound: false, message: "" });
  assert.doesNotMatch(guardrailAt(T0, "preview", at("plan.csv"), ...withRules(at)).out, /Approval/);
});

test("preview reports the age of the approval in text, Markdown and JSON, and uses the 24 hour limit when it has no rules file", (t) => {
  const at = files(t);
  approveAt(T0, at, "--all", ...withRules(at));
  const sha = hash.sha256(fs.readFileSync(at("data.csv")));
  const preview = (time, ...more) => guardrailAt(time, "preview", at("approved.csv"), "--data", at("data.csv"), ...more);
  const text = preview(T0 + 90 * MINUTE, "--rules", at("rules.json"));
  assert.equal(text.code, 0);
  assert.match(text.out, /Approved so far: 3 of 3\nApproval: 2026-03-10T09:00:00\.000Z, 1 hour 30 minutes old\. Limit: 24 hours\.\nRows with a problem: 0/);
  assert.match(preview(T0 + 90 * MINUTE, "--rules", at("rules.json"), "--format", "markdown").out, /\n- Approval: 2026-03-10T09:00:00\.000Z, 1 hour 30 minutes old\. Limit: 24 hours\.\n/);
  const model = JSON.parse(preview(T0 + 90 * MINUTE, "--rules", at("rules.json"), "--json").out);
  assert.deepEqual(model.approval, { state: "fresh", ok: true, approved_at: T0_TEXT, age_hours: 1.5, expires_at: "2026-03-11T09:00:00.000Z", max_age_hours: 24, data_sha256: sha, data_bound: true, message: "" });

  const bare = preview(T0 + 26 * HOUR, "--id", "ID");
  assert.equal(bare.code, 0, "preview is for reading and never gates");
  assert.match(bare.out, /Approval: expired\. The plan was approved 26 hours ago/);
  fs.writeFileSync(at("data.csv"), DATA + "5,Echo,Dana,Prospect,555-0105\n");
  assert.match(preview(T0 + HOUR, "--id", "ID").out, /Approval: not usable\. The data file is not the one the plan was approved against\./);
});

test("the receipt records when the plan was approved, next to when it was applied", (t) => {
  const at = files(t);
  approveAt(T0, at);
  assert.equal(applyAt(T0 + 5 * HOUR, at).code, 0);
  const parsed = receiptFile.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.equal(parsed.ok, true, parsed.message);
  assert.equal(parsed.receipt.approved_at, T0_TEXT);
  assert.equal(parsed.receipt.applied_at, "2026-03-10T14:00:00.000Z");
  assert.deepEqual(Object.keys(parsed.receipt).slice(0, 6), ["tool", "tool_version", "receipt_version", "applied_at", "approved_at", "id_column"]);
  const json = JSON.parse(applyAt(T0 + 5 * HOUR, at, "--json", "--force").out);
  assert.deepEqual([json.ok, json.approval.state, json.approval.age_hours], [true, "fresh", 5]);
});

test("a receipt from version 0.1.0, with no approval time, still reads and still undoes, and a bad one is refused", (t) => {
  const at = files(t);
  approveAt(T0, at);
  applyAt(T0, at);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  const old = Object.assign({}, receipt, { tool_version: "0.1.0" });
  delete old.approved_at;
  assert.deepEqual(Object.keys(old), ["tool", "tool_version", "receipt_version", "applied_at", "id_column", "data", "plan", "rules", "output", "changes", "skipped"]);
  fs.writeFileSync(at("old-receipt.json"), JSON.stringify(old));
  const undone = guardrailAt(T0 + 900 * HOUR, "undo", at("old-receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(undone.code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
  // An undo has no age limit: the new receipt works long after the run too.
  assert.equal(guardrailAt(T0 + 9000 * HOUR, "undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored-2.csv")).code, 0);

  [5, null, ["x"], { at: T0_TEXT }].forEach((value) => {
    const parsed = receiptFile.parse(JSON.stringify(Object.assign({}, receipt, { approved_at: value })));
    assert.equal(parsed.ok, false, JSON.stringify(value));
    assert.match(parsed.message, /approval time that is not text/);
  });
  assert.equal(receiptFile.parse(JSON.stringify(Object.assign({}, receipt, { approved_by_hand: "someone" }))).ok, false);
});

test("the approval columns are read under any letter case and spacing, like the others", (t) => {
  const text = "Record ID,Field,Old Value,New Value,Reason,Approved,Approved At,Approved-Data-SHA256\n1,Owner,Dana,Priya,Territory change,yes," + T0_TEXT + ",none\n";
  const at = files(t, { "approved.csv": text });
  assert.equal(applyAt(T0 + HOUR, at).code, 0);
  assert.equal(applyAt(T0 + 25 * HOUR, at, "--force").code, 1);
});

test("a clock that gives no time stops the run with a message, and nothing is written", (t) => {
  const { run } = require("../lib/cli.js");
  const at = files(t);
  [() => new Date(NaN), () => "2026-03-10", () => T0, () => null].forEach((now) => {
    const err = [];
    const code = run(["approve", at("plan.csv"), "--all", "--out", at("approved.csv")], { out: () => {}, err: (line) => err.push(line), now });
    assert.equal(code, 2);
    assert.match(err.join("\n"), /The clock did not give a time\./);
    assert.equal(fs.existsSync(at("approved.csv")), false);
  });
});

test("approvalOf states its rules in order: malformed or no data cell, future, missing, expired, then the data file", () => {
  const change = (row, approvedAt, approvedDataSha, approved) => ({ row, approved: approved !== false, approvedAt, approvedDataSha: approvedDataSha === undefined ? "none" : approvedDataSha });
  const state = (changes, now, limit, sha, column) => plan.approvalOf(changes, now, limit, sha || "c".repeat(64), column !== false).state;
  assert.equal(state([], T0, 24), "none");
  assert.equal(state([change(2, T0_TEXT, "", false)], T0, 24), "none");
  assert.equal(state([change(2, T0_TEXT)], T0, 24), "fresh");
  assert.equal(state([change(2, "")], T0, null), "untimed");
  assert.equal(state([change(2, "")], T0, 24), "missing");
  assert.equal(state([change(2, "junk"), change(3, "2999-01-01T00:00:00.000Z")], T0, 24), "malformed");
  assert.equal(state([change(2, "2999-01-01T00:00:00.000Z"), change(3, "")], T0, 24), "future");
  assert.equal(state([change(2, "2020-01-01T00:00:00.000Z"), change(3, "")], T0, 24), "missing");
  assert.equal(state([change(2, "2020-01-01T00:00:00.000Z", "d".repeat(64))], T0, 24), "expired");
  assert.equal(state([change(2, T0_TEXT, "d".repeat(64))], T0, 24), "data_changed");
  assert.equal(state([change(2, T0_TEXT, "c".repeat(64))], T0, 24), "fresh");
  assert.equal(state([change(2, "", "d".repeat(64))], T0, null), "data_changed");
  // A blank data cell: refused when the plan has the column or the row has a time.
  assert.equal(state([change(2, T0_TEXT, "")], T0, 24), "data_missing");
  assert.equal(state([change(2, T0_TEXT, "")], T0, null), "data_missing");
  assert.equal(state([change(2, T0_TEXT, "")], T0, 24, "", false), "data_missing");
  assert.equal(state([change(2, T0_TEXT, "")], T0, null, "", false), "data_missing");
  assert.equal(state([change(2, "", "")], T0, null), "data_missing");
  assert.equal(state([change(2, "", "")], T0, null, "", false), "untimed");
  assert.equal(state([change(2, "", "")], T0, 24), "missing");
  assert.equal(state([change(2, "", "")], T0, 24, "", false), "missing");
  assert.equal(state([change(2, T0_TEXT, "none"), change(3, "", "")], T0, 24), "missing");
  assert.equal(state([change(2, T0_TEXT, "none"), change(3, "", "")], T0, null), "malformed");
  assert.equal(state([change(2, "2999-01-01T00:00:00.000Z", "")], T0, 24), "data_missing");
  assert.equal(state([change(2, "2020-01-01T00:00:00.000Z", "")], T0, 24), "data_missing");
  assert.equal(plan.approvalOf([change(2, T0_TEXT)], T0, 24, "c".repeat(64), true).dataBound, false);
  assert.equal(plan.approvalOf([change(2, T0_TEXT, "c".repeat(64))], T0, 24, "c".repeat(64), true).dataBound, true);
  const info = plan.approvalOf([change(2, T0_TEXT)], T0 - MINUTE, 24, "c".repeat(64), true);
  assert.deepEqual([info.ok, info.ageMs], [true, 0], "inside the five minutes, the age is never negative");
  assert.equal(plan.CLOCK_SLACK_MS, 5 * MINUTE);
});
