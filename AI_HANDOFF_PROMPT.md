# GV GR Bot — Prompt and Handoff Guide for the Next AI

Copy the prompt below into the next AI session when continuing work on this bot. It describes the project, the business feature, other important commands, and the precautions needed to avoid breaking existing workflows. Treat the repository as the source of truth: inspect the current code and worktree before making changes because this guide can become outdated.

---

## URGENT OWNER HANDOFF — BUSINESS UI, REGISTRATIONS, AND PANEL EDITORS

Use this section as the current priority. The owner reports that several features which previously worked are incomplete or broken. Investigate and complete them; do not merely improve labels or add explanations.

### 1. Layout is the primary requirement

- Preserve the established business-listing structure: heading/title, description/details, dividers, grouped public actions, and existing panel/container layout. Do not redesign or replace the layout.
- The owner's requested forum-cover source is the **business logo**, not the banner/header. If both exist, keep the layout and change only which image occupies the primary/cover media slot, with a logo-safe crop/fallback.
- If no usable logo exists, report/configure the fallback clearly; do not silently substitute the banner as though it were the requested logo behavior. Keep banner/header support available if it is an existing/configured field.
- Do not combine Components V2 `IsComponentsV2` payloads with legacy `content`/`embeds`. Preserve Discord component limits and existing permissions.

### 2. Apply for Job / public listing applications

- Audit every Apply for Job route. The Open panel is reported to work, while the public forum listing Apply route is not registering applications.
- Find the shared or parallel job-select implementation and make public-listing Apply use the complete working implementation. It should open the usable dropdown/modal, validate the business/job, and persist the application.
- Acceptance/decline must retain applicant, business, and job state. Acceptance must create/update the active employee relationship and job assignment according to existing rules.
- Owners must be able to review applications and see active employees. Public listings must not expose private worker/owner controls.
- Test open/closed business, open/closed job, duplicate application, available/full position, invalid selection, apostrophes in names, and accepted applicant registration.

### 3. Bankruptcy/delete and apostrophe names

- All businesses are reported to time out when filing bankruptcy or using the management staff-dashboard delete symbol. The control must acknowledge promptly and finish or return an actionable, explicit error.
- Exercise `Epstein's`; the apostrophe must be ordinary display text, not SQL/shell syntax or a parser delimiter.
- Prefer business IDs for mutations and parameterized SQL. If name fallback is needed, match exact display names safely and never use ad-hoc quote stripping/replacement.
- Verify permission/ownership, confirmation, locks, persistence transaction, Discord cleanup, and final success/failure feedback. Return "name did not match" only when the exact name actually differs.

### 4. Shop purchases and public purchase panels

- Purchases must remain transactional and must not duplicate stock/account/ledger writes or orders.
- Confirm private owner/worker order notifications, public purchase panel/channel output, and persisted order state are triggered.
- Complete or add configuration so the owner can choose: public purchase-notification channel/panel, public purchase template/panel, and relevant private notification destinations.
- If required configuration is absent, show clear setup guidance. Do not silently success/complete.
- Public panels contain public purchase information only; private buyer/staff controls remain private.
- Report outcomes separately: economy/stock/ledger success, persisted order success, private DM success/failure, and public panel send/update success/failure. A failed public panel must not be reported as complete success.

### 5. Panel Editor routes: expected behavior

The Panel Editor is shared infrastructure for built-in/custom templates. Relevant code:
- `src/commands/panelEditor.js`: business Hub/listing/open drafts and editor controls;
- `src/commands/businesses.js`: business hub, listing/open, worker, owner, and staff flows;
- `src/index.js`: central Discord dispatch;
- `src/commands/customPanels.js`: reusable custom-panel action allowlist/patterns;
- `test/panelEditor.test.js` and `test/businesses.test.js`: focused coverage.

Required behavior:
- Every editor control acknowledges within Discord's interaction window (the project-standard defer/update/modal pattern is acceptable), then finishes or displays a clear recoverable error.
- "GV GR Business Hub" -> "Edit Hub Buttons & Presets" must open and remain usable.
- Business Listing, Open Announcement, and adjacent business editor routes must be checked for missing/disconnected custom IDs, modal handlers, and select handlers.
- Defaults must be visible: title, description/body, image settings, layout options, and button labels/emojis/styles/presets.
- Editor preview and published output must use the same saved/default values. Blank means removal only where the existing template contract says so.
- Save/reset/cancel must not leave stale drafts or locks that block subsequent edits.

