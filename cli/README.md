# rosco

[Rosco](https://rosco.design) from a shell, for coding agents (Claude Code, Codex, Cursor), scripts and CI. Frames
and components on a Rosco canvas become local files you edit with your own tools; screenshots and exports are
written to disk.

```bash
npm install -g @rosco-design/cli     # or: bun add -g, pnpm add -g
```

Or run it without installing: `npx @rosco-design/cli <command>`. Needs Node 20 or newer.

## Use

```bash
rosco login                          # opens your browser to approve this machine
rosco link "Onboarding v2"           # a canvas name, id or URL; --create "Name" makes one
rosco pull                           # frames -> designs/*.html, components -> designs/components/
# edit the files
rosco push                           # changed files -> the canvas, live for everyone watching
rosco screenshot designs/hero.html   # prints the path of a PNG
rosco wait                           # blocks until a person leaves feedback or a comment
```

`rosco init` tells the coding agents that work in a repository about Rosco, and `rosco guide` explains the loop and
Rosco's design conventions to them. `rosco help` lists every command.

For CI, sign in with an agent key from **Settings → Agent keys**: `rosco login --key dpk_…`, or set
`ROSCO_API_KEY`. For a self-hosted server, name it: `rosco login --server https://your-rosco`, or set `ROSCO_SERVER`.

## Docs

Commands, conflicts, components, CI use and the HTTP API underneath: <https://rosco.design/docs/cli>.

Rosco is open source under the GNU AGPL v3: <https://github.com/rosco-design/rosco>.
