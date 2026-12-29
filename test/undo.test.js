const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const hash = require("../lib/hash.js");
const { guardrail, workspace, planText, DATA, RULES } = require("../support/helpers.js");

const ROWS = [
  ["1", "Owner", "Dana", "Priya", "Territory change", "yes"],
  ["2", "Stage", "Customer", "Churned", "Did not renew", "yes"],
  ["3", "Phone", "", "555-0103", "From the contract", "yes"],
];

// Runs apply in a new folder and returns the path function.
function applied(t, options) {
  const o = options || {};
  const at = workspace(t, { "plan.csv": o.plan || planText(o.rows || ROWS), "data.csv": o.data || DATA, "rules.json": o.rules || RULES });
  const result = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(result.code, 0, result.out + result.err);
  return at;
}
const undo = (at, ...more) => guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"), ...more);
const editReceipt = (at, change) => {
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  change(receipt);
  fs.writeFileSync(at("receipt.json"), JSON.stringify(receipt));
};

test("undo gives back a file that is byte for byte the original export", (t) => {
  const at = applied(t);
  const result = undo(at);
  assert.equal(result.code, 0);
  assert.match(result.out, /Restored: 3 of 3 changes/);
  assert.match(result.out, /This is byte for byte the original export named in the receipt\./);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(fs.readFileSync(at("data.csv"))));
});

test("undo restores the exact bytes of awkward files: quotes that were not needed, a byte order mark, mixed line endings, no final line break", (t) => {
  const data = '\ufeff"ID","Name","Owner","Note"\r\n"1","Acme, Inc.","Dana",""\n"2","Bolt","Marcus","say ""hi"""\r\n\r\n"3","Crane","Priya","  x  "';
  const rows = [["1", "Owner", "Dana", "Priya", "why", "yes"], ["1", "Note", "", "filled in", "why", "yes"], ["2", "Note", '"say ""hi"""', "plain", "why", "yes"], ["3", "Note", "  x  ", "", "why", "yes"]];
  const at = applied(t, { data, rows, rules: JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  assert.notEqual(fs.readFileSync(at("new.csv"), "utf8"), data);
  assert.equal(undo(at).code, 0);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(Buffer.from(data, "utf8")));
});

test("undo puts back the text of a cell as it was, not a tidied form of it", (t) => {
  // Cells a tidy writer would quote or trim: padding without quotes, a quote
  // in the middle of a plain cell, and text after a closing quote.
  const data = 'ID,Note,Owner\n1,  padded  ,Dana\n2,mid"quote,Marcus\n3,"quoted"tail,Priya\n';
  const rows = [["1", "Note", "  padded  ", "a", "why", "yes"], ["2", "Note", 'mid"quote', "b", "why", "yes"], ["3", "Note", "quotedtail", "c", "why", "yes"]];
  const at = applied(t, { data, rows, rules: JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), "ID,Note,Owner\n1,a,Dana\n2,b,Marcus\n3,\"c\",Priya\n");
  const result = undo(at);
  assert.equal(result.code, 0);
  assert.doesNotMatch(result.out, /Made safe/);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(Buffer.from(data, "utf8")));
});

test("undo restores the exact bytes of semicolon and tab files", (t) => {
  [";", "\t"].forEach((d) => {
    const data = ["ID", "Name", "Owner"].join(d) + "\r\n" + ["1", '"A' + d + 'cme"', "Dana"].join(d) + "\r\n" + ["2", "Bolt", "Marcus"].join(d) + "\r\n";
    const at = applied(t, { data, rows: [["1", "Owner", "Dana", "Pri" + d + "ya", "why", "yes"]], rules: JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
    assert.equal(undo(at).code, 0);
    assert.ok(fs.readFileSync(at("restored.csv")).equals(Buffer.from(data, "utf8")));
  });
});

test("undo leaves the changed file and the receipt as they were", (t) => {
  const at = applied(t);
  const before = [fs.readFileSync(at("new.csv")), fs.readFileSync(at("receipt.json"))];
  undo(at);
  assert.ok(fs.readFileSync(at("new.csv")).equals(before[0]));
  assert.ok(fs.readFileSync(at("receipt.json")).equals(before[1]));
});

test("undo refuses a data file that is not the one the run wrote", (t) => {
  const at = applied(t);
  fs.appendFileSync(at("new.csv"), "5,Echo,Dana,Prospect,\n");
  const result = undo(at);
  assert.equal(result.code, 1);
  assert.match(result.out, /is not the file this receipt was written for/);
  assert.match(result.out, /--allow-changed/);
  assert.equal(fs.existsSync(at("restored.csv")), false);
});

test("undo refuses the original export, which the receipt was not written for", (t) => {
  const at = applied(t);
  const result = guardrail("undo", at("receipt.json"), "--data", at("data.csv"), "--out", at("restored.csv"));
  assert.equal(result.code, 1);
  assert.equal(fs.existsSync(at("restored.csv")), false);
});

test("--allow-changed restores the cells that still hold what the run wrote and reports the rest", (t) => {
  const at = applied(t);
  const changed = fs.readFileSync(at("new.csv"), "utf8").replace("1,Acme,Priya,", "1,Acme,Someone Else,") + "5,Echo,Dana,Prospect,\n";
  fs.writeFileSync(at("new.csv"), changed);
  const result = undo(at, "--allow-changed");
  assert.equal(result.code, 1);
  assert.match(result.out, /Restored: 2 of 3 changes/);
  assert.match(result.out, /Left alone: 1\n {2}Plan row 2 {2}1 {2}Owner: the cell now holds "Someone Else", not what the run wrote/);
  assert.match(result.out, /This is not byte for byte the original export/);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA.replace("1,Acme,Dana,", "1,Acme,Someone Else,") + "5,Echo,Dana,Prospect,\n");
});

test("--allow-changed skips a record that is gone or is now on two rows", (t) => {
  const at = applied(t);
  const text = fs.readFileSync(at("new.csv"), "utf8").replace(/^1,Acme.*\n/m, "") + "2,Bolt Again,x,y,z\n";
  fs.writeFileSync(at("new.csv"), text);
  const result = undo(at, "--allow-changed");
  assert.equal(result.code, 1);
  assert.match(result.out, /Restored: 1 of 3 changes/);
  assert.match(result.out, /the record is not in the data file/);
  assert.match(result.out, /the record is on more than one row of the data file/);
});

test("--allow-changed writes nothing when no change can be reversed", (t) => {
  const at = applied(t);
  fs.writeFileSync(at("new.csv"), DATA);
  const result = undo(at, "--allow-changed");
  assert.equal(result.code, 1);
  assert.match(result.out, /No change in the receipt can be reversed/);
  assert.equal(fs.existsSync(at("restored.csv")), false);
});

test("--allow-changed on an unchanged file is the same as a plain undo", (t) => {
  const at = applied(t);
  assert.equal(undo(at, "--allow-changed").code, 0);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(fs.readFileSync(at("data.csv"))));
});

