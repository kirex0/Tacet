# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on the repository page, open **Security**, then **Report a vulnerability**. This creates a private advisory that only the maintainers can see.

Include what you can of:

- what an attacker could do, and what they need to start with;
- steps or a small script that shows it;
- the Tacet version or commit, your operating system, and which agent was in use.

You should get a first reply within a week. Tacet is maintained by one person in their spare time, so fixes are best effort, but a report that can be reproduced is treated as a priority.

## Supported versions

Tacet is pre-1.0. Only the latest release, and `main`, receive fixes.

## What counts

Tacet runs coding agents on your machine with your credentials, so these are in scope:

- a way for text in a ticket, a file, a web page or a worker's report to install a rule, answer a card, or run a conductor tool without the human confirming it;
- a worker using its token to do what only the conductor may do;
- reaching the gateway's API from another origin, another host, or without signing in;
- reading or writing files outside a worker's directory through the files routes;
- content from an agent or a file running as script in the web GUI;
- getting past the blocklist in a trust mode that should refuse the action.

These are not vulnerabilities in Tacet:

- what an agent does inside its own worktree when you have chosen the `trust` mode;
- problems in an agent's own CLI or in a model's behaviour, which should go to that project.

The design is summarised under [Security](docs/architecture.md#security) in the documentation.
