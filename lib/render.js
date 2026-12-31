// Turns the result of a check into lines to print. Pure logic. Every value
// that came from a file goes through show() or md() on its way out.
"use strict";

const { show, md, count, plural } = require("./text.js");
const { ageText, hoursText } = require("./plan.js");

function pad(text, width) {
  return text + " ".repeat(Math.max(0, width - text.length));
}

// Rows with at least one violation, and the plan-wide ones.
function failingRows(outcome) {
  return outcome.results.filter((result) => result.inScope && result.violations.length > 0);
}

function share(stats) {
  return `${count(stats.recordsTouched)} of ${count(stats.records)} (${stats.percent}%)`;
}

function resultLine(outcome) {
  const stats = outcome.stats;
  if (stats.violations === 0) return `Result: clean. ${plural(stats.checked, "row", "rows")} checked, no violations.`;
  const where = stats.failing === 0 ? "the plan as a whole" : plural(stats.failing, "row", "rows");
  return `Result: ${plural(stats.violations, "violation", "violations")} in ${where}.`;
}

// One line on the approval in a plan: when it happened, how old it is and the
// limit. approval: from approvalOf in lib/plan.js. "" when no row is approved.
function approvalLine(approval) {
  if (approval.state === "none") return "";
  if (!approval.ok) return `Approval: ${approval.state === "expired" ? "expired" : "not usable"}. ${approval.message}`;
  const limit = approval.maxAgeHours === null ? "No age limit: the rules turn it off." : `Limit: ${hoursText(approval.maxAgeHours)}.`;
  const bound = approval.dataBound ? "" : " Not bound to a data file: the approval names none, so any data file that passes the check is accepted.";
  // Names are shown only when the plan holds them, so a plan without names
  // prints the line it always did.
  let by = "";
  if (approval.approvedBy && approval.secondApprovedBy) by = ` By: ${approval.approvedBy} and ${approval.secondApprovedBy}${approval.secondRequired ? ", the two approvers the rules ask for" : ""}.`;
  else if (approval.approvedBy) by = ` By: ${approval.approvedBy}.`;
  if (approval.state === "untimed") return `Approval: no approval time in the plan. ${limit}${by}${bound}`;
  return `Approval: ${approval.approvedAt}, ${ageText(approval.ageMs)} old. ${limit}${by}${bound}`;
}

// names: { plan, data, rules } as typed on the command line.
// names.agent is the line about the agent the plan names, or "". extra is a
// list of lines on the limits across runs. Both are left out when empty, so
// a plan with no agent and no such limit prints what it always did.
function checkText(outcome, names, scopeNote, approvalNote, extra) {
  const stats = outcome.stats;
  const lines = [
    `Plan: ${show(names.plan, 200)} (${plural(stats.planRows, "row", "rows")})`,
    `Data: ${show(names.data, 200)} (${plural(stats.records, "record", "records")})`,
    `Rules: ${show(names.rules, 200)}`,
  ];
  if (names.agent) lines.push(show(names.agent, 400));
  lines.push("");
  if (scopeNote) lines.push(scopeNote, "");
  lines.push(`Rows checked: ${count(stats.checked)}`, `Pass: ${count(stats.passing)}`, `Fail: ${count(stats.failing)}`, `Records touched: ${share(stats)}`);
  const failing = failingRows(outcome);
  if (failing.length > 0 || outcome.planViolations.length > 0) {
    lines.push("", "Violations:");
    outcome.planViolations.forEach((violation) => {
      lines.push(`  Whole plan  ${violation.code}`, `    ${show(violation.message, 400)}`);
    });
    failing.forEach((result) => {
      const change = result.change;
      result.violations.forEach((violation) => {
        lines.push(`  Row ${change.row}  ${show(change.recordId, 40)}  ${show(change.field, 40)}  ${violation.code}`, `    ${show(violation.message, 400)}`);
      });
    });
  }
  lines.push("", resultLine(outcome));
  if (approvalNote) lines.push(show(approvalNote, 600));
  (extra || []).forEach((line) => lines.push(show(line, 600)));
  return lines;
}

function checkMarkdown(outcome, names, scopeNote, approvalNote, extra) {
  const stats = outcome.stats;
  const lines = [
    "## Plan check",
    "",
    "| | |",
    "|---|---|",
    `| Plan | ${md(names.plan)} |`,
    `| Data | ${md(names.data)} |`,
    `| Rules | ${md(names.rules)} |`,
    `| Rows checked | ${count(stats.checked)} |`,
    `| Pass | ${count(stats.passing)} |`,
    `| Fail | ${count(stats.failing)} |`,
    `| Records touched | ${share(stats)} |`,
    "",
  ];
  if (names.agent) lines.push(md(names.agent, 400), "");
  if (scopeNote) lines.push(md(scopeNote), "");
  const failing = failingRows(outcome);
  if (failing.length > 0 || outcome.planViolations.length > 0) {
    lines.push("### Violations", "", "| Plan row | Record | Field | Violation | Detail |", "|---|---|---|---|---|");
    outcome.planViolations.forEach((violation) => lines.push(`| Whole plan | | | ${violation.code} | ${md(violation.message, 400)} |`));
    failing.forEach((result) => {
      result.violations.forEach((violation) => {
        lines.push(`| ${result.change.row} | ${md(result.change.recordId, 40)} | ${md(result.change.field, 40)} | ${violation.code} | ${md(violation.message, 400)} |`);
      });
    });
    lines.push("");
  }
  lines.push(md(resultLine(outcome)));
  if (approvalNote) lines.push("", md(approvalNote, 600));
  (extra || []).forEach((line) => lines.push("", md(line, 600)));
  return lines;
}