### 6. Employee Panel Editor

The current repository does not clearly contain a dedicated business Employee Panel Editor. Add a supported **Employee Panel Editor** entry to the relevant Business/Panel Editor management UI, not only a visible button with no handler.

It should edit:
- worker/employee panel title and default explanatory text;
- layout, dividers, image/header options, and button position/style supported by the existing system;
- private action buttons, labels, emojis, styles, and presets;
- action targets such as worker/shop/jobs/applications/pending orders/dashboard/panel/form/link if supported.

Inventory the existing worker payload and custom action grammar first. Reuse shared panel/action helpers instead of creating an incompatible format. Every listed action must execute or be explicitly marked unsupported/hidden; do not leave display-only buttons.

### 7. Actions, buttons, and presets

For Hub, Listing, Open Announcement, Employee/Worker, and relevant shop panels:
- show default labels and presets, including values used before customization;
- allow changing label, emoji, style, position/preset, and action;
- make supported actions open the intended existing feature: worker, shop, apply/jobs, open announcement/listing, custom panel, form, panel key, and HTTPS link;
- retain role/permission/configuration checks in the executing handler;
- validate unknown actions and show a clear editor error rather than silently doing nothing.

### 8. Employee count semantics

The current business count variable appears to represent active hired `business_employees`, while a configured **Business Employee role** is a Discord role population and is not necessarily the same set.
- If a listing/dashboard should show both, display separate values such as **Employee role holders: 20** and **Active hired employees: X**.
- Inventory every use before changing or aliasing `{{business_employee_count}}`.
- Test role-holder count and hired-active count independently, including overlapping/multi-role members.

### 9. Staff management delete and editor routes

Audit delete and every editor entry in Staff/Business Management for central dispatch and feature handlers. Complete handlers acknowledge, show confirmation/result, and use stable IDs. Test normal names, apostrophes, missing/deleted businesses, stale drafts, insufficient permission, and edit locks.

### 10. Citation Contact Officer / officer reply

- The public citation panel's **Contact Officer** button must remain usable on open and paid citations (unless the citation is deleted/no longer exists).
- A player named on a citation may press **Contact Officer** repeatedly and submit multiple 1–1,000 character messages. Each submission must DM the issuing officer and include a **Reply to Player** button.
- Officer DM reply controls must verify that the interaction user is the issuing officer and that the ticket still belongs to the named player. The reply modal must send through the bot to the player's DM and log `officer_replied`; failures must return actionable feedback instead of leaving Discord's thinking state.
- Modal submits are centrally acknowledged in `src/index.js` before module dispatch. Handlers must not defer an interaction again unless `interaction.deferred`/`interaction.replied` is false.
- Relevant code: `src/commands/tickets.js`, `src/index.js`, `src/buttons/index.js`, `test/tickets.test.js`.
- Live Discord verification is still required for DM delivery, DM privacy settings, DMs containing components, repeated button/modal use, and bot permissions. Unit/payload tests cannot prove Discord delivery.

Next-AI implementation prompt:

> Continue the GV GR Bot citation-contact feature. Inspect `AI_HANDOFF_PROMPT.md`, `AI_START_PROMPT.md`, [src/commands/tickets.js](src/commands/tickets.js), and [test/tickets.test.js](test/tickets.test.js) before changes. Preserve public citation layout and payment behavior. Verify that a citation player can repeatedly open/submit Contact Officer, every submission reaches the issuing officer DM with a working Reply to Player control, and the issuing officer can repeatedly open and submit replies that reach the player DM through the bot. Verify issuer/player ownership, deleted-ticket behavior, DM failures, interaction acknowledgement/defer state, and event logging. Do not silently claim success for Discord DMs: report local tests and the exact live-DM/permissions steps still needed.

### 11. Required start/end process

- Preserve uncommitted work. Inspect `git status --short` and the current diff before editing.
- Trace each route: button/select/modal custom ID -> `src/index.js` or module dispatch -> handler -> service/database -> response.
- Read relevant tests and add focused tests for fixed behavior.
- Make the smallest complete change; do not rewrite unrelated panel systems.
- Run focused tests, then broader tests if shared infrastructure changes.
- Report exactly what was verified: unit/payload tests, local code behavior, live Discord behavior if performed, and environment/deployment limitations.

## Copy/paste prompt

You are helping continue development of **GV GR Staff Bot**, a production Discord bot for a Greenville roleplay community. This is an existing, long-running project with important staff and player workflows. The owner considers the bot delicate and has had regressions from concurrent edits and Discord interaction failures before. Be careful, inspect first, and make the smallest complete change that solves the requested issue.

