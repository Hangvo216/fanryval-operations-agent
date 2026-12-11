# Quiz management agent

The agent reconciles FanRyval artist quiz sources with Music History and keeps private per-artist masters. Run it from the operations-agent checkout with the normal `agent.config.json`.

## Commands

Run an audit after authorizing the read of production questions and choosing the approved source scope. Repeat `--source` for each file or directory. Directory discovery is recursive and reports the quiz formats it encounters. Prefer a dedicated quiz folder over a general downloads folder.

~~~powershell
npm run quiz_management_agent:audit -- --target production --source "C:/private/quiz-sources"
npm run quiz_management_agent:status -- --target production
~~~

The audit opens a read-only database transaction. Audit without `--source` reconciles previously captured sources and live quiz rows. `--target local` and `--target local-test` are available for audit and status. Status reads only local state and lists unfinished batch IDs.

Existing source families include the TN, XA, and KA review sheets and CSV exports, the numbered artist-quiz Word documents, and the MH legacy exports `supabase/20260914143241_artists_quiz_more.sql` and `supabase/20260914145220_artists_quiz_more1.sql`. The legacy exports include references to original document filenames, including files that may live outside either repository.

A separately authorized production import requires both `--target production` and at least one explicit source. Pass the approved files directly to keep the import scope precise. Audit sources and prior masters participate in comparison, while only approved rows from the files on the import command are eligible for insertion.

~~~powershell
npm run quiz_management_agent:import -- --target production --source "C:/private/quiz-sources/approved-new.json"
~~~

Import makes no schema changes. It inserts into an existing quiz for the resolved artist. If the artist has multiple quizzes, provide the intended `quiz_id`. A missing quiz is a blocker.

## Dashboard

In the Control Center, open **Quiz Agent** to see run status and history. **Launch** offers a read-only audit on any database target and an import of an approved source file into existing Production quizzes. The launch form can use a review decisions file and generates the matching CLI command. Production import requires confirmation in the form.

### Prepare and review a batch

1. Choose **Prepare batch** and enter a quiz document, spreadsheet, or folder. Select Production when reviewing for a Production import. Preparation reads the selected database and compares the source with its captured documents and live questions.
2. Open **Review batch** from the finished run or Dry run history. Exact matches are excluded from the draft. Similar questions show both versions and the fingerprints needed for a review decisions file. Leave unresolved matches for review, or pass reviewed decisions to both preparation and import.
3. Review the suggested Vietnamese copy edits and approve the versions you want. The automatic checks cover whitespace, punctuation, selected spelling patterns, repeated words, answer choices, answer clues, and difficulty labels. The workflow flags content issues for human review. Download the editable draft to resolve flags or supply missing language fields, then explicitly set `approved: true` on each resolved question you approve.
4. Download the approved JSON and supply its path to **Import approved questions**. Preparing and approving a batch writes files locally. The import remains a separate Production action.

```powershell
npm run quiz_management_agent:prepare -- --target production --source "C:/private/quiz-sources"
```

The CLI returns the editable draft path. Use `--artist-map` for documents that need name mapping and `--decisions` for reviewed question pairs.

## Source formats and approval