function status(result) {
  return result.violations.length === 0 ? "ok" : result.violations.map((violation) => violation.code).join(", ");
}

// Groups results by record, in the order the plan first names each record.
function byRecord(outcome) {
  const groups = new Map();
  outcome.results.forEach((result) => {
    const key = result.rowIndex !== -1 ? "row:" + result.rowIndex : "id:" + result.change.recordId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(result);
  });
  return Array.from(groups.values());
}

function fromValue(result) {
  return result.current === null ? result.change.oldValue : result.current;
}

function summaryLines(outcome, approvalNote) {
  const stats = outcome.stats;
  const problems = outcome.results.filter((result) => result.violations.length > 0).length;
  return [
    `Changes: ${count(stats.planRows)} to ${plural(stats.recordsTouched, "record", "records")} (${stats.percent}% of ${count(stats.records)})`,
    `Approved so far: ${count(stats.approved)} of ${count(stats.planRows)}`,
  ].concat(approvalNote ? [show(approvalNote, 600)] : [], [`Rows with a problem: ${count(problems)}`]);
}

// label(rowIndex) gives the text shown next to a record ID, or "".
function previewText(outcome, names, label, approvalNote) {
  const lines = [`Plan: ${show(names.plan, 200)}`, `Data: ${show(names.data, 200)}`];
  lines.push(names.rules ? `Rules: ${show(names.rules, 200)}` : "Rules: none given, so only the checks against the data were run");
  if (names.agent) lines.push(show(names.agent, 400));
  lines.push("");
  summaryLines(outcome, approvalNote).forEach((line) => lines.push(line));
  byRecord(outcome).forEach((group) => {
    const first = group[0];
    const name = first.rowIndex === -1 ? "" : show(label(first.rowIndex), 60);
    lines.push("", `${show(first.change.recordId, 60) || "(no record ID)"}${name ? "  " + name : ""}`);
    group.forEach((result) => {
      const change = result.change;
      lines.push(`  Row ${change.row}  ${show(change.field, 40)}: "${show(fromValue(result), 60)}" -> "${show(result.written, 60)}"`);
      lines.push(`    Reason: ${show(change.reason, 200) || "(none)"}`);
      lines.push(`    Approved: ${change.approved ? "yes" : "no"}   Check: ${status(result)}`);
    });
  });
  outcome.planViolations.forEach((violation) => lines.push("", `Whole plan: ${violation.code}. ${show(violation.message, 400)}`));
  if (outcome.stats.perField.length > 0) {
    lines.push("", "Changes per field:");
    const width = Math.max(...outcome.stats.perField.map((entry) => show(entry.field, 40).length));
    outcome.stats.perField.forEach((entry) => lines.push(`  ${pad(show(entry.field, 40), width)}  ${count(entry.changes)}`));
  }
  return lines;
}

function previewMarkdown(outcome, names, label, approvalNote) {
  const lines = ["## Proposed changes", "", `Plan: ${md(names.plan)}. Data: ${md(names.data)}. Rules: ${names.rules ? md(names.rules) : "none given"}.`, ""];
  if (names.agent) lines.push("- " + md(names.agent, 400));
  summaryLines(outcome, approvalNote).forEach((line) => lines.push("- " + md(line, 600)));
  lines.push("", "| Record | Plan row | Field | From | To | Reason | Approved | Check |", "|---|---|---|---|---|---|---|---|");
  byRecord(outcome).forEach((group) => {
    group.forEach((result) => {
      const change = result.change;
      const name = result.rowIndex === -1 ? "" : md(label(result.rowIndex), 60);
      const record = md(change.recordId, 60) + (name ? " " + name : "");
      lines.push(
        `| ${record} | ${change.row} | ${md(change.field, 40)} | ${md(fromValue(result), 60)} | ${md(result.written, 60)} | ${md(change.reason, 200)} | ${change.approved ? "yes" : "no"} | ${md(status(result))} |`
      );
    });
  });
  outcome.planViolations.forEach((violation) => lines.push("", `Whole plan: ${md(violation.code)}. ${md(violation.message, 400)}`));
  if (outcome.stats.perField.length > 0) {
    lines.push("", "| Field | Changes |", "|---|---|");
    outcome.stats.perField.forEach((entry) => lines.push(`| ${md(entry.field, 40)} | ${count(entry.changes)} |`));
  }
  return lines;
}

module.exports = { checkText, checkMarkdown, previewText, previewMarkdown, resultLine, approvalLine };
