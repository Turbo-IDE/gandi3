# Security policy

## Reporting a vulnerability

**Please don't report security problems in public issues.**

Use GitHub's private reporting instead: go to the repository's **Security** tab and click
**[Report a vulnerability](https://github.com/kukemc/gandi3/security/advisories/new)**. Only the maintainers can see
the report.

Please include:

- what an attacker could do, and which part is affected (editor, runtime, CLI, …);
- steps or a small project that reproduces it;
- the version or commit you tested.

We'll acknowledge the report as soon as we can, work on a fix privately, and credit you in the release notes unless
you'd rather stay anonymous.

## What's in scope

Gandi 3 runs projects and extensions written by other people, so these areas matter most:

- **Project files** (`.sb3`) that can run code, read data or escape the editor when opened.
- **Extensions and plugins**: anything that lets an extension do more than the extension API allows.
- **Gandi CLI**: the local service that connects AI agents to the editor, including its per-site authorization.