- JSON supports an array of rows or an object with `questions` and document-level artist selectors. Specify `artist_id` (preferred), `artist_slug`, or exact `artist_name`. A row can also include `quiz_id` and a `question_id` for source provenance and comparison. New database IDs are issued by the agent.
- Supply `approved: true` on each approved JSON row. Include `question_vi`, `question_en`, `options_vi`, `options_en`, zero-based `correct_option` (0–3), and `level` (`easy`, `medium`, `hard`, `very_hard`, or `true_fan`). Explanations in either language are optional. Keep option indexes aligned across both languages. The fields may be inline or under `payload`.
- CSV, TSV, XLS, XLSX and XLSM use the Music History review sheet headers. The `Difficulty` column accepts the database values above and the Vietnamese labels Dễ, Trung bình, Khó, Rất khó, and Fan cứng. The agent accepts `Approved` in `Review status` and checks that the correct-option letter agrees with the supplied answer text. A Vietnamese-only row can match production during audit, but needs an approved bilingual payload for insertion. Suggested edits and reviewer notes on worksheets do not replace question values.
- DOCX, TXT, Markdown and the legacy Music History quiz SQL export format supply audit evidence. The prose reader recognizes numbered Vietnamese multiple-choice blocks. Use `--artist-map` with a JSON object keyed by full path or basename to supply canonical artist selectors for prose files. Unsupported layouts, unrecognized blocks and unresolved artists appear in the findings. The agent parses legacy SQL as text. DOCX extraction uses the configured Python 3 command.
- A prose map entry can record evidenced non-question material with `sourceSha256` and either `excludedDocument` (a reason for excluding the entire file) or `excludeLocations` (paragraph/line locators mapped to reasons). These exclusions apply only to the identified file contents and appear in the private audit report.
- For a document with multiple artists, put a `sections` object in its artist-map entry. Use each standalone section heading as the key and an artist selector object as the value. The matching selector applies from that heading to the next mapped heading.
- A structurally valid document-only question can appear as `not_imported` while it awaits an approved bilingual import payload. `blocked` identifies discrepancies, invalid payloads or prior production records that went missing. The import command checks approval, payload completeness, artist and quiz assignment, and duplicate findings independently.
- The inventory includes all catalog artists. `hasMaster` identifies artists with a mapped source, an existing artist quiz, or retained production history. Artists outside that scope have explicit zero counts and no active master. The status counts distinguish catalog artists from active masters.
- Source snapshots are retained by full path and SHA-256. Original files stay in place. A renamed file adds provenance for the same content. Scope the source inventory by supplying the appropriate roots, including any legacy exports and original documents that should be compared.

## Reviewing duplicates and conflicts

Matching preserves Vietnamese diacritics and compares Unicode normalization, case, whitespace, punctuation, answer choice sets, and the selected answer. Similar prompts are candidates. Lexical matching can miss substantially reworded questions, so supply known semantic matches with `--decisions`. Decisions are artist-scoped and reference two fingerprints from the private report or masters. Each entry has `artistId`, `fingerprints` (two SHA-256 values), and `decision`.

- `same_fact` confirms equivalent questions with compatible answers. Different answers remain a conflict.
- `distinct` clears a suspected semantic match for the specified pair.
- `prefer_version` resolves a document-only conflict between the two source versions. Supply `preferredFingerprint` with the fingerprint of the selected version. The chosen row still needs explicit approval and a valid bilingual payload.

The supplied decision file replaces the saved decision list for the target. The agent retains both versions in the master. A source decision cannot replace a production record or make a conflicting production question eligible for insertion.

## Private state and import recovery

Under the configured state directory, `quiz_management_agent/<target>/` contains:

- `masters/<artist-id>.json` and `backups/` for canonical questions, original versions, discrepancies, and answer keys.
- `sources.json`, `inventory.json`, and `reports/<report-id>.json` for source history, per-artist counts, and reconciliation findings.
- `history/<batch-id>/` for append-only batch events and question outcomes. CLI output contains counts and IDs for local lookup.

Keep this directory private. It is under Git-ignored runtime storage and has no dashboard or public endpoint. If a process stops before a batch can be finalized, rerun the authorized import with the same approved inputs. The agent reconciles pending insert IDs against production under the write lock before attempting new inserts. A verified question is skipped on repeat. A write with mismatching readback remains blocked for investigation.

The shared database resolver uses the configured MH checkout and documented environment overrides. The agent loads the PostgreSQL client from that checkout. Use the narrowest approved DB role that can see all three quiz tables, insert into `quiz_questions`, and acquire the required table locks. An audit only needs complete read visibility. An import takes a bounded PostgreSQL lock on the quiz catalog and question tables to serialize the decision and insert even with other writers. If the connection lacks the required privileges or full row visibility, the operation fails without using a weaker write path. The [PostgreSQL lock reference](https://www.postgresql.org/docs/current/sql-lock.html) lists permissions by lock mode.

The production schema links `quiz_questions.quiz_id` to `artist_quizzes.id` and `artist_quizzes.artist_id` to `artists.id`. Its unique constraints cover primary IDs. The database also checks difficulty, the answer index, and bilingual option-array eligibility. The agent validates each candidate and lets the database enforce its constraints on insert.
