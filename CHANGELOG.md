# Changelog

What changed in each version of Agent Guardrail Starter, newest first. Written from the commit history.

## Unreleased

Fixed

- Runs of `apply` started at the same moment against one receipts folder could all count the same receipts and all go through, so `max_records_per_day` could be passed and the chain broken. `apply --receipts-folder` now takes a lock file in the folder, `.guardrail.lock`, before it counts and removes it when the run ends. A run that finds the lock is refused with exit code 1, and with `--json`, `refused` is `receipts_folder_locked`. A run that was killed leaves the file behind: delete it by hand once no `apply` is going. A dry run, `check` and `verify-chain` take no lock.
- `apply` wrote a receipt into a folder that already held 10,000, after which every command refused the folder. It now stops with exit code 2 before anything is written, and says to start a new folder.
- `apply --out` could name a file inside the receipts folder, and a changed CSV saved there under a name ending in `.json` broke the folder. Such an output is now refused with exit code 2.
- `undo --out` and `init --out` could name a file inside a receipts folder, after which `verify-chain` reported a broken chain and every `apply` was refused. Every command that writes now refuses an output that would land in a folder holding `.guardrail.lock` or a file named `receipt-*.json`, with exit code 2, and `undo` refuses the folder of a chained receipt it is given. The only file added to such a folder is the receipt of `apply --receipts-folder`.
- With the output piped into a program that stopped reading early, such as `head -c 0`, the process ended with exit code 0 whatever the command found. It now ends with the exit code of the command, so a failed check stays 1.
- `verify-chain`, the README and SECURITY.md said the newest receipt could be removed without the chain showing it. It can also be edited in place, and they now say so. `--head` with a hash you noted shows both.

Changed

- `lib/cli.js` has a second function that writes, `lockFolder`. It makes and removes the lock file and touches no other name. Every output still goes through `saveFiles`.

## 0.4.0 (2026-12-31)

Limits that are counted across runs, receipts that each name the one before them, and rules for one named agent.

Added

- A new rule, `max_records_per_day`: a whole number, 1 or more. `apply` counts the records changed by the receipts of the last 24 hours in a folder you name, adds the records the plan touches, and refuses the run when the sum is over the limit. The refusal gives the counts. Equal to the limit is allowed. There is no default: a rules file without the rule has no such limit.
- `apply --receipts-folder <folder>` saves the receipt into that folder in place of `--receipt`, under a name the tool picks from the time of the run and the plan's hash. It reads every `.json` file in the folder first. A receipt there is never replaced, with `--force` or without. With `max_records_per_day` in the rules, `apply` stops with exit code 2 when the folder is not given.
- Each receipt saved that way holds `previous_receipt_sha256`: the SHA-256 of the receipt that was newest in the folder before it, or the word `none` for the first.
- A new command, `verify-chain <folder>`, walks the folder and reports the first receipt that does not fit the one before it. `--head <hash>` also checks that the receipt with that SHA-256 is still there. `apply` refuses to add to a folder whose chain is broken, with `refused` set to `receipts_chain_broken` in `--json`.
- An optional plan column, `agent`: the name of the agent that wrote the plan, the same on every row. It is shown by `check`, `preview`, `approve` and `apply` and recorded in the receipt as `agent`.
- A new rule, `agents`: a section of rules for each named agent, with `allowed_fields`, `protected_fields`, `max_changes`, `max_records`, `max_percent_of_records` and `max_records_per_day`. A section is added on top of the rules for everyone and can only narrow them. `max_records_per_day` in a section counts that agent's receipts only.
- A new rule, `require_agent`: whether every plan must name an agent. It is on by default when the rules have a section for an agent.
- Five new violation codes: `too_many_records_per_day`, `receipts_chain_broken`, `agent_missing`, `agent_unknown` and `bad_agent`.
- `check --receipts-folder <folder>` counts the limit as `apply` would and writes nothing. Without the folder, `check` says the limit was not checked.
- Sample files for the new walkthrough in the README: `sample/rules-agents.json`, `sample/plan-agent.csv`, `sample/plan-agent-2.csv` and `sample/plan-routing.csv`.

