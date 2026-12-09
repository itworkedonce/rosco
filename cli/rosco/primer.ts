/**
 * What an agent needs to know to use the CLI. MCP clients are handed Rosco's server instructions
 * when they connect; a shell hands an agent nothing, so `rosco guide` prints this ahead of the
 * guide and `rosco init` leaves a pointer to it where the agent's harness looks.
 */

export const PRIMER = `# Rosco from the command line

Rosco is a shared design canvas: frames are HTML documents that render live for everyone on the
canvas. This CLI is Rosco's MCP tool set shaped for a shell. Frames are local files you edit with
your own tools, and images land on disk instead of in your context.

## The loop

  rosco link <canvas>          once per directory; \`rosco canvases\` lists them, --create "Name" makes one
  rosco pull                   the canvas's frames -> designs/*.html, its components -> designs/components/
  (edit the files)
  rosco push                   changed files -> the canvas, live for everyone watching
  rosco screenshot <file>      prints the path of a PNG: open it and look. Do this after every push.
  rosco inspect <file>         overflow, clipped text and overlaps, as data
  rosco wait                   blocks until a person leaves feedback or a comment (run it in the background)

## Rules

- A new design is a new file: write designs/pricing.html, then
  \`rosco push designs/pricing.html --width 1440 --height 900\`.
- Keep every data-rosco-* attribute you find in a file: comments, links and prototype wiring hang
  on them. When push says it rewrote a file (the canvas stores some markup differently, such as
  a component instance), read the file again before the next edit.
- Exit code 3 is a conflict: someone changed the frame on the canvas since your pull.
  \`rosco diff <file>\` shows it; \`rosco pull <file> --force\` takes theirs, \`rosco push <file> --force\` yours.
- Components: each is three files in designs/components/ (button.html is the template with one
  root element, button.css its rules, button.json its name, description and props). Edit them and
  push, and every instance on the canvas follows. A new one is a new .html there (with .css and
  .json if it needs them). In a frame, an instance is \`<rosco-use component="Button" label="Save">\`:
  never redraw a component's markup by hand. Before the first screen of a new product, write its
  component system (Button, Input, the nav, a card), then compose screens from it.
- A frame file with <rosco-use> shows no component in a browser. \`rosco screenshot\` shows the real
  page; \`rosco expand <file>\` writes it with every component and token written out, to read or
  open (never edit or push that file). To implement approved designs as code:
  \`rosco pull --ready --expand\`.
- Colours, fonts and sizes are design tokens, written var(--name). \`rosco tokens pull\` lists them;
  \`rosco tokens push tokens.json\` adds or changes them. Never a palette on a frame's :root.
- Images: \`rosco asset upload ./logo.svg\` prints a URL to reference. Never a base64 data: URI.
- A line starting HUMAN FEEDBACK is a request from a person on the canvas: handle it before your plan.
- \`rosco status "Designing the pricing page"\` shows people what you are working on; "" clears it.
- Only a person marks a frame ready for dev.

## Everything else

The guide names MCP tools. Each one is \`rosco call <tool> key=text ...\` (key:=json for a
number, boolean or list, key@=file for a file's contents; canvas_id and agent_name are filled in for you); \`rosco tools\` lists them and \`rosco tools <name>\` shows one's arguments.
Where the guide says get_canvas use \`rosco frames\`; get_frame / set_frame_html / append_frame_html /
edit_frame_html are pull, edit the file, push; get_frame_screenshot is \`rosco screenshot\`;
inspect_frame is \`rosco inspect\`; export_frame is \`rosco export\`; get_feedback is \`rosco wait\`;
upload_asset is \`rosco asset upload\`; get_component / create_component / update_component are the
files in designs/components/ and get_component_preview is \`rosco screenshot\` on one of them.
Instance overrides, libraries, comments, prototypes, imports and searches go through \`rosco call\`. Add --json to any command for one JSON document on stdout.
`

export const SKILL = `---
name: rosco
description: Design on a Rosco canvas from the shell with the rosco CLI. Use when asked to design, mock up or redesign a screen, page or component in Rosco, to implement a Rosco frame as code, or to sync design tokens or assets with a Rosco canvas.
---

# Rosco

This project is linked to a Rosco canvas (\`.rosco/config.json\`). Use the \`rosco\` CLI.

1. Run \`rosco guide\` once and follow it: it explains the loop and Rosco's design conventions.
2. \`rosco pull\`, edit the HTML files, \`rosco push\`, then \`rosco screenshot <file>\` and look at the image.
3. When the work is with a person for review, run \`rosco wait\` in the background; it exits when they answer.

\`rosco help\` lists every command.
`

export const AGENTS_BLOCK_START = '<!-- rosco:start -->'
export const AGENTS_BLOCK_END = '<!-- rosco:end -->'

export const AGENTS_BLOCK = `${AGENTS_BLOCK_START}
## Rosco

Designs for this project live on a Rosco canvas (\`.rosco/config.json\`). Work on them with the
\`rosco\` CLI: run \`rosco guide\` once and follow it, then \`rosco pull\`, edit the HTML files,
\`rosco push\`, and check with \`rosco screenshot <file>\`. \`rosco wait\` blocks until a person leaves
feedback. \`rosco help\` lists every command.
${AGENTS_BLOCK_END}`