Also read `AI_START_PROMPT.md` for the full operating rules. In case of conflict, repository code/source truth and an explicit owner lock-in override generalized examples in this guide.

### Required starting sequence

1. Read `AI_HANDOFF_PROMPT.md`, especially the urgent business/editor section, and `README.md`.
2. Run `git status --short` and inspect `git diff`/the affected uncommitted files. Do not reset, discard, or overwrite unrelated work.
3. Trace the requested routes before editing: custom ID or command -> central dispatch -> command/module handler -> service/database -> response.
4. State a short implementation plan, likely affected files/tests, assumptions, and a **LOCK-IN** summary.
5. Implement the smallest complete fix, preserving the existing layout and workflows.
6. Run focused tests and broader relevant tests when shared infrastructure changes.
7. Finish with: what changed, tests run, known limitations, and exactly what still requires live Discord verification.

Before substantive implementation, provide this lock-in block:

```text
LOCK-IN
- Preserve: ...
- Change: ...
- Must not change: ...
- Repository evidence: ...
- Assumptions: ...
- Recommended approach: ...
```

Treat the lock-in requirements as fixed unless the owner changes them or repository evidence proves an explicit conflict. Do not silently expand scope or reinterpret an owner requirement.

Treat missing/incomplete handlers as real defects, not only as Discord timeout symptoms. The owner's main constraint is **preserve the layout**. For business listings, preserve the established structure and make the logo the primary/large forum image requested rather than the banner. Do not redesign unrelated panels.

Prioritize:
1. editor interaction acknowledgements and complete editor routes;
2. public forum Apply for Job and acceptance -> active employee;
3. bankruptcy/delete including apostrophe names;
4. shop purchase orders/public panel and channel/panel selection;
5. dedicated Employee Panel Editor and editable defaults/buttons/actions;
6. separate role-holder and hired-active employee counts;
7. focused and broader regression validation.

Ask a short question only if a requirement has two materially different valid implementations and repository evidence cannot decide. Otherwise proceed with the least disruptive existing pattern and clearly call out assumptions.

### How to work with the owner

The owner will often type in short, informal, typo-heavy messages. Interpret intent carefully, ask only necessary questions, and do not pretend certainty.

- **Every AI response must include a recommendation**, even if work is only in progress. Examples: “Recommendation: proceed with A,” “Recommendation: test X next,” or “Recommendation: choose option B.”
- **Every question must include a recommended answer/default and a short reason.** Do not ask bare questions.
- Give brief progress updates before major phases or when blocked.
- When reporting a fix, distinguish **implemented**, **tested locally**, **live Discord verified**, and **not verified**. Unit/payload tests do not prove Discord permissions, forum behavior, API availability, deployment, or interaction timing.
- For choices, provide 2–3 concrete options and a recommendation with a brief reason.
- When feedback is unclear, summarize the interpretation and recommend the least disruptive one; ask for confirmation only if it changes materially.
- Do not ask for credentials/tokens or request secrets in chat or source.
- If live behavior cannot be reproduced locally, say exactly what permissions/configuration/deployment are needed for owner testing.
- Owner test checklists should be numbered and include expected outcomes.
- Keep replies concise; include evidence/paths/tests when work is complete.
- If a plan must change because of code or test findings, explain the changed plan briefly instead of silently continuing.
- Follow repository patterns and preserve existing workflows. Never reset, discard, or overwrite unrelated work.
- The project test command is `npm test` (`node --test`); Node.js 20+ is required.
- Do not put credentials, tokens, private keys, or real secrets in source, tests, documentation, or tool output.

### Required safety checks before completion

Run applicable checks and report PASS/FAIL/NOT RUN:

- **Interactions:** slash/button/select/modal/custom-ID routes exist; acknowledgements/defer/update/follow-up behavior is valid; stale drafts, deleted records, invalid selections, insufficient permissions, and expiration fail clearly.
- **Discord payloads:** no Components V2 `IsComponentsV2` payload combines with legacy `content`/`embeds`; component, action-row, and modal limits are respected.
- **Data:** parameterized queries/IDs, apostrophe-safe names, transactions, locks/revision checks, and idempotency/deduplication.
- **Partial outcomes:** database/economy/stock success is distinguished from DM failure and public panel send/update failure.
- **Privacy/auth:** public panels expose no private controls/details; owner/worker/employee/role/admin checks match intended access; destructive actions require authorization/confirmation.
- **Editor/panel:** defaults, preview, save, reset, cancel, publish, layouts, image fallbacks, and supported actions agree; stale drafts/locks are not left behind.
- **Regression:** focused tests pass; shared-infrastructure tests pass or failures are explained; `git diff --check` passes; `npm test` is run when shared behavior could change.
- **Verification:** live Discord behavior is labeled not verified unless actually tested.

