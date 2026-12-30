const test = require("node:test");
const assert = require("node:assert/strict");
const csv = require("../lib/csv.js");

test("parse reads quoted cells, doubled quotes and line breaks inside quotes", () => {
  const table = csv.parse('a,b\n"x,1","say ""hi"""\n"two\nlines",z\n');
  assert.equal(table.ok, true);
  assert.deepEqual(table.headers, ["a", "b"]);
  assert.deepEqual(table.rows, [["x,1", 'say "hi"'], ["two\nlines", "z"]]);
});

test("parse reads Windows and Unix line endings the same way", () => {
  assert.deepEqual(csv.parse("a,b\r\n1,2\r\n").rows, csv.parse("a,b\n1,2\n").rows);
});

test("parse drops a byte order mark and blank lines", () => {
  const table = csv.parse("\ufeffa,b\n\n1,2\n\n");
  assert.deepEqual(table.headers, ["a", "b"]);
  assert.deepEqual(table.rows, [["1", "2"]]);
});

test("parse finds semicolon, tab and pipe delimiters", () => {
  assert.equal(csv.parse("a;b\n1;2\n").delimiter, ";");
  assert.equal(csv.parse("a\tb\n1\t2\n").delimiter, "\t");
  assert.equal(csv.parse("a|b\n1|2\n").delimiter, "|");
});

test("parse refuses an empty file, a header with no rows, and a file that is not text", () => {
  assert.equal(csv.parse("").ok, false);
  assert.equal(csv.parse("a,b\n").ok, false);
  assert.equal(csv.parse("a,b\n1,\u0000\n").ok, false);
});

test("parse stops at the row limit and says so", () => {
  const table = csv.parse("a\n1\n2\n3\n", { maxRows: 2 });
  assert.equal(table.rows.length, 2);
  assert.equal(table.truncated, true);
});

test("headers are trimmed, and repeated or empty headers get their own names", () => {
  assert.deepEqual(csv.cleanHeaders([" a ", "A", "", "b"]), ["a", "A (2)", "Column 3", "b"]);
});

test("safeCell puts an apostrophe on formula-like cells", () => {
  ["=1+1", "+cmd", "-cmd", "@SUM(A1)", "\tx", "\rx", "=HYPERLINK(\"x\")"].forEach((value) => assert.equal(csv.safeCell(value), "'" + value));
});

test("safeCell leaves plain signed numbers, phone numbers and ordinary text alone", () => {
  ["-40", "+12.5", "-1,200", "+1 555 010 0199", "+1 (555) 010-0142", "plain", "", "a=b", "'=kept"].forEach((value) => assert.equal(csv.safeCell(value), value));
});

test("serialize quotes what needs quoting and makes every cell safe", () => {
  assert.equal(csv.serialize([["a", "b,c", 'd"e'], ["=x", "-5", ""]]), 'a,"b,c","d""e"\r\n\'=x,-5,');
});

test("repeated column names get a number, also names an object already has", () => {
  assert.deepEqual(csv.cleanHeaders(["Name", "name", "NAME"]), ["Name", "name (2)", "NAME (3)"]);
  assert.deepEqual(csv.cleanHeaders(["constructor", "constructor", "__proto__", "__proto__", "toString", "tostring", "hasOwnProperty"]), [
    "constructor",
    "constructor (2)",
    "__proto__",
    "__proto__ (2)",
    "toString",
    "tostring (2)",
    "hasOwnProperty",
  ]);
  const table = csv.parse("constructor,constructor,valueOf,valueOf\n1,2,3,4\n");
  assert.deepEqual(table.headers, ["constructor", "constructor (2)", "valueOf", "valueOf (2)"]);
  assert.equal(Object.prototype.polluted, undefined);
});
