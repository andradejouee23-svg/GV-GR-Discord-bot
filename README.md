# GV GR Staff Bot

A beginner-friendly Discord.js bot for Greenville RP staff duty, activity, sessions, events, private reports, and moderation logs. Shift, session, event, warning, report, note, and moderation records are stored in `database.sqlite` and remain available after the bot restarts.

## Requirements

- Node.js 20 or newer (Codespaces currently provides a suitable version).
- A Discord application and bot created in the [Discord Developer Portal](https://discord.com/developers/applications).
- Permission to invite bots and manage roles/channels in your server.

## 1. Add Your Bot Credentials

In the Codespaces terminal, run:

```sh
cp .env.example .env
```

Open `.env` in the file explorer and fill in:

```dotenv
DISCORD_TOKEN=paste_your_bot_token_here
DISCORD_CLIENT_ID=paste_your_application_id_here
```

Find the token on your application's **Bot** page in the Developer Portal. Find the application ID on **General Information**. Keep `.env` private: it is ignored by Git. Never paste the token into source code, share it, or commit `.env`. If a token is exposed, reset it on the Bot page immediately.

You can instead add `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` as Codespaces secrets/environment variables. The bot reads environment variables as well as `.env`.

## 2. Configure Your Server

Open `config.js` and replace `SERVER_ID` and the role/channel placeholders with your server's IDs. Keep each ID inside quotes. `STAFF_ROLE_IDS` should include all six staff levels. `POLICE_ROLE_IDS` should include the police roles authorized to manage citations and use Police Dashboard controls. Only `MANAGEMENT_ROLE_IDS` and owners can publish or refresh the public Police Dashboard. `MANAGEMENT_ROLE_IDS` should include Admin, Head Admin, Co-Owner, and Owner. `OWNER_ROLE_IDS` should include Co-Owner and Owner. Management and owner roles also receive clock and staff-panel access.

To copy IDs in Discord, open **User Settings → Advanced → Developer Mode**. Right-click the server, a role, or a channel and choose **Copy Server ID**, **Copy Role ID**, or **Copy Channel ID**. The server ID belongs in `SERVER_ID`; use the role IDs in the role arrays and the channel IDs beside their matching channel settings.

When the bot starts, every non-bot member of the configured server receives $1,000 in wallet cash, at most once per UTC day. The payout is recorded in the Economy transaction ledger and remains safe across repeated restarts that day.

Create text channels for staff activity/logs, reports, sessions, events, announcements, and public citations. Set channel permission overrides so `@everyone` cannot view the private reports channel and only trusted staff (plus the bot) can view it. Apply the same restriction to any channel where staff logs should remain private. The bot needs to view and send messages in each channel it uses. The staff activity channel is also where `/staff-panel` posts its reusable panel.

For citations, set the public channel with `/staffconfig channel` → **Public citation tickets** and configure Police roles with `/staffconfig role group:Police action:Add`. A Management member runs `/police-dashboard` in the desired public channel (or supplies `channel:<channel>`) to post or refresh the public dashboard; Police can use its authorized controls but cannot publish it. Ticket lists, lookups, and certification checks stay private. The Police Dashboard's **Verify Driver Certification** control shows separate current Driver License and Vehicle Insurance statuses for the selected member. Officers can privately notify the cited player or revoke an open citation with a required reason; revocation is logged, updates the public citation, and attempts to DM the player. Vehicle Lookup searches approved registrations by exact plate and suggests close matches for likely typos; each result has a reason-required revoke control that records history, refreshes the review message, and notifies the applicant. Each citation is a public Components V2 panel with a divider and in-panel payment/contact buttons, the fine, reason, issuing officer, driver, and payment deadline. Players also receive a DM. The Panel Editor can customize the citation title, introductory description, and footer without removing those required facts. Overdue citations remain payable and are marked overdue; the deadline is set by `TICKET_PAYMENT_WINDOW_HOURS` in `config.js`. Officers can void open tickets and delete paid or void tickets; an open ticket must be voided before deletion. Paid tickets and their ticket-event rows are automatically removed 24 hours after payment, while the Economy transaction ledger is retained.

Private support tickets are separate from Police citations and Universal Forms. Create or edit a custom panel in `/panel-editor`, add a button with action `support_ticket`, and publish it. The action creates one private text channel per member, visible to that member and configured Staff, Police, Management, and Owner roles. The channel includes a close button; closed tickets remain available as read-only history. Give the bot Manage Channels permission where the panel is published so it can create ticket channels.

The built-in permanent panels in `/panel-editor` support an optional image description (alt text), top or bottom image placement, dividers after images and before buttons, and buttons inside or outside the panel. These settings are saved per panel and work with both embed-based and Components V2 panels.

The Panel Editor has **Business Create / Manage Hub** and **Public Business Listing** templates. Set the Hub destination to a text or announcement channel and the Listing destination to a forum, then use `/business panel` to publish or refresh the Hub. Saving the Listing template updates existing listings and publishes any businesses that do not yet have a forum thread. Give the bot permission to view/send in the Hub and create/send messages in the forum threads. Members can create up to three businesses per server; the logo is required, while the HTTPS header/banner image is optional and recommended. Owners edit their profile and status from the private dashboard, with listing changes refreshed after successful updates. The Listing editor preview includes available business variables, including `{{business_custom_<field_key>}}` entries for the selected business's owner-defined fields; use **Edit Text & Variables** to insert them in the title, description, author, or footer. A blank title is allowed. Owners can add up to 25 jobs and 25 shop items, review applications, define up to five custom listing buttons and five additional information fields, and notify employees. Shop purchases use the member's Economy wallet, update limited stock, and credit the separate business account; business funds share the Economy's 50-billion balance cap. Owner-initiated employee paychecks are charged from the owner's wallet first, then bank for any shortfall; payment is rejected if the combined balance cannot cover it. The Worker Panel is available to approved active employees and members with the configured Business Employee role. Public ratings are one editable 1–5-star rating per member and display as a percentage.

Management can also publish or refresh one listing in the configured forum with `/business publish business:<exact business name>`. The Listing Editor preview shows the selected business's live values and available variables, including owner-defined custom fields; those values are rendered in public forum listings, and saving the Listing template refreshes/publishes the businesses.

For vehicle registration, create a public registration-panel channel and a staff-only vehicle-review channel. Set both with `/staffconfig channel`, then use `/vehicle panel` to post or refresh the registration panel. The bot needs View Channel, Send Messages, and Embed Links permissions in both channels.

For forms, management can use `/forms builder` or the **Open Universal Form Builder** button in the Forms Manager to create reusable forms, add and reorder questions, configure submission channels and reviewer roles, preview and enable forms, duplicate/archive forms, and review submission history. **Form Settings** customizes the private message shown after submission; auto-graded tests accept `{{result}}`, `{{score}}`, `{{total}}`, and `{{passing_score}}`. Test results use the editable `testing_pass_result` and `testing_fail_result` Panel Editor templates. The question editor supports dividers and optional road-sign images; the seeded ATSV test demonstrates this layout. The image placeholder uses [Twemoji](https://github.com/twitter/twemoji) 14.0.2 under CC BY 4.0. Supported question types are short, long, number, choice, dropdown, and yes_no. Forms with more than five questions continue through private modal pages. Forms use stable IDs and can be linked to supported panel buttons; linking replaces that button's previous action, so only redirect buttons that should launch the form. The Driver License panel button is linkable to a Universal Form. Review controls are restricted to management and configured reviewer roles. Configure a staff-private destination before collecting sensitive answers. Existing Player Report, Vehicle Registration, and RP Session workflows remain available through the Forms Manager. Use `/applications panel` for the ATSV and Driver License Verification panels.

The ATSV Traffic Test keeps its existing Universal Forms workflow: publish it with `/applications panel`, and it presents ten randomized questions one at a time; 8/10 automatically records certification. Management sets its retake delay with `/applications retry-policy cooldown-minutes:<minutes>` (zero allows an immediate retake). The ATSV panel lists official Wisconsin DOT references and separately labels GV GR vehicle restrictions as server policy, not state law. Driver License Verification uses the linked Universal Form; members need a valid real-life driver license and active vehicle-insurance membership, and staff must verify the license privately before accepting the form. Approval checks active insurance, grants the configured Driver License role, and records the staff verification date. The bot does not collect license numbers or images; form-based certification records the approval date and reviewer but does not track license expiration. Configure the role with `/staffconfig role group:Driver License action:Add`, configure the form's private review channel and reviewer roles, then publish the Driver License Verification panel with `/applications panel`.

Vehicle insurance is a shop membership that costs 250 Dollars by default and renews every 48 hours until cancelled. Management can set the initial and renewal fee with `/insurance configure amount:<Dollars>` and choose the public notice destination with `/staffconfig channel` → **Insurance notifications**. Members buy **48-Hour Vehicle Insurance Membership** in `/economy shop`; the purchase starts coverage immediately and its staff purchase-log panel is marked **Automatically fulfilled by the bot**. `/vehicle mine` shows license and insurance validity and includes cancellation controls. An unpaid renewal posts a public notice with **Pay** and **Request Extension** buttons; extension requests go to the private vehicle review channel for staff approval or decline, with one request per billing cycle and a 48-hour extension when approved. The public notice uses the editable **Vehicle Insurance Notice** template in `/panel-editor`. Members receive purchase, renewal, and review-result DMs when their privacy settings allow them.

Management can also create custom panels from `/panel-editor`. Panel titles are optional; the editor supports descriptions, colors, footers, images, and up to 25 configurable buttons. Titles and body text support Discord Markdown, including heading syntax (`#`, `##`, and `###`), and Discord custom emoji markup. **Layout Options** lets management put buttons inside or outside the panel, independently enable dividers below the image and above the buttons, and choose standard image display or editable alt text for accessibility. Custom panels use Components V2. Buttons may open a whitelisted existing feature, an enabled Universal Form (`form:FORM_ID`), a supported panel (`panel:PANEL_KEY`), or an HTTPS link (`link:https://example.com`). Configure buttons one per line as `label|emoji|style|action`; button and dropdown emoji fields accept one Unicode emoji or a custom emoji available in this server, not text or shortcode names. Supported styles are `primary`, `secondary`, `success`, and `danger` (link buttons use Discord's link style). Use `support_ticket` to create a private support channel, `reply-panel:<panel-id>` to privately reply to the clicker with another custom panel, `reward:<amount>` to credit the clicker a fixed wallet amount once per action, or `checkin` to increment a persistent panel-wide check-in count. Use `role_gate:<role-id>;<action>` to require a specific role before running a protected link, role grant, money reward, or reply-panel action. Members without the role receive a private role-required panel that management can edit from `/panel-editor` → **Role Gate Denied**. Put `{{checkin_count}}` in the custom panel text to display its total; each check-in privately confirms success and refreshes the published panel counter. Custom panel text also supports `{{member}}`, `{{member_name}}`, `{{member_id}}`, `{{member_count}}`, `{{server_name}}`, `{{server_id}}`, and `{{current_time}}` where the click provides that context. Custom Panel controls include an **Action Guide** that explains supported actions and template variables. The Panel Editor preview lists the variables available to each built-in template; game-specific variables are populated when that game renders its panel. The editor also includes the Economy panel, Games Arcade, public citation, and shared economy game-result templates; Economy panel images and text/button labels render in the published panel. Use `{{max_bet}}` in arcade text and tokens such as `{{ticket_id}}`, `{{reason}}`, `{{deadline}}`, `{{game_name}}`, `{{result}}`, `{{wager}}`, and `{{payout}}` in the matching dynamic templates. Giveaway appearance, entry button label/emoji/placement, and template text can also be edited in the Panel Editor; entry caps apply with or without a required role, and rerolls exclude earlier winners. Shared public game results use a Components V2 panel with a divider and an in-panel **Play Again** button; result colors always indicate wins, losses, or ties.

To display a server sticker in a panel, first add the sticker to the same Discord server. In `/panel-editor`, select the panel, choose **Add Header Image** or **Replace / Remove Image**, and paste the sticker's numeric ID; preview it, then save. You can also use a direct HTTPS image URL. The editor displays image-backed PNG, APNG, and GIF stickers as panel images; Discord does not support placing a sticker object directly inside an embed or button, and Lottie stickers must be converted to an image/GIF first. This edits the panel image and does not upload a sticker to the server.

For Town Jobs, management configures the panel with `/townjobs configure`, adds arbitrary role buttons with `/townjobs add`, and publishes or refreshes it with `/townjobs panel`. The Components V2 panel places the header image, configured display text, divider, and role buttons together; job names and descriptions are not repeated above the buttons. `/panel-editor` exposes only Town Jobs text and image settings. Configure the bot with Manage Roles and place its highest role above every selectable job role. Jobs are not hardcoded; the salary system can pay any currently configured Town Job role. The Management Dashboard’s **Jobs & Payroll** view supports per-job edits, salary changes, enable/disable and availability toggles, an optional job-specific Work cooldown (zero inherits the global cooldown), and recent Work activity review, plus salary policy and pause/resume controls.

For welcome messages, a configured Owner sets `WELCOME_CHANNEL_ID`, `HOW_TO_JOIN_CHANNEL_ID`, and `SERVER_RULES_CHANNEL_ID` with `/staffconfig channel`. The welcome panel's button labels and emojis can be customized in `/panel-editor`; the button destinations remain the configured channels. The bot needs View Channel, Send Messages, and Embed Links in the welcome channel. New members receive a Components V2 welcome panel with their own profile picture, a divider, and the configured links inside the panel.

The staff panel's announcement manager can add HTTPS link, channel, role-contact, private DM, and economy reward buttons. Every announcement template has **Save as Default**; defaults are shared with all managers and prefill future drafts for that template. Session Started defaults also update the Quick Start session settings. A private button sends its configured text only to the member who clicks it. Reward buttons credit the member's Economy wallet, enforce a per-member cooldown for that announcement button, and record the reward in the economy transaction history.

Quick Start sessions have a green **💵 Check in** button that records one check-in per member and awards the configured reward once per session. Check-in works whether or not a game link is configured; a separate URL button remains available when a link is set. The session footer shows the check-in count, most recent check-in time in Eastern time, and session announcement time. Set `/session configure reward-amount:<amount>` to change the default reward for future sessions; `0` disables the reward but keeps check-ins available. The session title is optional; use `/session configure remove-title:true` to remove it. Management can also edit every Quick Start default from `/panel-editor` → **Quick Start Session Defaults**; a blank title removes it, and blank image/link/description/footer fields clear their previous values. Titles are shown without the automatic `🎙️ GV GR` prefix. **Edit Custom Actions** adds buttons using the same `label|emoji|style|action` syntax as Custom Panels, including a `checkin` action that records one check-in per member and privately confirms repeated attempts. The same custom actions can be set with `/session configure custom-actions:<actions>`; blank input removes the saved custom buttons. Management can set `/session players count:<number>` at any time during a session to edit the displayed in-game player count, including unregistered players. This count is a manual display and is not read from the game server.

The announcement manager's **Session Started** template uses the current `/session configure` Quick Start defaults for its title, description, image, color, footer, join button, and optional game link/reward. These defaults are copied into a draft when the template is selected; later configuration changes apply to new drafts.

For the economy, management runs `/economy configure channel:<text-channel>` to set the player panel. Set `maximum-bet` to control the Arcade wager limit, `victory-channel` for player-shared game results, and `purchase-log-channel` for completed shop purchases. Purchase logs include the buyer's mention, username, avatar, product, quantity, total, optional fulfillment-role mention, and pending/fulfilled status. Staff with the configured Economy Management role can mark an order fulfilled once it has been delivered; this updates the log's status and color. Set `fulfillment-role` with `/economy item-add` or `item-edit` to notify the staff role responsible for delivering an item; staff can also DM the buyer, grant wallet money with an audit reason, or grant a role (the bot needs Manage Roles and a higher role). The seeded review products are **Town Job Pay Review** and **Vehicle Restriction Appeal**; they offer staff review rather than promising a specific outcome. Use `/economy panel` to publish or refresh the player controls. `/management-dashboard` opens the existing staff dashboard; its Economy section manages products, rewards, game settings, automatic and manual cash drops, salary status, balance changes, and recent drop, purchase, transaction, and audit history. Shop products can also be created, edited, enabled/disabled, and removed with `/economy item-add`, `item-edit`, `item-toggle`, and `item-remove`; staff can set or remove product images from the dashboard or item commands.

Players can use the Economy Panel or `/economy` commands to view wallets, deposit/withdraw, transfer credits, claim daily rewards, browse product details and images, buy shop products, review inventory/history/transactions, and rank the leaderboard by total wealth, wallet, bank, or lifetime earnings. The Games Arcade shows each game as an in-panel button; Mines uses a clickable 4×4 button board with cash-out controls inside its panel. Blackjack pays 3:2 for a natural, 1:1 for a regular win, and returns the wager on a push. Coin Flip wins pay 2x; American Roulette red/black pay 2x and zero pays 36x; Chicken Road increases its displayed cash-out multiplier with each safe step. Mines lets players reveal a 4×4 field and cash out before hitting a mine; Lucky Draw is an abstract six-token risk game where one hidden hazard ends the round; Risk Roll is a fictional, nonviolent risk-and-reward game. Shared results use green win, red loss, or blue tie panels. Bets are taken from the wallet and capped by management-configured game settings. Game sessions, claims, shop stock, cooldowns, balances, and transaction history are stored in SQLite and survive bot restarts.

Message deletion audit entries include cached message text and attachment links when available. To capture message text reliably, set `ENABLE_MESSAGE_CONTENT_INTENT=true` in the bot environment and enable the privileged **Message Content Intent** in the Discord Developer Portal. It is opt-in in code so a missing Developer Portal setting does not prevent the bot from starting; without it, logs clearly state that text was not captured.

Automatic cash drops run every 15 minutes when enabled and a drop channel is configured. Each drop has a configured per-player amount, claimant limit, and expiry; each player can claim a given drop only once. The next due time and pending posts are persisted so a restart or temporary channel failure does not silently lose a drop. Existing wallet balances are not reset by economy schema upgrades. Town Jobs salaries remain configurable with `/salary add`, `set`, `remove`, `toggle`, `policy`, `pause`, `resume`, and `history`; payment schedules are persisted and scanned on startup and by the recurring worker.

After first setup, a configured Owner or Co-Owner can update channels and role groups using `/staffconfig channel` and `/staffconfig role`. These overrides are saved in SQLite. The initial Owner role still needs to be set in `config.js` so someone can run that command.

The Forms Manager also opens a dedicated **Testing Panel Builder** for private, one-question-at-a-time A/B/C/D tests. Questions use button answers and automatically grade against the answer selected in the editor. The builder supports optional titles, checkbox-controlled dividers, customizable choices, title/description/question image URLs, a pass role, separate pass/fail messages, and reusable button links. Set a results channel and add at least one question before enabling. **Preview Test** runs privately without granting roles or recording/submitting a result.

## 3. Enable Intents and Invite the Bot

In the Developer Portal, open **Bot → Privileged Gateway Intents** and enable **Server Members Intent** and **Presence Intent**. These are used for staff role checks and the online-staff count.

Invite the bot from **OAuth2 → URL Generator**. Select the `bot` and `applications.commands` scopes, then grant these bot permissions:

- View Channels, Send Messages, Embed Links, and Read Message History
- Manage Roles for Town Jobs reaction-role assignment; the bot's highest role must be above the configured job roles
- View Audit Log, for identifying who deleted a message
- Kick Members, Ban Members, and Moderate Members, for `/mod kick`, `/mod ban`, and `/mod timeout`

The equivalent least-privilege permissions integer is `1099780148358`. An invite URL can be formed as:

```text
https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&permissions=1099780148358&scope=bot%20applications.commands
```

Replace `YOUR_APPLICATION_ID`, open the URL, choose your server, and authorize. The bot's highest server role must be above the members it needs to moderate. If you do not want moderation commands, omit those three moderation permissions. The bot logs deleted-message metadata, not message contents.

If slash commands appear under **Integrations** but the bot is missing from the server's member list, the application may have been installed for commands without adding its bot user. In **Developer Portal → Installation**, enable **Guild Install** and include both `bot` and `applications.commands` scopes, then authorize the bot for the server. Make sure the actual link destination uses your numeric application ID, not the `YOUR_APPLICATION_ID` placeholder. Seeing commands alone does not confirm that the bot user joined. If the bot later disappears, check the server Audit Log for a bot removal; the runtime also logs when it joins or loses access to a server.

## 4. Install and Start

From the workspace root in the Codespaces terminal:

```sh
npm install
npm start
```

Keep the Codespace running while you want the bot online. On startup the bot creates/opens `database.sqlite` and registers its slash commands in the configured `SERVER_ID`. Stop it with `Ctrl+C`. The SQLite file is ignored by Git; back it up if the workspace may be deleted or rebuilt.

Run the automated tests with:

```sh
npm test
```

### Railway Deployment (24/7)

Create one Railway service from this repository and run it as a long-lived worker. Use `npm ci` to install dependencies and `npm start` as the start command. When Railway provides `PORT`, the bot serves `/health`, the TikTok OAuth callback, and public app information at `/`, `/terms-of-service`, and `/privacy-policy`. Reuse this service's public domain for TikTok setup; do not create another service just for these pages. A public Railway domain is needed only if you enable TikTok OAuth. Set these service variables in Railway (do not commit secrets):

- `DISCORD_TOKEN`
- `DISCORD_CLIENT_ID`
- `DATABASE_PATH=/data/database.sqlite`
- `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` (optional; required for Twitch live/VOD monitoring)

Attach a Railway volume mounted at `/data` so the SQLite database survives redeploys. Keep exactly one replica; SQLite is local to that volume and this bot is not designed for multiple concurrent replicas. Set the service restart policy to keep the worker running (choose **Always** if Railway offers that option).

For a private testing setup, use the app's **Sandbox** mode in TikTok for Developers. Configure the **Login Kit** and **TikTok API** products and request only `user.info.basic` and `video.list`. Use the existing service domain for the Web platform and callback. The app information URLs are `https://<your-existing-domain>/`, `https://<your-existing-domain>/terms-of-service`, and `https://<your-existing-domain>/privacy-policy`; register the exact redirect URI `https://<your-existing-domain>/tiktok/oauth/callback`. Add the TikTok account as a Sandbox target user before authorizing it. Sandbox is for testing and does not grant production approval.

To enable authorized TikTok upload detection in production:

1. Sign in at [TikTok for Developers](https://developers.tiktok.com/), open **Manage apps**, and choose **Connect an app**. Add the **Login Kit** and **TikTok API** products to the app.
2. In the app's scopes, request `user.info.basic` and `video.list`. TikTok requires the app/products and scopes to be approved before public video access works.
3. Add a public Railway domain. In the app's Login Kit settings, register this exact redirect URI: `https://<your-railway-domain>/tiktok/oauth/callback`. Replace the placeholder with your real Railway domain; it must match exactly.
4. In the app's **Credentials** section, copy **Client key** and **Client secret**. Use those—not the separate App ID—as the TikTok credentials.
5. Add these variables to the Railway service:
   - `TIKTOK_CLIENT_KEY` — the TikTok app's Client key.
   - `TIKTOK_CLIENT_SECRET` — the TikTok app's Client secret.
   - `TIKTOK_REDIRECT_URI` — the exact HTTPS callback URI from step 3.
   - `TIKTOK_TOKEN_ENCRYPTION_KEY` — generate a base64-encoded 32-byte key locally with `openssl rand -base64 32`. Keep it private and unchanged; changing it requires TikTok accounts to reconnect.
6. Redeploy. In Discord, run `/social list` to find the TikTok channel key, then `/social connect-tiktok channel-key:<key>`. Follow the private authorization link and approve the TikTok account that owns the configured channel.

The bot stores refreshed OAuth tokens encrypted in the persistent database. Never paste the Client secret, encryption key, or tokens into Discord or commit them. The official Display API supplies recent public videos; TikTok's documented API does not include LIVE detection, so LIVE remains best-effort through the public-page check/manual post action.

For Twitch, register an app in the [Twitch Developer Console](https://dev.twitch.tv/console/apps) and add its Client ID and Client Secret as `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in Railway. The bot obtains and caches an app access token itself; public stream and archive checks do not require the broadcaster to authorize a Twitch account or a public callback domain. Add the channel from `/social` or `/social add` with its `https://www.twitch.tv/<channel>` URL. The worker checks for LIVE streams and the newest archive every 30 seconds. This uses polling, not Twitch EventSub webhooks.

In the Discord Developer Portal, enable **Server Members Intent** and **Presence Intent** under **Bot → Privileged Gateway Intents**, then restart/redeploy. Server Members is used for role checks and salary eligibility; Presence is used for the online-staff count. If logs say **Used disallowed intents**, one or both toggles are still off or the bot was not restarted after enabling them. On a successful deploy, logs should show the bot connected and slash commands registered. Keep the Railway deployment logs open for any missing-variable, login, or database-path errors.

For Economy Stage 2, add roles to the Town Jobs panel first, then use `/salary add role:<role> amount:<amount>` to make them salary-eligible. `/salary policy mode:highest|combined` controls multiple-role payouts; `/salary pause` and `/salary resume` control automatic payments; `/salary history` shows recent payouts. Salary schedules are checked on startup and by the existing 15-minute worker loop; a new eligible player starts with a 30-minute wait, and late/restarted workers do not receive catch-up payments.

Salary management can also use `/salary set` to change a configured amount, `/salary toggle` to enable or disable one role, `/salary list` to inspect eligibility, and `/salary remove` to remove a role.

### Staff Reminders

- Clock times are stored in UTC and Discord displays them in each user's local timezone. A 4:28 to 4:30 shift is 2 minutes and earns no completed-hour point.
- Unfinished daily RP reports are reminded in the staff activity channel 20 minutes after checkout. The reminder button opens a private rating/report flow; submitting the report removes its reminder. Checkout and hourly points are saved even if a report is not completed.
- The existing forgotten-checkout reminder begins after `SHIFT_REMINDER_HOURS` (6 hours by default) and offers **Still Working** or **End My Shift**. It does not automatically punish staff.
- Weekly-goal reminders are optional and off by default. Set `WEEKLY_GOAL_REMINDER_ENABLED: true` in `config.js` to enable them. `WEEKLY_GOAL_REMINDER_DAY_UTC` and `WEEKLY_GOAL_REMINDER_HOUR_UTC` control when they run (Sunday at 18:00 UTC by default). Each staff member is reminded at most once per week.
- The Owner Dashboard has an audited **Enable/Disable Delete Logs** button. Deletion logs contain the message author, channel, and time; message contents and the deleting person's identity are not recorded.

## 5. Test the Clock System

1. Confirm that `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `SERVER_ID`, and at least one staff role ID are set.
2. Start the bot with `npm start` and wait for the successful login and command-registration messages.
3. A configured management member runs `/staff-panel`. The panel is posted in the configured staff activity channel; running the command again refreshes that panel.
4. A staff member clicks **CLOCK IN**. The private confirmation shows the start time. Clicking it again reports that the member is already on duty.
5. Click **STATUS** to see all current shifts and durations. Click **MY ACTIVITY** for private hours, shifts, average length, sessions, events, moderation actions, and weekly/monthly hours.
6. Click **CLOCK OUT**. The private confirmation shows the shift length and start/end times. Clicking it again reports there is no active shift.
7. Restart the bot and verify the completed shift remains in **MY ACTIVITY**. An active shift also remains active across a restart and can still be clocked out.

## Commands

### Player and Staff Commands

- `/leaderboard period:weekly|monthly|alltime` shows staff hours.
- `/staff-center` opens the private staff center. `/session start`, `/session end`, and `/session status` manage/view roleplay sessions; members join through the announcement button.
- `/report` opens the player report form. Players can use `/ticket mine` and `/ticket pay` or pay with the button on a public citation; `/vehicle mine` shows active vehicle registrations.
- `/applications status` shows private certification status. Police/Management can use `/applications verify member:<member>`.
- `/member-count` posts a public panel with the current server member count.
- `/social` manages YouTube, TikTok, and Twitch update channels. Management can add channel/profile URLs, optional profile images, and destination Discord channels, manually post an update, open separate platform Panel Editors, and remove configured channels. Checks run every 30 seconds. With `YOUTUBE_API_KEY`, YouTube upload discovery checks the channel's uploads playlist every 60 seconds and falls back to the public Atom feed if the API is unavailable; this can reduce feed-related delays, but YouTube may not expose an upload immediately. A stream that changes from a video to LIVE gets a separate LIVE panel. Social posts use the same Components V2 layout: large post title beside a small creator avatar, divider, `GV GR New Video · channel` (or LIVE) status and thumbnail, divider, one stats/like-support section, divider, then buttons inside the panel. YouTube and TikTok use red accents; Twitch uses purple. Each platform's Panel Editor lists shared variables with sample values; YouTube LIVE uses a green like button and a 10-like meter that marks when its goal is reached, while Twitch keeps its purple support meter. Set `YOUTUBE_API_KEY` for upload discovery and YouTube live/view/like/subscriber counts; counts can still be unavailable when YouTube does not provide them or the API key is missing/invalid. YouTube videos and LIVE panels, TikTok videos, and Twitch videos/streams support one in-bot like per member and can award the configured wallet reward once. Each platform's Panel Editor lets management choose that panel's like emoji, add an optional button label (leave blank for emoji-only), and edit its thank-you reply. The shared reward defaults to $150. These are in-bot likes, not likes submitted to the streaming platforms. Each YouTube panel refreshes its YouTube counters once, one hour after posting, even if a newer upload appears first. With TikTok OAuth configured, the official Display API checks the authorized account's recent public videos; without OAuth, the public-page scraper remains best-effort. TikTok LIVE is still best-effort because the documented Display API has no LIVE endpoint. Twitch checks LIVE before archives and records an existing archive as the baseline on the first offline check, so adding a channel does not announce an old VOD.
- `/video-report channel-key:<key> [video-url:<url>]` posts a dedicated YouTube Video Report to the destination configured for that YouTube channel. It uses the latest upload by default; the optional secure YouTube video URL selects a specific video. `/panel-editor` includes a Video Report template with editable title, small channel/video title text, thumbnail, current viewer/like/subscriber counts, and an editable accent HEX color. Video Reports show stats only, without the GV GR rating meter or rating button. The YouTube Social Update editor also lets management choose the green YouTube LIVE meter or the regular post meter; this changes future LIVE updates only. YouTube counts require `YOUTUBE_API_KEY`.
- `/economy wallet`, `/economy work`, `/economy daily`, banking, shop, inventory, history, transactions, and leaderboard provide virtual-economy features. Player transfers require private confirmation. `/game blackjack|coinflip|roulette|chicken|dice|scratch|slots|mines|lucky-draw` opens the same games as the Economy Panel.
- **Delivery Rush**, Blackjack, Coin Flip, Roulette, and Chicken Road use the shared Economy wallet and transaction ledger. Automatic cash drops post to the configured channel and record claims in the ledger.

### Management Commands (listed last)

- `/staff-panel`, `/management-dashboard`, and `/owner-dashboard` open or publish staff/owner controls. The Management Dashboard includes staff activity, economy, vehicle, forms, applications, panel, Town Jobs, and Police administration.
- `/panel-editor` customizes panels and opens the custom panel builder. It edits the public Police Dashboard and citation display; citation driver, officer, fine, reason, status, and deadline remain fixed. Premade panels can add a role-gated action, and the editable **Role Gate Denied** panel controls the private denial message.
- `/police-dashboard [channel:<channel>]` is management-only and posts or refreshes the public Police Dashboard; Police can use its authorized controls and private results stay private. Configure Police roles with `/staffconfig role group:Police action:Add`; set the public citation channel with `/staffconfig channel` → **Public citation tickets**.
- `/ticket issue`, `/ticket list`, and `/ticket cancel` manage citations. `/ticket delete ticket-id:<id>` deletes a paid or void ticket; void an open ticket first. A paid ticket is automatically deleted after 24 hours, but its Economy transaction remains in the ledger.
- `/applications panel` publishes ATSV or Driver License Verification panels; `/applications retry-policy cooldown-minutes:<minutes>` configures ATSV retakes.
- `/vehicle panel` publishes the registration panel. Management can search, review, update, revoke, set expiration, and inspect registration history.
- `/forms builder`, `/forms list`, and `/forms edit` manage reusable forms and built-in form labels/questions. The form linker can target known Town Jobs or Custom Panel buttons, or another supported component's exact custom ID.
- `/townjobs configure`, `/townjobs add`, `/townjobs edit`, `/townjobs remove`, `/townjobs list`, and `/townjobs panel` manage the Town Jobs role panel.
- `/economy configure` and `/economy panel` manage the public Economy panel; `/insurance configure amount:<Dollars>` sets the initial and 48-hour vehicle insurance fee. Staff product/balance commands and the Jobs & Payroll view provide economy administration. Configure `victory-channel` to enable optional public game results.
- `/salary add`, `/salary set`, `/salary remove`, `/salary toggle`, `/salary list`, `/salary policy`, `/salary pause`, `/salary resume`, and `/salary history` manage Town Jobs salaries.
- `/event create`, `/event list`, and `/event cancel` manage scheduled events. Give event times in ISO 8601 with an explicit timezone.
- `/staffwarn`, `/staffnotes add`, `/staffnotes view`, `/staffhistory`, `/staffannounce`, `/staffconfig channel`, and `/staffconfig role` manage staff records, announcements, channels, and roles. `/mod warn`, `/mod kick`, `/mod ban`, and `/mod timeout` manage moderation.
- `/clear-bot-messages channel:<channel> amount:<number>` clears recent bot messages. The legacy blacklist record/appeal workflow has been retired; existing data is retained.

Management-only commands are sent last in slash-command registration. Discord may independently alphabetize commands in its picker, so the final display order is controlled by Discord.

## Project Files

- `config.js`: Server ID, configurable staff/police/management/owner role IDs, channel IDs, and embed colors.
- `src/commands/applications.js` and `src/commands/customPanels.js`: application certification workflows and safe custom panel builder.
- `.env.example`: Required Discord settings plus optional YouTube/TikTok API variables; copy it to `.env` for local setup.
- `src/index.js`: Bot startup, slash-command registration, event routing, and clean shutdown.
- `src/commands/definitions.js`: Slash-command definitions registered in your server.
- `src/commands/clock.js`: Staff panel, clock buttons, status, activity, and leaderboard.
- `src/commands/staff.js`: Warnings, private notes/history, announcements, and owner configuration.
- `src/commands/operations.js`: RP sessions and scheduled events.
- `src/commands/vehicles.js`: Vehicle applications, staff review, and registration management.
- `src/commands/forms.js`: Management dashboard and persistent question-label/placeholder editor for existing built-in forms.
- `src/commands/universalForms.js`: Reusable form creation, question management, component selection/manual button linking, paginated submissions, review permissions, and submission history.
- `src/commands/townJobs.js`: Configurable Town Jobs panel, per-job availability/cooldowns, activity review, and shared job-role catalog.
- `src/commands/economy.js`: Persistent economy accounts, banking, shop, cash drops, player/staff interactions, history, and panel.
- `src/commands/tickets.js`: Police-authorized citations, atomic wallet payments, one-day paid-ticket retention, and the management-published public Police Dashboard with private controls.
- `src/services/economyGames.js`: Persisted Blackjack, Coin Flip, Roulette, Chicken Road, Mines, and Lucky Draw wager/payout state machines.
- `src/events/memberJoin.js`: Configured welcome embed and join/rules links.
- `src/commands/salaries.js` and `src/services/economySalaries.js`: Town Jobs salary configuration, persistent due schedules, and automated payments.
- `src/commands/safety.js`: Player reports and moderation commands.
- `src/buttons/index.js`: Dispatches panel, session, and report buttons.
- `src/events/messageDelete.js`: Logs message author, channel, and time when deletion logging is enabled.
- `src/services/clock.js`: Transactional SQLite clock-in/clock-out logic.
- `src/services/activity.js`: Shift summaries and leaderboard calculations.
- `src/database/index.js`: Creates the SQLite tables and indexes at startup.
- `src/utils/discord.js` and `src/utils/format.js`: Shared Discord, permission, timestamp, and duration helpers.
- `test/`: Automated tests for shift persistence and activity calculations.
- `database.sqlite`: Initialized local SQLite database; the bot reapplies its schema on startup. It contains the server's records and is not committed to Git.
