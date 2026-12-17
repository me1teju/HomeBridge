> **Switched off on 2026-12-17.** Every student is now added in the Campus or Super app with their card, and the server makes the roll number. Rows added to `student_import` are all refused ("Student import is switched off"). This page is kept for history.

# Importing students from a CSV file

For super users (admins). This adds many students at once. It adds **students only**: no parent contacts and no card.
Each student gets their card (and their parent contacts, if they have none) later in the Campus app, the first time
they come to the campus team.

## 1. Fill in the file

Start from [student-import-template.csv](student-import-template.csv). Keep the header row exactly as it is:

| Column | What to type | Example |
|---|---|---|
| `zone` | the **Campus ID** (as shown in the Super app's Campuses screen) | `ZONE-01` |
| `student_id` | the student ID printed on the student's ID card | `22CS101` |
| `name` | the student's full name | `Ravi Kumar` |

- One student per row. Upper or lower case doesn't matter (`zone-01` works).
- Student IDs are 3–20 letters, numbers or dashes, and must not already be used in **any** campus.
- Save it as **CSV** (in Excel: File → Save As → "CSV UTF-8").

## 2. Import it

1. Open the Supabase dashboard → project **vcxzqnjvvjvdoxdjjrtk** → **Table Editor** (left menu).
2. Choose the table **`student_import`**.
3. Click **Insert** → **Import data from CSV**.
4. Drop your file in, check the preview shows the three columns `zone`, `student_id`, `name`, then click **Import data**.

Leave `import_status`, `import_error`, `id` and `created_at` out of the file: the database fills them in.

## 3. Check the result

Still in `student_import`, look at the new rows (newest at the bottom, or sort by `created_at`):

- `import_status` = **added**: the student now exists in that campus with 0 tokens, no card and no parents.
- `import_status` = **error**: that row was skipped; `import_error` says why, in plain English, e.g.
  - `Campus ID "ZONE-9" not found`
  - `Student ID 22CS101 is already used (it may be in another campus)`
  - `Student ID 22CS101 is in this file more than once`
  - `Name is missing`

A bad row never stops the other rows. To retry, make a new file with only the rows that had errors (fixed),
and import that file. Don't import the added rows again: they would now show "already used".

## Rules (for reference)

- Only super users can write to `student_import`; campus (zone) logins are refused. The dashboard itself is only
  open to the Supabase account owner.
- The rows in `student_import` are a record of every import and are never changed by the app.
- The checks live in the database trigger `student_import_row()` (migration `20261202094442_student_cards.sql`).
