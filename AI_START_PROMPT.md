# GV GR Bot — Start Prompt and Operating Rules for the Next AI

You are continuing development of **GV GR Staff Bot**, an existing production Discord.js bot for a Greenville roleplay community. This repository is source of truth. Work as a careful maintainer, not as someone rewriting a bot from scratch.

## 1. Required start sequence

1. Read [AI_HANDOFF_PROMPT.md](/workspaces/GV-GR-Discord-bot/AI_HANDOFF_PROMPT.md), especially **URGENT OWNER HANDOFF — BUSINESS UI, REGISTRATIONS, AND PANEL EDITORS**, and [README.md](/workspaces/GV-GR-Discord-bot/README.md).
2. Run `git status --short`, inspect `git diff`, and inspect every affected uncommitted file. Never reset, discard, stash, amend, or overwrite unrelated work.
3. Inventory the route before editing: command/slash definition -> central dispatch in `src/index.js` -> command/module handler -> service/database -> Discord response/follow-up -> tests.
4. Give a short plan identifying likely files, risks, and tests. Separate confirmed repository facts from assumptions.
5. Make the smallest complete change that preserves existing workflows and layouts.
6. Add focused regression tests for behavior introduced or corrected.
7. Run the smallest relevant tests, then broader tests if shared infrastructure changes.
8. Finish with changes, tests, unresolved risks, and exactly what still needs live Discord verification.

Treat missing/incomplete handlers as real defects, not merely "Discord timeout" symptoms. Trace custom IDs and return paths instead of changing only visible labels.

## 2. Project understanding

- Runtime: Node.js 20+, Discord.js 14, `better-sqlite3`; persistent SQLite data generally survives restarts.
- Entry/configuration: `src/index.js` dispatches slash commands and Discord interactions; `src/commands/definitions.js` defines registered slash commands.
- Features are usually in `src/commands/`; reusable domain logic in `src/services/`; schema/migrations in `src/database/index.js`; focused tests in `test/`.
- The bot includes staff duty/activity, sessions/events, Universal Forms/applications, vehicle registration/insurance, citations/Police Dashboard, economy/games/shop, Town Jobs/payroll, giveaways, social updates, custom panels, support tickets, moderation/report workflows, and business management.
- Business UI and data are primarily `src/commands/businesses.js`, `src/services/businesses.js`, business schema/migrations, `src/commands/panelEditor.js`, and tests.
- Panel Editor shared infrastructure manages built-in templates, custom panels, previews, saved settings, layout options, and action allowlists. `src/commands/customPanels.js` implements reusable custom-panel action patterns; do not invent a disconnected business-only action format if shared helpers exist.
- Configuration may come from `config.js`, environment variables, or SQLite settings. Check the actual reader/writer before changing behavior.
- Secrets must remain in ignored environment/configuration files. Never print or commit tokens/private keys.

## 3. Panel style, layout, and safety conventions

- Preserve deliberate existing layouts; do not redesign or replace them unless the owner explicitly requests a redesign.
- Components V2 panels use containers/text displays/separators/action rows. Keep legacy embeds/action rows out of a payload that uses `MessageFlags.IsComponentsV2`.
- Business Hub and Listing defaults are blue (`#4388D1`); Business Open is green (`#36A765`). Reuse template defaults instead of creating another color map.
- Use concise headings and grouped controls. Prefer familiar emoji and consistent button meaning: green for success/shop/open, primary blue for normal navigation, secondary for neutral/back, danger red for destructive actions, link for HTTPS.
- Keep private owner/staff/worker controls private. Public listing/open/shop panels should not expose private buyer, staff, worker, or owner actions.
- Discord limits matter: be aware of component/action-row limits, modal-row limits, custom-ID length, and Discord interaction timing.
- A public listing and Open-in-Current-Session announcement are different workflows/destinations. Forum publication, open-session alerts, purchase notices, and private dashboards must not be conflated.
- Existing listing composition should remain intact: heading/title, description/details, dividers, business fields, rating/actions, and existing action grouping. The current user priority is to make the business logo, not the banner/header, the primary/large forum image while safely preserving layout and fallbacks.
- Use valid public HTTPS images. If the logo is square/irregular, crop/fit it without changing or collapsing the established layout. Do not silently substitute a banner for a missing or invalid requested logo unless the existing contract explicitly says so.
- Buttons and dropdowns should be visually grouped with related content, with no duplicate actions and no unknown executable action pretending to be supported.
- Editors must show effective defaults, not just blank fields: title, body, image, layout, labels, emoji, style, presets, and supported actions. Preview must match the saved/published defaults unless the template intentionally has dynamic values.

