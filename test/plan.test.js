const test = require("node:test");
const assert = require("node:assert/strict");
const csv = require("../lib/csv.js");
const plan = require("../lib/plan.js");

const read = (text) => plan.fromTable(csv.parse(text));

test("a plan row becomes one change, numbered the way a spreadsheet numbers it", () => {
  const parsed = read("record_id,field,old_value,new_value,reason,approved\nA-1,Owner,Dana,Priya,Territory change,yes\nA-2,Stage,Open,Closed,Signed,\n");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.changes[0], { row: 2, recordId: "A-1", field: "Owner", oldValue: "Dana", newValue: "Priya", reason: "Territory change", approved: true, approvedBad: false, approvedAt: "", approvedDataSha: "", approvedBy: "", secondApprovedBy: "", secondApprovedAt: "", agent: "" });
  assert.equal(parsed.changes[1].row, 3);
  assert.equal(parsed.changes[1].approved, false);
});

test("the header is read in any letter case, with spaces or hyphens, in any order", () => {
  const parsed = read("Approved,New Value,Old-Value,FIELD,Record ID,Reason\nyes,b,a,Owner,A-1,why\n");
  assert.equal(parsed.ok, true);
  assert.deepEqual([parsed.changes[0].recordId, parsed.changes[0].field, parsed.changes[0].oldValue, parsed.changes[0].newValue, parsed.changes[0].approved], ["A-1", "Owner", "a", "b", true]);
});

test("a plan missing a needed column is refused, and the message names it", () => {
  const parsed = read("record_id,field,new_value\nA-1,Owner,x\n");
  assert.equal(parsed.ok, false);
  assert.match(parsed.message, /missing the column old_value/);
  assert.match(read("id,col\n1,2\n").message, /missing the columns record_id, field, old_value, new_value/);
});

test("a plan without reason and approved columns reads as no reason and not approved", () => {
  const parsed = read("record_id,field,old_value,new_value\nA-1,Owner,a,b\n");
  assert.equal(parsed.changes[0].reason, "");
  assert.equal(parsed.changes[0].approved, false);
  assert.equal(parsed.columns.get("approved"), -1);
});

test("only the word yes approves a row", () => {
  const words = { yes: true, YES: true, " Yes ": true, no: false, "": false, y: false, true: false, 1: false, approved: false, "yes please": false };
  Object.keys(words).forEach((word) => {
    const parsed = read(`record_id,field,old_value,new_value,reason,approved\nA-1,Owner,a,b,why,${word}\n`);
    assert.equal(parsed.changes[0].approved, words[word], JSON.stringify(word));
  });
});

test("an approved cell that is not yes, no or blank is marked as not understood", () => {
  const bad = (word) => read(`record_id,field,old_value,new_value,reason,approved\nA-1,Owner,a,b,why,${word}\n`).changes[0].approvedBad;
  assert.equal(bad("maybe"), true);
  assert.equal(bad("y"), true);
  assert.equal(bad("yes"), false);
  assert.equal(bad("No"), false);
  assert.equal(bad(""), false);
});

test("old and new values are kept exactly, and the record ID, field and reason are trimmed", () => {
  const parsed = read('record_id,field,old_value,new_value,reason,approved\n" A-1 "," Owner ","  a ","b  "," why ",\n');
  const change = parsed.changes[0];
  assert.deepEqual([change.recordId, change.field, change.oldValue, change.newValue, change.reason], ["A-1", "Owner", "  a ", "b  ", "why"]);
});

test("extra columns are kept and ignored, and a second column of the same name does not replace the first", () => {
  const parsed = read("record_id,field,old_value,new_value,reason,approved,note,approved\nA-1,Owner,a,b,why,no,hello,yes\n");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.changes[0].approved, false);
});

test("withApproval writes yes for the chosen rows and no for every other row", () => {
  const parsed = read("record_id,field,old_value,new_value,reason,approved\nA-1,Owner,a,b,why,yes\nA-2,Owner,a,b,why,\n");
  const rows = plan.withApproval(parsed, (change) => change.recordId === "A-2", { at: "2026-01-02T03:04:05.000Z", dataSha: "" });
  assert.deepEqual(rows[0], ["record_id", "field", "old_value", "new_value", "reason", "approved", "approved_at", "approved_data_sha256"]);
  assert.deepEqual(rows[1].slice(5), ["no", "", ""]);
  assert.deepEqual(rows[2].slice(5), ["yes", "2026-01-02T03:04:05.000Z", "none"]);
  assert.equal(plan.NOT_BOUND, "none");
  assert.equal(parsed.rows[0][5], "yes", "the plan that was read is not changed");
});

test("withApproval adds the approved column when the plan has none", () => {
  const parsed = read("record_id,field,old_value,new_value\nA-1,Owner,a,b\n");
  assert.deepEqual(plan.withApproval(parsed, () => true, { at: "2026-01-02T03:04:05.000Z", dataSha: "" }), [
    ["record_id", "field", "old_value", "new_value", "approved", "approved_at", "approved_data_sha256"],
    ["A-1", "Owner", "a", "b", "yes", "2026-01-02T03:04:05.000Z", "none"],
  ]);
});

test("the plan header is the six columns in order", () => {
  assert.equal(plan.HEADER, "record_id,field,old_value,new_value,reason,approved");
});
