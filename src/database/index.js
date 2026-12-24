const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const Database = require('better-sqlite3');
const config = require('../../config');

function createDatabase(databasePath = config.DATABASE_PATH) {
  const resolvedPath = path.resolve(databasePath);
  const db = new Database(resolvedPath);

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff (
      user_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      role_name TEXT NOT NULL,
      first_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES staff(user_id),
      username TEXT NOT NULL,
      role_name TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_seconds INTEGER,
      reward_amount INTEGER NOT NULL DEFAULT 0 CHECK(reward_amount >= 0),
      display_player_count INTEGER CHECK(display_player_count IS NULL OR display_player_count >= 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_active_shift_per_staff
      ON shifts(user_id) WHERE status = 'active';

    CREATE INDEX IF NOT EXISTS shifts_user_started
      ON shifts(user_id, started_at);

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      host_id TEXT NOT NULL,
      host_name TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_seconds INTEGER,
      panel_config_json TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed'))
    );

    CREATE TABLE IF NOT EXISTS session_participants (
      session_id INTEGER NOT NULL REFERENCES sessions(id),
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (session_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS session_reward_claims (
      session_id INTEGER NOT NULL REFERENCES sessions(id),
      user_id TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0),
      claimed_at TEXT NOT NULL,
      PRIMARY KEY (session_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS session_checkins (
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      checked_in_at TEXT NOT NULL,
      PRIMARY KEY (session_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      host_id TEXT NOT NULL,
      host_name TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled', 'cancelled', 'completed')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS giveaways (
      giveaway_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT,
      prize TEXT NOT NULL,
      winner_count INTEGER NOT NULL CHECK(winner_count > 0),
      role_id TEXT,
      entry_limit INTEGER NOT NULL DEFAULT 0 CHECK(entry_limit >= 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'ended', 'cancelled')),
      ends_at TEXT NOT NULL,
      winners_json TEXT NOT NULL DEFAULT '[]',
      ended_message_updated_at TEXT,
      ended_message_status TEXT NOT NULL DEFAULT 'pending'
        CHECK(ended_message_status IN ('pending', 'updated', 'missing')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      reward_type TEXT NOT NULL DEFAULT 'text' CHECK(reward_type IN ('text', 'role', 'money', 'both')),
      reward_role_id TEXT,
      reward_amount INTEGER NOT NULL DEFAULT 0 CHECK(reward_amount >= 0)
    );

    CREATE TABLE IF NOT EXISTS giveaway_entries (
      giveaway_id TEXT NOT NULL REFERENCES giveaways(giveaway_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      entered_at TEXT NOT NULL,
      PRIMARY KEY(giveaway_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS giveaway_entries_giveaway
      ON giveaway_entries(giveaway_id);

    CREATE TABLE IF NOT EXISTS giveaway_awards (
      giveaway_id TEXT NOT NULL REFERENCES giveaways(giveaway_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      award_type TEXT NOT NULL CHECK(award_type IN ('role', 'money')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'failed')),
      notification_status TEXT NOT NULL DEFAULT 'pending' CHECK(notification_status IN ('pending', 'sent', 'failed')),
      notification_error TEXT,
      error TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (giveaway_id, user_id, award_type)
    );

    CREATE TABLE IF NOT EXISTS giveaway_winner_history (
      giveaway_id TEXT NOT NULL REFERENCES giveaways(giveaway_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      selected_at TEXT NOT NULL,
      PRIMARY KEY (giveaway_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      moderator_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      warning_number INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id TEXT NOT NULL,
      reporter_name TEXT NOT NULL,
      reported_player TEXT NOT NULL,
      reason TEXT NOT NULL,
      description TEXT NOT NULL,
      evidence TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'reviewing', 'resolved', 'rejected')),
      reviewer_id TEXT,
      channel_id TEXT,
      message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moderation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      staff_id TEXT NOT NULL,
      staff_name TEXT NOT NULL,
      target_id TEXT,
      target_name TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announcement_drafts (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      data_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft', 'publishing', 'published', 'failed', 'cancelled', 'expired')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT
    );

    CREATE INDEX IF NOT EXISTS announcement_drafts_expiry
      ON announcement_drafts(status, expires_at);

    CREATE TABLE IF NOT EXISTS announcement_button_claims (
      announcement_id TEXT NOT NULL REFERENCES announcement_drafts(id) ON DELETE CASCADE,
      button_index INTEGER NOT NULL CHECK(button_index >= 0),
      user_id TEXT NOT NULL,
      claimed_at TEXT NOT NULL,
      PRIMARY KEY (announcement_id, button_index, user_id)
    );

    CREATE INDEX IF NOT EXISTS announcement_button_claims_user
      ON announcement_button_claims(user_id, claimed_at DESC);

    CREATE TABLE IF NOT EXISTS vehicle_application_drafts (
      id TEXT PRIMARY KEY,
      applicant_id TEXT NOT NULL,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS vehicle_application_drafts_expiry
      ON vehicle_application_drafts(expires_at);

    CREATE TABLE IF NOT EXISTS vehicle_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      applicant_id TEXT NOT NULL,
      roblox_username TEXT NOT NULL,
      make_model TEXT NOT NULL,
      plate TEXT NOT NULL,
      plate_normalized TEXT NOT NULL,
      plate_key TEXT NOT NULL,
      registration_state TEXT NOT NULL,
      color TEXT NOT NULL,
      trim TEXT NOT NULL DEFAULT '',
      vehicle_year INTEGER NOT NULL,
      image_url TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'denied', 'revoked', 'expired')),
      created_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewer_id TEXT,
      decision_reason TEXT,
      registration_code TEXT UNIQUE,
      expires_at TEXT,
      review_channel_id TEXT,
      review_message_id TEXT,
      media_channel_id TEXT,
      media_message_id TEXT,
      media_published_at TEXT,
      owner_deleted_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_vehicle_per_applicant
      ON vehicle_applications(applicant_id) WHERE status = 'pending';

    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_or_active_vehicle_plate
      ON vehicle_applications(plate_key) WHERE status IN ('pending', 'approved');

    CREATE INDEX IF NOT EXISTS vehicle_applications_applicant_status
      ON vehicle_applications(applicant_id, status, created_at);

    CREATE TABLE IF NOT EXISTS vehicle_registration_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL REFERENCES vehicle_applications(id),
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS vehicle_registration_history_application
      ON vehicle_registration_history(application_id, created_at);

    CREATE TABLE IF NOT EXISTS temporary_admin_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      applicant_id TEXT NOT NULL,
      applicant_name TEXT NOT NULL,
      application_title TEXT NOT NULL,
      application_description TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      requested_role_id TEXT NOT NULL,
      duration_hours INTEGER NOT NULL CHECK(duration_hours BETWEEN 1 AND 8760),
      status TEXT NOT NULL CHECK(status IN ('pending', 'approving', 'approved', 'expiring', 'denied', 'expired')),
      created_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewer_id TEXT,
      decision_reason TEXT,
      expires_at TEXT,
      review_channel_id TEXT,
      review_message_id TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_temporary_admin_application_per_applicant
      ON temporary_admin_applications(applicant_id) WHERE status IN ('pending', 'approving', 'approved', 'expiring');

    CREATE INDEX IF NOT EXISTS temporary_admin_applications_history
      ON temporary_admin_applications(applicant_id, created_at);

    CREATE TABLE IF NOT EXISTS temporary_admin_application_drafts (
      id TEXT PRIMARY KEY,
      applicant_id TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS temporary_admin_application_drafts_expiry
      ON temporary_admin_application_drafts(expires_at);

    CREATE TABLE IF NOT EXISTS temporary_admin_application_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL REFERENCES temporary_admin_applications(id),
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS temporary_admin_application_history_application
      ON temporary_admin_application_history(application_id, created_at);

    CREATE TABLE IF NOT EXISTS economy_accounts (
      user_id TEXT PRIMARY KEY,
      wallet_balance INTEGER NOT NULL DEFAULT 0 CHECK(wallet_balance >= 0),
      bank_balance INTEGER NOT NULL DEFAULT 0 CHECK(bank_balance >= 0),
      lifetime_earnings INTEGER NOT NULL DEFAULT 0 CHECK(lifetime_earnings >= 0),
      total_spent INTEGER NOT NULL DEFAULT 0 CHECK(total_spent >= 0),
      total_transferred INTEGER NOT NULL DEFAULT 0 CHECK(total_transferred >= 0),
      created_at TEXT NOT NULL,
      last_work_at TEXT,
      last_daily_reward_at TEXT
    );

    CREATE TABLE IF NOT EXISTS economy_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      related_user_id TEXT,
      type TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0),
      wallet_after INTEGER NOT NULL CHECK(wallet_after >= 0),
      bank_after INTEGER NOT NULL DEFAULT 0 CHECK(bank_after >= 0),
      created_at TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      idempotency_key TEXT,
      job_role_id TEXT
    );

    CREATE INDEX IF NOT EXISTS economy_transactions_user_created
      ON economy_transactions(user_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS economy_transactions_type_created
      ON economy_transactions(type, created_at DESC);

    CREATE TABLE IF NOT EXISTS economy_transfer_confirmations (
      confirmation_id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      recipient_id TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0),
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'cancelled', 'expired')),
      creation_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS economy_transfer_confirmations_sender
      ON economy_transfer_confirmations(sender_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS tickets (
      ticket_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      issuer_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      fine_amount INTEGER NOT NULL CHECK(fine_amount > 0),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'paid', 'void')),
      created_at TEXT NOT NULL,
      due_at TEXT,
      overdue_at TEXT,
      public_channel_id TEXT,
      public_message_id TEXT,
      paid_at TEXT,
      paid_by TEXT,
      voided_at TEXT,
      voided_by TEXT,
      void_reason TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS tickets_user_status
      ON tickets(user_id, status, created_at DESC);

    CREATE INDEX IF NOT EXISTS tickets_guild_status
      ON tickets(guild_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS ticket_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(ticket_id),
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ticket_events_ticket
      ON ticket_events(ticket_id, event_id DESC);

    CREATE TABLE IF NOT EXISTS support_tickets (
      ticket_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      channel_id TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
      created_at TEXT NOT NULL,
      closed_at TEXT,
      closed_by TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS support_tickets_one_open_per_member
      ON support_tickets(guild_id, user_id) WHERE status = 'open';

    CREATE TABLE IF NOT EXISTS economy_shop_items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL CHECK(price >= 0),
      category TEXT NOT NULL DEFAULT 'General',
      stock INTEGER NOT NULL DEFAULT 0 CHECK(stock >= 0),
      image_url TEXT,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      purchase_limit INTEGER,
      fulfillment_role_id TEXT,
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS economy_shop_items_enabled
      ON economy_shop_items(enabled, category, price);

    CREATE TABLE IF NOT EXISTS economy_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      item_id TEXT NOT NULL REFERENCES economy_shop_items(id),
      item_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      purchased_at TEXT NOT NULL,
      UNIQUE(user_id, item_id)
    );

    CREATE TABLE IF NOT EXISTS economy_purchase_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      item_id TEXT NOT NULL REFERENCES economy_shop_items(id),
      item_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      price INTEGER NOT NULL CHECK(price >= 0),
      total_cost INTEGER NOT NULL CHECK(total_cost >= 0),
      fulfillment_role_id TEXT,
      fulfilled_at TEXT,
      fulfilled_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS economy_purchase_history_user_created
      ON economy_purchase_history(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS economy_job_salaries (
      role_id TEXT PRIMARY KEY,
      salary INTEGER NOT NULL CHECK(salary > 0),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS economy_job_salaries_enabled
      ON economy_job_salaries(enabled, role_id);

    CREATE TABLE IF NOT EXISTS economy_salary_schedules (
      user_id TEXT PRIMARY KEY REFERENCES economy_accounts(user_id),
      next_due_at TEXT NOT NULL,
      last_paid_at TEXT,
      last_role_ids_json TEXT NOT NULL DEFAULT '[]',
      last_policy TEXT NOT NULL DEFAULT 'highest' CHECK(last_policy IN ('highest', 'combined'))
    );

    CREATE INDEX IF NOT EXISTS economy_salary_schedules_due
      ON economy_salary_schedules(next_due_at);

    CREATE TABLE IF NOT EXISTS economy_delivery_games (
      game_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      scenario TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'completed', 'expired')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      route TEXT,
      result_type TEXT,
      reward INTEGER NOT NULL DEFAULT 0 CHECK(reward >= 0),
      resolved_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_active_delivery_game_per_player
      ON economy_delivery_games(user_id) WHERE status = 'active';

    CREATE INDEX IF NOT EXISTS economy_delivery_games_user_created
      ON economy_delivery_games(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS economy_delivery_cooldowns (
      user_id TEXT PRIMARY KEY REFERENCES economy_accounts(user_id),
      last_started_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS economy_cash_drops (
      drop_id TEXT PRIMARY KEY,
      schedule_key TEXT UNIQUE,
      channel_id TEXT NOT NULL,
      message_id TEXT,
      amount INTEGER NOT NULL CHECK(amount > 0),
      max_claims INTEGER NOT NULL CHECK(max_claims > 0),
      claim_count INTEGER NOT NULL DEFAULT 0 CHECK(claim_count >= 0),
      status TEXT NOT NULL CHECK(status IN ('pending', 'open', 'claimed', 'expired')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS economy_cash_drops_status_expiry
      ON economy_cash_drops(status, expires_at);

    CREATE TABLE IF NOT EXISTS economy_shop_purchase_confirmations (
      confirmation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      item_id TEXT NOT NULL REFERENCES economy_shop_items(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      quoted_price INTEGER NOT NULL CHECK(quoted_price > 0),
      status TEXT NOT NULL CHECK(status IN ('pending', 'confirmed', 'cancelled', 'expired')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS economy_shop_purchase_confirmations_user_status
      ON economy_shop_purchase_confirmations(user_id, status, expires_at);

    CREATE TABLE IF NOT EXISTS vehicle_insurance_memberships (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'past_due', 'cancelled')),
      fee INTEGER NOT NULL CHECK(fee > 0),
      paid_until TEXT NOT NULL,
      next_charge_at TEXT NOT NULL,
      extension_requested INTEGER NOT NULL DEFAULT 0 CHECK(extension_requested IN (0, 1)),
      due_notice_message_id TEXT,
      due_notice_sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      cancelled_at TEXT,
      PRIMARY KEY (guild_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS vehicle_insurance_due
      ON vehicle_insurance_memberships(status, next_charge_at);

    CREATE TABLE IF NOT EXISTS vehicle_insurance_extension_requests (
      request_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      billing_cycle_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'declined', 'stale')),
      requested_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by TEXT,
      review_channel_id TEXT,
      review_message_id TEXT,
      UNIQUE (guild_id, user_id, billing_cycle_at)
    );

    CREATE TABLE IF NOT EXISTS driver_license_requests (
      request_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      license_expires_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'active', 'declined', 'expired', 'revoked')),
      submitted_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by TEXT,
      review_channel_id TEXT,
      review_message_id TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS driver_license_one_pending
      ON driver_license_requests(guild_id, user_id) WHERE status = 'pending';

    CREATE TABLE IF NOT EXISTS economy_cash_drop_claims (
      drop_id TEXT NOT NULL REFERENCES economy_cash_drops(drop_id),
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      amount INTEGER NOT NULL CHECK(amount > 0),
      claimed_at TEXT NOT NULL,
      PRIMARY KEY (drop_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS economy_games (
      game_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      game_type TEXT NOT NULL CHECK(game_type IN ('blackjack', 'coinflip', 'roulette', 'chicken', 'dice', 'scratch', 'slots', 'mines', 'risk_roll', 'lucky_draw')),
      bet INTEGER NOT NULL CHECK(bet > 0),
      status TEXT NOT NULL CHECK(status IN ('active', 'won', 'lost', 'push', 'expired')),
      state_json TEXT NOT NULL DEFAULT '{}',
      payout INTEGER NOT NULL DEFAULT 0 CHECK(payout >= 0),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_active_economy_game_per_player
      ON economy_games(user_id) WHERE status = 'active';

    CREATE INDEX IF NOT EXISTS economy_games_user_created
      ON economy_games(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS blacklist_records (
      record_id TEXT PRIMARY KEY,
      roblox_username TEXT NOT NULL,
      roblox_user_id TEXT,
      discord_username TEXT NOT NULL,
      discord_user_id TEXT,
      reason TEXT NOT NULL,
      evidence TEXT NOT NULL DEFAULT '',
      duration_hours INTEGER,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'expired', 'removed')),
      staff_notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      updated_at TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT
    );

    CREATE INDEX IF NOT EXISTS blacklist_records_status_created
      ON blacklist_records(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS blacklist_records_roblox_id
      ON blacklist_records(roblox_user_id);
    CREATE INDEX IF NOT EXISTS blacklist_records_discord_id
      ON blacklist_records(discord_user_id);
    CREATE INDEX IF NOT EXISTS blacklist_records_roblox_name
      ON blacklist_records(roblox_username COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS blacklist_records_discord_name
      ON blacklist_records(discord_username COLLATE NOCASE);

    CREATE UNIQUE INDEX IF NOT EXISTS blacklist_active_roblox_id
      ON blacklist_records(roblox_user_id) WHERE status = 'active' AND roblox_user_id IS NOT NULL AND roblox_user_id != '';
    CREATE UNIQUE INDEX IF NOT EXISTS blacklist_active_discord_id
      ON blacklist_records(discord_user_id) WHERE status = 'active' AND discord_user_id IS NOT NULL AND discord_user_id != '';

    CREATE TABLE IF NOT EXISTS blacklist_appeals (
      appeal_id TEXT PRIMARY KEY,
      record_id TEXT REFERENCES blacklist_records(record_id),
      applicant_id TEXT NOT NULL,
      roblox_username TEXT NOT NULL,
      roblox_user_id TEXT NOT NULL DEFAULT '',
      discord_username TEXT NOT NULL,
      blacklist_record_id TEXT NOT NULL DEFAULT '',
      reconsideration_reason TEXT NOT NULL,
      incident_explanation TEXT NOT NULL,
      return_reason TEXT NOT NULL,
      evidence TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'denied', 'info_requested')),
      reviewer_id TEXT,
      decision_reason TEXT NOT NULL DEFAULT '',
      management_notes TEXT NOT NULL DEFAULT '',
      applicant_response TEXT NOT NULL DEFAULT '',
      submitted_at TEXT NOT NULL,
      reviewed_at TEXT,
      review_channel_id TEXT,
      review_message_id TEXT
    );

    CREATE INDEX IF NOT EXISTS blacklist_appeals_status_submitted
      ON blacklist_appeals(status, submitted_at DESC);
    CREATE INDEX IF NOT EXISTS blacklist_appeals_applicant
      ON blacklist_appeals(applicant_id, submitted_at DESC);
    CREATE INDEX IF NOT EXISTS blacklist_appeals_record
      ON blacklist_appeals(record_id, submitted_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS blacklist_one_open_appeal_per_applicant
      ON blacklist_appeals(record_id, applicant_id) WHERE status IN ('pending', 'info_requested');

    CREATE TABLE IF NOT EXISTS blacklist_form_drafts (
      draft_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      draft_type TEXT NOT NULL CHECK(draft_type IN ('blacklist', 'appeal', 'edit')),
      record_id TEXT,
      stage INTEGER NOT NULL DEFAULT 1,
      data_json TEXT NOT NULL DEFAULT '{}',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS blacklist_form_drafts_expiry
      ON blacklist_form_drafts(expires_at);

    CREATE TABLE IF NOT EXISTS blacklist_record_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id TEXT NOT NULL REFERENCES blacklist_records(record_id),
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      changes_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS blacklist_record_history_record
      ON blacklist_record_history(record_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS blacklist_appeal_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      appeal_id TEXT NOT NULL REFERENCES blacklist_appeals(appeal_id),
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS blacklist_appeal_history_appeal
      ON blacklist_appeal_history(appeal_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS panel_editor_configs (
      panel_key TEXT PRIMARY KEY,
      title TEXT,
      description TEXT,
      footer_text TEXT,
      author_text TEXT,
      color_hex TEXT,
      header_image_url TEXT,
      header_image_alt_text TEXT NOT NULL DEFAULT '',
      header_image_position TEXT NOT NULL DEFAULT 'top' CHECK(header_image_position IN ('top', 'bottom')),
      image_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(image_divider_enabled IN (0, 1)),
      title_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(title_divider_enabled IN (0, 1)),
      button_divider_enabled INTEGER CHECK(button_divider_enabled IN (0, 1)),
      button_position TEXT NOT NULL DEFAULT 'auto' CHECK(button_position IN ('auto', 'inside', 'outside')),
      fields_json TEXT NOT NULL DEFAULT '[]',
      button_labels_json TEXT NOT NULL DEFAULT '[]',
      business_info_template TEXT NOT NULL DEFAULT '',
      header_channel_id TEXT,
      header_message_id TEXT,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS panel_editor_drafts (
      draft_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      panel_key TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS panel_editor_checkpoints (
      panel_key TEXT PRIMARY KEY,
      config_json TEXT NOT NULL DEFAULT '{}',
      saved_by TEXT NOT NULL,
      saved_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS panel_editor_drafts_expiry
      ON panel_editor_drafts(expires_at);

    CREATE TABLE IF NOT EXISTS panel_edit_locks (
      scope TEXT NOT NULL,
      target_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (scope, target_id)
    );

    CREATE INDEX IF NOT EXISTS panel_edit_locks_expiry
      ON panel_edit_locks(expires_at);

    CREATE TABLE IF NOT EXISTS custom_panels (
      panel_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color_hex TEXT NOT NULL DEFAULT '#4388D1',
      footer_text TEXT NOT NULL DEFAULT '',
      image_url TEXT,
      image_mode TEXT NOT NULL DEFAULT 'standard' CHECK(image_mode IN ('standard', 'alt_text')),
      image_alt_text TEXT NOT NULL DEFAULT '',
      button_position TEXT NOT NULL DEFAULT 'outside' CHECK(button_position IN ('inside', 'outside')),
      divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(divider_enabled IN (0, 1)),
      image_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(image_divider_enabled IN (0, 1)),
      button_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(button_divider_enabled IN (0, 1)),
      channel_id TEXT,
      message_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    );

    CREATE INDEX IF NOT EXISTS custom_panels_guild_updated
      ON custom_panels(guild_id, archived_at, updated_at DESC);

    CREATE TABLE IF NOT EXISTS custom_panel_buttons (
      button_id TEXT PRIMARY KEY,
      panel_id TEXT NOT NULL REFERENCES custom_panels(panel_id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      label TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '',
      style TEXT NOT NULL DEFAULT 'primary' CHECK(style IN ('primary', 'secondary', 'success', 'danger')),
      action_type TEXT NOT NULL CHECK(action_type IN ('feature', 'form', 'panel')),
      action_value TEXT NOT NULL,
      UNIQUE(panel_id, position)
    );

    CREATE INDEX IF NOT EXISTS custom_panel_buttons_order
      ON custom_panel_buttons(panel_id, position);

    CREATE TABLE IF NOT EXISTS custom_panel_checkins (
      panel_id TEXT NOT NULL REFERENCES custom_panels(panel_id) ON DELETE CASCADE,
      action_id TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0),
      PRIMARY KEY (panel_id, action_id)
    );

    CREATE TABLE IF NOT EXISTS reaction_gate_attempts (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      emoji_key TEXT NOT NULL,
      last_attempt_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id, message_id, emoji_key)
    );

    CREATE TABLE IF NOT EXISTS panel_reaction_gate_actions (
      guild_id TEXT NOT NULL,
      panel_key TEXT NOT NULL,
      message_link TEXT NOT NULL,
      required_emoji TEXT NOT NULL,
      destination_panel_id TEXT NOT NULL,
      button_label TEXT NOT NULL,
      button_emoji TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, panel_key)
    );

    CREATE TABLE IF NOT EXISTS panel_role_gate_actions (
      guild_id TEXT NOT NULL,
      panel_key TEXT NOT NULL,
      role_id TEXT NOT NULL,
      action_token TEXT NOT NULL,
      button_label TEXT NOT NULL,
      button_emoji TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, panel_key)
    );

    CREATE TABLE IF NOT EXISTS businesses (
      business_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      industry TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      banner_url TEXT NOT NULL,
      logo_url TEXT NOT NULL DEFAULT '',
      banner_position TEXT NOT NULL DEFAULT 'top' CHECK(banner_position IN ('top', 'bottom')),
      employee_role_id TEXT NOT NULL DEFAULT '',
      custom_info TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'closed' CHECK(status IN ('open', 'closed')),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
      rating_style TEXT NOT NULL DEFAULT 'default' CHECK(rating_style IN ('default', 'buttons', 'dropdown')),
      worker_panel_id TEXT,
      shop_panel_id TEXT,
      public_channel_id TEXT,
      public_thread_id TEXT,
      public_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(guild_id, name_key)
    );
    CREATE INDEX IF NOT EXISTS businesses_owner_updated
      ON businesses(guild_id, owner_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS businesses_guild_status
      ON businesses(guild_id, status, name_key);

    CREATE TABLE IF NOT EXISTS business_worker_panels (
      business_id TEXT PRIMARY KEY REFERENCES businesses(business_id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      button_position TEXT NOT NULL DEFAULT 'inside'
        CHECK(button_position IN ('inside', 'outside')),
      buttons_json TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS business_open_announcements (
      message_id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS business_open_announcements_business
      ON business_open_announcements(business_id, created_at);

    CREATE TABLE IF NOT EXISTS business_open_requests (
      request_id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      guild_id TEXT NOT NULL,
      requester_id TEXT NOT NULL,
      session_name TEXT NOT NULL DEFAULT '',
      request_type TEXT NOT NULL DEFAULT 'open',
      review_channel_id TEXT NOT NULL,
      review_message_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'denied')),
      reviewed_by TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS business_open_requests_business
      ON business_open_requests(business_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS business_jobs (
      job_id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      salary INTEGER NOT NULL DEFAULT 0 CHECK(salary >= 0 AND salary <= 50000000000),
      slots INTEGER NOT NULL DEFAULT 1 CHECK(slots BETWEEN 1 AND 100),
      role_id TEXT NOT NULL DEFAULT '',
      application_questions TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(business_id, title)
    );
    CREATE INDEX IF NOT EXISTS business_jobs_available
      ON business_jobs(business_id, active, created_at);

    CREATE TABLE IF NOT EXISTS business_applications (
      application_id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES business_jobs(job_id),
      applicant_id TEXT NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
      reviewer_id TEXT,
      decision_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS business_applications_one_pending
      ON business_applications(business_id, job_id, applicant_id) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS business_applications_queue
      ON business_applications(business_id, status, created_at);
    CREATE INDEX IF NOT EXISTS business_applications_user
      ON business_applications(applicant_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS business_employees (
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      job_id TEXT NOT NULL REFERENCES business_jobs(job_id),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended', 'left')),
      joined_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(business_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS business_employees_active
      ON business_employees(business_id, status, joined_at);
    CREATE INDEX IF NOT EXISTS business_employees_user
      ON business_employees(user_id, status);

    CREATE TABLE IF NOT EXISTS business_ratings (
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(business_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS business_accounts (
      business_id TEXT PRIMARY KEY REFERENCES businesses(business_id) ON DELETE CASCADE,
      balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0 AND balance <= 50000000000),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS business_ledger (
      ledger_id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      related_user_id TEXT,
      type TEXT NOT NULL CHECK(type IN ('deposit', 'sale', 'payroll', 'refund')),
      amount INTEGER NOT NULL CHECK(amount > 0),
      balance_after INTEGER NOT NULL CHECK(balance_after >= 0 AND balance_after <= 50000000000),
      idempotency_key TEXT UNIQUE,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS business_ledger_history
      ON business_ledger(business_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS business_shop_items (
      item_id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL CHECK(price BETWEEN 1 AND 50000000000),
      stock INTEGER NOT NULL DEFAULT -1 CHECK(stock >= -1),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(business_id, name)
    );
    CREATE INDEX IF NOT EXISTS business_shop_items_active
      ON business_shop_items(business_id, active, name);

    CREATE TABLE IF NOT EXISTS business_shop_purchases (
      purchase_id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES business_shop_items(item_id),
      business_id TEXT NOT NULL REFERENCES businesses(business_id),
      buyer_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100),
      total INTEGER NOT NULL CHECK(total > 0),
      created_at TEXT NOT NULL,
      fulfilled_at TEXT,
      fulfilled_by TEXT,
      deleted_at TEXT,
      deleted_by TEXT,
      announcement_status TEXT NOT NULL DEFAULT 'none'
        CHECK(announcement_status IN ('none', 'publishing', 'published')),
      announcement_started_at TEXT,
      announcement_channel_id TEXT,
      announcement_message_id TEXT
    );
    CREATE INDEX IF NOT EXISTS business_shop_purchases_history
      ON business_shop_purchases(business_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS business_shop_purchase_notifications (
      purchase_id TEXT NOT NULL REFERENCES business_shop_purchases(purchase_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(purchase_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS business_custom_fields (
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      field_key TEXT NOT NULL,
      label TEXT NOT NULL,
      value TEXT NOT NULL,
      position INTEGER NOT NULL CHECK(position >= 0),
      PRIMARY KEY(business_id, field_key),
      UNIQUE(business_id, position)
    );

    CREATE TABLE IF NOT EXISTS business_panel_actions (
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 4),
      label TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '',
      style TEXT NOT NULL DEFAULT 'secondary' CHECK(style IN ('primary', 'secondary', 'success', 'danger')),
      action_type TEXT NOT NULL CHECK(action_type IN ('apply', 'worker', 'shop', 'contact', 'link')),
      action_value TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(business_id, position)
    );

    CREATE TABLE IF NOT EXISTS business_locks (
      lock_type TEXT NOT NULL CHECK(lock_type IN ('edit', 'publish')),
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      token TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(lock_type, business_id)
    );
    CREATE INDEX IF NOT EXISTS business_locks_expiry
      ON business_locks(expires_at);

    CREATE TABLE IF NOT EXISTS business_bankruptcy_locks (
      business_id TEXT PRIMARY KEY REFERENCES businesses(business_id) ON DELETE CASCADE,
      token TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS business_bankruptcy_locks_expiry
      ON business_bankruptcy_locks(expires_at);

    CREATE TABLE IF NOT EXISTS business_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS business_audit_history
      ON business_audit_log(business_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS social_channels (
      channel_key TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('youtube', 'tiktok', 'twitch')),
      channel_url TEXT NOT NULL,
      channel_name TEXT NOT NULL,
      author_avatar_url TEXT NOT NULL DEFAULT '',
      stream_ping_role_id TEXT NOT NULL DEFAULT '',
      video_ping_role_id TEXT NOT NULL DEFAULT '',
      destination_channel_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      last_content_id TEXT,
      last_content_url TEXT,
      last_checked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS social_channels_guild_enabled
      ON social_channels(guild_id, enabled, last_checked_at);

    CREATE TABLE IF NOT EXISTS social_update_history (
      guild_id TEXT NOT NULL,
      channel_key TEXT NOT NULL,
      content_id TEXT NOT NULL,
      content_url TEXT NOT NULL,
      content_key TEXT,
      content_json TEXT NOT NULL DEFAULT '{}',
      channel_id TEXT,
      message_id TEXT,
      refresh_at TEXT,
      refreshed_at TEXT,
      posted_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, channel_key, content_id)
    );

    CREATE TABLE IF NOT EXISTS social_likes (
      guild_id TEXT NOT NULL,
      content_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount >= 0),
      liked_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, content_key, user_id)
    );

    CREATE TABLE IF NOT EXISTS tiktok_oauth_states (
      state TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      channel_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tiktok_oauth_tokens (
      channel_key TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      open_id TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      access_token_encrypted TEXT NOT NULL,
      refresh_token_encrypted TEXT NOT NULL,
      access_expires_at TEXT NOT NULL,
      refresh_expires_at TEXT,
      authorized_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS panel_review_settings (
      guild_id TEXT NOT NULL,
      panel_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
      button_label TEXT NOT NULL DEFAULT 'Rate this panel',
      button_emoji TEXT NOT NULL DEFAULT '👍',
      filled_emoji TEXT NOT NULL DEFAULT '⭐',
      empty_emoji TEXT NOT NULL DEFAULT '☆',
      success_emoji TEXT NOT NULL DEFAULT '🏆',
      display_style TEXT NOT NULL DEFAULT 'stars' CHECK(display_style IN ('stars', 'bar')),
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, panel_key)
    );

    CREATE TABLE IF NOT EXISTS panel_review_votes (
      guild_id TEXT NOT NULL,
      target_type TEXT NOT NULL CHECK(target_type IN ('permanent', 'custom', 'session', 'giveaway')),
      target_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, target_type, target_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS custom_panel_dropdowns (
      panel_id TEXT PRIMARY KEY REFERENCES custom_panels(panel_id) ON DELETE CASCADE,
      placeholder TEXT NOT NULL,
      options_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_panel_versions (
      version_id TEXT PRIMARY KEY,
      panel_id TEXT NOT NULL REFERENCES custom_panels(panel_id),
      reason TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS custom_panel_versions_history
      ON custom_panel_versions(panel_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS universal_forms (
      form_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      destination_channel_id TEXT,
      review_role_ids_json TEXT NOT NULL DEFAULT '[]',
      grant_role_id TEXT,
      grant_certification_type TEXT CHECK(grant_certification_type IN ('atsv', 'driver_license')),
      confirmation_message TEXT NOT NULL DEFAULT '',
      acceptance_message TEXT NOT NULL DEFAULT '',
      workflow_type TEXT NOT NULL DEFAULT 'standard',
      passing_score INTEGER NOT NULL DEFAULT 7,
      retry_cooldown_minutes INTEGER NOT NULL DEFAULT 0 CHECK(retry_cooldown_minutes BETWEEN 0 AND 10080),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
      deleted_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS universal_forms_guild_updated
      ON universal_forms(guild_id, deleted_at, updated_at DESC);

    CREATE TABLE IF NOT EXISTS universal_form_questions (
      question_id TEXT PRIMARY KEY,
      form_id TEXT NOT NULL REFERENCES universal_forms(form_id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      label TEXT NOT NULL,
      answer_type TEXT NOT NULL CHECK(answer_type IN ('short', 'long', 'number', 'choice', 'dropdown', 'yes_no')),
      required INTEGER NOT NULL DEFAULT 1 CHECK(required IN (0, 1)),
      options_json TEXT NOT NULL DEFAULT '[]',
      correct_option INTEGER,
      description_text TEXT NOT NULL DEFAULT '',
      divider_after_title INTEGER NOT NULL DEFAULT 0 CHECK(divider_after_title IN (0, 1)),
      divider_after_description INTEGER NOT NULL DEFAULT 0 CHECK(divider_after_description IN (0, 1)),
      divider_after_options INTEGER NOT NULL DEFAULT 0 CHECK(divider_after_options IN (0, 1)),
      image_url TEXT NOT NULL DEFAULT '',
      image_position TEXT NOT NULL DEFAULT 'description' CHECK(image_position IN ('description', 'title', 'right')),
      image_section_enabled INTEGER NOT NULL DEFAULT 0 CHECK(image_section_enabled IN (0, 1)),
      image_section_text TEXT NOT NULL DEFAULT '',
      divider_after_image INTEGER NOT NULL DEFAULT 0 CHECK(divider_after_image IN (0, 1)),
      UNIQUE(form_id, position)
    );

    CREATE INDEX IF NOT EXISTS universal_form_questions_order
      ON universal_form_questions(form_id, position);

    CREATE TABLE IF NOT EXISTS universal_form_button_links (
      guild_id TEXT NOT NULL,
      component_id TEXT NOT NULL,
      form_id TEXT NOT NULL REFERENCES universal_forms(form_id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(guild_id, component_id)
    );

    CREATE INDEX IF NOT EXISTS universal_form_button_links_form
      ON universal_form_button_links(form_id);

    CREATE TABLE IF NOT EXISTS universal_form_drafts (
      draft_id TEXT PRIMARY KEY,
      form_id TEXT NOT NULL REFERENCES universal_forms(form_id),
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      page INTEGER NOT NULL DEFAULT 0,
      answers_json TEXT NOT NULL DEFAULT '[]',
      questions_json TEXT NOT NULL DEFAULT '[]',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS universal_form_drafts_expiry
      ON universal_form_drafts(expires_at);

    CREATE TABLE IF NOT EXISTS universal_form_submissions (
      submission_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL UNIQUE,
      form_id TEXT NOT NULL REFERENCES universal_forms(form_id),
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'reviewing', 'accepted', 'declined')),
      result_score INTEGER,
      result_status TEXT,
      reviewer_id TEXT,
      review_notes TEXT NOT NULL DEFAULT '',
      destination_channel_id TEXT,
      review_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS universal_form_submissions_form_created
      ON universal_form_submissions(form_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS universal_form_submissions_user_created
      ON universal_form_submissions(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS universal_form_submission_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id TEXT NOT NULL REFERENCES universal_form_submissions(submission_id),
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS universal_form_submission_history_submission
      ON universal_form_submission_history(submission_id, created_at);

    CREATE TABLE IF NOT EXISTS testing_panels (
      panel_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      title_divider INTEGER NOT NULL DEFAULT 0 CHECK(title_divider IN (0, 1)),
      description_divider INTEGER NOT NULL DEFAULT 0 CHECK(description_divider IN (0, 1)),
      title_image_url TEXT NOT NULL DEFAULT '',
      description_image_url TEXT NOT NULL DEFAULT '',
      passing_score INTEGER NOT NULL DEFAULT 1,
      results_channel_id TEXT,
      pass_role_id TEXT,
      confirmation_message TEXT NOT NULL DEFAULT '',
      pass_message TEXT NOT NULL DEFAULT '',
      fail_message TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
      deleted_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS testing_panel_questions (
      question_id TEXT PRIMARY KEY,
      panel_id TEXT NOT NULL REFERENCES testing_panels(panel_id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      divider_after_title INTEGER NOT NULL DEFAULT 0 CHECK(divider_after_title IN (0, 1)),
      divider_after_description INTEGER NOT NULL DEFAULT 0 CHECK(divider_after_description IN (0, 1)),
      answers_json TEXT NOT NULL DEFAULT '[]',
      correct_answer INTEGER NOT NULL CHECK(correct_answer BETWEEN 0 AND 3),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(panel_id, position)
    );

    CREATE TABLE IF NOT EXISTS testing_panel_button_links (
      guild_id TEXT NOT NULL,
      component_id TEXT NOT NULL,
      panel_id TEXT NOT NULL REFERENCES testing_panels(panel_id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(guild_id, component_id)
    );

    CREATE TABLE IF NOT EXISTS testing_panel_drafts (
      draft_id TEXT PRIMARY KEY,
      panel_id TEXT NOT NULL REFERENCES testing_panels(panel_id),
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      question_index INTEGER NOT NULL DEFAULT 0,
      answers_json TEXT NOT NULL DEFAULT '[]',
      questions_json TEXT NOT NULL DEFAULT '[]',
      is_preview INTEGER NOT NULL DEFAULT 0 CHECK(is_preview IN (0, 1)),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS testing_panel_submissions (
      submission_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL UNIQUE,
      panel_id TEXT NOT NULL REFERENCES testing_panels(panel_id),
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      result_score INTEGER NOT NULL,
      result_status TEXT NOT NULL CHECK(result_status IN ('passed', 'failed')),
      results_channel_id TEXT,
      review_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS testing_result_publications (
      source_type TEXT NOT NULL CHECK(source_type IN ('universal_form', 'testing_panel')),
      submission_id TEXT NOT NULL,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('publishing', 'published', 'failed')),
      attempt_count INTEGER NOT NULL DEFAULT 1,
      last_attempt_at TEXT NOT NULL,
      published_at TEXT,
      channel_id TEXT,
      message_id TEXT,
      PRIMARY KEY (source_type, submission_id)
    );
    CREATE INDEX IF NOT EXISTS testing_result_publications_user_attempt
      ON testing_result_publications(guild_id, user_id, last_attempt_at);

    CREATE TABLE IF NOT EXISTS driver_certifications (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      certification_type TEXT NOT NULL CHECK(certification_type IN ('atsv', 'driver_license')),
      submission_id TEXT NOT NULL REFERENCES universal_form_submissions(submission_id),
      issued_by TEXT NOT NULL,
      issued_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
      revoked_by TEXT,
      revoked_at TEXT,
      PRIMARY KEY (guild_id, user_id, certification_type)
    );

    CREATE INDEX IF NOT EXISTS driver_certifications_status
      ON driver_certifications(guild_id, certification_type, status, issued_at DESC);

    CREATE TABLE IF NOT EXISTS staff_profiles (
      user_id TEXT PRIMARY KEY REFERENCES staff(user_id),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'break', 'suspended', 'demoted', 'removed')),
      status_until TEXT,
      status_reason TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_points_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES staff(user_id),
      amount INTEGER NOT NULL CHECK(amount != 0),
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_hour_reward_per_shift
      ON staff_points_ledger(user_id, source_id) WHERE source_type = 'shift_hours';

    CREATE INDEX IF NOT EXISTS points_user_created
      ON staff_points_ledger(user_id, created_at);

    CREATE TABLE IF NOT EXISTS staff_weekly_awards (
      week_start TEXT PRIMARY KEY,
      user_id TEXT REFERENCES staff(user_id),
      hours_seconds INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL DEFAULT 0,
      reports INTEGER NOT NULL DEFAULT 0,
      announcement_message_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_shift_reminders (
      shift_id INTEGER PRIMARY KEY REFERENCES shifts(id),
      last_attempt_at TEXT NOT NULL,
      message_id TEXT,
      delivery_status TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_weekly_goal_reminders (
      user_id TEXT NOT NULL REFERENCES staff(user_id),
      week_start TEXT NOT NULL,
      last_attempt_at TEXT NOT NULL,
      message_id TEXT,
      delivery_status TEXT NOT NULL CHECK(delivery_status IN ('sent', 'failed')),
      PRIMARY KEY (user_id, week_start)
    );

    CREATE TABLE IF NOT EXISTS staff_streak_resets (
      user_id TEXT PRIMARY KEY REFERENCES staff(user_id),
      reset_before_date TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_pending_actions (
      action_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'confirmed', 'cancelled', 'expired')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_temporary_roles (
      user_id TEXT NOT NULL REFERENCES staff(user_id),
      role_id TEXT NOT NULL,
      action TEXT NOT NULL,
      restore_at TEXT NOT NULL,
      PRIMARY KEY (user_id, role_id, action)
    );

    CREATE TABLE IF NOT EXISTS staff_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      target_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      previous_value TEXT,
      new_value TEXT,
      duration_seconds INTEGER,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS staff_audit_target_created
      ON staff_audit_logs(target_id, created_at);
  `);

  const testingPanelColumns = new Set(db.pragma('table_info(testing_panels)').map((column) => column.name));
  for (const column of ['title_image_url', 'description_image_url', 'pass_message', 'fail_message']) {
    if (!testingPanelColumns.has(column)) {
      db.exec(`ALTER TABLE testing_panels ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }

    const socialChannelColumns = new Set(db.pragma('table_info(social_channels)').map((column) => column.name));
    if (!socialChannelColumns.has('author_avatar_url')) {
      db.exec("ALTER TABLE social_channels ADD COLUMN author_avatar_url TEXT NOT NULL DEFAULT ''");
    }
    if (!socialChannelColumns.has('stream_ping_role_id')) {
      db.exec("ALTER TABLE social_channels ADD COLUMN stream_ping_role_id TEXT NOT NULL DEFAULT ''");
    }
    if (!socialChannelColumns.has('video_ping_role_id')) {
      db.exec("ALTER TABLE social_channels ADD COLUMN video_ping_role_id TEXT NOT NULL DEFAULT ''");
    }
    const socialHistoryColumns = new Set(db.pragma('table_info(social_update_history)').map((column) => column.name));
    if (!socialHistoryColumns.has('content_key')) {
      db.exec('ALTER TABLE social_update_history ADD COLUMN content_key TEXT');
    }
    if (!socialHistoryColumns.has('content_json')) {
      db.exec("ALTER TABLE social_update_history ADD COLUMN content_json TEXT NOT NULL DEFAULT '{}'");
    }
    for (const [column, definition] of [
      ['channel_id', 'TEXT'],
      ['message_id', 'TEXT'],
      ['refresh_at', 'TEXT'],
      ['refreshed_at', 'TEXT'],
      ['counter_refreshed_at', 'TEXT'],
    ]) {
      if (!socialHistoryColumns.has(column)) {
        db.exec(`ALTER TABLE social_update_history ADD COLUMN ${column} ${definition}`);
      }
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS social_update_history_content_key
        ON social_update_history(guild_id, content_key) WHERE content_key IS NOT NULL;
    `);
  }
  const socialChannelSchema = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'social_channels'
  `).get()?.sql ?? '';
  if (!socialChannelSchema.includes("'twitch'")) {
    db.transaction(() => {
      db.exec('ALTER TABLE social_channels RENAME TO social_channels_previous');
      db.exec(`
        CREATE TABLE social_channels (
          channel_key TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL,
          platform TEXT NOT NULL CHECK(platform IN ('youtube', 'tiktok', 'twitch')),
          channel_url TEXT NOT NULL,
          channel_name TEXT NOT NULL,
          author_avatar_url TEXT NOT NULL DEFAULT '',
          stream_ping_role_id TEXT NOT NULL DEFAULT '',
          video_ping_role_id TEXT NOT NULL DEFAULT '',
          destination_channel_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
          last_content_id TEXT,
          last_content_url TEXT,
          last_checked_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO social_channels (
          channel_key, guild_id, platform, channel_url, channel_name, author_avatar_url,
          stream_ping_role_id, video_ping_role_id, destination_channel_id, enabled, last_content_id, last_content_url,
          last_checked_at, created_at, updated_at
        )
        SELECT
          channel_key, guild_id, platform, channel_url, channel_name, author_avatar_url,
          stream_ping_role_id, video_ping_role_id, destination_channel_id, enabled, last_content_id, last_content_url,
          last_checked_at, created_at, updated_at
        FROM social_channels_previous;
        DROP TABLE social_channels_previous;
        CREATE INDEX social_channels_guild_enabled
          ON social_channels(guild_id, enabled, last_checked_at);
      `);
    })();
  }
  const testingQuestionColumns = new Set(db.pragma('table_info(testing_panel_questions)').map((column) => column.name));
  if (!testingQuestionColumns.has('image_url')) {
    db.exec("ALTER TABLE testing_panel_questions ADD COLUMN image_url TEXT NOT NULL DEFAULT ''");
  }
  const testingDraftColumns = new Set(db.pragma('table_info(testing_panel_drafts)').map((column) => column.name));
  if (!testingDraftColumns.has('is_preview')) {
    db.exec('ALTER TABLE testing_panel_drafts ADD COLUMN is_preview INTEGER NOT NULL DEFAULT 0 CHECK(is_preview IN (0, 1))');
  }

  const sessionColumns = new Set(db.pragma('table_info(sessions)').map((column) => column.name));
  if (!sessionColumns.has('reward_amount')) {
    db.exec('ALTER TABLE sessions ADD COLUMN reward_amount INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionColumns.has('display_player_count')) {
    db.exec('ALTER TABLE sessions ADD COLUMN display_player_count INTEGER');
  }
  if (!sessionColumns.has('checkin_count')) {
    db.exec('ALTER TABLE sessions ADD COLUMN checkin_count INTEGER NOT NULL DEFAULT 0 CHECK(checkin_count >= 0)');
  }
  if (!sessionColumns.has('last_checkin_at')) {
    db.exec('ALTER TABLE sessions ADD COLUMN last_checkin_at TEXT');
  }
  if (!sessionColumns.has('panel_config_json')) {
    db.exec('ALTER TABLE sessions ADD COLUMN panel_config_json TEXT');
  }

  const giveawayRewardColumns = new Set(db.pragma('table_info(giveaways)').map((column) => column.name));
  if (!giveawayRewardColumns.has('reward_type')) {
    db.exec("ALTER TABLE giveaways ADD COLUMN reward_type TEXT NOT NULL DEFAULT 'text' CHECK(reward_type IN ('text', 'role', 'money', 'both'))");
  }
  if (!giveawayRewardColumns.has('reward_role_id')) db.exec('ALTER TABLE giveaways ADD COLUMN reward_role_id TEXT');
  if (!giveawayRewardColumns.has('reward_amount')) {
    db.exec('ALTER TABLE giveaways ADD COLUMN reward_amount INTEGER NOT NULL DEFAULT 0 CHECK(reward_amount >= 0)');
  }

  const vehicleColumns = new Set(db.pragma('table_info(vehicle_applications)').map((column) => column.name));
  if (!vehicleColumns.has('trim')) {
    db.exec("ALTER TABLE vehicle_applications ADD COLUMN trim TEXT NOT NULL DEFAULT ''");
  }

  const accountColumns = new Set(db.pragma('table_info(economy_accounts)').map((column) => column.name));
  if (!accountColumns.has('last_daily_reward_at')) {
    db.exec('ALTER TABLE economy_accounts ADD COLUMN last_daily_reward_at TEXT');
  }

  const ticketColumns = new Set(db.pragma('table_info(tickets)').map((column) => column.name));
  for (const [column, definition] of [
    ['due_at', 'TEXT'],
    ['overdue_at', 'TEXT'],
    ['public_channel_id', 'TEXT'],
    ['public_message_id', 'TEXT'],
  ]) {
    if (!ticketColumns.has(column)) db.exec(`ALTER TABLE tickets ADD COLUMN ${column} ${definition}`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS tickets_due_open ON tickets(status, due_at) WHERE status = 'open'`);

  const transactionColumns = new Set(db.pragma('table_info(economy_transactions)').map((column) => column.name));
  if (!transactionColumns.has('idempotency_key')) {
    db.exec('ALTER TABLE economy_transactions ADD COLUMN idempotency_key TEXT');
  }
  if (!transactionColumns.has('job_role_id')) {
    db.exec('ALTER TABLE economy_transactions ADD COLUMN job_role_id TEXT');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS economy_transactions_idempotency
      ON economy_transactions(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS economy_transactions_job_activity
      ON economy_transactions(job_role_id, created_at DESC) WHERE type = 'work';
  `);

  const cashDropColumns = new Set(db.pragma('table_info(economy_cash_drops)').map((column) => column.name));
  if (!cashDropColumns.has('claimed_by')) db.exec('ALTER TABLE economy_cash_drops ADD COLUMN claimed_by TEXT');
  if (!cashDropColumns.has('claimed_at')) db.exec('ALTER TABLE economy_cash_drops ADD COLUMN claimed_at TEXT');
  if (!cashDropColumns.has('claimed_message_updated_at')) db.exec('ALTER TABLE economy_cash_drops ADD COLUMN claimed_message_updated_at TEXT');
  db.exec(`
    UPDATE economy_cash_drops
    SET claimed_by = (
      SELECT user_id FROM economy_cash_drop_claims WHERE drop_id = economy_cash_drops.drop_id ORDER BY claimed_at LIMIT 1
    ), claimed_at = (
      SELECT claimed_at FROM economy_cash_drop_claims WHERE drop_id = economy_cash_drops.drop_id ORDER BY claimed_at LIMIT 1
    )
    WHERE status = 'claimed' AND claimed_by IS NULL;
  `);

  const shopColumns = new Set(db.pragma('table_info(economy_shop_items)').map((column) => column.name));
  if (!shopColumns.has('deleted')) {
    db.exec('ALTER TABLE economy_shop_items ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1))');
  }
  const businessShopColumns = new Set(db.pragma('table_info(business_shop_items)').map((column) => column.name));
  if (!businessShopColumns.has('deleted')) {
    db.exec('ALTER TABLE business_shop_items ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1))');
  }
  const businessShopPurchaseColumns = new Set(db.pragma('table_info(business_shop_purchases)').map((column) => column.name));
  for (const [column, definition] of [
    ['fulfilled_at', 'TEXT'],
    ['fulfilled_by', 'TEXT'],
    ['deleted_at', 'TEXT'],
    ['deleted_by', 'TEXT'],
    ["announcement_status", "TEXT NOT NULL DEFAULT 'none' CHECK(announcement_status IN ('none', 'publishing', 'published'))"],
    ['announcement_started_at', 'TEXT'],
    ['announcement_channel_id', 'TEXT'],
    ['announcement_message_id', 'TEXT'],
  ]) {
    if (!businessShopPurchaseColumns.has(column)) {
      db.exec(`ALTER TABLE business_shop_purchases ADD COLUMN ${column} ${definition}`);
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS business_shop_purchases_open
      ON business_shop_purchases(business_id, fulfilled_at, deleted_at, created_at DESC);
  `);
  const businessPanelActionsSchema = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'business_panel_actions'
  `).get()?.sql ?? '';
  if (!businessPanelActionsSchema.includes("'contact'")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE business_panel_actions_migrated (
          business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
          position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 4),
          label TEXT NOT NULL,
          emoji TEXT NOT NULL DEFAULT '',
          style TEXT NOT NULL DEFAULT 'secondary' CHECK(style IN ('primary', 'secondary', 'success', 'danger')),
          action_type TEXT NOT NULL CHECK(action_type IN ('apply', 'worker', 'shop', 'contact', 'link')),
          action_value TEXT NOT NULL DEFAULT '',
          PRIMARY KEY(business_id, position)
        );
        INSERT INTO business_panel_actions_migrated
          (business_id, position, label, emoji, style, action_type, action_value)
        SELECT business_id, position, label, emoji, style, action_type, action_value
        FROM business_panel_actions;
        DROP TABLE business_panel_actions;
        ALTER TABLE business_panel_actions_migrated RENAME TO business_panel_actions;
      `);
    })();
  }
  if (!shopColumns.has('fulfillment_role_id')) {
    db.exec('ALTER TABLE economy_shop_items ADD COLUMN fulfillment_role_id TEXT');
  }
  const purchaseColumns = new Set(db.pragma('table_info(economy_purchase_history)').map((column) => column.name));
  if (!purchaseColumns.has('fulfillment_role_id')) {
    db.exec('ALTER TABLE economy_purchase_history ADD COLUMN fulfillment_role_id TEXT');
  }
  if (!purchaseColumns.has('fulfilled_at')) {
    db.exec('ALTER TABLE economy_purchase_history ADD COLUMN fulfilled_at TEXT');
  }
  if (!purchaseColumns.has('fulfilled_by')) {
    db.exec('ALTER TABLE economy_purchase_history ADD COLUMN fulfilled_by TEXT');
  }
  const giveawayColumns = new Set(db.pragma('table_info(giveaways)').map((column) => column.name));
  if (!giveawayColumns.has('ended_message_updated_at')) {
    db.exec('ALTER TABLE giveaways ADD COLUMN ended_message_updated_at TEXT');
  }
  if (!giveawayColumns.has('ended_message_status')) {
    db.exec(`ALTER TABLE giveaways ADD COLUMN ended_message_status TEXT NOT NULL DEFAULT 'pending'
      CHECK(ended_message_status IN ('pending', 'updated', 'missing'))`);
    db.exec(`
      UPDATE giveaways SET ended_message_status = 'updated'
      WHERE ended_message_updated_at IS NOT NULL
    `);
  }
  const giveawayAwardColumns = new Set(db.pragma('table_info(giveaway_awards)').map((column) => column.name));
  if (!giveawayAwardColumns.has('notification_status')) {
    db.exec("ALTER TABLE giveaway_awards ADD COLUMN notification_status TEXT NOT NULL DEFAULT 'pending' CHECK(notification_status IN ('pending', 'sent', 'failed'))");
  }
  if (!giveawayAwardColumns.has('notification_error')) {
    db.exec('ALTER TABLE giveaway_awards ADD COLUMN notification_error TEXT');
  }
  const customPanelColumns = new Set(db.pragma('table_info(custom_panels)').map((column) => column.name));
  if (!customPanelColumns.has('image_divider_enabled')) {
    db.exec('ALTER TABLE custom_panels ADD COLUMN image_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(image_divider_enabled IN (0, 1))');
  }
  if (!customPanelColumns.has('button_divider_enabled')) {
    db.exec('ALTER TABLE custom_panels ADD COLUMN button_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(button_divider_enabled IN (0, 1))');
    db.exec('UPDATE custom_panels SET button_divider_enabled = divider_enabled');
  }

  const applicationColumns = new Set(db.pragma('table_info(temporary_admin_applications)').map((column) => column.name));
  const applicationMigrations = [
    ['review_state', "TEXT NOT NULL DEFAULT 'pending'"],
    ['management_notes', "TEXT NOT NULL DEFAULT ''"],
    ['trial_started_at', 'TEXT'],
    ['trial_duration_hours', 'INTEGER'],
    ['assigned_manager_id', 'TEXT'],
    ['trial_extensions', 'INTEGER NOT NULL DEFAULT 0'],
    ['trial_outcome', 'TEXT'],
    ['trial_reminder_sent_at', 'TEXT'],
  ];
  for (const [column, definition] of applicationMigrations) {
    if (!applicationColumns.has(column)) db.exec(`ALTER TABLE temporary_admin_applications ADD COLUMN ${column} ${definition}`);
  }
  const applicationDraftColumns = new Set(db.pragma('table_info(temporary_admin_application_drafts)').map((column) => column.name));
  if (!applicationDraftColumns.has('answers_json')) db.exec("ALTER TABLE temporary_admin_application_drafts ADD COLUMN answers_json TEXT NOT NULL DEFAULT '[]'");
  if (!applicationDraftColumns.has('current_page')) db.exec('ALTER TABLE temporary_admin_application_drafts ADD COLUMN current_page INTEGER NOT NULL DEFAULT 0');
  const panelEditorColumns = new Set(db.pragma('table_info(panel_editor_configs)').map((column) => column.name));
  const panelReviewColumns = new Set(db.pragma('table_info(panel_review_settings)').map((column) => column.name));
  if (!panelReviewColumns.has('display_style')) {
    db.exec("ALTER TABLE panel_review_settings ADD COLUMN display_style TEXT NOT NULL DEFAULT 'stars' CHECK(display_style IN ('stars', 'bar'))");
  }
  const businessColumns = new Set(db.pragma('table_info(businesses)').map((column) => column.name));
  if (!businessColumns.has('employee_role_id')) {
    db.exec("ALTER TABLE businesses ADD COLUMN employee_role_id TEXT NOT NULL DEFAULT ''");
  }
  if (!businessColumns.has('rating_style')) {
    db.exec("ALTER TABLE businesses ADD COLUMN rating_style TEXT NOT NULL DEFAULT 'default' CHECK(rating_style IN ('default', 'buttons', 'dropdown'))");
  }
  if (!businessColumns.has('worker_panel_id')) {
    db.exec('ALTER TABLE businesses ADD COLUMN worker_panel_id TEXT');
  }
  if (!businessColumns.has('shop_panel_id')) {
    db.exec('ALTER TABLE businesses ADD COLUMN shop_panel_id TEXT');
  }
  if (!businessColumns.has('banner_position')) {
    db.exec("ALTER TABLE businesses ADD COLUMN banner_position TEXT NOT NULL DEFAULT 'top' CHECK(banner_position IN ('top', 'bottom'))");
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'business_open_requests'").get()) {
    const requestColumns = new Set(db.pragma('table_info(business_open_requests)').map((column) => column.name));
    if (!requestColumns.has('request_type')) {
      db.exec("ALTER TABLE business_open_requests ADD COLUMN request_type TEXT NOT NULL DEFAULT 'open'");
    }
  }
  const businessJobColumns = new Set(db.pragma('table_info(business_jobs)').map((column) => column.name));
  if (!businessJobColumns.has('role_id')) {
    db.exec("ALTER TABLE business_jobs ADD COLUMN role_id TEXT NOT NULL DEFAULT ''");
  }
  if (!businessJobColumns.has('application_questions')) {
    db.exec("ALTER TABLE business_jobs ADD COLUMN application_questions TEXT NOT NULL DEFAULT '[]'");
  }
  if (!panelEditorColumns.has('fields_json')) db.exec("ALTER TABLE panel_editor_configs ADD COLUMN fields_json TEXT NOT NULL DEFAULT '[]'");
  if (!panelEditorColumns.has('fields_replace')) db.exec('ALTER TABLE panel_editor_configs ADD COLUMN fields_replace INTEGER NOT NULL DEFAULT 0');
  if (!panelEditorColumns.has('header_image_alt_text')) db.exec("ALTER TABLE panel_editor_configs ADD COLUMN header_image_alt_text TEXT NOT NULL DEFAULT ''");
  if (!panelEditorColumns.has('header_image_position')) db.exec("ALTER TABLE panel_editor_configs ADD COLUMN header_image_position TEXT NOT NULL DEFAULT 'top'");
  if (!panelEditorColumns.has('image_divider_enabled')) db.exec('ALTER TABLE panel_editor_configs ADD COLUMN image_divider_enabled INTEGER NOT NULL DEFAULT 0');
  if (!panelEditorColumns.has('title_divider_enabled')) {
    db.exec('ALTER TABLE panel_editor_configs ADD COLUMN title_divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(title_divider_enabled IN (0, 1))');
    db.exec("UPDATE panel_editor_configs SET title_divider_enabled = 1 WHERE panel_key = 'giveaway'");
  }
  if (!panelEditorColumns.has('button_divider_enabled')) {
    db.exec('ALTER TABLE panel_editor_configs ADD COLUMN button_divider_enabled INTEGER CHECK(button_divider_enabled IN (0, 1))');
  }
  if (!panelEditorColumns.has('button_position')) db.exec("ALTER TABLE panel_editor_configs ADD COLUMN button_position TEXT NOT NULL DEFAULT 'auto'");
  if (!panelEditorColumns.has('business_info_template')) db.exec("ALTER TABLE panel_editor_configs ADD COLUMN business_info_template TEXT NOT NULL DEFAULT ''");
  if (!customPanelColumns.has('button_position')) {
    db.exec("ALTER TABLE custom_panels ADD COLUMN button_position TEXT NOT NULL DEFAULT 'outside' CHECK(button_position IN ('inside', 'outside'))");
  }
  if (!customPanelColumns.has('divider_enabled')) {
    db.exec('ALTER TABLE custom_panels ADD COLUMN divider_enabled INTEGER NOT NULL DEFAULT 0 CHECK(divider_enabled IN (0, 1))');
  }
  if (!customPanelColumns.has('image_mode')) {
    db.exec("ALTER TABLE custom_panels ADD COLUMN image_mode TEXT NOT NULL DEFAULT 'standard' CHECK(image_mode IN ('standard', 'alt_text'))");
  }
  if (!customPanelColumns.has('image_alt_text')) {
    db.exec("ALTER TABLE custom_panels ADD COLUMN image_alt_text TEXT NOT NULL DEFAULT ''");
  }
  const universalFormColumns = new Set(db.pragma('table_info(universal_forms)').map((column) => column.name));
  if (!universalFormColumns.has('workflow_type')) db.exec("ALTER TABLE universal_forms ADD COLUMN workflow_type TEXT NOT NULL DEFAULT 'standard'");
  if (!universalFormColumns.has('grant_role_id')) db.exec('ALTER TABLE universal_forms ADD COLUMN grant_role_id TEXT');
  if (!universalFormColumns.has('grant_certification_type')) db.exec("ALTER TABLE universal_forms ADD COLUMN grant_certification_type TEXT CHECK(grant_certification_type IN ('atsv', 'driver_license'))");
  if (!universalFormColumns.has('passing_score')) db.exec('ALTER TABLE universal_forms ADD COLUMN passing_score INTEGER NOT NULL DEFAULT 7');
  if (!universalFormColumns.has('retry_cooldown_minutes')) {
    db.exec('ALTER TABLE universal_forms ADD COLUMN retry_cooldown_minutes INTEGER NOT NULL DEFAULT 0 CHECK(retry_cooldown_minutes BETWEEN 0 AND 10080)');
  }
  if (!universalFormColumns.has('acceptance_message')) db.exec("ALTER TABLE universal_forms ADD COLUMN acceptance_message TEXT NOT NULL DEFAULT ''");
  const universalQuestionColumns = new Set(db.pragma('table_info(universal_form_questions)').map((column) => column.name));
  if (!universalQuestionColumns.has('correct_option')) db.exec('ALTER TABLE universal_form_questions ADD COLUMN correct_option INTEGER');
  if (!universalQuestionColumns.has('description_text')) db.exec("ALTER TABLE universal_form_questions ADD COLUMN description_text TEXT NOT NULL DEFAULT ''");
  if (!universalQuestionColumns.has('divider_after_title')) db.exec('ALTER TABLE universal_form_questions ADD COLUMN divider_after_title INTEGER NOT NULL DEFAULT 0');
  if (!universalQuestionColumns.has('divider_after_description')) db.exec('ALTER TABLE universal_form_questions ADD COLUMN divider_after_description INTEGER NOT NULL DEFAULT 0');
  if (!universalQuestionColumns.has('divider_after_options')) db.exec('ALTER TABLE universal_form_questions ADD COLUMN divider_after_options INTEGER NOT NULL DEFAULT 0');
  if (!universalQuestionColumns.has('image_url')) db.exec("ALTER TABLE universal_form_questions ADD COLUMN image_url TEXT NOT NULL DEFAULT ''");
  if (!universalQuestionColumns.has('image_position')) db.exec("ALTER TABLE universal_form_questions ADD COLUMN image_position TEXT NOT NULL DEFAULT 'description'");
  if (!universalQuestionColumns.has('image_section_enabled')) {
    db.exec('ALTER TABLE universal_form_questions ADD COLUMN image_section_enabled INTEGER NOT NULL DEFAULT 0');
    db.exec("UPDATE universal_form_questions SET image_section_enabled = 1 WHERE image_url <> ''");
  }
  if (!universalQuestionColumns.has('image_section_text')) {
    db.exec("ALTER TABLE universal_form_questions ADD COLUMN image_section_text TEXT NOT NULL DEFAULT ''");
  }
  if (!universalQuestionColumns.has('divider_after_image')) {
    db.exec('ALTER TABLE universal_form_questions ADD COLUMN divider_after_image INTEGER NOT NULL DEFAULT 0');
  }
  const universalSubmissionColumns = new Set(db.pragma('table_info(universal_form_submissions)').map((column) => column.name));
  if (!universalSubmissionColumns.has('result_score')) db.exec('ALTER TABLE universal_form_submissions ADD COLUMN result_score INTEGER');
  if (!universalSubmissionColumns.has('result_status')) db.exec('ALTER TABLE universal_form_submissions ADD COLUMN result_status TEXT');
  const appealColumns = new Set(db.pragma('table_info(blacklist_appeals)').map((column) => column.name));
  if (!appealColumns.has('applicant_response')) db.exec("ALTER TABLE blacklist_appeals ADD COLUMN applicant_response TEXT NOT NULL DEFAULT ''");
  const vehicleMediaColumns = new Set(db.pragma('table_info(vehicle_applications)').map((column) => column.name));
  if (!vehicleMediaColumns.has('media_channel_id')) db.exec('ALTER TABLE vehicle_applications ADD COLUMN media_channel_id TEXT');
  if (!vehicleMediaColumns.has('media_message_id')) db.exec('ALTER TABLE vehicle_applications ADD COLUMN media_message_id TEXT');
  if (!vehicleMediaColumns.has('media_published_at')) db.exec('ALTER TABLE vehicle_applications ADD COLUMN media_published_at TEXT');
  if (!vehicleMediaColumns.has('owner_deleted_at')) db.exec('ALTER TABLE vehicle_applications ADD COLUMN owner_deleted_at TEXT');
  const gameTableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'economy_games'").get()?.sql ?? '';
  if (!gameTableSql.includes("'mines'") || !gameTableSql.includes("'risk_roll'") || !gameTableSql.includes("'lucky_draw'")) {
    db.exec(`
      BEGIN;
      CREATE TABLE economy_games_new (
        game_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
        game_type TEXT NOT NULL CHECK(game_type IN ('blackjack', 'coinflip', 'roulette', 'chicken', 'dice', 'scratch', 'slots', 'mines', 'risk_roll', 'lucky_draw')),
        bet INTEGER NOT NULL CHECK(bet > 0),
        status TEXT NOT NULL CHECK(status IN ('active', 'won', 'lost', 'push', 'expired')),
        state_json TEXT NOT NULL DEFAULT '{}',
        payout INTEGER NOT NULL DEFAULT 0 CHECK(payout >= 0),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        resolved_at TEXT
      );
      INSERT INTO economy_games_new SELECT * FROM economy_games;
      DROP TABLE economy_games;
      ALTER TABLE economy_games_new RENAME TO economy_games;
      CREATE UNIQUE INDEX one_active_economy_game_per_player
        ON economy_games(user_id) WHERE status = 'active';
      CREATE INDEX economy_games_user_created ON economy_games(user_id, created_at DESC);
      COMMIT;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS economy_game_publications (
      publication_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES economy_accounts(user_id),
      game_type TEXT NOT NULL,
      result_text TEXT NOT NULL,
      wager INTEGER NOT NULL CHECK(wager > 0),
      payout INTEGER NOT NULL CHECK(payout >= 0),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'publishing', 'published')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT
    );
    CREATE INDEX IF NOT EXISTS economy_game_publications_expiry
      ON economy_game_publications(status, expires_at);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS connect_four_matches (
      match_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      host_id TEXT NOT NULL,
      opponent_id TEXT,
      entry_fee INTEGER NOT NULL CHECK(entry_fee >= 0),
      prize_pool INTEGER NOT NULL CHECK(prize_pool >= 0),
      timer_seconds INTEGER,
      turn_user_id TEXT,
      board_json TEXT NOT NULL DEFAULT '[]',
      move_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('waiting','active','won','draw','cancelled','forfeit')),
      winner_id TEXT,
      channel_id TEXT,
      message_id TEXT,
      turn_started_at TEXT,
      add_funds_json TEXT NOT NULL DEFAULT '{}',
      payout_status TEXT NOT NULL DEFAULT 'none',
      refund_status TEXT NOT NULL DEFAULT 'none',
      post_status TEXT NOT NULL DEFAULT 'none',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS connect_four_status
      ON connect_four_matches(status, created_at);
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS temporary_admin_trial_expiration
      ON temporary_admin_applications(status, expires_at, trial_reminder_sent_at);
  `);

  const defaultShopItems = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Town Job Pay Review',
      description: 'Request one staff review of the pay for your active Town Job. Staff will share a decision; purchase does not guarantee a raise, salary change, or role.',
      price: 500,
      category: 'Town Jobs',
    },
    {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Vehicle Restriction Appeal',
      description: 'Request one staff review of an exception to a configured vehicle restriction. Staff will share a decision; purchase does not bypass a blacklist or guarantee approval.',
      price: 750,
      category: 'Vehicle Services',
    },
    {
      id: '00000000-0000-4000-8000-000000000003',
      name: '48-Hour Vehicle Insurance Membership',
      description: 'Starts a vehicle insurance membership for $250. Renews every 48 hours for $250 until cancelled; you can request a 48-hour extension if a renewal payment is missed.',
      price: 250,
      category: 'Vehicle Services',
    },
  ];
  const seededAt = new Date().toISOString();
  db.transaction(() => {
    for (const item of defaultShopItems) {
      db.prepare(`
        INSERT INTO economy_shop_items (id, name, description, price, category, stock, enabled, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 100, 1, 'system', ?, ?)
        ON CONFLICT(id) DO NOTHING
      `).run(item.id, item.name, item.description, item.price, item.category, seededAt, seededAt);
    }
    db.prepare(`
      UPDATE economy_shop_items
      SET name = ?, description = CASE WHEN description = ? THEN ? ELSE description END
      WHERE id = ? AND name = ?
    `).run(
      'Town Job Pay Review',
      'Request management review for a higher-paying configured Town Job. Purchase does not grant a role or guarantee a raise; staff approval is required.',
      'Request one staff review of the pay for your active Town Job. Staff will share a decision; purchase does not guarantee a raise, salary change, or role.',
      '00000000-0000-4000-8000-000000000001',
      'Town Job Upgrade Request',
    );
    db.prepare(`
      UPDATE economy_shop_items
      SET name = ?, description = CASE WHEN description IN (?, ?) THEN ? ELSE description END
      WHERE id = ? AND name IN (?, ?)
    `).run(
      'Vehicle Restriction Appeal',
      'Request management review for an exception related to a blacklisted vehicle. This purchase does not bypass blacklist status; approval is required.',
      'Request management review for an exception to a configured vehicle restriction. Purchase does not guarantee approval.',
      'Request one staff review of an exception to a configured vehicle restriction. Staff will share a decision; purchase does not bypass a blacklist or guarantee approval.',
      '00000000-0000-4000-8000-000000000002',
      'Blacklisted Vehicle Exception Review',
      'Vehicle Restriction Exception Review',
    );
  })();

  const drivingQuestions = [
    { label: 'At an empty stop sign, what must you do?', options: ['Slow down and roll through if it looks clear.', 'Come to a complete stop, then check and yield as required before proceeding.', 'Honk and continue without stopping.', 'Stop only if another vehicle arrives.'], correct: 1 },
    { label: 'What does a steady yellow signal require?', options: ['Speed up to beat the red light.', 'Stop if you can do so safely.', 'Treat it as a green light.', 'Always stop abruptly, even if unsafe.'], correct: 1 },
    { label: 'What does a flashing red signal require?', options: ['Proceed without slowing if the way looks clear.', 'Treat it as a flashing yellow and continue cautiously.', 'Come to a full stop, then proceed when safe and permitted.', 'Wait for it to turn green.'], correct: 2 },
    { label: 'When turning left, whom must you yield to?', options: ['Turn first because you signaled.', 'Pedestrians and oncoming traffic where required.', 'Honk so everyone else stops.', 'Assume the green signal gives you priority over everyone.'], correct: 1 },
    { label: 'What is safest at a four-way stop?', options: ['The largest vehicle always goes first.', 'Never assume right-of-way; stop fully and yield as required.', 'The driver turning left always goes first.', 'Proceed without checking if you arrived first.'], correct: 1 },
    { label: 'How should you yield to an emergency vehicle?', options: ['Follow it closely through traffic.', 'Race ahead so it cannot pass you.', 'Safely yield and move aside so it can pass.', 'Stop in a position that blocks the intersection.'], correct: 2 },
    { label: 'When should you reduce speed?', options: ['Never, if you are below the posted limit.', 'When weather, visibility, or road conditions require it.', 'Only when another driver slows down.', 'Use an advisory speed as permission to exceed the posted limit.'], correct: 1 },
    { label: 'What following gap is recommended?', options: ['One second; keep the same gap in rain.', 'Four seconds under ideal conditions; increase it in poor weather.', 'No gap is needed at low speeds.', 'Two seconds; decrease the gap in poor weather.'], correct: 1 },
    { label: 'May you speed to pass another vehicle?', options: ['Yes, briefly to complete the pass.', 'Yes, if you signal first.', 'No, speeding to pass is not permitted.', 'The speed limit does not apply while passing.'], correct: 2 },
    { label: 'Which GV GR vehicle rule is correct?', options: ['RVs are restricted everywhere; Tesla limits are location-specific.', 'Shelby/Tesla vehicles are generally restricted; RV limits apply only in Brookmere and Horton.', 'Limousines are restricted everywhere; sheds are allowed locally.', 'These GV GR restrictions are Wisconsin state laws.'], correct: 1 },
  ];
  const driverKnowledgeQuestions = [
    {
      label: 'What must you do at the octagonal STOP sign?',
      options: ['Slow down and continue if the intersection looks empty.', 'Stop completely at the line, check all directions, and proceed only when safe.', 'Stop only when another vehicle is present.', 'Yield without stopping if you are turning right.'],
      correct: 1,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6d1.png',
      imageText: 'STOP sign: come to a complete stop, then proceed only when safe.',
    },
    {
      label: 'How should you respond to an inverted-triangle YIELD sign?',
      options: ['Maintain speed because the other road must stop.', 'Stop every time, even when the road is clear.', 'Slow down, give right-of-way, and stop if needed to avoid a conflict.', 'Use your horn before entering the intersection.'],
      correct: 2,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f53b.png',
      imageText: 'Yield sign: slow down and give right-of-way to conflicting traffic.',
    },
    {
      label: 'What does a children-at-play crossing sign warn you about?',
      options: ['A school bus will always stop in your lane.', 'The road is closed to through traffic.', 'Children may cross; slow down and watch carefully for people entering the road.', 'Pedestrians must wait until you wave them across.'],
      correct: 2,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6b8.png',
      imageText: 'Children crossing: reduce speed and watch both sides of the roadway.',
    },
    {
      label: 'What does a DO NOT ENTER sign mean?',
      options: ['Enter only if you turn on hazard lights.', 'The road is one-way in your direction.', 'You may enter after yielding to oncoming traffic.', 'Do not drive onto that roadway from this direction.'],
      correct: 3,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/26d4.png',
      imageText: 'Do not enter: this roadway is closed to traffic approaching from this direction.',
    },
    {
      label: 'What should you do when orange road-work signs appear?',
      options: ['Slow down, watch for workers and lane changes, and follow posted directions.', 'Keep your normal speed unless a worker is standing in your lane.', 'Pass other vehicles before the work zone begins.', 'Ignore temporary signs if the usual lane markings are visible.'],
      correct: 0,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6a7.png',
      imageText: 'Road work: expect changed conditions and follow temporary traffic controls.',
    },
    {
      label: 'What must you do at a steady red traffic signal?',
      options: ['Continue if no cross traffic is visible.', 'Stop before the limit line and proceed only when the signal and rules allow.', 'Stop past the crosswalk so you can see better.', 'Treat it as a yield sign when turning.'],
      correct: 1,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6a6.png',
      imageText: 'Traffic signal: obey the signal for your lane and stop before the limit line.',
    },
    {
      label: 'A warning sign shows a slippery roadway. What is safest?',
      options: ['Brake hard while turning to test traction.', 'Follow the vehicle ahead closely to stay in its tracks.', 'Reduce speed and avoid sudden braking or steering.', 'Accelerate through the slippery section.'],
      correct: 2,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/26a0.png',
      imageText: 'Slippery road warning: lower speed and make smooth, gradual movements.',
    },
    {
      label: 'What should you do at a marked pedestrian crossing?',
      options: ['Proceed first if you are already moving.', 'Sound your horn so pedestrians wait.', 'Stop only if a crossing guard is present.', 'Yield to pedestrians in or entering the crosswalk, and proceed when clear.'],
      correct: 3,
      imageUrl: 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6b6.png',
      imageText: 'Pedestrian crossing: yield and wait until people are safely out of your path.',
    },
  ];
  const insertAssessment = db.prepare(`
    INSERT OR IGNORE INTO universal_forms
      (form_id, guild_id, name, description, workflow_type, passing_score, enabled, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, 'system', ?, ?)
  `);
  const insertAssessmentQuestion = db.prepare(`
    INSERT OR IGNORE INTO universal_form_questions
      (question_id, form_id, position, label, answer_type, required, options_json, correct_option)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const insertAssessmentLink = db.prepare(`
    INSERT OR IGNORE INTO universal_form_button_links (guild_id, component_id, form_id, created_by, created_at)
    VALUES (?, ?, ?, 'system', ?)
  `);
  const assessmentContentVersion = db.prepare("SELECT value FROM settings WHERE key = 'assessment_content_version'").get()?.value;
  const updateAssessment = db.prepare(`
    UPDATE universal_forms SET description = ?, passing_score = 8, updated_at = ?
    WHERE form_id = ? AND workflow_type = ?
  `);
  const updateAssessmentQuestion = db.prepare(`
    UPDATE universal_form_questions SET position = ?, label = ?, answer_type = ?, required = 1,
      options_json = ?, correct_option = ?
    WHERE question_id = ? AND form_id = ?
  `);
  const driverApplicationDescription = 'Provide your Roblox and Discord usernames and complete the driving knowledge questions. Management must privately verify a valid real-life driver license and active vehicle insurance before approval. An 8/10 score is the target; passing alone does not grant Driver Certification.';
  db.transaction(() => {
    const now = new Date().toISOString();
    const assessments = [
      {
        formId: '00000000000040008000000000000001',
        name: 'ATSV Traffic Knowledge Test',
        description: 'Complete the interactive 10-question Wisconsin driving and GV GR vehicle-policy assessment. A score of 8/10 is required for automatic ATSV certification.',
        workflow: 'atsv',
        passingScore: 8,
        buttonId: 'gv:application:atsv',
        questions: drivingQuestions,
      },
      {
        formId: '00000000000040008000000000000002',
        name: 'GV GR Driver Application',
        description: driverApplicationDescription,
        workflow: 'driver_license',
        passingScore: 8,
        buttonId: 'gv:application:driver_license',
        questions: [
          { label: 'Roblox username', answerType: 'short' },
          { label: 'Discord username', answerType: 'short' },
          ...drivingQuestions,
        ],
      },
    ];
    const refreshSeededAssessments = assessmentContentVersion !== '2';
    for (const assessment of assessments) {
      insertAssessment.run(assessment.formId, config.SERVER_ID, assessment.name, assessment.description,
        assessment.workflow, assessment.passingScore, now, now);
      if (refreshSeededAssessments) {
        updateAssessment.run(assessment.description, now, assessment.formId, assessment.workflow);
      }
      assessment.questions.forEach((question, index) => {
        const questionId = createHash('sha256')
          .update(`${assessment.formId}:${index}`)
          .digest('hex')
          .slice(0, 32);
        const answerType = question.answerType ?? 'choice';
        const optionsJson = JSON.stringify(question.options ?? []);
        insertAssessmentQuestion.run(
          questionId,
          assessment.formId,
          index,
          question.label,
          answerType,
          optionsJson,
          question.correct ?? null,
        );
        if (refreshSeededAssessments) {
          updateAssessmentQuestion.run(index, question.label, answerType, optionsJson,
            question.correct ?? null, questionId, assessment.formId);
        }
      });
      insertAssessmentLink.run(config.SERVER_ID, assessment.buttonId, assessment.formId, now);
    }
    db.prepare(`
      UPDATE universal_forms SET description = ?, updated_at = ?
      WHERE form_id = ? AND description = ?
    `).run(
      driverApplicationDescription,
      now,
      '00000000000040008000000000000002',
      'Provide your Roblox and Discord usernames and complete the driving knowledge questions. A real-life driver license is not required. An 8/10 score is the target; management reviews every application.',
    );
    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('assessment_content_version', '2')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run();
  })();

  const driverKnowledgeTestVersion = db.prepare(
    "SELECT value FROM settings WHERE key = 'driver_knowledge_test_content_version'",
  ).get()?.value;
  if (!['4', '5'].includes(driverKnowledgeTestVersion)) {
    const formId = '00000000000040008000000000000003';
    const now = new Date().toISOString();
    const optionsStyles = ['primary', 'secondary', 'success', 'danger'];
    const sampleImageTexts = [
      'Look for traffic controls and yield to vehicles already at the intersection.',
      'Watch for an approaching emergency vehicle and make room safely.',
      'Choose a safe speed for the current weather and visibility.',
      'Check the sign shape and color before deciding what action it requires.',
      'Look for lane markings and nearby signs that affect right-of-way.',
      'Compare the sign with the roadway and follow the safest instruction.',
    ];
    const insertForm = db.prepare(`
      INSERT OR IGNORE INTO universal_forms
        (form_id, guild_id, name, description, workflow_type, passing_score, enabled, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'testing', 5, 0, 'system', ?, ?)
    `);
    const insertQuestion = db.prepare(`
      INSERT OR IGNORE INTO universal_form_questions
        (question_id, form_id, position, label, answer_type, required, options_json, correct_option,
         description_text, divider_after_title, divider_after_description, image_url, image_position,
         image_section_enabled, image_section_text, divider_after_image)
      VALUES (?, ?, ?, ?, 'choice', 1, ?, ?, ?, 1, 1, '', 'right', ?, ?, 1)
    `);
    db.transaction(() => {
      insertForm.run(
        formId,
        config.SERVER_ID,
        'GV GR Driver License Knowledge Test',
        'Complete six auto-graded driving-safety questions. A score of 5/6 is required to pass. This knowledge test does not replace the official Driver Application or grant certification.',
        now,
        now,
      );
      drivingQuestions.slice(0, 6).forEach((question, index) => {
        const questionId = createHash('sha256')
          .update(`${formId}:${index}`)
          .digest('hex')
          .slice(0, 32);
        const letters = ['A', 'B', 'C', 'D'];
        const options = question.options.map((label, optionIndex) => ({
          label: letters[optionIndex],
          emoji: '',
          style: optionsStyles[optionIndex],
          buttonChoice: true,
          allowChange: false,
          allowMultiple: false,
        }));
        const previousOptions = question.options.map((label, optionIndex) => ({
          label,
          emoji: '',
          style: optionsStyles[optionIndex],
          buttonChoice: true,
          allowChange: false,
          allowMultiple: false,
        }));
        insertQuestion.run(
          questionId,
          formId,
          index,
          question.label,
          JSON.stringify(options),
          question.correct,
          question.options.map((label, optionIndex) => `${letters[optionIndex]}. ${label}`).join('\n'),
          Number(index < sampleImageTexts.length),
          sampleImageTexts[index] ?? '',
        );
        if (driverKnowledgeTestVersion === '1') {
          db.prepare(`
            UPDATE universal_form_questions
            SET options_json = ?, description_text = ?, divider_after_image = 1,
              image_section_enabled = ?, image_section_text = ?
            WHERE question_id = ? AND form_id = ?
              AND description_text = 'Choose the safest response.'
              AND options_json = ?
          `).run(
            JSON.stringify(options),
            question.options.map((label, optionIndex) => `${letters[optionIndex]}. ${label}`).join('\n'),
            Number(index < sampleImageTexts.length),
            sampleImageTexts[index] ?? '',
            questionId,
            formId,
            JSON.stringify(previousOptions),
          );
        }
        if (driverKnowledgeTestVersion === '2' && index < sampleImageTexts.length) {
          db.prepare(`
            UPDATE universal_form_questions
            SET image_section_enabled = 1, image_section_text = ?
            WHERE question_id = ? AND form_id = ? AND image_url = ''
              AND image_section_enabled = 0 AND image_section_text = ''
              AND description_text = ? AND options_json = ?
          `).run(
            sampleImageTexts[index],
            questionId,
            formId,
            question.options.map((label, optionIndex) => `${letters[optionIndex]}. ${label}`).join('\n'),
            JSON.stringify(options),
          );
        }
        if (driverKnowledgeTestVersion === '3' && index < sampleImageTexts.length) {
          db.prepare(`
            UPDATE universal_form_questions
            SET image_section_enabled = 1, image_section_text = ?
            WHERE question_id = ? AND form_id = ? AND image_url = ''
              AND image_section_enabled = 0 AND image_section_text = ''
              AND image_position = 'right' AND divider_after_title = 1
              AND divider_after_description = 1 AND divider_after_image = 1
              AND description_text = ? AND options_json = ?
          `).run(
            sampleImageTexts[index],
            questionId,
            formId,
            question.options.map((label, optionIndex) => `${letters[optionIndex]}. ${label}`).join('\n'),
            JSON.stringify(options),
          );
        }
      });
      db.prepare(`
        INSERT INTO settings (key, value) VALUES ('driver_knowledge_test_content_version', '4')
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run();
    })();
  }

  if (driverKnowledgeTestVersion !== '5') {
    const formId = '00000000000040008000000000000003';
    const now = new Date().toISOString();
    const optionStyles = ['primary', 'secondary', 'success', 'danger'];
    const legacyImageTexts = [
      'Look for traffic controls and yield to vehicles already at the intersection.',
      'Watch for an approaching emergency vehicle and make room safely.',
      'Choose a safe speed for the current weather and visibility.',
      'Check the sign shape and color before deciding what action it requires.',
      'Look for lane markings and nearby signs that affect right-of-way.',
      'Compare the sign with the roadway and follow the safest instruction.',
    ];
    const knowledgeTestDescription = 'Official GV GR eight-question auto-graded driving-safety knowledge test. A score of 7/8 is required to pass. Passing records the test result only; it does not grant Driver Certification. Complete the separate Driver Application for management review.';
    const legacySeedMatches = (row, index) => {
      if (index >= 6) return false;
      const oldQuestion = drivingQuestions[index];
      const currentQuestion = driverKnowledgeQuestions[index];
      const letters = ['A', 'B', 'C', 'D'];
      const oldOptions = oldQuestion.options.map((_label, optionIndex) => ({
        label: letters[optionIndex],
        emoji: '',
        style: optionStyles[optionIndex],
        buttonChoice: true,
        allowChange: false,
        allowMultiple: false,
      }));
      const oldSeedQuestionMatches = row.label === oldQuestion.label
        && row.answer_type === 'choice'
        && row.required === 1
        && row.options_json === JSON.stringify(oldOptions)
        && row.correct_option === oldQuestion.correct
        && row.description_text === oldQuestion.options.map((label, optionIndex) => `${letters[optionIndex]}. ${label}`).join('\n')
        && row.divider_after_title === 1
        && row.divider_after_description === 1
        && row.image_url === ''
        && row.image_position === 'right'
        && row.image_section_enabled === 1
        && row.image_section_text === legacyImageTexts[index]
        && row.divider_after_image === 1;
      const interruptedMigrationOptions = currentQuestion.options.map((label, optionIndex) => ({
        label,
        emoji: '',
        style: optionStyles[optionIndex],
        buttonChoice: true,
        allowChange: false,
        allowMultiple: false,
      }));
      const interruptedMigrationMatches = row.label === currentQuestion.label
        && row.answer_type === 'choice'
        && row.required === 1
        && row.options_json === JSON.stringify(interruptedMigrationOptions)
        && row.correct_option === currentQuestion.correct
        && row.description_text === 'Choose the safest response.'
        && row.divider_after_title === 1
        && row.divider_after_description === 1
        && row.image_url === ''
        && row.image_position === 'right'
        && row.image_section_enabled === 0
        && row.image_section_text === ''
        && row.divider_after_image === 0;
      return oldSeedQuestionMatches || interruptedMigrationMatches;
    };
    const insertForm = db.prepare(`
      INSERT OR IGNORE INTO universal_forms
        (form_id, guild_id, name, description, workflow_type, passing_score, enabled, created_by, created_at, updated_at)
      VALUES (?, ?, 'GV GR Driver License Knowledge Test', ?, 'testing', 7, 0, 'system', ?, ?)
    `);
    const updateForm = db.prepare(`
      UPDATE universal_forms SET name = ?, description = ?, passing_score = ?, updated_at = ?
      WHERE form_id = ? AND workflow_type = 'testing'
    `);
    const findQuestion = db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? AND position = ?');
    const insertQuestion = db.prepare(`
      INSERT INTO universal_form_questions
        (question_id, form_id, position, label, answer_type, required, options_json, correct_option,
         description_text, divider_after_title, divider_after_description, image_url, image_position,
         image_section_enabled, image_section_text, divider_after_image)
      VALUES (?, ?, ?, ?, 'choice', 1, ?, ?, ?, 1, 1, ?, 'right', 1, ?, 1)
    `);
    const updateQuestion = db.prepare(`
      UPDATE universal_form_questions SET position = ?, label = ?, answer_type = 'choice', required = 1,
        options_json = ?, correct_option = ?, description_text = ?, divider_after_title = 1,
        divider_after_description = 1, image_url = ?, image_position = 'right',
        image_section_enabled = 1, image_section_text = ?, divider_after_image = 1
      WHERE question_id = ? AND form_id = ?
    `);
    db.transaction(() => {
      insertForm.run(formId, config.SERVER_ID, knowledgeTestDescription, now, now);
      updateForm.run('GV GR Driver License Knowledge Test', knowledgeTestDescription, 7, now, formId);
      for (const [index, question] of driverKnowledgeQuestions.entries()) {
        const letters = ['A', 'B', 'C', 'D'];
        const options = letters.map((letter, optionIndex) => ({
          label: letter,
          emoji: '',
          style: optionStyles[optionIndex],
          buttonChoice: true,
          allowChange: false,
          allowMultiple: false,
        }));
        const description = question.options.map((option, optionIndex) => `${letters[optionIndex]}. ${option}`).join('\n');
        const existing = findQuestion.get(formId, index);
        const questionId = existing?.question_id ?? createHash('sha256')
          .update(`${formId}:${index}`)
          .digest('hex')
          .slice(0, 32);
        if (existing && !legacySeedMatches(existing, index)) continue;
        if (existing) {
          updateQuestion.run(index, question.label, JSON.stringify(options), question.correct,
            description, question.imageUrl, question.imageText, questionId, formId);
        } else {
          insertQuestion.run(questionId, formId, index, question.label, JSON.stringify(options),
            question.correct, description, question.imageUrl, question.imageText);
        }
      }
      db.prepare('DELETE FROM universal_form_questions WHERE form_id = ? AND position >= 8').run(formId);
      db.prepare(`
        INSERT INTO settings (key, value) VALUES ('driver_knowledge_test_content_version', '5')
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run();
    })();
  }

  const quickCheck = db.pragma('quick_check')[0]?.quick_check ?? 'unknown';
  const tableCount = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'").get().count;
  db._gvStorageVerification = {
    databasePath: resolvedPath,
    quickCheck,
    tableCount,
    persistentVolume: Boolean(process.env.RAILWAY_VOLUME_MOUNT_PATH),
  };
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'business_worker_panels'").get()) {
    const updateWorkerPanel = db.prepare('UPDATE business_worker_panels SET buttons_json = ? WHERE business_id = ?');
    for (const row of db.prepare('SELECT business_id, buttons_json FROM business_worker_panels').all()) {
      try {
        const buttons = JSON.parse(row.buttons_json);
        if (!Array.isArray(buttons)) continue;
        let changed = false;
        const renamed = buttons.map((button) => {
          if (button.action === 'contact' && button.label === 'Contact Staff') {
            changed = true;
            return { ...button, label: 'Contact Admin' };
          }
          return button;
        });
        if (changed) updateWorkerPanel.run(JSON.stringify(renamed), row.business_id);
      } catch {
        // Leave malformed saved worker-panel JSON untouched.
      }
    }
  }
  const backupDirectory = path.join(path.dirname(resolvedPath), 'backups');
  fs.mkdirSync(backupDirectory, { recursive: true });
  const backupPath = path.join(backupDirectory, `database-${new Date().toISOString().replace(/[:.]/g, '')}.sqlite`);
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(resolvedPath, backupPath);
  } catch (error) {
    console.error('Could not create SQLite startup backup:', error.message);
  }
  return db;
}

module.exports = { createDatabase };