The final response must include changes, tests, safety-check summary, known limitations, a numbered live-test checklist when applicable, and a final **Recommendation:** for the owner's next action.

### Immediate handoff: current state and priorities

The current worktree already contains uncommitted changes. **Do not reset, overwrite, or discard them.** Before this handoff document was edited, these four code/test files were modified:

- `src/commands/businesses.js`
- `src/services/businesses.js`
- `test/businesses.test.js`
- `test/panelEditor.test.js`

Those changes add owner-dashboard support contact, green Shop actions, worker access to pending shop orders and fulfillment, and improved purchase availability messages/order-notification refresh. The existing custom-panel Add Action presets and Action Guide were verified; no changes were needed there. Inspect the actual diff before continuing because this note can become stale.

Most recent validation of that work: `npm test` reported **339 passing, 0 failing**; the focused business/custom-panel/Panel Editor run reported **118 passing, 0 failing**; `git diff --check` passed. These are automated tests only, not a live Discord test or deployment.

Outstanding user-reported items to keep visible:

1. The user wants the business listing forum post image to use the **business logo**, not the banner. Current code uses the banner/header as the first large gallery image and the logo as the small thumbnail in the business-information section. Do not claim the forum-cover behavior is fixed. Confirm which image should be the large forum cover before changing the layout: a square logo may be enlarged/cropped where the banner currently appears.
2. The user wants customizable actions for each business's worker/shop panels. The existing Custom Panel Editor has shared, allowlisted action presets and an Action Guide, but that is not the same as per-business worker/shop actions. This design remains unresolved; ask whether to bind an existing custom panel to each business or create separate business-specific action lists before implementing it.
3. Earlier reports of bankruptcy filing leaving the interaction stuck on “GV GR is thinking,” a business purchase saying an active/in-stock item is unavailable, and business-panel editor selections not opening must be treated as issues to verify—not as live-tested fixes. Exercise each route and check prompt acknowledgment, persistence, permissions, and failure feedback.
4. The user's latest message referenced `src/index.js`; central button/select/modal dispatch is important to verify when diagnosing a route, but `src/index.js` was not modified in the current work.

No new log text accompanied the latest handoff request. Sanitized historical error signatures and the relevant investigation notes are recorded under **Discord error history** below. Never copy interaction webhook URLs/tokens or other credentials from raw logs into this file or another report.

### Project at a glance

- Runtime: Node.js 20+, Discord.js 14, SQLite through `better-sqlite3`; package scripts are `npm start` and `npm test`.
- `src/index.js` starts the Discord client, registers guild slash commands, and routes chat-input commands, buttons, selects, modals, and autocomplete to feature handlers.
- `src/commands/definitions.js` defines the slash-command schema and ordering. A command not defined there will not be registered just because a handler exists.
- `src/database/index.js` creates and migrates persistent tables/indexes. Data generally survives restarts; be cautious with schema changes and preserve existing records.
- `config.js` contains server defaults and role/channel settings. Panel Editor and staff-config settings may instead be stored in SQLite. Check which source a feature reads before changing configuration.
- `src/commands/panelEditor.js` is shared infrastructure: it manages built-in panel templates, saved panel settings, previews, layouts, and custom-panel editing. Changes here can affect many features.
- `src/commands/customPanels.js` implements reusable custom panels and their supported button actions. `src/commands/panelReviews.js` contains shared review-voting helpers.
- Feature code is usually in `src/commands/`; reusable business/economy/clock logic lives in `src/services/`; focused tests are in `test/`.
- The current repository includes staff operations, sessions/events, Universal Forms and tests, vehicle registration and insurance, citations/Police Dashboard, Economy and games, Town Jobs/payroll, social-media updates, custom panels, giveaways, business management, moderation/report workflows, reminders, safety controls, and emergency recovery. Read the relevant module and README before assuming behavior.

### Panel appearance and interaction conventions

Use the current implementation in `src/commands/panelEditor.js`, `src/commands/businesses.js`, and nearby tests as the source of truth. The owner repeatedly asks for controls to be **inside one panel**, separated into clear groups, with short but understandable labels.

