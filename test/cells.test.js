const test = require("node:test");
const assert = require("node:assert/strict");
const cells = require("../lib/cells.js");
const csv = require("../lib/csv.js");

const TRICKY = [
  "a,b,c\n1,2,3\n",
  "a,b\r\n1,2\r\n3,4",
  '\ufeffa,b\n"x,1","say ""hi"""\n',
  'a,b\n"two\nlines",z\n\n\n9,8\n',
  "a;b\n1;2\n",
  "a\tb\n1\t2\n",
  "a|b\n1|2\n",
  "a,b,c\n1\n1,2,3,4\n",
  'a,b\n x ,"  y  "\n',
  'a,b\nab"c,""\n',
  "a,b\r1,2\r",
];

test("the cell reader gives the same headers and values as the CSV reader", () => {
  TRICKY.forEach((text) => {
    const mine = cells.parse(text);
    const theirs = csv.parse(text);
    assert.equal(mine.ok, true, JSON.stringify(text));
    assert.deepEqual(mine.headers, theirs.headers);
    assert.deepEqual(mine.rows, theirs.rows);
    assert.equal(mine.delimiter, theirs.delimiter);
  });
});

test("every span points at the text of its cell", () => {
  TRICKY.forEach((text) => {
    const table = cells.parse(text);
    table.rows.forEach((row, index) => {
      row.forEach((value, column) => {
        const span = cells.spanOf(table, index, column);
        if (span === null) return assert.equal(value, "");
        const raw = text.slice(span.start, span.end);
        assert.equal(cells.readSingle(raw, table.delimiter), value, JSON.stringify([text, index, column]));
      });
    });
  });
});

test("a short row has no span for the cells it lacks", () => {
  const table = cells.parse("a,b,c\n1\n");
  assert.deepEqual(table.rows, [["1", "", ""]]);
  assert.notEqual(cells.spanOf(table, 0, 0), null);
  assert.equal(cells.spanOf(table, 0, 1), null);
  assert.equal(cells.spanOf(table, 0, 2), null);
  assert.equal(cells.spanOf(table, 5, 0), null);
});

test("an empty cell has a span of no length, in the right place", () => {
  const text = "a,b,c\n1,,3\n";
  const table = cells.parse(text);
  const span = cells.spanOf(table, 0, 1);
  assert.equal(span.start, span.end);
  assert.equal(text.slice(0, span.start), "a,b,c\n1,");
});

test("a byte order mark is noted and left out of the first header", () => {
  const table = cells.parse("\ufeffid,name\n1,x\n");
  assert.equal(table.bom, true);
  assert.deepEqual(table.headers, ["id", "name"]);
  assert.equal(cells.parse("id,name\n1,x\n").bom, false);
});

test("a quoted cell that is never closed is refused", () => {
  const table = cells.parse('a,b\n1,"open\n2,3\n');
  assert.equal(table.ok, false);
  assert.match(table.message, /never closed/);
});

test("an empty file, a header alone and a file with a NUL are refused", () => {
  assert.equal(cells.parse("").ok, false);
  assert.equal(cells.parse("a,b\n").ok, false);
  assert.equal(cells.parse("a,b\n1,\u0000").ok, false);
  assert.equal(cells.parse(null).ok, false);
});

test("reading stops at the row limit and says so", () => {
  const table = cells.parse("a\n1\n2\n3\n4\n", { maxRows: 2 });
  assert.equal(table.truncated, true);
  assert.equal(table.rows.length, 2);
  assert.equal(table.spans.length, 2);
  assert.equal(cells.parse("a\n1\n2\n", { maxRows: 2 }).truncated, false);
});

test("readSingle refuses text that is more than one cell", () => {
  assert.equal(cells.readSingle("a,b", ","), null);
  assert.equal(cells.readSingle("a\nb", ","), null);
  assert.equal(cells.readSingle("a\rb", ","), null);
  assert.equal(cells.readSingle('"a",b', ","), null);
  assert.equal(cells.readSingle('"open', ","), null);
  assert.equal(cells.readSingle("a;b", ";"), null);
  assert.equal(cells.readSingle(7, ","), null);
});

