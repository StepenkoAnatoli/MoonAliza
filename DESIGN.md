# MoonAliza desktop design

**The user's next decision should stay visible.** A developer comparing a patch needs the target path, original text, proposed text and review buttons together. A person writing a first message needs to know where it will go. Spend space on that decision before adding another panel.

This guide records the existing [renderer](src/renderer/App.tsx) and [stylesheet](src/renderer/styles.css). Keep the stylesheet authoritative. The checks below describe what to verify when extending them.

## Layout at a glance

| Area | Standard window | At 1180 px or narrower |
| --- | --- | --- |
| Navigation | 246 px, scroll sessions separately | 196 px |
| Main | Flexible, minimum 380 px, transcript inset 36 px | Flexible down to zero, inset 22 px |
| Project details when open | 272 px in the grid | 240 px in the grid |
| Composer | 28 px side margins | 18 px, wrap selectors, preserve Send and Stop |
| Changes | Two equal columns | One column at 1050 px and below |

The [Windows shell](src/main/index.ts) opens at 1440 × 960 with a 960 × 640 minimum. Keep the 29 px status row across all columns. The transcript and long command details scroll separately. Preserve the review footer when output grows. Never lay the details pane over the composer.

## Visual roles

| CSS property | Dark | Light | Use |
| --- | --- | --- | --- |
| `--canvas` | #101821 | #f4f7fa | Transcript ground |
| `--deep` | #131d27 | #edf2f6 | Side panes, code, field backgrounds |
| `--surface` | #18232e | #fff | Composer, review surfaces, dialogs |
| `--border` | #334351 | #c4d2dd | Dividers and control outlines |
| `--text` | #edf3f8 | #172b3a | Main reading text |
| `--muted` | #a8bbc9 | #526878 | Explanations and time of measurement |
| `--action` | #92c9ef | #155d88 | Focus ring and primary action background |
| `--selected` | #243849 | #dce9f2 | Selected navigation and hover |
| `--error` | #ffb9b4 | #a52128 | Failures and Stop outline |

Use Segoe UI at 14 px with 1.5 line height. Put source and paths in Cascadia Mono or Consolas, wrapping long paths. Use 28 px only for the empty-state question, 20 px for dialogs, 16 px for the toolbar title and 12 px for supporting copy. Buttons start at 34 px high with a 6 px corner radius. The composer uses 10 px corners and dialogs use 12 px. Keep the orbit mark on the empty state.

## Decisions and language

- **Before sending** Keep Mode and Model profile beside the prompt. In folder-free chat, keep Build unavailable. For a blocked cloud profile, name the destination host and show Review cloud access. Keep the draft intact and Send disabled until the user resolves the block.
- **During a run** Replace Send with Stop run. Announce progress with a status region. Keep “Stopping the run…” visible until a terminal event arrives. Preserve the distinction between an incomplete answer and a successful step.
- **Before a change** Keep actual text available in the [review panel](src/renderer/ChangesPanel.tsx). Leave review actions outside long scrolling command output. Use both words and color for a failure.
- **When inspecting models** The [Local models panel](src/renderer/LocalModelPanel.tsx) separates This PC from Ollama connection. Show total, available and reserved RAM in GiB with a measurement time. Unknown free GPU memory reads “Unknown”. Preserve “Not qualified for coding” for inventory entries. File size and a successful connection cannot establish that a model will fit. [Candidate exercises](docs/specification/local-comparison/README.md) stay outside this panel.

## Review before merging a renderer change

1. Open project details at 960 × 640. Use a long model name, a wrapped project path and a multi-line draft. Check that Send and Stop remain reachable and that reading the last message needs no horizontal scrolling.
2. At 1050 and 1051 px, compare the same change with a long single line. Both versions and the review controls must be reachable. Repeat at 1180 and 1181 px for selector wrapping.
3. Tab from Skip to conversation through the prompt, selectors and primary action. Keep the visible 2 px ring, including the inset outline in the composer. Check light, dark, forced colors and reduced motion. The selected row and failure labels must make sense without color.
4. Inspect a machine with missing adapter telemetry. Check the text for unknown free memory. Repeat with no runtime, an incompatible service and an empty inventory. No state should invite automatic activation.