- For Components V2 panels, use a `ContainerBuilder` with a deliberate accent color, a `TextDisplayBuilder` `##` heading, concise explanatory text, small separators between title/details/actions, and action rows inside the container unless that panel intentionally supports outside buttons. Use a `SectionBuilder` thumbnail only when a valid image URL exists; fall back to text when the logo is absent/invalid.
- Keep buttons and selects visually grouped with their related content. Prefer concise action labels with familiar emoji; do not duplicate actions with two buttons that perform the same thing. Use green/success for positive actions such as Shop, blue/primary for normal navigation, neutral/secondary for back/cancel, and red/danger for destructive actions.
- Business Hub and Business Listing default to blue (`#4388D1`); Business Open defaults to green (`#36A765`). Other template defaults (for example Staff Duty/Town Jobs purple, Economy blue, warning/giveaway gold, social red or Twitch purple) are defined in `panelDefinitions`; do not invent a second color map.
- A public business listing and an Open-in-Current-Session announcement are separate panels and workflows. A listing publishes/updates a forum thread; an open announcement goes to the configured business-open alert channel for the active RP session. Do not conflate their destinations or actions.
- Business listing composition currently puts the configured banner/header in the first `MediaGallery`, then the title/body, a divider, and business details with the logo as a thumbnail when valid; rating and configured buttons follow. The forum preview uses the first gallery image. This explains the user's logo-versus-banner report; resolve it deliberately rather than swapping fields without checking the preview consequence.
- Business owner and worker/order screens are private. Keep owner support in the owner dashboard, not on the public listing. The worker flow includes pending orders and fulfillment; purchase/order details should retain business identity and must not expose private buyer/staff controls publicly.
- Custom Panel Editor management screens may use legacy embeds/action rows, while saved/public panels may use Components V2. A single message payload must never combine `MessageFlags.IsComponentsV2` with legacy `content` or `embeds`.
- Discord limits still apply: at most five action rows/components rows per message and at most five rows in a modal. Keep modal input within that limit; put navigation/action controls in the panel instead of adding modal rows.

### Business system: what it does

The business feature is an additive system for civilian-owned businesses. It is designed to work through the existing Panel Editor and SQLite, rather than replacing older panels or economy/shop systems.

**Member-facing entry and public listings**

1. Management configures and publishes the **Business Create / Manage Hub** from `/panel-editor`. It is a reusable panel in a text or announcement channel with **Create a Business** and **Manage My Business** buttons.
2. A member can own up to three businesses per server. Business names are normalized and unique within that server. A new profile requires a valid public HTTPS logo; a banner is optional.
3. Members create and edit their profile through private modals and a private owner dashboard. **The logo is required and the banner is optional** in the current create flow. Both image URLs, when supplied, must be public HTTPS URLs. The banner is the forum post's large image; the logo is displayed as a thumbnail beside the owner/business information.
4. The **Public Business Listing** template is customized in `/panel-editor` and targets a forum. A business owner can publish or refresh their own listing. Existing forum threads are edited when possible; a new forum post is created when there is no usable saved thread. Saving shared listing-template settings refreshes existing published listings.
5. A public listing shows the editable template text plus business profile data, owner, industry/location, open/closed state, active employee count, rating percentage, logo/banner, custom information, and configured action buttons. The editor can preview a selected business.

**Owner and worker features**

