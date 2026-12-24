# Maintaining ChapterLoom

## Triage

Reproduce with a minimal fixture. Record the affected revision and whether the issue risks data loss, breaks an existing workflow or requests a new capability. Route sensitive disclosures through [SECURITY.md](SECURITY.md).

## Review focus

Move a scene earlier than its source passage. Verify that stale approvals are flagged and that a restore preserves both scenes.

## Release checklist

- Run `npm test` under Node.js 24. Use a disposable data directory for recovery tests.
- Check the first-run guide from a fresh clone with no local secrets.
- Review new dependencies, licenses and user-facing changes.
- Inspect the full diff and run a secret scan over the release history.
- Document compatibility, any migration, known gaps and rollback steps in the release notes.
- Link the issues and pull requests that actually shipped.
