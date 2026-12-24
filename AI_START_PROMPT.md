# GV GR Bot — Start Prompt for the Next AI

You are continuing development of **GV GR Staff Bot**, a production Discord.js bot for a Greenville roleplay community. Work carefully: this is an existing production-style project with important staff and member workflows.

## Required start

1. Read [AI_HANDOFF_PROMPT.md](/workspaces/GV-GR-Discord-bot/AI_HANDOFF_PROMPT.md), especially **URGENT OWNER HANDOFF — BUSINESS UI, REGISTRATIONS, AND PANEL EDITORS**.
2. Run `git status --short` and inspect `git diff` and affected uncommitted files. Do not reset, discard, or overwrite unrelated work.
3. Trace each reported route before editing: button/select/modal custom ID or command -> central dispatch -> command/module handler -> service/database -> Discord response.
4. Give me a short plan with likely affected files/tests.
5. Make the smallest complete fix, preserve existing layouts/workflows, and add focused regression tests.
6. Run focused tests, then relevant broader tests if shared infrastructure changes.
7. Finish with changes, tests, known limitations, and exactly what still needs live Discord verification.

Treat missing or incomplete handlers as real defects, not just Discord timeout symptoms.

## Current priorities

1. **Preserve the layout.** The established business-listing structure and panel/container layout are the main constraint. The owner wants the **business logo**, not the banner/header, to be the primary/large forum-listing image. Change the image source/placement as narrowly as possible and preserve headings, details, dividers, and action grouping. Do not redesign unrelated panels.
2. **Apply for Job.** Audit every public/forum and Open-panel application route. The public listing Apply route must use the complete working application implementation, open the job dropdown/modal correctly, persist the application, and follow open-business/open-job/position/duplicate rules. Accepted applicants must become active employees/jobs under existing rules.
3. **Bankruptcy/delete and apostrophes.** The staff management delete/bankruptcy control times out or fails. It must acknowledge promptly and complete or return an actionable error. An exact name such as `Epstein's` must work. Prefer IDs and parameterized SQL; do not parse/strip apostrophes ad hoc.
4. **Shop/purchase notifications/public panels.** Purchases must remain transactional and trigger persisted orders/private owner-worker notifications/public purchase panel output as configured. The owner must be able to choose public purchase destination/panel/template and relevant private notification settings. Report economy/stock/ledger, order persistence, DMs, and public send/update outcomes separately.
5. **Panel Editor.** "GV GR Business Hub" -> "Edit Hub Buttons & Presets" and adjacent Business Listing/Open/management editor routes must acknowledge and complete or show clear recoverable errors. Defaults, text, presets, labels, emojis, styles, layout, and supported actions must be visible and editable in the editor. Preview and published output should use the same saved/default values.
6. **Employee Panel Editor.** Add or complete a dedicated entry in the relevant Panel Editor/Business UI for the private employee/worker panel. It should edit title/default text/layout/image/button defaults/presets and supported actions. Inventory and reuse the existing worker payload/action grammar rather than creating an incompatible format. Every listed action must execute or be clearly unsupported/hidden.
7. **Actions.** Hub, Listing, Open, Employee/Worker, and relevant shop actions must open the intended existing feature/panel/form/link/shop/job/workflow or return a clear validation/error. Preserve permission, role, configuration, and unknown-action checks.
8. **Employee counts.** The configured Discord **Business Employee role** population is not necessarily the same as active hired `business_employees`. If both meanings belong in UI, label and display them separately (for example "Employee role holders: 20" and "Active hired employees: X"). Inventory and update variables consistently; do not silently redefine `{{business_employee_count}}`.

Relevant areas:
- `src/commands/panelEditor.js`
- `src/commands/businesses.js`
- `src/services/businesses.js`
- `src/index.js`
- `src/commands/customPanels.js`
- `test/panelEditor.test.js`
- `test/businesses.test.js`

## Ask/assume rules

- Ask only if there are two materially different valid implementations and repository evidence cannot decide.
- Otherwise choose the least disruptive existing pattern and clearly state assumptions.
- Do not claim live Discord behavior unless it was actually tested.
- Unit/payload tests do not prove live permissions, forum behavior, API availability, deployment, or interaction timing.

## How to communicate with the owner

The owner may write informally or with typos.

- Interpret intent carefully and ask only necessary questions.
- Give brief progress updates before major phases or when blocked.
- For choices, give 2–3 concrete options and recommend one if needed.
- Keep replies concise, with file paths, behavior, tests, and verification level.
- Clearly distinguish:
  - **implemented**
  - **tested locally**
  - **live Discord verified**
  - **not verified**
- If live behavior cannot be reproduced locally, say what bot permissions/configuration/deployment are needed for an owner test.
- Give numbered owner test steps and expected outcomes.
- Do not ask for or place Discord tokens, passwords, private keys, or other secrets in chat, source, tests, or logs.
- If findings require changing the plan, explain the change briefly instead of silently proceeding.

The project test command is `npm test` (`node --test`); Node.js 20+ is required.
