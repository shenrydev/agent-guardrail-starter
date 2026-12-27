const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../lib/rules.js");

const parse = (value) => rules.parse(typeof value === "string" ? value : JSON.stringify(value));

test("the smallest rules file needs only id_column, and the defaults are the strict ones", () => {
  const parsed = parse({ id_column: "ID" });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rules.idColumn, "ID");
  assert.equal(parsed.rules.requireReason, true);
  assert.equal(parsed.rules.minReasonLength, 0);
  assert.equal(parsed.rules.allowedFields, null);
  assert.deepEqual(parsed.rules.protectedFields, []);
  assert.equal(parsed.rules.forbidBlanking, false);
  assert.equal(parsed.rules.maxChanges, null);
  assert.equal(parsed.rules.allowedValues.size, 0);
});

test("a full rules file is read", () => {
  const parsed = parse({
    id_column: " ID ",
    max_changes: 10,
    max_records: 5,
    max_percent_of_records: 2.5,
    allowed_fields: ["Owner", "Stage"],
    protected_fields: ["Name"],
    forbid_blanking: ["Owner"],
    allowed_values: { Stage: ["Open", "Closed"] },
    require_reason: false,
    min_reason_length: 12,
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rules.idColumn, "ID");
  assert.equal(parsed.rules.maxChanges, 10);
  assert.equal(parsed.rules.maxRecords, 5);
  assert.equal(parsed.rules.maxPercent, 2.5);
  assert.deepEqual(parsed.rules.allowedFields, ["Owner", "Stage"]);
  assert.deepEqual(parsed.rules.forbidBlanking, ["Owner"]);
  assert.deepEqual(parsed.rules.allowedValues.get("Stage"), ["Open", "Closed"]);
  assert.equal(parsed.rules.requireReason, false);
  assert.equal(parsed.rules.minReasonLength, 12);
});

test("id_column is required and must be a name", () => {
  assert.match(parse({}).message, /needs "id_column"/);
  [1, "", "  ", null, ["ID"]].forEach((value) => assert.equal(parse({ id_column: value }).ok, false));
});

test("an unknown key is refused by name", () => {
  const parsed = parse({ id_column: "ID", max_change: 5 });
  assert.equal(parsed.ok, false);
  assert.match(parsed.message, /"max_change" is not a rule/);
});

test("a rules file cannot name a file, approve anything or turn on --force", () => {
  ["out", "data", "plan", "receipt", "force", "approved", "approve", "allow_changed", "dry_run"].forEach((key) => {
    assert.equal(parse({ id_column: "ID", [key]: true }).ok, false, key);
  });
});

test("text that is not JSON, or not one object, is refused", () => {
  assert.match(parse("{nope").message, /not valid JSON/);
  ["[]", "null", '"text"', "7", "true"].forEach((text) => assert.match(parse(text).message, /one JSON object/));
});

test("a rules file over 64 KB is refused", () => {
  const big = JSON.stringify({ id_column: "ID", protected_fields: ["x".repeat(70000)] });
  assert.match(rules.parse(big).message, /64 KB/);
  assert.equal(rules.parse(undefined).ok, false);
});

test("the three limits must be whole numbers of 1 or more", () => {
  ["max_changes", "max_records"].forEach((key) => {
    [0, -1, 1.5, "5", null, true, Infinity, 1e15].forEach((value) => assert.equal(parse({ id_column: "ID", [key]: value }).ok, false, `${key} ${value}`));
    assert.equal(parse({ id_column: "ID", [key]: 1 }).ok, true);
  });
});

test("max_percent_of_records must be above 0 and at most 100", () => {
  [0, -5, 100.01, "10", null, NaN].forEach((value) => assert.equal(parse(`{"id_column":"ID","max_percent_of_records":${JSON.stringify(value)}}`).ok, false, String(value)));
  [0.1, 50, 100].forEach((value) => assert.equal(parse({ id_column: "ID", max_percent_of_records: value }).ok, true));
});

test("field lists must be lists of names with no blanks and no repeats", () => {
  ["allowed_fields", "protected_fields"].forEach((key) => {
    ["Owner", [1], [""], ["a", "A"], [["a"]], { a: 1 }, null].forEach((value) => assert.equal(parse({ id_column: "ID", [key]: value }).ok, false, `${key} ${JSON.stringify(value)}`));
  });
  assert.equal(parse({ id_column: "ID", allowed_fields: [] }).ok, false);
  assert.equal(parse({ id_column: "ID", protected_fields: [] }).ok, true);
});

test("forbid_blanking takes true, false or a list of names", () => {
  assert.equal(parse({ id_column: "ID", forbid_blanking: true }).rules.forbidBlanking, true);
  assert.equal(parse({ id_column: "ID", forbid_blanking: false }).rules.forbidBlanking, false);
  assert.deepEqual(parse({ id_column: "ID", forbid_blanking: ["Owner"] }).rules.forbidBlanking, ["Owner"]);
  ["yes", 1, null, [1], { Owner: true }].forEach((value) => assert.equal(parse({ id_column: "ID", forbid_blanking: value }).ok, false));
});

test("allowed_values must map each column to a list of text values", () => {
  [[], "x", null, { Stage: "Open" }, { Stage: [] }, { Stage: [1] }, { Stage: [null] }, { " ": ["x"] }].forEach((value) => {
    assert.equal(parse({ id_column: "ID", allowed_values: value }).ok, false, JSON.stringify(value));
  });
  assert.equal(parse('{"id_column":"ID","allowed_values":{"Stage":["a"],"stage":["b"]}}').ok, false);
  assert.deepEqual(parse({ id_column: "ID", allowed_values: { Stage: ["", "Open"] } }).rules.allowedValues.get("Stage"), ["", "Open"]);
});

test("require_reason must be true or false, and min_reason_length a whole number", () => {
  ["yes", 1, null].forEach((value) => assert.equal(parse({ id_column: "ID", require_reason: value }).ok, false));
  [-1, 1.5, "3", 10001].forEach((value) => assert.equal(parse({ id_column: "ID", min_reason_length: value }).ok, false));
  assert.equal(parse({ id_column: "ID", min_reason_length: 0 }).ok, true);
});

test("keys named after object internals are refused at the top and are only names inside allowed_values", () => {
  ["__proto__", "constructor", "prototype", "toString", "hasOwnProperty"].forEach((key) => {
    assert.equal(rules.parse(`{"id_column":"ID","${key}":{"polluted":true}}`).ok, false, key);
  });
  const parsed = rules.parse('{"id_column":"ID","allowed_values":{"__proto__":["a"],"constructor":["b"],"prototype":["c"]}}');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.rules.allowedValues.get("__proto__"), ["a"]);
  assert.deepEqual(parsed.rules.allowedValues.get("constructor"), ["b"]);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "a"), false);
});

test("a byte order mark at the start of the rules file is accepted", () => {
  assert.equal(rules.parse('\ufeff{"id_column":"ID"}').ok, true);
});

test("the starter rules file reads back through the rules reader", () => {
  const parsed = rules.parse(rules.starter("Account ID"));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rules.idColumn, "Account ID");
  assert.equal(parsed.rules.forbidBlanking, true);
  assert.equal(parsed.rules.requireReason, true);
  assert.equal(rules.parse(rules.starter('odd "name" \u202e')).rules.idColumn, 'odd "name" \u202e'.trim());
});

test("the bare rules check nothing but the data", () => {
  const bare = rules.bare("ID");
  assert.equal(bare.requireReason, false);
  assert.equal(bare.allowedFields, null);
  assert.equal(bare.maxChanges, null);
});
