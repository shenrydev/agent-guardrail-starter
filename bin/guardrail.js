#!/usr/bin/env node
"use strict";

const { run } = require("../lib/cli.js");

// Piping into a program that stops reading early, such as "head", is not an
// error, and it does not change the answer: the process ends with the exit
// code of the command, so a failed check stays a failed check.
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  throw error;
});

process.exitCode = run(process.argv.slice(2), {
  out: (line) => process.stdout.write(line + "\n"),
  err: (line) => process.stderr.write(line + "\n"),
});