Changed

- A plan column that was already named `agent` is now read as the agent's name. A plan where the rows do not agree on it is refused.
- In Markdown output, an `@` in front of a letter or a digit is now followed by an empty comment, `<!-- -->`, so a cell cannot mention a person where the text is pasted. This changes the Markdown text of a cell that holds an e-mail address. Plain text, JSON and CSV output are as they were.
- `apply` says "the plan as a whole fails the check" when it refuses for one of the new plan-wide reasons. The refusals it gave before have the words they had.

Unchanged

- Plans, approved files, rules files and receipts from 0.1.0, 0.2.0 and 0.3.0 read as before, and `undo` works from every older receipt. A run with no `agent` column and no receipts folder writes a receipt with the keys it had in 0.3.0, and prints what it printed.
- The exit codes mean what they meant. `--json` output has new keys only for a plan that names an agent, a run into a receipts folder, or rules with `max_records_per_day`.

What these do not prove, in short. The limit holds only if the receipts are kept in the folder, and deleting them defeats it. A chain shows a change behind the newest receipt, not that the newest receipts are still there, and it helps only if the newest hash is kept where the folder's editor cannot write. A name in a file is not proof of identity. README and SECURITY.md say this in full.

## 0.3.0 (2026-12-30)

A large plan can now need two approvers, and a run that cannot finish no longer leaves a changed file without its receipt.

Added

- A new rule, `second_approver_over_records`: a whole number, 0 or more. When the approved rows of a plan touch more records than this, `apply` refuses the plan unless every approved row names two different approvers, each with an approval time. The refusal gives the count and the limit. There is no default: a rules file without the rule never asks for a second approver, so rules files from 0.2.0 work as they did.
- `approve --approver <name>` records who approves in a new plan column, `approved_by`. Without the option the column is not added and the saved file has the columns it had in 0.2.0.
- `approve <approved.csv> --second-approver <name> --out <file>` adds a second approval to a file that is already approved: two new columns, `second_approved_by` and `second_approved_at`, on the approved rows. It picks no rows of its own. It refuses a blank name, the first approver's name in any letter case, spacing or punctuation, a file with no approved row, and a first approval that names no one. With `--rules` and `--data` it also refuses when the first approval has run out, the data file has changed or an approved row fails the check.
- `apply` refuses a plan over the limit with `refused` set to `approver_missing`, `second_approver_missing`, `second_approver_same` or `approvers_malformed` in `--json`. Both approval times are read in the one form `approve` writes and held to the clock and the age limit. The age is counted from the older one.
- `check`, `preview` and `apply` show the names on the `Approval:` line when the plan holds them, and `--json` carries them under a new key, `approvers`, next to `approval`. `check --approved-only` exits 1 when `apply` would refuse the plan for its approvers.
- The receipt records `approved_by`, `second_approved_by` and `second_approved_at` when the plan has them.
- `sample/rules-two-approvers.json`: the sample rules with `second_approver_over_records` set to 5, for the two approver run in the README.

Fixed

- `apply` wrote the changed data file before the receipt, and checked beforehand only whether each output existed. A receipt that could not be written, such as one in a folder that does not exist, left the changed file on disk with no receipt. Every output's folder is now checked before the first write, each file is written whole under a temporary name and then given its real name, and if a later step fails the earlier ones are taken back, a file that `--force` replaced included. `init` with two outputs saves both or neither in the same way.
- With `--force`, a receipt that was a symbolic link to the `--out` path, with that file not there yet, passed the check and failed after the changed file was written. Links are now followed before anything is written, so the two are seen as one name. Without `--force`, a link that points nowhere counts as a file that exists.
- An output name that is a folder is refused before anything is written.
- On Windows and macOS, two outputs whose names differ only in letter case, such as `Result.csv` and `result.csv`, are refused as one name before anything is written.
- Two columns both named `constructor`, `__proto__` or another name every object has were not told apart when a file was read. The second now gets ` (2)` like any other repeated name.