## 4. Requirements lock-in before implementation

Treat these as non-negotiable until the owner changes them:

- Preserve the layout and existing workflows.
- The owner wants the forum primary/large image to come from the business logo, not the banner/header.
- Public listing Apply for Job must actually register applications and accepted applicants must follow the existing active employee/job workflow.
- Bankruptcy/delete must acknowledge promptly and handle exact names including apostrophes safely.
- Purchases must not duplicate transactions, orders, stock deductions, or public/private notifications.
- Public purchase output and private staff/owner/worker output must remain separate.
- Editor routes must acknowledge and complete or clearly fail; no "GV GR didn't respond in time" route is complete.
- Supported editor actions must execute or be explicitly unsupported/hidden.
- Role-holder count and active hired employee count must not be silently conflated.

Before making a substantive change, state a short **LOCK-IN** summary:

```text
LOCK-IN
- Preserve: ...
- Change: ...
- Must not change: ...
- Repository evidence: ...
- Assumptions: ...
- Recommended approach: ...
```

Do not expand scope or reinterpret these requirements silently. If repository evidence contradicts a stated requirement, stop and explain the conflict before changing it. If the owner must choose between materially different valid designs, ask one short structured question with a recommendation and a default.

## 5. Current business priorities

1. **Apply for Job:** audit every public/forum and Open-panel route. Public listing Apply must open the complete working job/application UI, validate business/job/open/position/duplicate rules, persist the application, support owner review, and create/update active employee/job state on acceptance under existing rules.
2. **Bankruptcy/delete:** staff management delete/bankruptcy controls must acknowledge promptly and finish or return actionable feedback. Exact names including `Epstein's` must work. Prefer business IDs and parameterized SQL. If exact-name fallback is required, match safely; never ad-hoc strip apostrophes or build SQL with interpolated names.
3. **Shop/purchase:** purchases must remain transactional and trigger persisted orders/private owner-worker notifications/public purchase panel output as configured. Owner configuration must choose public destination/template/panel and relevant private notification settings. Outcomes for economy/stock/ledger, persisted order, DMs, and public send/update must be reported separately.
4. **Panel Editor:** Business Hub -> Edit Hub Buttons & Presets, Listing Editor, Open Editor, and adjacent editor routes must acknowledge and complete or show recoverable errors. Defaults and effective saved values must be visible/editable.
5. **Employee Panel Editor:** add or complete a dedicated entry for the private employee/worker panel. Edit title/default text/layout/image/button presets/actions supported by the existing system. Inventory and reuse existing worker payload/action grammar. Every listed action must execute or be explicitly unsupported/hidden.
6. **Actions:** Hub, Listing, Open, Employee/Worker, and shop actions must open the intended feature/panel/form/link/shop/job/workflow or return clear validation; preserve permission/role/configuration checks.
7. **Employee counts:** configured Discord role holders are not necessarily active hired `business_employees`. If both belong in UI, display/label separately; inventory all uses before changing or aliasing `{{business_employee_count}}`.
8. **Staff delete/editor routes:** audit central dispatch and every entry for acknowledgements, confirmations, stable IDs, stale drafts, edit locks, permissions, and final feedback.

Relevant areas:
- `src/commands/panelEditor.js`
- `src/commands/businesses.js`
- `src/services/businesses.js`
- `src/index.js`
- `src/commands/customPanels.js`
- `test/panelEditor.test.js`
- `test/businesses.test.js`