test("undo never writes over the receipt, the data or an existing file", (t) => {
  const at = applied(t);
  assert.match(guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("new.csv"), "--force").err, /is a file being read/);
  assert.match(guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("receipt.json"), "--force").err, /is a file being read/);
  assert.match(guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("data.csv")).err, /already exists\. Use --force/);
  assert.equal(fs.readFileSync(at("data.csv"), "utf8"), DATA);
});

test("undo needs the receipt, --data and --out", (t) => {
  const at = applied(t);
  assert.match(guardrail("undo").err, /undo needs the receipt file/);
  assert.match(guardrail("undo", at("receipt.json"), "--out", at("r.csv")).err, /undo needs --data/);
  assert.match(guardrail("undo", at("receipt.json"), "--data", at("new.csv")).err, /undo needs --out/);
});

test("undo --json prints the counts and whether the result is the original", (t) => {
  const at = applied(t);
  const model = JSON.parse(undo(at, "--json").out);
  assert.equal(model.ok, true);
  assert.equal(model.restored, 3);
  assert.deepEqual(model.skipped, []);
  assert.equal(model.identical_to_original, true);
  assert.equal(model.restored_sha256, hash.sha256(fs.readFileSync(at("data.csv"))));
});

test("a file that is not a receipt from this tool is refused", (t) => {
  const at = applied(t);
  const cases = [
    (r) => { r.tool = "other"; },
    (r) => { r.receipt_version = 2; },
    (r) => { r.extra = true; },
    (r) => { delete r.plan; },
    (r) => { r.output.sha256 = "abc"; },
    (r) => { r.changes = []; },
    (r) => { r.changes[0].old_value = 7; },
    (r) => { r.changes[0].surprise = "x"; },
    (r) => { delete r.changes[0].old_raw; },
    (r) => { r.changes[0].record_id = " "; },
    (r) => { r.skipped = "none"; },
    (r) => { r.id_column = ""; },
    (r) => { r.data.records = -1; },
  ];
  const original = fs.readFileSync(at("receipt.json"), "utf8");
  cases.forEach((change, index) => {
    fs.writeFileSync(at("receipt.json"), original);
    editReceipt(at, change);
    const result = undo(at);
    assert.equal(result.code, 2, `case ${index}`);
    assert.match(result.err, /The receipt /);
    assert.equal(fs.existsSync(at("restored.csv")), false);
  });
  fs.writeFileSync(at("receipt.json"), "not json");
  assert.match(undo(at).err, /not valid JSON/);
  fs.writeFileSync(at("receipt.json"), "[]");
  assert.match(undo(at).err, /one JSON object/);
});

test("a receipt that does not fit the file it names is refused as a whole", (t) => {
  const at = applied(t);
  const original = fs.readFileSync(at("receipt.json"), "utf8");
  const cases = [
    (r) => { r.changes[0].written_value = "Not What Is There"; },
    (r) => { r.changes[0].record_id = "999"; },
    (r) => { r.changes[0].field = "Nope"; },
    (r) => { r.changes[0].field = "ID"; },
    (r) => { r.changes.push(Object.assign({}, r.changes[0])); },
  ];
  cases.forEach((change, index) => {
    fs.writeFileSync(at("receipt.json"), original);
    editReceipt(at, change);
    const result = undo(at);
    assert.equal(result.code, 1, `case ${index}`);
    assert.match(result.out, /The receipt does not fit the data file/);
    assert.equal(fs.existsSync(at("restored.csv")), false);
  });
  fs.writeFileSync(at("receipt.json"), original);
  editReceipt(at, (r) => { r.id_column = "Nope"; });
  assert.match(undo(at).out, /has no column named "Nope"/);
});

test("apply, undo, apply again gives the same changed file", (t) => {
  const at = applied(t);
  undo(at);
  const second = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("restored.csv"), "--out", at("new2.csv"), "--receipt", at("receipt2.json"));
  assert.equal(second.code, 0);
  assert.ok(fs.readFileSync(at("new2.csv")).equals(fs.readFileSync(at("new.csv"))));
});