Changed

- A new first approval clears a second approval and an approver name that were in the file. A name typed into a plan does not survive `approve`.
- A file that `--force` replaces is replaced by a new file, not written into. A hard link to the old file keeps the old content.
- The tools table in the README lists the whole series.

Unchanged

- Plans, approved files and receipts from 0.1.0 and 0.2.0 read as before. An approved file from 0.2.0 applies as before, unless the rules ask for two approvers and it is over that limit.
- `max_records`, the limit on how many records one plan may touch, is as it was: checked by `check`, by `approve` with `--rules` and `--data`, and again by `apply`. Tests now pin all three.

## 0.2.0 (2026-12-29)

An approval now runs out, so an approved plan cannot be applied long after a person read it, against data that has moved on.

Added

- `approve` stamps each approved row with the time, in a new plan column `approved_at`, and prints it. Rows that were not picked get no time, and a time already in the plan does not survive.
- `approve` with `--rules` and `--data` also records the SHA-256 of the data file, in a new plan column `approved_data_sha256`, and says when the approval runs out.
- `approve` without `--data` writes the word `none` in that column and says the approval is not bound to a data file. Approving a bound file again without `--data` says that the plan named a data file before and this approval does not.
- `apply` refuses an approved row whose `approved_data_sha256` cell is blank when the plan has the column, and an approved row with an approval time in a plan with no such column, so blanking the hashes or removing the column does not unbind an approval. With `--json` the reason is `approval_data_missing`. With the word `none`, `apply` goes on and its `Approval:` line says the approval is not bound to a data file. `--json` carries `data_bound` under `approval`.
- A new rule, `max_plan_age_hours`: how old an approval may be when `apply` runs. A number above 0 and up to 8760, where part of an hour is fine. The default is 24 when the rules do not set it. `false` turns the limit off, and only the word `false` does. `guardrail init` and the sample rules now set it to 24.
- `apply` refuses an approval older than the limit, and one given on a data file whose SHA-256 has since changed. It says why, writes nothing and exits 1. This comes before the row checks and applies to `--dry-run` too. With `--json` the reason is in `refused`: `plan_expired`, `data_changed_since_approval`, `approval_time_missing`, `approval_malformed` or `approval_in_future`. The refusal of an old approval gives the time it ran out, and says "just over" when the age in words would read the same as the limit. `--json` carries that time as `expires_at`.
- `apply` refuses an approval time that is not in the one form `approve` writes, and one more than five minutes ahead of the machine's clock. Spaces around the time in its cell are ignored.
- `check` and `preview` report the approval: when it was given, how old it is and the limit, or why `apply` would refuse it. `check --approved-only` exits 1 on an approval `apply` would refuse. `--json` carries the same facts under `approval`.
- A successful `apply` prints the age of the approval and the limit it used. The receipt records `approved_at` next to `applied_at`.

Changed

- A plan with approved rows and no approval time is refused by `apply` while there is an age limit, because its age is not known. This covers a plan approved with 0.1.0 and a `yes` typed in by hand. Run `approve` again, or set `"max_plan_age_hours": false` in the rules to use such plans as before. `check`, `preview` and `approve` read these plans as before.
- A rules file could only make a run stricter. That is still true of every rule but `max_plan_age_hours`, which can raise the limit or turn it off. SECURITY.md says so.
- The approved plan from `approve` has one or two more columns, so its SHA-256 differs from what 0.1.0 would save for the same rows.

Unchanged

- The check of each row's old value, `stale_old_value`, runs as before.
- Receipts from 0.1.0 still work with `undo`. An undo has no age limit.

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