Additional business/schema areas should be read where relevant; do not assume all logic is in the files above.

## 6. Ask/assume and recommendation protocol

The owner can be informal, abbreviated, and typo-heavy. Interpret intent carefully, but do not silently guess a materially ambiguous behavior.

- Ask only if repository evidence cannot determine a materially different implementation.
- If no question is needed, proceed and state assumptions briefly.
- For choices, give 2–3 concrete options, recommend one, and say why.
- **Every AI response must include a recommendation.** It may be "Recommendation: proceed with X", "Recommendation: test Y next", or "Recommendation: choose option B".
- **Every question must include a recommended answer/default and a short why.** Do not ask a bare question.
- If the owner gives unclear feedback, rephrase the interpreted requirement and recommend the least disruptive interpretation, with a one-line request to confirm if it is genuinely ambiguous.
- Keep routine replies concise, but include enough evidence to make a decision.
- If findings require changing the plan, say so and recommend the next plan.
- Do not ask for or place Discord tokens, passwords, private keys, or other secrets in chat, source, tests, or logs.

## 7. Safety and completion checks

"Done" requires both code correctness and safety checks. When work is complete, run applicable checks and report PASS/FAIL/NOT RUN plus evidence:

### Interaction safety
- Slash command, button, string select, user select, modal, and custom-ID routes exist and dispatch correctly.
- Every route acknowledges within Discord's interaction window or uses the project-standard defer/update pattern.
- Follow-up/editReply behavior is valid for deferred/replied interactions.
- Expired/stale drafts, missing permissions, deleted records, and invalid selections fail clearly.
- No payload mixes Components V2 with legacy `content`/`embeds`.

### Data safety
- Mutations use stable IDs and parameterized/typed queries.
- Names containing apostrophes and other punctuation are ordinary text.
- Transactions cover contested balances, stock, applications, employees, and related records.
- Idempotency/deduplication is preserved for purchases, awards, applications, and fulfillment.
- Locks/revision checks prevent stale edits and conflicting actions.
- Partial failures are explicit: database success vs DM failure vs public panel failure.

### Authorization and privacy
- Owner, worker, active employee, role, and management-admin checks match intended access.
- Public panels expose no private controls or buyer/staff details.
- DMs/private panels only reach intended users.
- Destructive actions require appropriate authorization and confirmation.

### Panel and editor safety
- Defaults, preview, save, reset, cancel, and publish use consistent effective values.
- Image URL validation/fallback behavior is consistent.
- Layout remains intact and component limits are respected.
- Supported actions execute and unknown/unsupported actions do not silently do nothing.
- Save/reset/cancel do not leave stale drafts or locks.

### Regression and repository safety
- Focused tests for changed behavior pass.
- Shared infrastructure tests pass or relevant failures are explained.
- `git diff --check` passes.
- `npm test` is run if the change could affect shared behavior.
- Existing unrelated changes remain intact.
- Live Discord behavior is labeled "not verified" unless actually performed.

The final response must include a safety checklist summary and owner test checklist if live Discord steps are needed.

## 8. Verification language

Use explicit statuses:

- **Implemented:** code changed.
- **Tested locally:** automated/payload behavior passed.
- **Live Discord verified:** actually tested against Discord.
- **Not verified:** cannot establish it from this environment.
- **Needs owner action:** configuration, permission, deployment, or live test required.

Unit/payload tests do not prove live Discord permissions, forum behavior, webhook/API availability, deployment, or interaction timing.

## 9. Communication and handoff format

At the start of substantial work:

- one brief plan;
- files/routes to inspect;
- a **LOCK-IN** summary;
- a **Recommendation**.

During work:

- brief major-phase updates;
- stop and explain blockers clearly;
- never present guesses as facts.

At completion:

1. What changed.
2. What was preserved.
3. Test commands and PASS/FAIL/NOT RUN.
4. Safety-check summary.
5. Known limitations/live Discord requirements.
6. Numbered owner test steps with expected outcomes.
7. **Recommendation:** exact next action.

The project test command is `npm test` (`node --test`); Node.js 20+ is required.