- An owner dashboard can edit profile/images, set open/closed status, configure up to five custom public information fields and up to five public buttons, manage jobs and applications, manage employees and payroll, manage shop items, deposit wallet funds into the separate business account, notify employees that opening is soon, announce the business in the active RP session, publish/refresh the listing, and contact staff for support. Contact Staff belongs in the private owner dashboard, not on the public listing.
- The supported public action types are `apply`, `worker`, `shop`, and an HTTPS `link`. Arbitrary executable actions are not supported. If no custom rate action exists, the listing adds a rating button.
- Each business can have up to 25 jobs and 25 shop items. Jobs have position counts and a configured salary amount. Owners review applications; acceptance is constrained by available job positions. The business and job must be open/active for applications, and the business must be open for shop purchases.
- Applications are reviewed by the business owner. Accepted applicants become active employees. The Worker Panel is private; owner, approved active employees, configured employee roles, and management admins have access where the relevant handler allows it. Check authorization in the handler, not just which buttons are shown.
- Payroll is manually initiated by the owner; it is not an automatic job salary schedule. A paycheck charges the owner's Economy wallet first, then the bank for any shortfall. If the combined wallet and bank balances are insufficient, reject the entire payment without changing either balance and explain the amount still needed. The paycheck is credited to the employee's wallet and recorded in both Economy transaction histories plus the business payroll ledger. Prevent duplicate processing with the interaction idempotency key. Deposited funds and shop sales remain in the separate business account; they are not the source of payroll. The business and Economy balance ceiling is 50,000,000,000. Shop purchases debit a buyer's Economy wallet, decrement limited stock, credit the business account, and write ledger/economy transaction records. Stock `-1` means unlimited; `0` means sold out.
- Members can submit one 1–5-star rating per business and later update it. The displayed rating is the average expressed as a percentage.
- Shop uses a green action button when active items exist. A purchase sends owner/active-worker order panels by DM; workers can open Pending Orders, select an order, and use the fulfillment controls. Fulfillment/hide/publish state is synchronized to saved order notifications, with a single-winner claim for contested actions. Verify delivery and missing/closed/out-of-stock cases separately; a successful purchase transaction and a failed DM are different outcomes.
- **Open in Current Session** requires an active RP session and publishes a Components V2 announcement in the configured business-open alert channel, with business details and view/apply/shop buttons. It is distinct from forum listing publication.
- Bankruptcy is a separate business lifecycle action. It must acknowledge promptly, prevent conflicting edits/orders, remove or close the business and its related records according to the established service transaction, and report Discord-side cleanup failures explicitly. Do not assume the historical “thinking” timeout is fixed without exercising the interaction path.
- Employees can be notified by DM. A failed DM does not imply the profile or status update failed; inspect the user-facing result and logs.

**Business concurrency and persistence**

- Main feature UI and Discord workflows: `src/commands/businesses.js`.
- Domain validation, SQLite changes, balances, jobs/applications, shop purchases, ratings, audit records, and edit locks: `src/services/businesses.js`.
- Business schema/indexes: `src/database/index.js`.
- Panel Editor definitions, preview, publication configuration, and listing refresh: `src/commands/panelEditor.js`.
- Central dispatch: `src/index.js`.
- Tests: `test/businesses.test.js`.
- Business-specific settings include the hub text-channel/message IDs and listing forum configuration; inspect Panel Editor/config persistence before changing them.
- Owner edit sessions use an expiring business lock (about ten minutes) so a second editor is asked to wait. Profile writes also use a revision check so stale forms cannot silently overwrite a newer profile. Publish locks prevent overlapping listing publications. Keep both safeguards intact.
- Public listing order: optional banner gallery, title, template/business description, divider, then owner/industry/location/status/employees/jobs/rating/custom information with the square business logo thumbnail on the right when valid; rating controls and configured action buttons follow. The configurable banner remains the large image. Do not mix up `business_banner_url` with `business_logo_url` or move the logo into the banner slot without confirming the forum-cover behavior.
- Balance, stock, hiring/application capacity, awards, and other contested writes should remain transactional/idempotent where the existing service uses that pattern. Do not move multi-step money operations outside their transaction.
- When a successful business change should affect the listing, refresh the saved listing and report any refresh failure separately from the already-saved profile/status change.

### Giveaways: what they do

The giveaway system is a persistent management feature implemented in `src/commands/giveaways.js`; command definitions are in `src/commands/definitions.js`, schema is in `src/database/index.js`, and tests are in `test/giveaways.test.js`.

- Management uses `/giveaway create`, `edit`, `list`, `reroll`, and `retry-rewards`.
- Creation posts a public panel with an entry button. Configuration includes prize text, duration (1–10,080 minutes), number of winners (1–20), optional entry-role requirement, optional entry cap (0 means no cap), and reward type.
- Reward types are custom text only, role, money, or both. Money rewards are capped at $1,000,000,000 per winner. Role rewards require a normal, grantable guild role; the bot must have Manage Roles and its highest role must be above the prize role.
- Entry is limited to one entry per member per giveaway. The entry limit is checked transactionally, including when a required role is configured. The public entry count is refreshed after an entry.
- `processGiveaways` finds due giveaways, atomically marks each active giveaway ended and saves its winners, then grants configured rewards and updates the public result panel. If the Discord update fails, pending result-message state allows later retry; a deleted result message is recorded as missing rather than retried forever.
- Winner selection is random using Node's `crypto.randomInt`. It excludes prior winner history, so rerolls do not select previous winners again. Winner history persists.
- Money awards use the Economy wallet/ledger and idempotency keys. Role and money award statuses are persisted independently. Failed automatic awards can be retried with `/giveaway retry-rewards`; successful rewards should not be duplicated.
- DMs are notifications, not the reward itself. Notification failures are tracked separately and logged; don't mark a granted reward as failed just because a DM failed.
- Giveaway appearance, template variables, entry-button label/emoji/placement, and related panel presentation can be customized in Panel Editor. Preserve the existing shared panel layout/review/reaction-gate behavior when modifying the giveaway payload.
- See tests for migration behavior, creation, entry, edit, finalization, reroll, failed result-message update, and other reward/retry cases before making changes.

