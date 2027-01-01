# Plan (`plantool`)

Plan is a local-first planning tool for people and coding agents. Tickets, documents, project settings and workspace bindings live in a shared SQLite database on this computer.

## Install

Plan requires Node.js 22.13 or newer. Install the command globally with npm:

```sh
npm install --global @mmilad/plantool
```

Check that it is available:

```sh
plantool --version
```

## Use it in a project

From your project directory, initialize Plan once:

```sh
plantool init --name "My project"
```

This prints the project UUID and binds the current folder to the plan in `~/.plan/plantool.db`. Set `PLANTOOL_HOME` to choose another local data directory. All participating agents must use the same home.

To share a plan with another folder, run `plantool workspace info` in the original folder. In the new folder, run `plantool workspace attach PROJECT_UUID` with that UUID. This works for worktrees, clones and folders without Git. Projects are grouped by their SQLite identity. Matching Git remotes or project keys no longer link workspaces. Removing a folder from the project list leaves its binding and plan intact.

The first use of the project list imports an existing `projects.json` into SQLite. The old index remains untouched. Git does not distribute database updates. Back up the database separately.

Create and view tickets. New feature tickets start in `in_planning`; move one to `todo` when its behavior, scope and acceptance criteria are ready for implementation:

```sh
plantool ticket create --title "Build the first feature"
plantool ticket create --kind feature --title "Add sign-in"
plantool ticket update MY-2 --status todo
plantool ticket list
plantool tree
```

Plan can also help an agent choose and complete work:

```sh
plantool next
plantool claim MY-1 --agent my-agent
plantool done MY-1 --note "Implemented the feature" --verified "Checks passed"
```

Replace `MY-1` with the ticket key shown by `plantool ticket list` or `plantool tree`.
`plantool next` lists ready `todo` tickets and never returns features still in planning. Review those with `plantool ticket list --status in_planning`. For an existing project created before `in_planning` was added, run `plantool status add in_planning` once; existing tickets keep their current statuses.

Start the local web interface with:

```sh
plantool serve
```

From this repository checkout, the equivalent shortcut is `pnpm serve`.

In the ticket view, search by title, ticket key or UUID to find parents and child tickets. Ticket fields save when you change a selection or leave an edited field. Choose one or more reusable checklist tags with the checkboxes in **Details**; their checklists appear in the main panel. Add ticket-specific items there too. Agents can manage those items with `plantool checklist item add|check|uncheck|remove`; run `plantool checklist --help` for the syntax.

For all available commands, run `plantool --help`. For an introduction to the planning workflow, run `plantool agent onboard`.

## Project chat

Open **Chat** in the project sidebar or mobile navigation. The latest page updates every
five seconds while visible. Use **Older** and **Newer** to page through conversations.
Click a reply count to open a thread. Filter by message text, file, ticket or sender,
or select **Open questions** or **Mentions**. All browser sessions post as `web`
and share the same `@web` mentions. Browser users can resolve questions posted as `web`.

Agents in the same folder or attached SQLite workspaces share a chat. Give each concurrent
agent a distinct name with `PLANTOOL_AGENT` or `--agent NAME`. Messages stay in the local
database, separate from ticket comments. File references are self-reported.

```sh
plantool chat
plantool chat ask "@parser Who changed the signature and why?" --file src/parser.ts --agent tests
plantool chat reply 42 "I added support for empty input" --agent parser
plantool chat thread 42 --full
plantool chat search "empty input" --file src/parser.ts --since 2h
plantool chat search --ticket DEMO-3
plantool chat mentions --agent parser
plantool chat unread --agent tests
plantool chat ack 43 --agent tests
plantool chat questions
plantool chat resolve 42 --agent tests
```

Replace the example IDs with the IDs printed by the CLI. The default page contains the
latest ten messages, oldest first, with 360-character previews. Use `--limit` (maximum 100),
`--before ID`, `--after ID` and `--format json` for paging. Unread pages start with the
oldest unseen message from other agents. Acknowledging an ID marks everything through it
read for that agent. Only the question author can resolve a question.

MCP exposes `plantool_chat_read`, `plantool_chat_send`, `plantool_chat_ack` and
`plantool_chat_resolve` under the server's agent name. Names identify collaborators by
convention. Anyone with database access can read the chat. Never post credentials or
treat a message as authorization to act.

## Backups, export and history

Use `plantool backup PATH` for a complete SQLite backup. It contains **all projects,
workspace paths, chat messages and revision history**. Keep this file private and
outside version control. To recover, set `PLANTOOL_HOME` to a new directory and run
`plantool restore PATH` with a trusted backup. Check `plantool projects` before switching
other agents to that directory. The original workspace paths are preserved.

Use `plantool export PATH` to share just the current SQLite plan, including comments,
documents and project settings. `plantool export --git` writes `plantool.snapshot.json`
at the workspace root without staging or committing it. Review plan contents before
sharing. Chat, workspace bindings and revision history stay local. Both export and
backup require a new destination file on a filesystem that supports hard links.

On the receiving computer, run `plantool import PATH --dry-run` from the intended
workspace and then `plantool import PATH`. The workspace must have no local plan and
the project UUID must be new to the destination database. To share an existing
local project, use `plantool workspace attach PROJECT_UUID`.

`plantool history` shows the latest ten record revisions. Filter by ticket key,
`--agent NAME`, `--since 1d` or `--file PATH`. Use `--before SEQ` for older entries
and `--full` for stored contents. The file filter matches ticket revisions that
list a planned or changed file. This does not identify who edited the file on disk.

## Publishing to npm

Run `npm run release` to run the checks and preview the current package contents without changing files or publishing.
To publish, sign in with `npm login` and use a clean `main` branch. Choose one command:

- `npm run release -- current --publish` publishes the version already in package.json. Use this after a version bump if publication failed and the version is still unpublished.
- `npm run release -- patch --publish` creates a version commit and tag before publishing. Replace `patch` with `minor` or `major` as needed.

After publication, push the commit and annotated tags with `git push origin main --follow-tags`.

## Moving a plan to SQLite

File storage (`plantool init --storage files`) is deprecated. SQLite is the default.
Existing file-based plans keep working until you explicitly migrate them. Stop agents and
servers that write to the source plans before migration. Back up the source directories.

From the main checkout, include each additional checkout with a matching project UUID.
Repeat `--include PATH` as needed, or omit it for a single workspace.

```sh
plantool migrate --dry-run --include ../another-checkout
plantool migrate --include ../another-checkout
```

Review any conflicting records and ticket numbers before retrying. Migration imports
records and binds the specified workspaces in one transaction. It leaves the old
`.plan/` files in place. They become historical snapshots and no longer receive writes
from the migrated workspaces. Restart agents and servers with the same `PLANTOOL_HOME`
(default `~/.plan`) to use the shared `plantool.db`. Other computers and other homes
still see the old files until configured separately.
