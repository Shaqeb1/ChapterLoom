# Security policy for ChapterLoom

## Reporting a concern

Use the repository’s **Security → Report a vulnerability** option if enabled. Otherwise ask for a private contact channel using a general issue that contains no sensitive details. Wait for that channel before sharing reproduction steps.

Identify the affected revision, the minimum conditions needed, the observed impact and a safe reproduction using invented data. Do not attach real credentials or production exports.

## Data to protect

Manuscripts, private notes, prompts, SQLite files, API keys and backup archives.

## If a credential is exposed

Revoke or rotate it with its issuer, review its permitted scope and check previous commits, build logs and published artifacts. Removing a line from the current branch cannot revoke the credential. Notify the maintainer privately without pasting the value.

## Review scope

Reports against the current source tree are welcome. Please identify any affected older version as well. Response times and support for historical releases are not guaranteed.