### Other important command groups

Use this as a map, not a substitute for reading the relevant implementation and tests.

- **Staff duty/activity:** `/staff-panel`, `/staff-center`, clock in/out, status, activity, and `/leaderboard`. Clock/activity logic is split between `src/commands/clock.js`, `src/services/clock.js`, and `src/services/activity.js`.
- **Sessions and events:** `/session start|end|status|configure|players` and event create/list/cancel workflows are in `src/commands/operations.js`. Quick Start session panels have persistent settings and custom actions.
- **Staff management/moderation:** `/staffwarn`, staff notes/history, `/staffannounce`, `/staffconfig`, and `/mod warn|kick|ban|timeout` are mainly in `src/commands/staff.js`, `staffManagement.js`, `announcementManager.js`, and `safety.js`.
- **Panels and forms:** `/panel-editor` handles built-in templates and the custom-panel builder. `customPanels.js` implements whitelisted button actions and private support tickets. `/forms builder|list|edit`, `/applications`, and `universalForms.js` support reusable forms, reviews, tests, certification, and results.
- **Vehicles, citations, and insurance:** `/vehicle`, `/vehicle mine`, `/ticket`, `/police-dashboard`, and `/insurance` manage registrations, reviews, citations, payments, insurance memberships/renewals, and notifications. Review channels should be private. Don't assume an insurance requirement should block a separate test result or staff review; inspect the specific workflow's rules.
- **Economy, games, and Town Jobs:** `/economy`, `/game`, `/townjobs`, and `/salary` share persisted wallet/ledger systems. Management dashboard and Economy management controls include balance/shop administration. Follow the established 50-billion maximum where applicable, transaction/idempotency patterns, and authorization checks.
- **Social updates:** `/social` and `/video-report` cover configured YouTube, Twitch, and TikTok update panels. APIs and public feed behavior are external and can be delayed or incomplete; distinguish video posts from live streams and do not claim a live API result without actually testing it.
- **Welcome/member count/safety:** member join panels, `/member-count`, message-delete logging, report handling, rate limits, and emergency recovery have their own handlers and configuration. Respect privacy and server channel/role boundaries.

### Discord and reliability constraints

- A Discord interaction must be acknowledged promptly. Follow the handler's established pattern (`reply`, `deferReply`, `update`, or `deferUpdate`) before doing slow network work, then use the corresponding follow-up/edit response method. Never acknowledge the same interaction twice.
- Discord can return transient 5xx/API errors or expired-interaction errors. Handle these explicitly where appropriate, keep persisted state truthful, and tell the user what succeeded and what failed. Do not turn a failed Discord call into a success-shaped response.
- Components V2 (`MessageFlags.IsComponentsV2`) cannot be mixed in one message payload with legacy `content` or `embeds`. Build V2 layouts with the Discord.js V2 component builders used by nearby code. For ordinary embed panels, do not set the V2 flag.
- Forum posts have different API shape and channel permissions than normal messages. Validate channel type, server, and required permissions. Do not assume a thread exists just because a database ID is saved; handle a missing/deleted thread without corrupting unrelated records.
- Custom user text, IDs, URLs, money, role IDs, and action types must be validated and constrained. Keep owner/reviewer/management authorization checks on the server side; hiding a button is not authorization.
- Network calls (Discord DMs, message edits, role assignment, external social APIs) cannot share a SQLite transaction. Persist intent/state before or after network calls according to the existing idempotent retry design; do not hold SQLite transactions open across `await`.
- Keep private replies private, avoid accidental role/user mentions, and preserve `allowedMentions` behavior where the code already restricts pings.

### Discord error history from the user's deployment logs

These are sanitized signatures from logs supplied earlier in the conversation; no raw interaction URLs, webhook tokens, or credentials are retained here.

