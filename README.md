# ChapterLoom

**A local writing desk for long-form fiction**

A character learns a secret in chapter twelve. During revision, the writer moves a scene into chapter seven. ChapterLoom brings the manuscript, timeline and supporting passages together so the writer can check what that character knows at each point.

## Try a first workflow

Draft scenes, review timeline changes and restore an earlier version of a sample story. Optional writing suggestions go through review. The core editor and backup tools work without an AI account.

## Getting started

Use Node.js 24.23 or a later 24.x release. Install native SQLite bindings under the same Node major version used at runtime.

~~~text
npm ci
npm test
npm run dev
~~~

Open `http://127.0.0.1:3000`. The development script initializes the local database. Use a fictional project to try export and restore into a different workspace. Review exactly which text a provider receives before enabling external AI features.

## Where to look

| Path | What you’ll find |
| --- | --- |
| [src/components](src/components) | Editor, timeline and review |
| [src/services](src/services) | Continuity, import and recovery |
| [migrations](migrations) | SQLite schema history |
| [app-tests](app-tests) | Editor and data integrity tests |

## A useful first contribution

Move a scene earlier than its source passage. Verify that stale approvals are flagged and that a restore preserves both scenes.

See the [contribution guide](CONTRIBUTING.md) for checks and the [security policy](SECURITY.md) for confidential reports.

## License and attribution

Original code is available under the [MIT license](LICENSE). Existing licenses and copyright notices remain in effect. Names, logos, footage and other creative assets require separate permission.
