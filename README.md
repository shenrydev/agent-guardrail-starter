# Agent Guardrail Starter

[![Tests](https://github.com/shenrydev/agent-guardrail-starter/actions/workflows/test.yml/badge.svg)](https://github.com/shenrydev/agent-guardrail-starter/actions/workflows/test.yml)

A plan, limits, approval, a receipt and an undo between an automated agent and changes to your CRM records.

An agent that can read your CRM is useful. An agent that can write to it can reassign a thousand accounts, blank a field or overwrite good data with a guess, in seconds, and you find out later. The fix is not a smarter agent. It is five plain things every write should pass through:

1. **A plan.** The agent writes down every change it wants to make, one cell per row, with the value it expects to replace and a reason.
2. **Limits.** Rules you wrote say which fields may change, which never may, what values are allowed, and how much one plan may touch.
3. **Approval.** A person reads the plan and says yes, in a separate step that leaves its own file. The approval carries its time and runs out: 24 hours unless your rules say otherwise. A plan that touches more records than your rules allow one person to approve needs a second approver with a different name.
4. **A receipt.** Every applied change is recorded with its old and new value, and with fingerprints of the data, the plan and the rules.
5. **An undo.** The receipt can reverse the run.

This tool is a small, working version of those five things. Version 0.3.0 works on CSV files on your machine: an export from your CRM, a plan, and a rules file. It never connects to a CRM and has no network code at all. Use it as it is for bulk changes that go through an export and an import, or read it as a pattern for the write path of your own agent.

It has no dependencies. It is eleven small files you can read in one sitting.

## Install

You need [Node.js](https://nodejs.org) 20 or newer. Nothing else.

Straight from this repository:

```bash
npx github:shenrydev/agent-guardrail-starter --help
```

The command inside the package is `guardrail`, which is the name the examples below use. From a copy of the repository it is `node bin/guardrail.js`. The package is not on npm.

## A 60 second walkthrough

Get a copy, which also gives you the sample files:

```bash
git clone https://github.com/shenrydev/agent-guardrail-starter.git
```

```bash
cd agent-guardrail-starter
```

The `sample` folder holds a made-up export of 30 accounts, a rules file, and two plans. `plan.csv` is what an agent might hand you: 12 changes, 5 of them bad on purpose. Check it:

```bash
node bin/guardrail.js check sample/plan.csv --rules sample/rules.json --data sample/accounts.csv
```

```
Plan: sample/plan.csv (12 rows)
Data: sample/accounts.csv (30 records)
Rules: sample/rules.json

Rows checked: 12
Pass: 7
Fail: 5
Records touched: 11 of 30 (36.7%)

Violations:
  Row 6  A-1009  Annual Revenue  protected_field
    "Annual Revenue" is a protected field.
  Row 7  A-1007  Stage  stale_old_value
    The plan expects "Customer" but the data holds "Prospect". The plan is out of date for this cell.
  Row 8  A-1019  Owner  value_not_allowed
    "Sam Okafor" is not an allowed value for "Owner".
  Row 9  A-1021  Billing Email  blanking_forbidden
    "Billing Email" may not be blanked.
  Row 10  A-1026  Owner  missing_reason
    The row has no reason.

Result: 5 violations in 5 rows.
```

Seven rows pass. Five are stopped, each for a different reason: a protected field, an old value that no longer matches the data, an owner who is not on the allowed list, a required field being blanked, and a change with no reason. The exit code is 1, and nothing was written.

`plan-clean.csv` is the plan after those rows were fixed or dropped. Read it the way a reviewer would:

```bash
node bin/guardrail.js preview sample/plan-clean.csv --rules sample/rules.json --data sample/accounts.csv --label "Account Name"
```

```
Plan: sample/plan-clean.csv
Data: sample/accounts.csv
Rules: sample/rules.json

Changes: 8 to 7 records (23.3% of 30)
Approved so far: 0 of 8
Rows with a problem: 0

A-1003  Cobalt Harbor Logistics
  Row 2  Owner: "Priya Raman" -> "Tom Halloran"
    Reason: Logistics accounts moved to Tom in the territory change
    Approved: no   Check: ok

A-1005  Eastfield Veterinary
  Row 3  Stage: "Prospect" -> "Customer"
    Reason: Signed order form received on the last call
    Approved: no   Check: ok

...

Changes per field:
  Owner          2
  Stage          2
  Billing Email  1
  Industry       1
  Phone          1
  Website        1
```

The `...` marks where five more records were left out here. Approve it. This writes a new file and leaves the plan alone. With `--rules` and `--data` the rows are checked first, and the approval records which data file it was given on:

```bash
node bin/guardrail.js approve sample/plan-clean.csv --all --rules sample/rules.json --data sample/accounts.csv --out approved.csv
```

```
Approved: 8 of 8 rows
Saved: approved.csv
SHA-256: 8aa9c936f1d0c28ab775605f0277f8577d59e0bc22079fa14f38333d197376da
Approved at: 2026-12-29T00:33:57.863Z
Approved against data SHA-256: 9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826
apply refuses this file after 2026-12-30T00:33:57.863Z, 24 hours from the approval.
apply also refuses it if the data file is no longer the one it was approved against.
The plan file itself was not changed. To apply exactly this file, pass that hash to apply with --plan-sha256.
```

The approval is stamped with the time. `apply` takes it for 24 hours, the limit in the sample rules, and only against the export it was approved on.

Apply the approved plan to a copy of the export:

```bash
node bin/guardrail.js apply approved.csv --rules sample/rules.json --data sample/accounts.csv --out accounts-new.csv --receipt receipt.json
```

```
Approval: 2026-12-29T00:33:57.863Z, less than a minute old. Limit: 24 hours.
Applied: 8 changes to 7 records
Skipped: 0 rows not approved
Saved: accounts-new.csv
Receipt: receipt.json
Original data SHA-256: 9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826
Changed data SHA-256:  c4270aa2e66fb34b159120e254d8a27bd4f3c43a482dcb0c2686e480fe73816c
The original file was not changed. To reverse this run: guardrail undo receipt.json --data accounts-new.csv --out <restored.csv>
```

Now take it all back:

```bash
node bin/guardrail.js undo receipt.json --data accounts-new.csv --out accounts-restored.csv
```

```
Restored: 8 of 8 changes
Saved: accounts-restored.csv
Restored SHA-256: 9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826
This is byte for byte the original export named in the receipt.
```

The restored file has the same SHA-256 as `sample/accounts.csv`. It is the same file, byte for byte. A test pins that.

### An approval runs out

An approval is a statement about the data as it was when a person read the plan. A day later the export may hold something else. So the approved file is good for a limited time. Run the same `apply` 25 hours after the approval above and it writes nothing:

```
Refused: The plan was approved 25 hours ago, at 2026-12-29T00:33:57.863Z. The rules allow 24 hours, so the approval ran out at 2026-12-30T00:33:57.863Z. Check the plan against the data and run "guardrail approve" again. Nothing was written.
```

The exit code is 1. This is the real output of the command with the clock set 25 hours after the approval, and a test pins it. The limit is `max_plan_age_hours` in the rules file: 24 when the rules do not set it. Approving again is one command, and it makes a person look at the plan against today's data.

The approval above was given with `--data`, so it also holds the SHA-256 of the export. `apply` refuses it against any other file, even one that differs only in a record the plan does not touch. The check of each row's old value still runs as before. That check catches a changed cell the plan names. The two new ones catch an approval that is old, or one given on a different export.

`check` and `preview` report the age of an approval. On the approved file, right after approving:

```bash
node bin/guardrail.js preview approved.csv --rules sample/rules.json --data sample/accounts.csv --label "Account Name"
```

```
Plan: approved.csv
Data: sample/accounts.csv
Rules: sample/rules.json

Changes: 8 to 7 records (23.3% of 30)
Approved so far: 8 of 8
Approval: 2026-12-29T00:33:57.863Z, less than a minute old. Limit: 24 hours.
Rows with a problem: 0
...
```

### A large plan needs two approvers

One person reading a plan of eight changes is a fair check. One person reading a plan of eight hundred is not. The rule `second_approver_over_records` sets how many records one approver may approve alone. Above it, `apply` wants two different names in the approved file, each with its own approval time.

`sample/rules-two-approvers.json` is the sample rules with one more line, `"second_approver_over_records": 5`. The clean sample plan touches 7 records, so it is over. The first person approves and gives their name:

```bash
node bin/guardrail.js approve sample/plan-clean.csv --all --rules sample/rules-two-approvers.json --data sample/accounts.csv --approver "Dana Whitfield" --out approved.csv
```

```
Approved: 8 of 8 rows
Saved: approved.csv
SHA-256: d7013ca50d53d47dac3d1143efac1ba57e89e88c33be6f6a8013214422a784f7
Approved at: 2026-12-30T07:09:27.784Z
Approved by: Dana Whitfield
Approved against data SHA-256: 9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826
apply refuses this file after 2026-12-31T07:09:27.784Z, 24 hours from the approval.
apply also refuses it if the data file is no longer the one it was approved against.
Two approvers needed: the approved rows touch 7 records, and the rules ask for a second approver above 5. apply refuses this file until a second person runs: guardrail approve approved.csv --second-approver <their name> --out <file>
The plan file itself was not changed. The second approval saves a new file with a new hash, and that is the hash to pass to apply with --plan-sha256.
```

Applying that file now is refused, with the count and the limit:

```
Refused: The approved rows touch 7 records. The rules ask for two approvers above 5 ("second_approver_over_records"). Plan row 2 names no second approver. A second person runs "guardrail approve" on the approved file with --second-approver and their own name. Nothing was written.
```

The same name a second time is refused too, however it is typed. This is `--second-approver "dana whitfield"`:

```
Refused: The first approval already names "Dana Whitfield". A second approver is a different person. One name twice is one approver. Nothing was written.
```

A second person adds their approval to the approved file. It picks no rows: it signs the rows the first person picked, and saves a new file.

```bash
node bin/guardrail.js approve approved.csv --second-approver "Marcus Oyelaran" --rules sample/rules-two-approvers.json --data sample/accounts.csv --out approved-twice.csv
```

```
Second approval: 8 of 8 rows, the rows Dana Whitfield approved
Saved: approved-twice.csv
SHA-256: a737dcdf86168d8195cb41af89a643b50207453149192f3e994eaecc785bc24d
First approval: Dana Whitfield at 2026-12-30T07:09:27.784Z
Second approval: Marcus Oyelaran at 2026-12-30T07:10:28.924Z
apply refuses this file after 2026-12-31T07:09:27.784Z, 24 hours from the first approval.
The names are text in the file. This tool cannot tell who typed them.
The file that was read was not changed. To apply exactly this file, pass that hash to apply with --plan-sha256.
```

Now `apply` goes through, and the receipt names both people:

```
Approval: 2026-12-30T07:09:27.784Z, 1 minute old. Limit: 24 hours. By: Dana Whitfield and Marcus Oyelaran, the two approvers the rules ask for.
Applied: 8 changes to 7 records
Skipped: 0 rows not approved
Saved: accounts-new.csv
Receipt: receipt.json
Original data SHA-256: 9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826
Changed data SHA-256:  c4270aa2e66fb34b159120e254d8a27bd4f3c43a482dcb0c2686e480fe73816c
The original file was not changed. To reverse this run: guardrail undo receipt.json --data accounts-new.csv --out <restored.csv>
```

These are real runs, a minute apart, and a test repeats them with the clock set to the same times. A plan at or under the limit, and any plan when the rules do not set the limit, needs no name at all and works as it did before.

The names are text in a file. This tool does not log anyone in and cannot prove who typed a name. What the rule gives you is a second step that has to happen, a file that records two names and two times, and a receipt that keeps them. [SECURITY.md](SECURITY.md) says what that is worth and what it is not.

## Commands

### check

```bash
guardrail check <plan.csv> --rules <rules.json> --data <export.csv>
```

Verifies every row of the plan and writes nothing. For each row:

- the record exists in the data, exactly once
- the field is a column of the data
- `old_value` is what the data holds right now. If it is not, the plan is stale for that cell and the row is refused
- the change is a real change
- no other row of the plan changes the same cell
- every rule in the rules file passes

It prints a summary, then each violation with its plan row number. Row 1 is the header, so the first change is row 2, as in a spreadsheet.

| Violation | Meaning |
|---|---|
| `missing_record_id` | The row has no record ID. |
| `record_not_found` | No record in the data has that ID. |
| `record_not_unique` | More than one record in the data has that ID. |
| `unknown_field` | The data has no such column. |
| `short_row` | That row of the data ends before the column, so there is no cell to change. |
| `stale_old_value` | The data does not hold the old value the plan expects. |
| `no_change` | The new value is the value already there. |
| `duplicate_cell` | An earlier row of the plan changes the same cell. |
| `protected_field` | The field is protected, or it is the ID column. |
| `field_not_allowed` | `allowed_fields` is set and the field is not in it. |
| `blanking_forbidden` | The row empties a field that may not be emptied. |
| `value_not_allowed` | The new value is not in the field's `allowed_values`. |
| `missing_reason` | The row has no reason and the rules need one. |
| `reason_too_short` | The reason is shorter than `min_reason_length`. |
| `bad_approved` | The approved cell is not yes, no or blank. |
| `too_many_changes` | The plan has more rows than `max_changes`. |
| `too_many_records` | The plan touches more records than `max_records`. |
| `too_large_share` | The plan touches a larger share of the records than `max_percent_of_records`. |

Options: `--json` prints the result as JSON for a program. `--format markdown` prints tables to paste into a ticket or a chat. `--approved-only` checks only rows marked approved, which is what `apply` does.

When the plan has approved rows, the last line reports the approval: when it was given, how old it is and the limit, or why `apply` would refuse it. A plain `check` only reports this. With `--approved-only` it answers what `apply` would, so an expired or unusable approval makes the exit code 1. With `--json` the same facts are under `approval`.

```bash
guardrail check sample/plan.csv --rules sample/rules.json --data sample/accounts.csv --format markdown
```

```
## Plan check

| | |
|---|---|
| Plan | sample/plan.csv |
| Data | sample/accounts.csv |
| Rules | sample/rules.json |
| Rows checked | 12 |
| Pass | 7 |
| Fail | 5 |
| Records touched | 11 of 30 (36.7%) |

### Violations

| Plan row | Record | Field | Violation | Detail |
|---|---|---|---|---|
| 6 | A-1009 | Annual Revenue | protected_field | "Annual Revenue" is a protected field. |
| 7 | A-1007 | Stage | stale_old_value | The plan expects "Customer" but the data holds "Prospect". The plan is out of date for this cell. |
| 8 | A-1019 | Owner | value_not_allowed | "Sam Okafor" is not an allowed value for "Owner". |
| 9 | A-1021 | Billing Email | blanking_forbidden | "Billing Email" may not be blanked. |
| 10 | A-1026 | Owner | missing_reason | The row has no reason. |

Result: 5 violations in 5 rows.
```

### preview

```bash
guardrail preview <plan.csv> --data <export.csv> [--rules <rules.json> | --id <column>]
```

Shows the proposed changes grouped by record, with the reason, whether each row is approved, the result of the check for each row, and a count of changes per field. It writes nothing and always exits 0 when the files can be read: it is for reading, and `check` is for gating.

When the plan has approved rows, a line under "Approved so far" reports the approval: when it was given, how old it is and the limit, or why `apply` would refuse it. Without a rules file the limit is the default of 24 hours.

Give it the rules file to see rule violations next to each row. Without one, name the ID column with `--id` and only the checks against the data are run. `--label <column>` shows a second column, such as the account name, next to each record ID. `--format markdown` and `--json` work here too.

### approve

```bash
guardrail approve <plan.csv> --out <approved.csv> (--all | --fields a,b | --records id1,id2) [--approver <name>]
guardrail approve <approved.csv> --out <approved-twice.csv> --second-approver <name>
```

Saves a copy of the plan with the `approved` column set. It never edits the plan in place. Approval is its own step and its own file, so there is always a record of what was approved.

Each approved row is stamped with the time in a column named `approved_at`. Rows that were not picked get no time, and a time that was already in the plan does not survive. Approving an approved file again gives it the new time.

Each approved row also gets a cell in a column named `approved_data_sha256`. Without `--data` it holds the word `none`, and the run says the approval is not bound to a data file: `apply` will take any data file that passes the check. That is also what happens when a file that was approved with `--data` is approved again without it. The run then says the plan named a data file before and this approval does not.

- `--all` approves every row.
- `--fields Owner,Stage` approves the rows that change those fields.
- `--records A-1003,A-1005` approves the rows that change those records.
- `--fields` and `--records` together approve the rows that match both.

Rows that were not picked are written as `no`, even if the plan said `yes`. A field or record that no row of the plan names is refused as a typing mistake.

`--approver "Dana Whitfield"` records who approves, in a column named `approved_by` on the approved rows. Without it the column is not added, and the saved file is the same as before names existed. A name is up to 100 characters of plain text that starts with a letter or a digit. A name that was already in the plan does not survive, and neither does a second approval: a new approval starts again.

`--second-approver "Marcus Oyelaran"` is the second form of the command. It reads a file that is already approved with `--approver` and saves a copy with two more columns, `second_approved_by` and `second_approved_at`, filled on the approved rows. It takes no `--all`, `--fields` or `--records`, because it signs the rows the first approver picked. It is refused when no row is approved, when the first approval names no one, when the name is blank, and when the name is the first approver's name. Names are compared by their letters and digits only, in any letter case, so `Dana Whitfield`, `dana  whitfield` and `Dana Whitfield.` are one name. With `--rules` and `--data` it also refuses when the first approval has run out, when the data file is not the one the first approval recorded, and when an approved row no longer passes the check. The file's SHA-256 changes with the second approval, so the hash to pass to `apply --plan-sha256` is the one this run prints.

When the rows were checked and they touch more records than `second_approver_over_records` in the rules, the first `approve` says that two approvers are needed and prints the command for the second.

Add `--rules` and `--data` and the rows are checked first. Rows that fail are left unapproved and listed, and a plan that is over a limit is not approved at all. The approved rows then get the SHA-256 of the data file in `approved_data_sha256` in place of the word `none`, and `apply` refuses any other data file. On the sample plan with its five bad rows:

```bash
guardrail approve sample/plan.csv --all --rules sample/rules.json --data sample/accounts.csv --out approved-partial.csv
```

```
Approved: 7 of 12 rows
Not approved because they fail the check: 5
  Row 6  A-1009  Annual Revenue  protected_field
  Row 7  A-1007  Stage  stale_old_value
  Row 8  A-1019  Owner  value_not_allowed
  Row 9  A-1021  Billing Email  blanking_forbidden
  Row 10  A-1026  Owner  missing_reason
Saved: approved-partial.csv
SHA-256: 72e66160f9e0261bdf2d0198fdb20d1c407820a777c0e85132ff3810b7bb4a6c
Approved at: 2026-12-29T00:33:58.040Z
Approved against data SHA-256: 9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826
apply refuses this file after 2026-12-30T00:33:58.040Z, 24 hours from the approval.
apply also refuses it if the data file is no longer the one it was approved against.
The plan file itself was not changed. To apply exactly this file, pass that hash to apply with --plan-sha256.
```

The exit code is 1 here, because not everything that was asked for was approved. The file holds the 7 approved rows and 5 rows marked `no`.

`approve` prints the SHA-256 of the file it saved. Pass it to `apply --plan-sha256` to make sure the file that is applied is the file that was approved.

### apply

```bash
guardrail apply <plan.csv> --rules <rules.json> --data <export.csv> --out <new.csv> --receipt <receipt.json>
```

Runs the full check on the approved rows, and refuses to write anything if one of them fails. Then it writes two files: a copy of the export with the approved changes in it, and the receipt.

- Only rows with `approved` set to `yes` are applied. The rest are skipped and listed in the receipt.
- An approval older than `max_plan_age_hours` in the rules is refused: 24 hours when the rules do not set it. The age is counted from the oldest approved row. Equal to the limit is still in time. The refusal gives the time the approval ran out. Just past the limit it says "just over 24 hours ago", because an age is rounded down when it is put in words. With `--json` the time is `expires_at` under `approval`.
- An approved row with no approval time is refused while there is an age limit, because its age is not known. That covers a plan approved with version 0.1.0 and a `yes` typed in by hand. Run `approve` again, or set `max_plan_age_hours` to `false` in the rules to use such plans as before.
- An approval time that is not in the form `approve` writes is refused. Spaces around it in the cell are ignored. So is one more than five minutes ahead of this machine's clock.
- When the approval recorded the SHA-256 of a data file, `--data` must be that file, byte for byte. This holds with the age limit turned off too.
- When the approval recorded the word `none`, it is not bound to a data file. `apply` goes on, and the line that starts with `Approval:` says "Not bound to a data file". With `--json` that is `"data_bound": false` under `approval`.
- A blank `approved_data_sha256` cell on an approved row is refused when the plan has the column, and so is a plan whose approved rows have an approval time and no such column. `approve` always writes both, so blanking the hash or removing the column does not unbind an approval. With `--json` the reason is `approval_data_missing`. A plan with neither column goes by the rule on a missing approval time above, and when it is used it is not bound.
- When the approved rows touch more records than `second_approver_over_records` in the rules, every approved row needs a first approver with a time and a second approver with a time, the same two names on every row, and two names that differ. One name twice is refused, and so is a blank second approver. The refusal gives the count and the limit. Both times are held to the clock and to the age limit, and the age is counted from the older one. At or under the limit, and when the rules do not set it, no name is needed.
- These checks come before the row checks, and in a dry run too. The exit code is 1 and nothing is written.
- The limits in the rules count approved rows only.
- The export is never changed. `--out` and `--receipt` can never be a file that was read, and never replace an existing file unless you pass `--force`.
- The changed file and the receipt are saved together or not at all. Both names and their folders are checked before anything is written, each file is written whole under a temporary name first, and if one cannot be saved the other is taken back. A run that cannot finish leaves no changed file without its receipt.
- Only the changed cells differ in the new file. Quotes, spacing, line endings and every other cell are copied byte for byte.
- `--dry-run` prints what would change and writes nothing. It does not need `--out` or `--receipt`.
- `--plan-sha256 <hash>` refuses to run unless the plan file has that SHA-256.
- `--json` prints the counts and hashes as JSON, with the approval under `approval`. A refused approval gives `refused` as `plan_expired`, `data_changed_since_approval`, `approval_time_missing`, `approval_malformed` or `approval_in_future`. A plan that lacks the approvers the rules ask for gives `approver_missing`, `second_approver_missing`, `second_approver_same` or `approvers_malformed`. The names, the count of records and the limit are under `approvers`, next to `approval`, in the output of `check`, `preview` and `apply`.

```bash
guardrail apply approved.csv --rules sample/rules.json --data sample/accounts.csv --dry-run
```

```
Approval: 2026-12-29T00:33:57.863Z, less than a minute old. Limit: 24 hours.
Dry run. Would apply 8 changes to 7 records:
  Row 2  A-1003  Owner: "Priya Raman" -> "Tom Halloran"
  Row 3  A-1005  Stage: "Prospect" -> "Customer"
  Row 4  A-1011  Phone: "" -> "555-0120"
  Row 5  A-1014  Industry: "Wholesale" -> "Paper and Packaging"
  Row 6  A-1026  Owner: "Marcus Oyelaran" -> "Tom Halloran"
  Row 7  A-1026  Website: "bellwetherfreight.example" -> "bellwether-freight.example"
  Row 8  A-1015  Stage: "Churned" -> "Customer"
  Row 9  A-1023  Billing Email: "billing@westbrookflooring.example" -> "accounts@westbrookflooring.example"
Would skip 0 rows that are not approved.
Nothing was written.
```

### undo

```bash
guardrail undo <receipt.json> --data <new.csv> --out <restored.csv>
```

Reverses a run. It checks that the data file is the one the run wrote, by its SHA-256, puts every old value back, and saves the result as a new file. It then compares the restored file with the fingerprint of the original export and tells you whether they are the same, byte for byte.

If the changed file was edited after the run, the hashes differ and `undo` refuses. `--allow-changed` goes on cell by cell: a cell is restored only if it still holds exactly what the run wrote. Every cell that is left alone is listed, and the exit code is 1.

### init

```bash
guardrail init
```

```
Starter rules. Save as rules.json and edit:

{
  "id_column": "Account ID",
  "max_changes": 50,
  "max_records": 25,
  "max_percent_of_records": 5,
  "protected_fields": [],
  "forbid_blanking": true,
  "allowed_values": {},
  "require_reason": true,
  "min_reason_length": 10,
  "max_plan_age_hours": 24
}

Empty plan. Save as plan.csv and add one row for each cell to change:

record_id,field,old_value,new_value,reason,approved

To save these as files: guardrail init --out rules.json --plan-out plan.csv
```

`--id <column>` sets the ID column in the starter. Nothing is written unless you pass `--out <rules.json>` or `--plan-out <plan.csv>`.

## File formats

### The plan

A CSV file. One row is one cell change.

| Column | Holds |
|---|---|
| `record_id` | The record's ID, from the ID column of the data. |
| `field` | The column to change, by its header. |
| `old_value` | The value the data holds now. Compared exactly. |
| `new_value` | The value to write. Empty means blank the cell. |
| `reason` | Why. Needed unless the rules say otherwise. |
| `approved` | `yes` or `no`. Blank means no. Only `yes` approves. |
| `approved_at` | Written by `approve`: the time of the approval, in UTC, as `2026-12-29T00:33:57.863Z`. Leave it out of a plan you write. |
| `approved_data_sha256` | Written by `approve`: the SHA-256 of the data file it was given with `--data`, or the word `none` when it was given none. Leave it out of a plan you write. |
| `approved_by` | Written by `approve --approver`: the name of the person who approved. Not there when no name was given. Leave it out of a plan you write. |
| `second_approved_by` | Written by `approve --second-approver`: the name of the second person. Leave it out of a plan you write. |
| `second_approved_at` | Written by `approve --second-approver`: the time of the second approval, in the same form as `approved_at`. Leave it out of a plan you write. |

The first four columns are needed. Header names are read in any letter case, and other columns are kept and ignored. A plan saved by version 0.1.0 has no `approved_at` and no `approved_data_sha256` column. It still reads, checks and previews. `apply` takes it only after it is approved again, or when the rules turn the age limit off. A plan approved by version 0.2.0 has no approver columns. It applies as before, unless the rules ask for two approvers and it is over that limit. This version has no row deletes and no new records: a plan can only change cells of records that exist.

### The rules

A JSON file. Only `id_column` is needed. Unknown keys are refused, and so is a value of the wrong kind or out of range. The file is limited to 64 KB.

| Key | Kind | Meaning |
|---|---|---|
| `id_column` | text | The column that holds each record's ID. Always protected. |
| `max_changes` | whole number, 1 or more | The most rows one plan may hold. |
| `max_records` | whole number, 1 or more | The most records one plan may touch. |
| `max_percent_of_records` | number above 0, up to 100 | The largest share of the records one plan may touch. |
| `allowed_fields` | list of column names | If present, only these fields may change. |
| `protected_fields` | list of column names | These fields may never change. |
| `forbid_blanking` | `true`, `false` or a list of column names | Fields that may not be emptied. `true` means every field. |
| `allowed_values` | object: column name to a list of values | The only values a field may be set to. |
| `require_reason` | `true` or `false` | Whether every row needs a reason. Default `true`. |
| `min_reason_length` | whole number, 0 to 10000 | The least number of characters in a reason. |
| `max_plan_age_hours` | number above 0, up to 8760, or `false` | How old an approval may be when `apply` runs. Default 24. Part of an hour is fine: `0.5` is 30 minutes. `false` turns the limit off, and only the word `false` does. |
| `second_approver_over_records` | whole number, 0 or more | When the approved rows touch more records than this, `apply` needs two different approvers in the approved file. `0` asks for two on every plan. No default: a rules file without it never asks for a second approver, which is how rules files from before this rule read. |

Every rule but one can only make a run stricter. `max_plan_age_hours` is the one that can also loosen it: a larger number, or `false`. Each run that uses an approval says which limit applied, and the receipt holds the SHA-256 of the rules file that set it.

`max_records` is the limit on how many records one plan may touch. It is checked when the plan is checked, when it is approved with `--rules` and `--data`, and again when it is applied, and the message gives the count and the limit: `The plan touches 3 records. The rules allow 2.` A rules file without it has no such limit. `second_approver_over_records` is a second, lower line: under `max_records` a plan may run, and over this line it takes two people to say so.

A rule that names a column the data file does not have stops the run. A misspelled protected field would otherwise protect nothing and say nothing.

The sample rules file:

```json
{
  "id_column": "Account ID",
  "max_changes": 25,
  "max_records": 15,
  "max_percent_of_records": 50,
  "allowed_fields": ["Owner", "Stage", "Phone", "Industry", "Billing Email", "Website"],
  "protected_fields": ["Account Name", "Annual Revenue"],
  "forbid_blanking": ["Owner", "Stage", "Billing Email"],
  "allowed_values": {
    "Owner": ["Dana Whitfield", "Marcus Oyelaran", "Priya Raman", "Tom Halloran"],
    "Stage": ["Prospect", "Customer", "Churned"]
  },
  "require_reason": true,
  "min_reason_length": 10,
  "max_plan_age_hours": 24
}
```

### The receipt

A JSON file written by `apply`. It is the record of the run and what `undo` works from. Keep it. This is the receipt from the walkthrough above, cut short after the first of its 8 changes:

```json
{
  "tool": "agent-guardrail-starter",
  "tool_version": "0.3.0",
  "receipt_version": 1,
  "applied_at": "2026-12-29T00:33:57.970Z",
  "approved_at": "2026-12-29T00:33:57.863Z",
  "id_column": "Account ID",
  "data": {
    "file": "accounts.csv",
    "sha256": "9f8b750b1ab5c46dc71560502355e1431d21bb4a97113bad8ee59261c4d2e826",
    "records": 30
  },
  "plan": {
    "file": "approved.csv",
    "sha256": "8aa9c936f1d0c28ab775605f0277f8577d59e0bc22079fa14f38333d197376da",
    "rows": 8
  },
  "rules": {
    "file": "rules.json",
    "sha256": "2f19176fecd0d545bbb0de8425f905553f5ed7f64f090c3ebf7350ccd299bfb6"
  },
  "output": {
    "file": "accounts-new.csv",
    "sha256": "c4270aa2e66fb34b159120e254d8a27bd4f3c43a482dcb0c2686e480fe73816c"
  },
  "changes": [
    {
      "plan_row": 2,
      "record_id": "A-1003",
      "field": "Owner",
      "old_value": "Priya Raman",
      "old_raw": "Priya Raman",
      "new_value": "Tom Halloran",
      "written_value": "Tom Halloran",
      "reason": "Logistics accounts moved to Tom in the territory change"
    },
    ...
  ],
  "skipped": []
}
```

`sha256` values are the SHA-256 of each file's bytes: the export that was read, the plan, the rules, and the changed file that was written. `old_raw` is the exact text of the cell as it was in the file, quotes included, which is how `undo` gives back the same bytes. `written_value` differs from `new_value` only when the new value looked like a spreadsheet formula and was made safe with a leading `'`. `approved_at` is the approval time from the plan, next to `applied_at`, the time of the run. It is left out when the plan had no approval time, and a receipt from version 0.1.0, which never has it, still works with `undo`. An undo has no age limit.

When the plan names its approvers, the receipt has up to three more keys right after `approved_at`: `approved_by`, `second_approved_by` and `second_approved_at`. From the two approver run above:

```json
  "approved_at": "2026-12-30T07:09:27.784Z",
  "approved_by": "Dana Whitfield",
  "second_approved_by": "Marcus Oyelaran",
  "second_approved_at": "2026-12-30T07:10:28.924Z",
```

Each is left out when the plan has no such value, so the receipt of a run with no names has the keys it had in version 0.2.0. Receipts from versions 0.1.0 and 0.2.0 still work with `undo`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Clean, or the work was done. |
| 1 | The plan has violations, or a run was refused: nothing approved, an approved row fails, the plan is not the approved file, the approval is expired or not usable, the plan lacks an approver the rules ask for, the data file is not the one the plan was approved against, the data file is not the one in the receipt, or an undo left cells alone. |
| 2 | A mistake in the command, or a file that cannot be read or is not what it should be. |

## Limits

- Files up to 50 MB. Data files and plans up to 500,000 rows. Rules files up to 64 KB. A larger file is refused, not cut short.
- CSV only, in UTF-8. Comma, semicolon, tab and pipe delimiters are found by themselves. The changed file keeps the delimiter of the export.
- Records are found by ID. An ID that is on two rows of the data cannot be changed.
- Values are compared exactly. `Customer` and `customer` are different values, and so are `Acme` and `Acme` with a space after it.
- `--fields` and `--records` split on commas, so a field name or an ID with a comma in it cannot be picked that way.
- A cell this tool writes that starts with `=`, `+`, `-`, `@`, tab or return gets a leading `'`, so a spreadsheet does not run it. Plain signed numbers and phone numbers are left alone. Cells the plan does not touch are never altered.
- If a cell the plan changed held a formula-like value in the original export, `undo` writes it back with a leading `'` and says the file is not byte for byte the original. In every other case it is.

## What it does not do

- **It does not connect to a CRM.** It changes a copy of an export. Loading that copy into your CRM is your step, with your CRM's own import tool, and this tool's undo does not reach into a CRM. To reverse an import, run `undo` to get the restored file and load that.
- **It does not delete records or create new ones.** A plan changes cells of records that exist.
- **It is not a substitute for backups or permissions in the CRM itself.** Field permissions, validation rules, audit logs and backups in the CRM are the real last line. Keep them. This tool is the step before.
- **It cannot tell who typed the approval time.** The time and the data hash are cells of the approved file. Someone who can edit that file can write a new time into it, or the word `none` over the data hash. The age limit guards against an honest old approval, not against a forged one. `--plan-sha256` is what catches an edit.
- **It cannot tell who typed a name.** An approver's name is a cell of the approved file, like the time. This tool has no accounts and no login, so two names in a file are not proof that two people looked. One person can type a second name. The rule makes a second step necessary and leaves a record of who was named. Proof of identity has to come from where the approved file is kept and who can write to it.
- **It cannot tell who typed `yes`.** It makes approval a separate, visible step with its own file and fingerprint. Keeping that file out of an agent's reach is up to you. [SECURITY.md](SECURITY.md) says exactly what the fingerprints prove and what they do not.
- **It does not judge whether a change is right.** It checks that a change is the one that was planned, inside the limits, and approved.

## Use it with a coding agent

`skills/safe-crm-changes/SKILL.md` is a skill file for coding agents that support them. It teaches the agent to never edit a CRM export or call a write API directly, and to instead write a plan, run `guardrail check`, show you the preview, wait for your approval, apply to a copy, and offer the undo. It also tells the agent what to do when an approval has run out: show the plan against today's data and ask again, never stretch the limit. Copy the `safe-crm-changes` folder to wherever your agent reads skills from.

The skill is guidance. The checks in the tool are what hold: an agent that skips the skill still cannot get an unapproved or out-of-bounds row through `apply`.

## Security

Read [SECURITY.md](SECURITY.md). In short: no network code, no dependencies, no install scripts, one function that writes, nothing written over a file that was read, formula-like cells made safe in what it writes, an approval that runs out, outputs that are saved together or not at all, and nothing from a file printed raw to your terminal. Tests check each promise on every change.

## More free GTM tools

This is one of a series of open source tools. Each one is free, has no signup, and runs on your machine.

| Tool | What it does | Code |
|---|---|---|
| [Speed-to-Lead Calculator](https://seankhenry.com/tools/speed-to-lead-calculator) | How fast your team answers new leads, and what the delay costs. Runs in the browser. | [Source](https://github.com/shenrydev/speed-to-lead-calculator) |
| [CRM Dedupe Auditor](https://seankhenry.com/tools/crm-dedupe-auditor) | Finds likely duplicate records in a CRM export and says why each pair matched. Runs in the browser. | [Source](https://github.com/shenrydev/crm-dedupe-auditor) |
| [Rev Share and Payout Calculator](https://seankhenry.com/tools/rev-share-payout-calculator) | Partner payouts, tiers, holds and statements from one file. Runs in the browser. | [Source](https://github.com/shenrydev/rev-share-payout-calculator) |
| [Dedupe CLI](https://seankhenry.com/tools/dedupe-cli) | Finds duplicate records in a CRM export from the command line, and writes a cleaned copy. | [Source](https://github.com/shenrydev/Dedupe-CLI) |
| [GTM Agent Skills](https://seankhenry.com/tools/gtm-agent-skills) | Twelve skills that teach a coding agent common RevOps jobs. | [Source](https://github.com/shenrydev/gtm-agent-skills) |
| [GTM MCP Server](https://seankhenry.com/tools/gtm-mcp-server) | A read-only local MCP server with thirteen tools for CRM exports. | [Source](https://github.com/shenrydev/GTMMCPserver) |
| [RevOps Plugin for Claude Code](https://seankhenry.com/tools/revops-plugin) | The skills, an analyst agent and the server in one install. | [Source](https://github.com/shenrydev/RevOpspluginforClaudeCode) |
| [Awesome GTM Engineering](https://seankhenry.com/tools/awesome-gtm-engineering) | A curated list of open source GTM tools, with the license on every entry. | [Source](https://github.com/shenrydev/awesome-gtm-engineering) |
| [GTM Systems Scorecard](https://seankhenry.com/tools/gtm-systems-scorecard) | Grades your go-to-market systems across six areas and ranks your own gaps. Runs in the browser. | [Source](https://github.com/shenrydev/GTM-Systems-Scorecard) |
| [ICP Account Scorer](https://seankhenry.com/tools/icp-account-scorer) | Scores every account in a CSV from 0 to 100 against your ideal customer profile, with a tier and the reasons. Runs in the browser. | [Source](https://github.com/shenrydev/ICP-account-scorer) |
| [Reverse Funnel Calculator](https://seankhenry.com/tools/reverse-funnel-calculator) | Works backwards from a revenue target to the deals, meetings and leads it takes, and the date each must exist by. Runs in the browser. | [Source](https://github.com/shenrydev/reverse-funnel-calculator) |
| [Pipeline Coverage Calculator](https://seankhenry.com/tools/pipeline-coverage-calculator) | Says whether you have enough pipeline to hit the number, and how much more you need by when. Runs in the browser. | [Source](https://github.com/shenrydev/pipeline-coverage-calculator) |
| [Account Research Brief](https://seankhenry.com/tools/account-research-brief) | Paste what you already have about one account and get a one-page brief with fixed sections, every signal quoted from your own text. Runs in the browser. | [Source](https://github.com/shenrydev/account-research-brief) |
| [Call Transcript to CRM Notes](https://seankhenry.com/tools/call-transcript-to-crm-notes) | Paste one sales call transcript and get CRM-ready notes with fixed sections, every next step quoted from the transcript. Runs in the browser. | [Source](https://github.com/shenrydev/call-transcript-to-crm-notes) |
| [Sales Capacity Planner](https://seankhenry.com/tools/sales-capacity-planner) | How many reps you need, hired by when, to hit the number, from your own quota, ramp, attrition and hiring plan. Runs in the browser. | [Source](https://github.com/shenrydev/sales-capacity-planner) |
| [CAC Payback and LTV Calculator](https://seankhenry.com/tools/cac-payback-ltv-calculator) | What a customer costs to win, how long it takes to earn that back, and what a customer is worth, with the definition used shown. Runs in the browser. | [Source](https://github.com/shenrydev/cac-payback-ltv-calculator) |

## Contributing

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Built by [Sean Henry](https://seankhenry.com).
