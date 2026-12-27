# Changelog

What changed in each version of Agent Guardrail Starter, newest first. Written from the commit history.

## 0.1.0 (2026-12-27)

First version. It works on CSV files on your machine and never connects to a CRM.

Added

- `guardrail check <plan.csv> --rules <rules.json> --data <export.csv>` verifies every row of a plan: the record exists exactly once, the field exists, the old value is what the data holds now, the change is a real change, no two rows change one cell, and every rule passes. It prints each violation with its plan row number. `--json` and `--format markdown` give the same result for a program or a ticket. `--approved-only` checks only the rows marked approved.
- `guardrail preview` shows the proposed changes grouped by record, with a count per field. It takes a rules file, or `--id` with the name of the ID column. `--label` shows a second column next to each record ID.
- `guardrail approve` saves a copy of the plan with the approved column set, by `--all`, `--fields` or `--records`. It never edits the plan in place, writes `no` on every row that was not picked, and prints the SHA-256 of the file it saved. With `--rules` and `--data`, rows that fail the check are left unapproved.
- `guardrail apply` runs the full check on the approved rows and writes nothing if one fails. It then writes a changed copy of the export, in which only the changed cells differ, and a receipt. `--dry-run` prints what would change. `--plan-sha256` refuses a plan that is not the file that was approved.
- `guardrail undo` reverses a run from its receipt into a new file, after checking the data file's SHA-256 against the receipt. On a run that changed no formula-like cell, the restored file is byte for byte the original export. `--allow-changed` restores only the cells that still hold what the run wrote.
- `guardrail init` prints a starter rules file and an empty plan, and saves them with `--out` and `--plan-out`.
- Rules: `id_column`, `max_changes`, `max_records`, `max_percent_of_records`, `allowed_fields`, `protected_fields`, `forbid_blanking`, `allowed_values`, `require_reason` and `min_reason_length`. Unknown keys and wrong kinds of value are refused.
- A receipt in JSON with the tool version, the time, the SHA-256 of the data, the plan, the rules and the output, the ID column, every applied change and every skipped row.
- A skill file for coding agents, `skills/safe-crm-changes/SKILL.md`, that teaches the plan, check, preview, approval, apply and undo steps.
- A made-up sample: 30 accounts, a rules file, a plan of 12 changes of which 5 are bad on purpose, and a clean plan of 8 changes.
- Exit codes: 0 clean or done, 1 violations or a refused run, 2 a mistake in the command or a file that cannot be read.

Security

- No dependencies, no install scripts, no network code. One function writes to disk, and it never writes over a file that was read, through a symbolic link or a hard link either.
- Every cell the tool writes into a CSV is made safe against spreadsheet formulas. Plain signed numbers and phone numbers are left alone, and cells the plan does not touch are copied byte for byte.
- Text from a file is never printed raw to the terminal.
- Files over 50 MB, and data files or plans over 500,000 rows, are refused.
