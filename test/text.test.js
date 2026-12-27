const test = require("node:test");
const assert = require("node:assert/strict");
const text = require("../lib/text.js");

test("show replaces control characters, escape sequences and direction overrides with spaces", () => {
  const shown = text.show("a\u001b[31mb\u0007c\u202ed\u2066e\u009bf\u2028g");
  assert.doesNotMatch(shown, /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  assert.match(shown, /^a \[31mb c d e f g$/);
});

test("show trims, shortens long text, and treats null and undefined as empty", () => {
  assert.equal(text.show("  x  "), "x");
  assert.equal(text.show("abcdefghij", 8), "abcde...");
  assert.equal(text.show(null), "");
  assert.equal(text.show(undefined), "");
  assert.equal(text.show(12), "12");
});

test("quoted wraps a cleaned value in quotes", () => {
  assert.equal(text.quoted("a\nb"), '"a b"');
});

test("md escapes everything that could break a table or add markup", () => {
  assert.equal(text.md("a|b"), "a\\|b");
  assert.equal(text.md("[x](http://h.example)"), "\\[x\\]\\(http://h.example\\)");
  assert.equal(text.md("<script>"), "\\<script\\>");
  assert.equal(text.md("# h `c` *b* _i_"), "\\# h \\`c\\` \\*b\\* \\_i\\_");
  assert.equal(text.md("a\\b"), "a\\\\b");
  assert.equal(text.md("a\nb"), "a b");
  assert.equal(text.md("&lt;"), "&amp;lt;");
});

test("safeJson is valid JSON that reads back to the same value and holds no raw control characters", () => {
  const value = { a: "x\u001b[2J\u202e\u009b\u2028\u007f", b: [1, true, null] };
  const json = text.safeJson(value);
  assert.doesNotMatch(json, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  assert.deepEqual(JSON.parse(json), value);
});

test("count and plural write numbers the way the output shows them", () => {
  assert.equal(text.count(1234567), "1,234,567");
  assert.equal(text.plural(1, "row", "rows"), "1 row");
  assert.equal(text.plural(2, "row", "rows"), "2 rows");
  assert.equal(text.plural(0, "row", "rows"), "0 rows");
});
