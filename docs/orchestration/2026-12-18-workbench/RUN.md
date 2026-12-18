# Workbench and model comparison | 18 December 2026

**Goal** Document the current Windows visual system and provide a reproducible, local coding exercise for candidate models. Keep provider setup, trust policy, selection and installed binaries unchanged.

**Base** `623132907b560f3fb42f11d69b054a7618288c7a`. Use an isolated draft branch because `main-axuse` carries unrelated open PR #51.

**Inputs** `App.tsx`, `LocalModelPanel.tsx`, `styles.css`, the BrowserWindow bounds, `select.ts`, the existing model selection specification and the two requested candidate names. No model compatibility or vendor performance is assumed. The external collector is absent in this environment. No external collection, live model run, qualification or production design change is part of this draft.

**Contracts** Use current CSS variables and responsive rules. The exercise reads only bounded, manually recorded answers for the same questions. It never reads model files or produces receipts. Grading keys stay outside the prompts.

**Next action** Independent design and fixture review. Before any model onboarding, research the exact candidate artifacts, confirm runtime compatibility, complete the full coding lab and perform measured local probes on Windows.

**Checks** Three offline scorer tests passed with synthetic inputs. Mutating prompt secrecy, typed answer matching and distinct artifact identity separately made the corresponding tests fail. Checked nine light/dark token pairs against CSS, local guide links and the handoff snapshot (81 sources and 118 links). Full Electron and Windows gates remain outstanding. No production code or release evidence changed.
