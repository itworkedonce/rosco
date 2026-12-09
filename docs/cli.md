# The rosco CLI

`rosco` is Rosco from a shell, for coding agents (Claude Code, Codex, Cursor) and for scripts and CI. Frames and
components are local files you edit with your own tools; screenshots and exports are written to disk. It works
against rosco.design and any self-hosted server, with an [agent key](../README.md#headless-agents-agent-keys).

It complements the MCP server and does not replace it: MCP is the way in for chat clients and for agents
without a shell.

## Install

```bash
npm install -g @rosco-design/cli     # or: bun add -g @rosco-design/cli, pnpm add -g @rosco-design/cli
rosco --version
```

Or run it without installing, which suits CI: `npx @rosco-design/cli <command>` (`bunx` works the same). It
needs Node 20 or newer and has no dependencies.

Every Rosco server also serves the CLI it was built with, as one file. Use that for a self-hosted server that
is older than the latest release, or where no registry is reachable:

```bash
curl -fsSL https://rosco.design/cli/rosco.mjs -o rosco && chmod +x rosco
sudo mv rosco /usr/local/bin/        # or anywhere on your PATH
```

For a self-hosted server, download from your own origin (`https://your-rosco/cli/rosco.mjs`) and point the CLI at
it with `ROSCO_SERVER`.

## Sign in

```bash
rosco login
```

This opens your browser. Sign in to Rosco if you aren't, press **Connect the CLI**, and the terminal finishes by
itself. The CLI is handed an agent key named after your machine (`rosco CLI on Kevins-MacBook`), saved in
`~/.config/rosco/credentials.json`. It shows up, and can be revoked, under **Settings → Agent keys**.

`rosco logout` deletes that key again.

On a machine with no browser (over SSH, in a container), `rosco login --no-browser` prints a link to open on
any device and takes the code the page shows.

For CI, or anywhere nobody is there to approve, use an agent key directly. Make one under **Settings → Agent
keys**, then either save it or pass it in the environment:

```bash
rosco login --key dpk_…              # saved for rosco.design
export ROSCO_API_KEY=dpk_…           # nothing is written to disk
```

For a self-hosted server, name it: `rosco login --server https://your-rosco`, or set `ROSCO_SERVER`.

| Variable           | What it sets                                                        |
| ------------------ | ------------------------------------------------------------------- |
| `ROSCO_API_KEY`    | The agent key                                                       |
| `ROSCO_SERVER`     | The server, when it is not https://rosco.design                     |
| `ROSCO_AGENT_NAME` | The name people see beside the work (default: the agent's own name) |

A key from the environment is sent only to the server you point it at: `ROSCO_SERVER`, `--server`, or
rosco.design when neither is set. It is never sent to a server that only a repository's `.rosco/config.json` or a
canvas URL names, so a cloned repository cannot collect it. A key saved with `rosco login` belongs to the server
it was saved for.

## The loop

```bash
rosco link "Onboarding v2"           # or a canvas id or URL; --create "Name" makes one
rosco pull                           # frames -> designs/*.html, components -> designs/components/
# edit the files
rosco push                           # changed files -> the canvas, live for everyone watching
rosco screenshot designs/hero.html   # prints the path of a PNG
rosco wait                           # blocks until a person leaves feedback or a comment
```

A new design is a new file:

```bash
rosco push designs/pricing.html --width 1440 --height 900
```

`rosco link` writes `.rosco/config.json`, which is meant to be committed so everyone on the repository works on
the same canvas. `.rosco/state.json` and the generated files beside it are ignored by git.

To tell the coding agents that work in a repository about Rosco, run `rosco init`: it adds a short block to
`AGENTS.md` and, with `--skill` or in a repository set up for Claude, a Claude Code skill. Both point the agent
at `rosco guide`, which explains the loop and Rosco's design conventions.

`rosco wait` remembers the newest comment it has seen in `.rosco/state.json`, so a comment left while the agent
was busy is the first thing the next `rosco wait` reports.

## Conflicts

People edit the same canvas while an agent works. A push carries the version of the frame the file came from,
and the server refuses it (exit code 3) if somebody changed the frame's HTML since:

```bash
rosco diff designs/hero.html            # what differs
rosco pull designs/hero.html --force    # take the canvas
rosco push designs/hero.html --force    # take the file
```

A comment on an element counts as a change, because it adds an id to the markup that an older file would strip.
A frame that was only renamed, moved or approved is not a conflict.

## Components

Each component on the canvas is three files in `designs/components/`:

| File          | Holds                           |
| ------------- | ------------------------------- |
| `button.html` | The template, one root element  |
| `button.css`  | Its rules                       |
| `button.json` | Its name, description and props |

Edit them and `rosco push`: every instance on the canvas follows. A new component is a new `.html` there, pushed
by path. In a frame, an instance is a `<rosco-use component="Button" label="Save">` tag, so a frame file opened
in a browser does not show its components. To see the real page:

```bash
rosco screenshot designs/hero.html   # a PNG of the frame as it renders
rosco expand designs/hero.html       # the frame with components and tokens written out, in .rosco/expanded/
```

The expanded file is for reading and for implementing a design as code. It is generated: `rosco push` refuses
it. `rosco pull --ready --expand` fetches the frames a person marked ready for dev together with their expanded
form.

## Commands

| Command                         | What it does                                                        |
| ------------------------------- | ------------------------------------------------------------------- |
| `login`, `logout`, `whoami`     | The saved key, and the account and canvas in use                    |
| `canvases`, `link`              | List canvases; link this directory to one                           |
| `init`                          | Tell the repository's coding agents about Rosco                     |
| `guide [topic]`                 | How to design in Rosco                                              |
| `frames [--ready]`              | The frames on the canvas                                            |
| `pull`, `push`, `diff`          | Frames and components to and from local files                       |
| `screenshot`, `inspect`         | A PNG of a frame or component; layout problems as data              |
| `expand`                        | A frame as it renders, in a file a browser opens                    |
| `export`                        | Frames as PNG, JPG or one PDF                                       |
| `wait`                          | Block until a person leaves feedback or a comment                   |
| `status "<one line>"`           | Show people what the agent is working on                            |
| `tokens pull`, `tokens push`    | Design tokens as JSON, CSS, Tailwind or markdown; push only changes |
| `asset upload <file or URL>…`   | Upload images and print their URLs                                  |
| `tools [name]`, `call <tool> …` | List the MCP tools; run any of them                                 |

`rosco <command> --help` shows a command's options. Every command takes `--json` for one JSON document on
stdout (`ok`, `data`, and `warnings`, `notes` and `feedback` when there are any).

`rosco call` reaches everything without a command of its own. Arguments are `key=text` (always a string),
`key:=json` for a number, boolean or list, `key@=file` for a file's contents, or one JSON object; the canvas
and the agent's name are filled in:

```bash
rosco call search_icons query=arrow
rosco call reply_to_comment comment_id=abc123 text="Done"
rosco call get_frame_screenshot frame_id=Wuszc9yhNj scale:=2
```

### Exit codes

| Code | Meaning                               |
| ---- | ------------------------------------- |
| 0    | Done                                  |
| 1    | Failed                                |
| 2    | Wrong usage                           |
| 3    | Conflict with the canvas              |
| 4    | Not signed in, or the key was refused |
| 5    | Not found                             |
| 6    | `rosco wait` timed out                |

## In CI

```yaml
- run: npx @rosco-design/cli tokens push tokens.json
  env:
    ROSCO_API_KEY: ${{ secrets.ROSCO_API_KEY }}
- run: npx @rosco-design/cli export --all --format png -o public/designs
  env:
    ROSCO_API_KEY: ${{ secrets.ROSCO_API_KEY }}
```

`rosco inspect <frame> --fail-on-problems` exits 1 when a frame has content past its edge, clipped text or
overlapping elements.

## The agent API

Frame HTML travels over three endpoints, which a script can call without the CLI. They take an agent key as a
bearer token and nothing else. The name in `Rosco-Agent` is the one people see beside the work.

```bash
# read: the body is the HTML, the ETag is the frame's version
curl -H "Authorization: Bearer $ROSCO_API_KEY" -i https://rosco.design/api/v1/frames/<frame id>/html

# replace, only while the frame is still at that version
curl -X PUT -H "Authorization: Bearer $ROSCO_API_KEY" -H "Rosco-Agent: CI" \
     -H 'Content-Type: text/html' -H 'If-Match: "<version>"' \
     --data-binary @hero.html https://rosco.design/api/v1/frames/<frame id>/html

# create
curl -X POST -H "Authorization: Bearer $ROSCO_API_KEY" -H 'Content-Type: text/html' \
     --data-binary @hero.html \
     'https://rosco.design/api/v1/canvases/<canvas id>/frames?name=Hero&width=1440&height=900'
```

`GET …/html?form=rendered` answers the frame as it renders, with components and token values written out.

A write answers JSON: the `frame` (with its new `version`), `html_changed` when the canvas stored the markup
differently than it was sent, `warnings` for what could not be done as written (an instance of a component that
does not exist), `notes`, and the `feedback` people left for the agent.

| Status | `error.code`   | When                                                              |
| ------ | -------------- | ----------------------------------------------------------------- |
| 400    | `invalid`      | The body is not HTML, a frame has no name, or `If-Match` is wrong |
| 401    | `unauthorized` | No agent key, or one that was revoked                             |
| 403    | `forbidden`    | The account may read the canvas but not change it                 |
| 404    | `not_found`    | No such frame or canvas for this account                          |
| 409    | `conflict`     | The frame moved past `If-Match`; `error.frame` is the frame now   |
| 413    | `too_large`    | More than 10 MB of HTML                                           |
| 422    | `refused`      | The HTML embeds base64 data; upload the file as an asset instead  |

Everything else an agent does (components, tokens, screenshots, comments) goes through the
[MCP tools](architecture/mcp.md), which `rosco call` runs.