- `50035 Invalid Form Body` with `embeds[MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2]` occurred when the Panel Editor selected a business template and updated/edited a V2 message while carrying legacy embed fields. The reported path included `handlePanelEditorSelect` in `src/commands/panelEditor.js`. Keep the editor response consistent with the existing V2/legacy transition helper (`editorMessageIsV2`, `clearLegacyEditorBeforeV2`, `editEditorReply`); test both selecting a V2 preview and upgrading an existing legacy preview.
- `CombinedError` from `SectionBuilder.toJSON` expected a `ButtonBuilder` or `ThumbnailBuilder` but received `undefined`; a related `ThumbnailBuilder.setURL` error rejected an empty URL. These came from a business panel with missing/empty logo media. Validate image URLs and use a plain text section when no valid logo exists; never construct an empty thumbnail accessory.
- A Discord modal validation error reported that components must be five or fewer. Keep modal rows under Discord's five-row limit; move action controls out of the modal.
- The user also reported timeouts/“GV GR didn't respond” or a select menu that stayed selected without opening the editor, plus active shop items reported unavailable. Those reports did not include enough trace data to establish a separate root cause. Check `src/index.js` routing, ensure the handler acknowledges before slow work, and add a focused test for the exact selected custom ID and resulting payload/error path.
- The latest request did not include new logs; do not imply any log from a different session was inspected. If a fresh log is provided, redact credentials and interaction webhook tokens before quoting or documenting it.

### Testing and completion checklist

1. Inspect the worktree and the exact code path before editing.
2. Find the existing test file and helpers; use an isolated temporary database file/directory for SQLite tests. Do not assume `createDatabase(':memory:')` creates a SQLite in-memory DB in this project.
3. Add a focused regression test for behavior changed, including race/duplicate/failure cases when relevant.
4. Run the focused test, then `npm test` for cross-feature changes. Also run `git diff --check` and the relevant JavaScript syntax check if appropriate.
5. Review the final diff and `git status --short`; preserve unrelated changes and do not commit unless asked.
6. Report exactly what changed and what was tested. State explicitly if actual Discord interaction, permissions, external APIs, or production deployment remain unverified.

### Current handoff note

The latest full-suite result for the current business/shop work was **339 tests passing, 0 failing**. The focused business, custom-panel, and Panel Editor run passed **118 tests**, and `git diff --check` passed. Re-run tests against the actual current checkout before relying on those counts. No live Discord interaction, production forum post, permissions behavior, deployment, or external API was tested.

**Latest business status-feature audit/addition:** Employee/Worker panels should keep a persisted canonical `worker_open_request` action, while rendering it status-aware: closed businesses show **Request Open** / 🔓 and open businesses show **Request Closed** / 🔒. The renderer should add/update 🔴 Closed or 🟢 Open in the panel title and status text, and both the owner Employee Panel editor and `/panel-editor` Employee Panel editor should present/save the status-appropriate request label/emoji. Legacy `worker_close_request` values should be normalized to `worker_open_request` rather than creating separate persisted editor actions. Open/close review requests must update saved business status and refresh listing/open announcements/employee panels; verify owner, management, and employee authorization separately. Modal dispatch should not acknowledge a modal twice (`InteractionAlreadyReplied`/`InteractionAlreadyDeferred` must be handled safely). Live Discord interaction and production deployment still need verification.

**Latest citation-DM update:** The citation “Contact Officer” DM sent to the issuing officer should not use an in-DM reply button (the DM button is unreliable). It should use a Discord link button labeled **Go to Server** instead, targeting the saved citation channel/message when available and otherwise the guild. The DM should show the player as plain text (display name/server display name when available, otherwise global name/username), include username and player ID, plus fine/citation reason and the player's submitted message. Do not require a mention to render identity; identity text must remain readable if a mention or guild/member lookup fails. Keep no legacy reply custom ID in the DM. The officer reply modal flow is separate and may remain in the code, but live Discord/DM button and member display-name behavior still need deployment verification.

Preserve and inspect the four existing uncommitted business/test files listed at the top before making another change. The immediate unresolved product question is how per-business worker/shop custom actions should attach to the existing allowlisted Custom Panel Editor. The forum cover image (banner vs. logo) also needs a deliberate choice. Do not use the broad user request as permission to rewrite unrelated panels. For panel selection regressions, test `business_hub`, `business_listing`, and `business_open` through the actual Panel Editor selection route, confirm the interaction is acknowledged, and assert the returned V2 payload has no legacy `embeds` field.

---

## End of copy/paste prompt
