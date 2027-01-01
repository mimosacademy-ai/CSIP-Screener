---
name: checkpoint
description: Update docs/projek/CHECKPOINT.md so the next session can resume without re-investigating. Use at the end of a development session in this repo, or when a task is finished, blocked or handed over.
---
# Update the checkpoint

1. Run `git status -sb`, `git log --oneline -5` and `git rev-parse HEAD`. Use the evidence already in this session; do not rerun suites or reread the repository for this.
2. Edit only the lines of `docs/projek/CHECKPOINT.md` that changed. Keep its sections and keep the file under 6,000 characters, because every session loads it.
3. Set `Reviewed commit:` to the full SHA of the commit the facts were checked against.
4. Put each item where its evidence puts it:
   - **Completed and tested**: only with the command, exit code and commit. Built but untested work is planned work.
   - **Verified facts**: seen in code, output or a live read in this session or a cited document.
   - **Reported, not reproduced**: what another tool or person reported.
   - **Assumptions** and **Open questions**: everything else.
5. Move detail to the document that owns it and link it. Remove finished items once the commit or document records them.
6. Write one **Next action** that a new session can start at once, and what it waits for.
7. Never write credentials, connection strings or personal data. The repository is public.
8. Commit it with the work it describes.
