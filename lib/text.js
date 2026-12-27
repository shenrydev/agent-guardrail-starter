// Makes text from a file safe to print. Pure logic, no file access.
"use strict";

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

// Text from a file is never printed raw. Control characters could move the
// cursor, recolor the terminal or hide text, so they become spaces.
function show(value, max) {
  const text = String(value === null || value === undefined ? "" : value)
    .replace(UNSAFE, " ")
    .trim();
  return max && text.length > max ? text.slice(0, max - 3) + "..." : text;
}

// A value inside quotes, for messages.
function quoted(value, max) {
  return '"' + show(value, max || 80) + '"';
}

// A value for a Markdown table cell. Nothing from a file can break the table,
// start a heading, or add a link, an image or HTML.
function md(value, max) {
  return show(value, max || 200)
    .replace(/\\/g, "\\\\")
    .replace(/[|`*_#\[\]<>()!~]/g, (char) => "\\" + char)
    .replace(/&/g, "&amp;");
}

// JSON text with nothing in it that a terminal would act on. JSON already
// escapes the low control characters. This escapes the rest the same way, so
// the text is still valid JSON and reads back to the same values.
function safeJson(value) {
  return JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (char) => {
    return "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

function count(number) {
  return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function plural(number, one, many) {
  return `${count(number)} ${number === 1 ? one : many}`;
}

module.exports = { show, quoted, md, safeJson, count, plural };