test("readSingle reads one cell, quoted or not", () => {
  assert.equal(cells.readSingle("", ","), "");
  assert.equal(cells.readSingle("plain", ","), "plain");
  assert.equal(cells.readSingle('"a,b"', ","), "a,b");
  assert.equal(cells.readSingle('"a ""b"""', ","), 'a "b"');
  assert.equal(cells.readSingle('"two\nlines"', ","), "two\nlines");
  assert.equal(cells.readSingle("a,b", ";"), "a,b");
});

test("encode quotes only what needs it, for the file's own delimiter", () => {
  assert.equal(cells.encode("plain", ",", false), "plain");
  assert.equal(cells.encode("a,b", ",", false), '"a,b"');
  assert.equal(cells.encode("a,b", ";", false), "a,b");
  assert.equal(cells.encode("a;b", ";", false), '"a;b"');
  assert.equal(cells.encode("a\tb", "\t", false), '"a\tb"');
  assert.equal(cells.encode('say "hi"', ",", false), '"say ""hi"""');
  assert.equal(cells.encode("two\nlines", ",", false), '"two\nlines"');
  assert.equal(cells.encode(" padded ", ",", false), '" padded "');
});

test("encode keeps a cell quoted when the cell it replaces was quoted", () => {
  assert.equal(cells.encode("plain", ",", true), '"plain"');
  assert.equal(cells.encode("", ",", true), '""');
});

test("encode makes formula-like values safe and leaves numbers and phone numbers alone", () => {
  assert.equal(cells.encode("=1+1", ",", false), "'=1+1");
  assert.equal(cells.encode("@x", ",", false), "'@x");
  assert.equal(cells.encode("-40", ",", false), "-40");
  assert.equal(cells.encode("+1 555 010 0142", ",", false), "+1 555 010 0142");
  assert.equal(cells.encode('=A1,"x"', ",", false), '"\'=A1,""x"""');
});

test("whatever encode writes reads back as one cell holding the safe value", () => {
  ["", "x", "a,b", 'q"q', "=1", "-x", " s ", "l1\nl2", "l1\r\nl2", '"', '""', "a;b|c\td"].forEach((value) => {
    [",", ";", "\t", "|"].forEach((delimiter) => {
      [true, false].forEach((keep) => {
        assert.equal(cells.readSingle(cells.encode(value, delimiter, keep), delimiter), csv.safeCell(value), JSON.stringify([value, delimiter, keep]));
      });
    });
  });
});

test("splice replaces only the named cells and copies every other byte", () => {
  const text = '\ufeffid,name,note\r\n1,"Acme, Inc.",  spaced  \r\n2,Bolt,"q ""x"""\r\n';
  const table = cells.parse(text);
  const span = cells.spanOf(table, 1, 1);
  const out = cells.splice(text, [{ start: span.start, end: span.end, raw: "Bolt Ltd" }]);
  assert.equal(out, text.replace("2,Bolt,", "2,Bolt Ltd,"));
  const back = cells.splice(out, [{ start: span.start, end: span.start + "Bolt Ltd".length, raw: "Bolt" }]);
  assert.equal(back, text);
});

test("splice takes edits in any order and refuses edits that overlap or run past the end", () => {
  assert.equal(cells.splice("abcdef", [{ start: 4, end: 5, raw: "X" }, { start: 0, end: 1, raw: "Y" }]), "YbcdXf");
  assert.equal(cells.splice("abcdef", [{ start: 0, end: 3, raw: "X" }, { start: 2, end: 4, raw: "Y" }]), null);
  assert.equal(cells.splice("abc", [{ start: 2, end: 9, raw: "X" }]), null);
  assert.equal(cells.splice("abc", []), "abc");
});
