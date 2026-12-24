# Contributing to ChapterLoom

## Start with a reproducible case

Move a scene earlier than its source passage. Verify that stale approvals are flagged and that a restore preserves both scenes.

Use synthetic examples and describe what you expected, what happened and the smallest steps that show the difference. For larger changes, discuss the workflow in an issue before committing to an implementation.

## Local checks

Run `npm test` under Node.js 24. Use a disposable data directory for recovery tests.

Record the tool versions, what passed and any checks you could not run. Keep a regression example with the change. For visible changes include keyboard or accessibility observations and a redacted comparison when useful.

## Before opening a pull request

1. Limit the change to one problem and explain the user impact.
2. Check the staged diff for local settings, generated files and unintended data.
3. Credit external work and confirm you can contribute it under its stated terms.
4. Describe remaining risks and how to undo the change.

## Privacy

Manuscripts, private notes, prompts, SQLite files, API keys and backup archives should stay out of public reports, fixtures and screenshots. Follow [SECURITY.md](SECURITY.md) for confidential reports.
