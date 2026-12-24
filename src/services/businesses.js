const { randomUUID } = require('node:crypto');
const ECONOMY_MAX_BALANCE = 50_000_000_000;
const MAX_OWNED_BUSINESSES = 3;

function makeId() {
  return randomUUID().replaceAll('-', '');
}

function normalizeBusinessName(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function normalizeImageUrl(value, required = false) {
  const urlValue = String(value ?? '').trim();
  if (!urlValue) return required ? { error: 'A public HTTPS banner image URL is required.' } : { value: '' };
  if (urlValue.length > 1024) return { error: 'Image URLs must be 1,024 characters or fewer.' };
  try {
    const url = new URL(urlValue);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
      return { error: 'Use a public HTTPS image URL without embedded credentials.' };
    }
  } catch {
    return { error: 'Enter a valid HTTPS image URL.' };
  }
  return { value: urlValue };
}

function validateProfile(input, { partial = false } = {}) {
  const name = input.name === undefined && partial
    ? undefined
    : normalizeBusinessName(input.name);
  if (name !== undefined && (!name || name.length > 80)) {
    return { error: 'Business names must be 1–80 characters.' };
  }
  const description = input.description === undefined && partial ? undefined : String(input.description ?? '').trim();
  const industry = input.industry === undefined && partial ? undefined : String(input.industry ?? '').trim();
  const location = input.location === undefined && partial ? undefined : String(input.location ?? '').trim();
  const customInfo = input.customInfo === undefined && partial ? undefined : String(input.customInfo ?? '').trim();
  if (description !== undefined && description.length > 1500) return { error: 'Business descriptions must be 1,500 characters or fewer.' };
  if (industry !== undefined && industry.length > 80) return { error: 'Industries must be 80 characters or fewer.' };
  if (location !== undefined && location.length > 100) return { error: 'Locations must be 100 characters or fewer.' };
  if (customInfo !== undefined && customInfo.length > 1500) return { error: 'Custom business information must be 1,500 characters or fewer.' };
  const banner = input.bannerUrl === undefined && partial
    ? { value: undefined }
    : normalizeImageUrl(input.bannerUrl, false);
  if (banner.error) return banner;
  const logo = input.logoUrl === undefined && partial
    ? { value: undefined }
    : normalizeImageUrl(input.logoUrl, partial ? false : true);
  if (logo.error) return logo;
  return {
    value: {
      name,
      nameKey: name?.toLocaleLowerCase('en-US'),
      description,
      industry,
      location,
      customInfo,
      bannerUrl: banner.value,
      logoUrl: logo.value,
    },
  };
}

function getBusiness(db, businessId, guildId) {
  return db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
    .get(businessId, guildId);
}

function listBusinessesForOwner(db, guildId, ownerId) {
  return db.prepare(`
    SELECT * FROM businesses
    WHERE guild_id = ? AND owner_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(guildId, ownerId, MAX_OWNED_BUSINESSES);
}

function businessCounts(db, businessId) {
  const employees = db.prepare(`
    SELECT COUNT(*) AS count FROM business_employees
    WHERE business_id = ? AND status = 'active'
  `).get(businessId).count;
  const openJobs = db.prepare(`
    SELECT COUNT(*) AS count FROM business_jobs
    WHERE business_id = ? AND active = 1
  `).get(businessId).count;
  const pendingApplications = db.prepare(`
    SELECT COUNT(*) AS count FROM business_applications
    WHERE business_id = ? AND status = 'pending'
  `).get(businessId).count;
  const rating = db.prepare(`
    SELECT COUNT(*) AS count, AVG(rating) AS average
    FROM business_ratings WHERE business_id = ?
  `).get(businessId);
  const items = db.prepare(`
    SELECT COUNT(*) AS count FROM business_shop_items
    WHERE business_id = ? AND active = 1 AND deleted = 0 AND stock != 0
  `).get(businessId).count;
  return {
    employees,
    openJobs,
    pendingApplications,
    ratingCount: rating.count,
    ratingAverage: rating.average ?? 0,
    ratingPercent: Math.round(((rating.average ?? 0) / 5) * 100),
    shopItems: items,
  };
}

function insertBusinessAudit(db, businessId, actorId, action, details = {}, now = new Date().toISOString()) {
  db.prepare(`
    INSERT INTO business_audit_log (business_id, actor_id, action, details_json, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(businessId, actorId, action, JSON.stringify(details), now);
}

function createBusiness(db, { guildId, ownerId, ...profile }, now = new Date().toISOString()) {
  const validated = validateProfile(profile);
  if (validated.error) return { ok: false, error: validated.error };
  const businessId = makeId();
  const defaults = [
    ['Apply for a Job', '📝', 'primary', 'apply', ''],
    ['Worker Panel', '👷', 'secondary', 'worker', ''],
    ['Shop', '🛍️', 'success', 'shop', ''],
  ];
  try {
    const result = db.transaction(() => {
      const owned = db.prepare('SELECT COUNT(*) AS count FROM businesses WHERE guild_id = ? AND owner_id = ?')
        .get(guildId, ownerId).count;
      if (owned >= MAX_OWNED_BUSINESSES) {
        return { ok: false, error: `You can own up to ${MAX_OWNED_BUSINESSES} businesses in this server.` };
      }
      db.prepare(`
        INSERT INTO businesses
          (business_id, guild_id, owner_id, name, name_key, description, industry, location,
           banner_url, logo_url, custom_info, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'closed', ?, ?)
      `).run(
        businessId, guildId, ownerId, validated.value.name, validated.value.nameKey,
        validated.value.description, validated.value.industry, validated.value.location,
        validated.value.bannerUrl, validated.value.logoUrl, validated.value.customInfo, now, now,
      );
      db.prepare('INSERT INTO business_accounts (business_id, balance, updated_at) VALUES (?, 0, ?)')
        .run(businessId, now);
      const addAction = db.prepare(`
        INSERT INTO business_panel_actions (business_id, position, label, emoji, style, action_type, action_value)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      defaults.forEach((action, position) => addAction.run(businessId, position, ...action));
      insertBusinessAudit(db, businessId, ownerId, 'created', { name: validated.value.name }, now);
      return { ok: true };
    })();
    if (!result.ok) return result;
  } catch (error) {
    if (String(error.message).includes('businesses.guild_id, businesses.name_key')) {
      return { ok: false, error: 'A business with that name already exists in this server.' };
    }
    throw error;
  }
  return { ok: true, business: getBusiness(db, businessId, guildId) };
}

function createDemoBusinesses(db, { guildId, ownerId }, now = new Date().toISOString()) {
  const definitions = [
    {
      name: 'GV GR Demo Tire Shop',
      description: 'A sample Greenville tire and auto service shop for testing business panels.',
      industry: 'Automotive',
      location: 'Downtown Greenville',
      logoUrl: 'https://placehold.co/128x128/4388D1/FFFFFF.png?text=TIRE+LOGO',
      bannerUrl: 'https://placehold.co/1200x360/2B2D31/4388D1.png?text=DEMO+TIRE+SHOP',
      fields: [
        { label: 'Services', value: 'Tire changes, repairs, and towing' },
        { label: 'Hours', value: 'Daily, 9 AM–8 PM' },
        { label: 'Phone', value: '555-0100' },
      ],
      jobs: [
        { title: 'Tire Technician', description: 'Repair and replace customer tires.', salary: 50, slots: 3 },
        { title: 'Tow Operator', description: 'Provide roadside assistance around Greenville.', salary: 60, slots: 2 },
      ],
      items: [
        { name: 'Tire Replacement', description: 'A complete tire replacement service.', price: 500, stock: -1 },
        { name: 'Roadside Repair Kit', description: 'A sample repair kit from the demo shop.', price: 250, stock: 10 },
      ],
    },
    {
      name: 'GV GR Demo Police Department',
      description: 'A sample Greenville Police Department for testing business panels and workflows.',
      industry: 'Public Safety',
      location: 'Greenville Police Station',
      logoUrl: 'https://placehold.co/128x128/244A73/FFFFFF.png?text=POLICE+LOGO',
      bannerUrl: 'https://placehold.co/1200x360/2B2D31/244A73.png?text=DEMO+POLICE+DEPARTMENT',
      fields: [
        { label: 'Dispatch', value: 'Call 911 for emergencies' },
        { label: 'Recruitment', value: 'Applications are open' },
        { label: 'Patrol Area', value: 'Greenville and surrounding roads' },
      ],
      jobs: [
        { title: 'Police Officer', description: 'Patrol Greenville and respond to calls.', salary: 75, slots: 4 },
        { title: 'Dispatcher', description: 'Coordinate emergency calls and patrol units.', salary: 60, slots: 2 },
      ],
      items: [
        { name: 'Police Radio', description: 'A sample radio for testing the business shop.', price: 100, stock: -1 },
        { name: 'Safety Vest', description: 'A sample reflective vest for testing shop inventory.', price: 75, stock: 10 },
      ],
    },
  ];
  const existing = definitions.map((definition) => db.prepare(`
    SELECT * FROM businesses WHERE guild_id = ? AND owner_id = ? AND name_key = ?
  `).get(guildId, ownerId, definition.name.toLocaleLowerCase('en-US')));
  for (const [index, definition] of definitions.entries()) {
    if (existing[index]) continue;
    const collision = db.prepare(`
      SELECT owner_id FROM businesses WHERE guild_id = ? AND name_key = ?
    `).get(guildId, definition.name.toLocaleLowerCase('en-US'));
    if (collision) return { ok: false, error: `The sample name "${definition.name}" is already in use in this server.` };
  }
  const missingCount = existing.filter((business) => !business).length;
  const ownedCount = db.prepare('SELECT COUNT(*) AS count FROM businesses WHERE guild_id = ? AND owner_id = ?')
    .get(guildId, ownerId).count;
  if (ownedCount + missingCount > MAX_OWNED_BUSINESSES) {
    return {
      ok: false,
      error: `Creating these two samples needs ${missingCount} free business slot${missingCount === 1 ? '' : 's'}. You can own up to ${MAX_OWNED_BUSINESSES} businesses.`,
    };
  }
  try {
    const businesses = db.transaction(() => definitions.map((definition, index) => {
      let business = existing[index];
      if (!business) {
        const created = createBusiness(db, {
          guildId,
          ownerId,
          name: definition.name,
          description: definition.description,
          industry: definition.industry,
          location: definition.location,
          logoUrl: definition.logoUrl,
          bannerUrl: definition.bannerUrl,
        }, now);
        if (!created.ok) throw new Error(`DEMO_BUSINESS_SETUP:${created.error}`);
        business = created.business;
        const fields = saveBusinessCustomFields(db, {
          businessId: business.business_id,
          ownerId,
          fields: definition.fields,
        }, now);
        if (!fields.ok) throw new Error(`DEMO_BUSINESS_SETUP:${fields.error}`);
        for (const job of definition.jobs) {
          const result = createBusinessJob(db, { businessId: business.business_id, ownerId, ...job }, now);
          if (!result.ok) throw new Error(`DEMO_BUSINESS_SETUP:${result.error}`);
        }
        for (const item of definition.items) {
          const result = createBusinessShopItem(db, { businessId: business.business_id, ownerId, ...item }, now);
          if (!result.ok) throw new Error(`DEMO_BUSINESS_SETUP:${result.error}`);
        }
      }
      return getBusiness(db, business.business_id, guildId);
    }))();
    return { ok: true, businesses, createdCount: missingCount };
  } catch (error) {
    if (error.message.startsWith('DEMO_BUSINESS_SETUP:')) {
      return { ok: false, error: error.message.slice('DEMO_BUSINESS_SETUP:'.length) };
    }
    throw error;
  }
}

function updateBusinessProfile(db, { businessId, guildId, ownerId, expectedRevision, ...changes }, now = new Date().toISOString()) {
  const current = getBusiness(db, businessId, guildId);
  if (!current || current.owner_id !== ownerId) return { ok: false, error: 'Only this business owner can edit its profile.' };
  if (Number(expectedRevision) !== current.revision) {
    return { ok: false, conflict: true, error: 'This profile changed in another editor. Refresh the dashboard and try again.' };
  }
  const validated = validateProfile({ ...changes }, { partial: true });
  if (validated.error) return { ok: false, error: validated.error };
  const next = {
    name: validated.value.name ?? current.name,
    nameKey: validated.value.nameKey ?? current.name_key,
    description: validated.value.description ?? current.description,
    industry: validated.value.industry ?? current.industry,
    location: validated.value.location ?? current.location,
    customInfo: validated.value.customInfo ?? current.custom_info,
    bannerUrl: validated.value.bannerUrl ?? current.banner_url,
    logoUrl: validated.value.logoUrl ?? current.logo_url,
    bannerPosition: changes.bannerPosition === 'bottom' ? 'bottom' : (changes.bannerPosition === 'top' ? 'top' : (current.banner_position === 'bottom' ? 'bottom' : 'top')),
  };
  try {
    const result = db.transaction(() => {
      const changed = db.prepare(`
        UPDATE businesses
        SET name = ?, name_key = ?, description = ?, industry = ?, location = ?,
            custom_info = ?, banner_url = ?, logo_url = ?, banner_position = ?, revision = revision + 1, updated_at = ?
        WHERE business_id = ? AND guild_id = ? AND owner_id = ? AND revision = ?
      `).run(
        next.name, next.nameKey, next.description, next.industry, next.location,
        next.customInfo, next.bannerUrl, next.logoUrl, next.bannerPosition, now,
        businessId, guildId, ownerId, current.revision,
      );
      if (!changed.changes) return {
        ok: false,
        conflict: true,
        error: 'This profile changed in another editor. Refresh the dashboard and try again.',
      };
      insertBusinessAudit(db, businessId, ownerId, 'profile_updated', { revision: current.revision + 1 }, now);
      return { ok: true };
    })();
    if (!result.ok) return result;
  } catch (error) {
    if (String(error.message).includes('businesses.guild_id, businesses.name_key')) {
      return { ok: false, error: 'A business with that name already exists in this server.' };
    }
    throw error;
  }
  return { ok: true, business: getBusiness(db, businessId, guildId) };
}

function setBusinessStatus(db, { businessId, guildId, ownerId, status }, now = new Date().toISOString()) {
  if (!['open', 'closed'].includes(status)) return { ok: false, error: 'Choose open or closed status.' };
  const updated = db.transaction(() => {
    const changed = db.prepare(`
      UPDATE businesses SET status = ?, revision = revision + 1, updated_at = ?
      WHERE business_id = ? AND guild_id = ? AND owner_id = ?
    `).run(status, now, businessId, guildId, ownerId);
    if (!changed.changes) return false;
    insertBusinessAudit(db, businessId, ownerId, 'status_changed', { status }, now);
    return true;
  })();
  if (!updated) return { ok: false, error: 'Only this business owner can update its status.' };
  return { ok: true, business: getBusiness(db, businessId, guildId) };
}

function fileBusinessBankruptcy(db, {
  businessId, guildId, ownerId, expectedRevision,
}) {
  const business = getBusiness(db, businessId, guildId);
  if (!business || business.owner_id !== ownerId) {
    return { ok: false, error: 'This business is no longer available to you.' };
  }
  if (business.revision !== Number(expectedRevision)) {
    return { ok: false, error: 'This business changed while you were confirming. Reopen the owner dashboard and try again.' };
  }
  const deleted = db.transaction(() => {
    const latest = getBusiness(db, businessId, guildId);
    if (!latest || latest.owner_id !== ownerId || latest.revision !== Number(expectedRevision)) return false;
    db.prepare('DELETE FROM business_shop_purchases WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM business_applications WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM business_employees WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM business_jobs WHERE business_id = ?').run(businessId);
    db.prepare(`
      DELETE FROM economy_transactions
      WHERE idempotency_key IN (
        SELECT idempotency_key FROM business_ledger
        WHERE business_id = ? AND idempotency_key IS NOT NULL
      )
    `).run(businessId);
    return db.prepare(`
      DELETE FROM businesses
      WHERE business_id = ? AND guild_id = ? AND owner_id = ? AND revision = ?
    `).run(businessId, guildId, ownerId, Number(expectedRevision)).changes === 1;
  })();
  return deleted
    ? { ok: true, business }
    : { ok: false, error: 'This business changed while you were confirming. Reopen the owner dashboard and try again.' };
}

function transferBusinessOwner(db, { businessId, guildId, newOwnerId, currentOwnerId = null }) {
  const business = getBusiness(db, businessId, guildId);
  if (!business) return { ok: false, error: 'This business is no longer available.' };
  if (currentOwnerId && business.owner_id !== currentOwnerId) {
    return { ok: false, error: 'Only the current business owner can transfer ownership.' };
  }
  if (!/^\d{17,20}$/.test(String(newOwnerId ?? ''))) {
    return { ok: false, error: 'Choose a valid new owner.' };
  }
  if (String(newOwnerId) === business.owner_id) {
    return { ok: false, error: 'That member is already the business owner.' };
  }
  const ownedCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM businesses
    WHERE guild_id = ? AND owner_id = ?
  `).get(guildId, newOwnerId).count;
  if (ownedCount >= MAX_OWNED_BUSINESSES) {
    return { ok: false, error: `That member already owns the maximum of ${MAX_OWNED_BUSINESSES} businesses.` };
  }
  const updated = db.prepare(`
    UPDATE businesses SET owner_id = ?, revision = revision + 1, updated_at = ?
    WHERE business_id = ? AND guild_id = ?
  `).run(newOwnerId, new Date().toISOString(), businessId, guildId);
  return updated.changes
    ? { ok: true, business: getBusiness(db, businessId, guildId) }
    : { ok: false, error: 'Ownership could not be transferred.' };
}

function removeBusinessByStaff(db, { businessId, guildId }) {
  const business = getBusiness(db, businessId, guildId);
  if (!business) return { ok: false, error: 'This business is no longer available.' };
  db.transaction(() => {
    db.prepare('DELETE FROM business_shop_purchases WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM business_applications WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM business_employees WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM business_jobs WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM businesses WHERE business_id = ? AND guild_id = ?').run(businessId, guildId);
  })();
  return { ok: true, business };
}

function listBusinessJobs(db, businessId, { activeOnly = false } = {}) {
  return db.prepare(`
    SELECT * FROM business_jobs
    WHERE business_id = ? ${activeOnly ? 'AND active = 1' : ''}
    ORDER BY active DESC, created_at DESC
    LIMIT 25
  `).all(businessId);
}

function createBusinessJob(db, { businessId, ownerId, title, description = '', salary = 0, slots = 1, roleId = '' }, now = new Date().toISOString()) {
  const business = db.prepare('SELECT * FROM businesses WHERE business_id = ? AND owner_id = ?')
    .get(businessId, ownerId);
  if (!business) return { ok: false, error: 'Only the business owner can create job openings.' };
  const cleanTitle = String(title ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  if (!cleanTitle || cleanTitle.length > 80 || cleanDescription.length > 1000) {
    return { ok: false, error: 'Job titles must be 1–80 characters and descriptions 1,000 characters or fewer.' };
  }
  if (!Number.isSafeInteger(salary) || salary < 0 || salary > ECONOMY_MAX_BALANCE) {
    return { ok: false, error: `Salary must be a whole number between 0 and ${ECONOMY_MAX_BALANCE.toLocaleString('en-US')}.` };
  }
  if (!Number.isSafeInteger(slots) || slots < 1 || slots > 100) {
    return { ok: false, error: 'Open positions must be between 1 and 100.' };
  }
  const cleanRoleId = String(roleId ?? '');
  if (cleanRoleId && !/^\d{17,20}$/.test(cleanRoleId)) {
    return { ok: false, error: 'Select a valid required role for this job.' };
  }
  const jobId = makeId();
  try {
    const result = db.transaction(() => {
      const count = db.prepare('SELECT COUNT(*) AS count FROM business_jobs WHERE business_id = ?')
        .get(businessId).count;
      if (count >= 25) return { ok: false, error: 'A business can have up to 25 job openings.' };
      db.prepare(`
        INSERT INTO business_jobs (job_id, business_id, title, description, salary, slots, role_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(jobId, businessId, cleanTitle, cleanDescription, salary, slots, cleanRoleId, now, now);
      insertBusinessAudit(db, businessId, ownerId, 'job_created', { jobId, title: cleanTitle }, now);
      return { ok: true };
    })();
    if (!result.ok) return result;
  } catch (error) {
    if (String(error.message).includes('business_jobs.business_id, business_jobs.title')) {
      return { ok: false, error: 'A job with that title already exists for this business.' };
    }
    throw error;
  }
  return { ok: true, job: db.prepare('SELECT * FROM business_jobs WHERE job_id = ?').get(jobId) };
}

function setBusinessJobActive(db, { businessId, ownerId, jobId, active }, now = new Date().toISOString()) {
  const updated = db.transaction(() => {
    const changed = db.prepare(`
      UPDATE business_jobs SET active = ?, updated_at = ?
      WHERE job_id = ? AND business_id = ?
        AND EXISTS (SELECT 1 FROM businesses WHERE business_id = ? AND owner_id = ?)
    `).run(active ? 1 : 0, now, jobId, businessId, businessId, ownerId);
    if (!changed.changes) return false;
    insertBusinessAudit(db, businessId, ownerId, active ? 'job_opened' : 'job_closed', { jobId }, now);
    return true;
  })();
  if (!updated) return { ok: false, error: 'That job is unavailable or you do not own this business.' };
  return { ok: true };
}

function applyForBusinessJob(db, { businessId, guildId, jobId, applicantId, message = '' }, now = new Date().toISOString()) {
  const cleanMessage = String(message ?? '').trim();
  if (cleanMessage.length > 2000) return { ok: false, error: 'Application notes must be 2,000 characters or fewer.' };
  const applicationId = makeId();
  try {
    const result = db.transaction(() => {
      const job = db.prepare(`
        SELECT j.*, b.status AS business_status, b.owner_id
        FROM business_jobs j JOIN businesses b ON b.business_id = j.business_id
        WHERE j.job_id = ? AND j.business_id = ? AND b.guild_id = ?
      `).get(jobId, businessId, guildId);
      if (!job || !job.active) return { ok: false, error: 'This job is no longer accepting applications.' };
      if (job.owner_id === applicantId) return { ok: false, error: 'Business owners cannot apply to their own job.' };
      const employee = db.prepare(`
        SELECT 1 FROM business_employees
        WHERE business_id = ? AND user_id = ? AND status = 'active'
      `).get(businessId, applicantId);
      if (employee) return { ok: false, error: 'You already work for this business.' };
      db.prepare(`
        INSERT INTO business_applications
          (application_id, business_id, job_id, applicant_id, message, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(applicationId, businessId, jobId, applicantId, cleanMessage, now, now);
      return { ok: true, applicationId };
    })();
    return result;
  } catch (error) {
    if (String(error.message).includes('business_applications.business_id, business_applications.job_id')) {
      return { ok: false, error: 'You already have a pending application for this job.' };
    }
    throw error;
  }
}

function decideBusinessApplication(db, { businessId, ownerId, applicationId, accept }, now = new Date().toISOString()) {
  return db.transaction(() => {
    const application = db.prepare(`
      SELECT a.*, j.slots, j.active AS job_active, b.owner_id
      FROM business_applications a
      JOIN business_jobs j ON j.job_id = a.job_id
      JOIN businesses b ON b.business_id = a.business_id
      WHERE a.application_id = ? AND a.business_id = ?
    `).get(applicationId, businessId);
    if (!application || application.owner_id !== ownerId) return { ok: false, error: 'That application is unavailable.' };
    if (application.status !== 'pending') return { ok: false, error: 'That application has already been reviewed.' };
    if (accept) {
      if (!application.job_active) return { ok: false, error: 'This job is closed. Reopen it before accepting applicants.' };
      const activeCount = db.prepare(`
        SELECT COUNT(*) AS count FROM business_employees
        WHERE business_id = ? AND job_id = ? AND status = 'active'
      `).get(businessId, application.job_id).count;
      if (activeCount >= application.slots) return { ok: false, error: 'This job has no open positions remaining.' };
      const existing = db.prepare(`
        SELECT 1 FROM business_employees WHERE business_id = ? AND user_id = ? AND status = 'active'
      `).get(businessId, application.applicant_id);
      if (existing) return { ok: false, error: 'This person already works for this business.' };
      db.prepare(`
        INSERT INTO business_employees (business_id, user_id, job_id, joined_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(businessId, application.applicant_id, application.job_id, now, now);
    }
    db.prepare(`
      UPDATE business_applications SET status = ?, reviewer_id = ?, updated_at = ?
      WHERE application_id = ? AND status = 'pending'
    `).run(accept ? 'accepted' : 'rejected', ownerId, now, applicationId);
    insertBusinessAudit(db, businessId, ownerId, accept ? 'application_accepted' : 'application_rejected',
      { applicationId, applicantId: application.applicant_id, jobId: application.job_id }, now);
    return { ok: true, application, status: accept ? 'accepted' : 'rejected' };
  })();
}

function saveBusinessCustomFields(db, { businessId, ownerId, fields }, now = new Date().toISOString()) {
  if (!Array.isArray(fields) || fields.length > 5) return { ok: false, error: 'Add up to five custom business information fields.' };
  const business = db.prepare('SELECT 1 FROM businesses WHERE business_id = ? AND owner_id = ?')
    .get(businessId, ownerId);
  if (!business) return { ok: false, error: 'Only this business owner can edit its information fields.' };
  const normalized = [];
  const keys = new Set();
  for (const [position, field] of fields.entries()) {
    const label = String(field.label ?? '').trim();
    const value = String(field.value ?? '').trim();
    const key = label.toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
    if (!label || label.length > 80 || !value || value.length > 500 || !key || keys.has(key)) {
      return { ok: false, error: 'Each custom field needs a unique 1–80 character label and a 1–500 character value.' };
    }
    keys.add(key);
    normalized.push({ key, label, value, position });
  }
  db.transaction(() => {
    db.prepare('DELETE FROM business_custom_fields WHERE business_id = ?').run(businessId);
    const insert = db.prepare(`
      INSERT INTO business_custom_fields (business_id, field_key, label, value, position)
      VALUES (?, ?, ?, ?, ?)
    `);
    normalized.forEach((field) => insert.run(businessId, field.key, field.label, field.value, field.position));
    db.prepare('UPDATE businesses SET revision = revision + 1, updated_at = ? WHERE business_id = ?')
      .run(now, businessId);
    insertBusinessAudit(db, businessId, ownerId, 'custom_fields_updated', { count: normalized.length }, now);
  })();
  return { ok: true };
}

function acquireBusinessLock(db, { lockType, businessId, actorId, token }, now = new Date()) {
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  return db.transaction(() => {
    const isoNow = now.toISOString();
    db.prepare('DELETE FROM business_locks WHERE lock_type = ? AND business_id = ? AND expires_at <= ?')
      .run(lockType, businessId, isoNow);
    // Edit sessions are private dashboard sessions and may be opened in multiple
    // channels by the same owner. They must never block another session.
    if (lockType === 'edit') {
      db.prepare(`
        INSERT INTO business_locks (lock_type, business_id, token, actor_id, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(lock_type, business_id) DO UPDATE SET
          token = excluded.token,
          actor_id = excluded.actor_id,
          expires_at = excluded.expires_at,
          created_at = excluded.created_at
      `).run(lockType, businessId, token, actorId, expiresAt, isoNow);
      return { acquired: true, expiresAt };
    }
    const existing = db.prepare('SELECT token, actor_id, expires_at FROM business_locks WHERE lock_type = ? AND business_id = ?')
      .get(lockType, businessId);
    if (existing && existing.token !== token) return { acquired: false, expiresAt: existing.expires_at };
    db.prepare(`
      INSERT INTO business_locks (lock_type, business_id, token, actor_id, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(lock_type, business_id) DO UPDATE SET
        expires_at = excluded.expires_at
    `).run(lockType, businessId, token, actorId, expiresAt, isoNow);
    return { acquired: true, expiresAt };
  })();
}

function releaseBusinessLock(db, { lockType, businessId, token }) {
  return db.prepare('DELETE FROM business_locks WHERE lock_type = ? AND business_id = ? AND token = ?')
    .run(lockType, businessId, token).changes > 0;
}

function acquireBusinessBankruptcyLock(db, { businessId, actorId, token }, now = new Date()) {
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  return db.transaction(() => {
    const isoNow = now.toISOString();
    db.prepare('DELETE FROM business_bankruptcy_locks WHERE business_id = ? AND expires_at <= ?')
      .run(businessId, isoNow);
    const existing = db.prepare('SELECT token, expires_at FROM business_bankruptcy_locks WHERE business_id = ?')
      .get(businessId);
    if (existing && existing.token !== token) return { acquired: false, expiresAt: existing.expires_at };
    db.prepare(`
      INSERT INTO business_bankruptcy_locks (business_id, token, actor_id, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(business_id) DO UPDATE SET expires_at = excluded.expires_at
    `).run(businessId, token, actorId, expiresAt, isoNow);
    return { acquired: true, expiresAt };
  })();
}

function releaseBusinessBankruptcyLock(db, { businessId, token }) {
  return db.prepare('DELETE FROM business_bankruptcy_locks WHERE business_id = ? AND token = ?')
    .run(businessId, token).changes > 0;
}

function assertBusinessOwner(db, businessId, ownerId) {
  const business = db.prepare('SELECT * FROM businesses WHERE business_id = ? AND owner_id = ?')
    .get(businessId, ownerId);
  if (!business) throw new Error('Only this business owner can manage its funds.');
  return business;
}

function fundBusiness(db, { businessId, ownerId, amount, idempotencyKey }, now = new Date().toISOString()) {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE) {
    return { ok: false, error: `Enter a whole amount between 1 and ${ECONOMY_MAX_BALANCE.toLocaleString('en-US')}.` };
  }
  const { ensureEconomyAccount, recordEconomyTransaction } = require('../commands/economy');
  return db.transaction(() => {
    assertBusinessOwner(db, businessId, ownerId);
    const user = ensureEconomyAccount(db, ownerId, now);
    const account = db.prepare('SELECT * FROM business_accounts WHERE business_id = ?').get(businessId);
    if (!account) throw new Error('The business account is missing.');
    if (user.wallet_balance < amount) return { ok: false, error: 'Your wallet does not have enough money.' };
    if (account.balance + amount > ECONOMY_MAX_BALANCE) return { ok: false, error: 'That deposit would exceed the business account limit.' };
    const nextWallet = user.wallet_balance - amount;
    const nextBalance = account.balance + amount;
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, total_transferred = total_transferred + ? WHERE user_id = ?')
      .run(nextWallet, amount, ownerId);
    db.prepare('UPDATE business_accounts SET balance = ?, updated_at = ? WHERE business_id = ?')
      .run(nextBalance, now, businessId);
    recordEconomyTransaction(db, {
      userId: ownerId,
      relatedUserId: businessId,
      type: 'business_fund',
      amount,
      walletAfter: nextWallet,
      bankAfter: user.bank_balance,
      description: 'Deposited personal funds into a business account.',
      metadata: { businessId },
      idempotencyKey,
      now,
    });
    db.prepare(`
      INSERT INTO business_ledger
        (ledger_id, business_id, actor_id, type, amount, balance_after, idempotency_key, metadata_json, created_at)
      VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?)
    `).run(makeId(), businessId, ownerId, amount, nextBalance, idempotencyKey, JSON.stringify({ source: 'owner_wallet' }), now);
    insertBusinessAudit(db, businessId, ownerId, 'funded', { amount }, now);
    return { ok: true, balance: nextBalance };
  })();
}

function payBusinessEmployee(db, { businessId, ownerId, employeeId, idempotencyKey }, now = new Date().toISOString()) {
  const { ensureEconomyAccount, recordEconomyTransaction } = require('../commands/economy');
  return db.transaction(() => {
    const business = assertBusinessOwner(db, businessId, ownerId);
    if (typeof idempotencyKey !== 'string' || !idempotencyKey) {
      return { ok: false, error: 'This paycheck could not be verified. Reopen the payroll panel and try again.' };
    }
    const previous = db.prepare(`
      SELECT business_id, related_user_id, type, amount, metadata_json
      FROM business_ledger WHERE idempotency_key = ?
    `).get(idempotencyKey);
    if (previous) {
      if (previous.business_id !== businessId || previous.related_user_id !== employeeId || previous.type !== 'payroll') {
        return { ok: false, error: 'This payment request was already used. Reopen the payroll panel and try again.' };
      }
      const owner = ensureEconomyAccount(db, ownerId, now);
      const source = JSON.parse(previous.metadata_json);
      const account = db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(businessId);
      return {
        ok: true,
        duplicate: true,
        amount: previous.amount,
        balance: account?.balance ?? 0,
        walletAfter: owner.wallet_balance,
        bankAfter: owner.bank_balance,
        walletPaid: source.walletPaid ?? 0,
        bankPaid: source.bankPaid ?? 0,
      };
    }
    const employee = db.prepare(`
      SELECT e.user_id, j.job_id, j.title, j.salary
      FROM business_employees e JOIN business_jobs j ON j.job_id = e.job_id
      WHERE e.business_id = ? AND e.user_id = ? AND e.status = 'active'
    `).get(businessId, employeeId);
    if (!employee) return { ok: false, error: 'That person is not an active employee of this business.' };
    if (employee.salary < 1) return { ok: false, error: 'Set a salary greater than zero for this job before paying this employee.' };
    const owner = ensureEconomyAccount(db, ownerId, now);
    const player = ensureEconomyAccount(db, employeeId, now);
    const account = db.prepare('SELECT * FROM business_accounts WHERE business_id = ?').get(businessId);
    if (!account) throw new Error('The business account is missing.');
    const available = owner.wallet_balance + owner.bank_balance;
    if (available < employee.salary) {
      const shortfall = employee.salary - available;
      return {
        ok: false,
        error: `Insufficient funds for this paycheck. It costs ${employee.salary.toLocaleString('en-US')}; your wallet has ${owner.wallet_balance.toLocaleString('en-US')} and bank has ${owner.bank_balance.toLocaleString('en-US')}. Add ${shortfall.toLocaleString('en-US')} and try again.`,
      };
    }
    if (player.wallet_balance + employee.salary > ECONOMY_MAX_BALANCE) {
      return { ok: false, error: 'This payment would exceed the employee wallet limit.' };
    }
    const walletPaid = Math.min(owner.wallet_balance, employee.salary);
    const bankPaid = employee.salary - walletPaid;
    const ownerWalletAfter = owner.wallet_balance - walletPaid;
    const ownerBankAfter = owner.bank_balance - bankPaid;
    const ownerTransferredAfter = owner.total_transferred + employee.salary;
    const nextWallet = player.wallet_balance + employee.salary;
    const lifetimeAfter = player.lifetime_earnings + employee.salary;
    if (!Number.isSafeInteger(ownerTransferredAfter) || !Number.isSafeInteger(lifetimeAfter)) {
      return { ok: false, error: 'This paycheck would exceed the safe transaction limit.' };
    }
    db.prepare(`
      UPDATE economy_accounts
      SET wallet_balance = ?, bank_balance = ?, total_transferred = ?
      WHERE user_id = ?
    `).run(ownerWalletAfter, ownerBankAfter, ownerTransferredAfter, ownerId);
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
      .run(nextWallet, lifetimeAfter, employeeId);
    recordEconomyTransaction(db, {
      userId: ownerId,
      relatedUserId: employeeId,
      type: 'business_salary_paid',
      amount: employee.salary,
      walletAfter: ownerWalletAfter,
      bankAfter: ownerBankAfter,
      description: `Salary paid to ${employee.title} at ${business.name}.`,
      metadata: { businessId, jobId: employee.job_id, walletPaid, bankPaid },
      idempotencyKey: `${idempotencyKey}:owner`,
      now,
    });
    recordEconomyTransaction(db, {
      userId: employeeId,
      relatedUserId: ownerId,
      type: 'business_salary',
      amount: employee.salary,
      walletAfter: nextWallet,
      bankAfter: player.bank_balance,
      description: 'Salary paid by a business owner.',
      metadata: { businessId, jobId: employee.job_id, jobTitle: employee.title },
      idempotencyKey: `${idempotencyKey}:employee`,
      now,
    });
    db.prepare(`
      INSERT INTO business_ledger
        (ledger_id, business_id, actor_id, related_user_id, type, amount, balance_after, idempotency_key, metadata_json, created_at)
      VALUES (?, ?, ?, ?, 'payroll', ?, ?, ?, ?, ?)
    `).run(makeId(), businessId, ownerId, employeeId, employee.salary, account.balance,
      idempotencyKey, JSON.stringify({ jobId: employee.job_id, jobTitle: employee.title, walletPaid, bankPaid }), now);
    insertBusinessAudit(db, businessId, ownerId, 'employee_paid', {
      employeeId, amount: employee.salary, jobId: employee.job_id, walletPaid, bankPaid,
    }, now);
    return {
      ok: true,
      amount: employee.salary,
      balance: account.balance,
      walletAfter: ownerWalletAfter,
      bankAfter: ownerBankAfter,
      walletPaid,
      bankPaid,
    };
  })();
}

function payAllBusinessEmployees(db, { businessId, ownerId, idempotencyKey }, now = new Date().toISOString()) {
  assertBusinessOwner(db, businessId, ownerId);
  const employees = db.prepare(`
    SELECT e.user_id, j.title, j.salary
    FROM business_employees e JOIN business_jobs j ON j.job_id = e.job_id
    WHERE e.business_id = ? AND e.status = 'active' AND j.salary > 0
  `).all(businessId);
  if (!employees.length) return { ok: false, error: 'There are no active employees with salaries to pay.' };
  const total = employees.reduce((sum, employee) => sum + employee.salary, 0);
  const { ensureEconomyAccount } = require('../commands/economy');
  const owner = ensureEconomyAccount(db, ownerId, now);
  if (owner.wallet_balance + owner.bank_balance < total) {
    return { ok: false, error: `Insufficient combined funds. All paychecks require ${total.toLocaleString('en-US')}.` };
  }
  return db.transaction(() => {
    const results = [];
    for (const employee of employees) {
      const result = payBusinessEmployee(db, {
        businessId,
        ownerId,
        employeeId: employee.user_id,
        idempotencyKey: `${idempotencyKey}:${employee.user_id}`,
      }, now);
      if (!result.ok) throw new Error(result.error);
      results.push({ ...result, userId: employee.user_id, title: employee.title });
    }
    return { ok: true, total, results };
  })();
}

function createBusinessShopItem(db, { businessId, ownerId, name, description = '', price, stock = -1 }, now = new Date().toISOString()) {
  assertBusinessOwner(db, businessId, ownerId);
  const cleanName = String(name ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  if (!cleanName || cleanName.length > 80 || cleanDescription.length > 500) {
    return { ok: false, error: 'Shop item names must be 1–80 characters and descriptions 500 characters or fewer.' };
  }
  if (!Number.isSafeInteger(price) || price < 1 || price > ECONOMY_MAX_BALANCE) {
    return { ok: false, error: `Prices must be between 1 and ${ECONOMY_MAX_BALANCE.toLocaleString('en-US')}.` };
  }
  if (!Number.isSafeInteger(stock) || stock < -1 || stock > 1_000_000) {
    return { ok: false, error: 'Stock must be -1 for unlimited or between 0 and 1,000,000.' };
  }
  const itemId = makeId();
  try {
    const result = db.transaction(() => {
      const count = db.prepare('SELECT COUNT(*) AS count FROM business_shop_items WHERE business_id = ? AND deleted = 0')
        .get(businessId).count;
      if (count >= 25) return { ok: false, error: 'A business can have up to 25 shop items.' };
      db.prepare(`
        INSERT INTO business_shop_items (item_id, business_id, name, description, price, stock, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(itemId, businessId, cleanName, cleanDescription, price, stock, now, now);
      insertBusinessAudit(db, businessId, ownerId, 'shop_item_created', { itemId, name: cleanName, price }, now);
      return { ok: true };
    })();
    if (!result.ok) return result;
  } catch (error) {
    if (String(error.message).includes('business_shop_items.business_id, business_shop_items.name')) {
      return { ok: false, error: 'A shop item with that name already exists.' };
    }
    throw error;
  }
  return { ok: true, item: db.prepare('SELECT * FROM business_shop_items WHERE item_id = ?').get(itemId) };
}

function createBusinessShopItemByAuthorizedActor(db, { businessId, actorId, name, description = '', price, stock = -1 }, now = new Date().toISOString()) {
  const cleanName = String(name ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  if (!cleanName || cleanName.length > 80 || cleanDescription.length > 500) {
    return { ok: false, error: 'Shop item names must be 1–80 characters and descriptions 500 characters or fewer.' };
  }
  if (!Number.isSafeInteger(price) || price < 1 || price > ECONOMY_MAX_BALANCE) {
    return { ok: false, error: `Prices must be between 1 and ${ECONOMY_MAX_BALANCE.toLocaleString('en-US')}.` };
  }
  if (!Number.isSafeInteger(stock) || stock < -1 || stock > 1_000_000) {
    return { ok: false, error: 'Stock must be -1 for unlimited or between 0 and 1,000,000.' };
  }
  const itemId = makeId();
  try {
    const result = db.transaction(() => {
      const count = db.prepare('SELECT COUNT(*) AS count FROM business_shop_items WHERE business_id = ? AND deleted = 0')
        .get(businessId).count;
      if (count >= 25) return { ok: false, error: 'A business can have up to 25 shop items.' };
      db.prepare(`
        INSERT INTO business_shop_items (item_id, business_id, name, description, price, stock, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(itemId, businessId, cleanName, cleanDescription, price, stock, now, now);
      insertBusinessAudit(db, businessId, actorId, 'shop_item_created', { itemId, name: cleanName, price, authorizedActor: true }, now);
      return { ok: true };
    })();
    if (!result.ok) return result;
  } catch (error) {
    if (String(error.message).includes('business_shop_items.business_id, business_shop_items.name')) {
      return { ok: false, error: 'A shop item with the name already exists.' };
    }
    throw error;
  }
  return { ok: true, item: db.prepare('SELECT * FROM business_shop_items WHERE item_id = ?').get(itemId) };
}

function updateBusinessShopItem(db, { businessId, ownerId, itemId, name, description = '', price, stock }, now = new Date().toISOString()) {
  const cleanName = String(name ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  if (!cleanName || cleanName.length > 80 || cleanDescription.length > 500) {
    return { ok: false, error: 'Shop item names must be 1–80 characters and descriptions 500 characters or fewer.' };
  }
  if (!Number.isSafeInteger(price) || price < 1 || price > ECONOMY_MAX_BALANCE) {
    return { ok: false, error: `Prices must be between 1 and ${ECONOMY_MAX_BALANCE.toLocaleString('en-US')}.` };
  }
  if (!Number.isSafeInteger(stock) || stock < -1 || stock > 1_000_000) {
    return { ok: false, error: 'Stock must be -1 for unlimited or between 0 and 1,000,000.' };
  }
  try {
    const updated = db.transaction(() => {
      const changed = db.prepare(`
        UPDATE business_shop_items
        SET name = ?, description = ?, price = ?, stock = ?, updated_at = ?
        WHERE item_id = ? AND business_id = ? AND deleted = 0
          AND EXISTS (SELECT 1 FROM businesses WHERE business_id = ? AND owner_id = ?)
      `).run(cleanName, cleanDescription, price, stock, now, itemId, businessId, businessId, ownerId);
      if (!changed.changes) return false;
      insertBusinessAudit(db, businessId, ownerId, 'shop_item_updated', { itemId, name: cleanName, price, stock }, now);
      return true;
    })();
    if (!updated) return { ok: false, error: 'That item is unavailable or you do not own this business.' };
  } catch (error) {
    if (String(error.message).includes('business_shop_items.business_id, business_shop_items.name')) {
      return { ok: false, error: 'A shop item with that name already exists.' };
    }
    throw error;
  }
  return { ok: true, item: db.prepare('SELECT * FROM business_shop_items WHERE item_id = ?').get(itemId) };
}

function removeBusinessShopItem(db, { businessId, ownerId, itemId }, now = new Date().toISOString()) {
  const removed = db.transaction(() => {
    const changed = db.prepare(`
      UPDATE business_shop_items SET active = 0, deleted = 1, updated_at = ?
      WHERE item_id = ? AND business_id = ? AND deleted = 0
        AND EXISTS (SELECT 1 FROM businesses WHERE business_id = ? AND owner_id = ?)
    `).run(now, itemId, businessId, businessId, ownerId);
    if (!changed.changes) return false;
    insertBusinessAudit(db, businessId, ownerId, 'shop_item_deleted', { itemId }, now);
    return true;
  })();
  if (!removed) return { ok: false, error: 'That item is unavailable or you do not own this business.' };
  return { ok: true };
}

function setBusinessShopItemActive(db, { businessId, ownerId, itemId, active }, now = new Date().toISOString()) {
  const updated = db.transaction(() => {
    const changed = db.prepare(`
      UPDATE business_shop_items SET active = ?, updated_at = ?
      WHERE item_id = ? AND business_id = ? AND deleted = 0
        AND EXISTS (SELECT 1 FROM businesses WHERE business_id = ? AND owner_id = ?)
    `).run(active ? 1 : 0, now, itemId, businessId, businessId, ownerId);
    if (!changed.changes) return false;
    insertBusinessAudit(db, businessId, ownerId, active ? 'shop_item_opened' : 'shop_item_closed', { itemId }, now);
    return true;
  })();
  if (!updated) return { ok: false, error: 'That item is unavailable or you do not own this business.' };
  return { ok: true };
}

function updateBusinessShopItemByAuthorizedActor(db, { businessId, actorId, itemId, name, description = '', price, stock }, now = new Date().toISOString()) {
  const cleanName = String(name ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  if (!cleanName || cleanName.length > 80 || cleanDescription.length > 500) {
    return { ok: false, error: 'Shop item names must be 1–80 characters and descriptions 500 characters or fewer.' };
  }
  if (!Number.isSafeInteger(price) || price < 1 || price > ECONOMY_MAX_BALANCE) {
    return { ok: false, error: `Prices must be between 1 and ${ECONOMY_MAX_BALANCE.toLocaleString('en-US')}.` };
  }
  if (!Number.isSafeInteger(stock) || stock < -1 || stock > 1_000_000) {
    return { ok: false, error: 'Stock must be -1 for unlimited or between 0 and 1,000,000.' };
  }
  const updated = db.prepare(`
    UPDATE business_shop_items SET name = ?, description = ?, price = ?, stock = ?, updated_at = ?
    WHERE item_id = ? AND business_id = ? AND deleted = 0
  `).run(cleanName, cleanDescription, price, stock, now, itemId, businessId);
  if (!updated.changes) return { ok: false, error: 'That shop item is unavailable.' };
  insertBusinessAudit(db, businessId, actorId, 'shop_item_updated', { itemId, name: cleanName, price, stock }, now);
  return { ok: true, item: db.prepare('SELECT * FROM business_shop_items WHERE item_id = ?').get(itemId) };
}

function setBusinessShopItemActiveByAuthorizedActor(db, { businessId, actorId, itemId, active }, now = new Date().toISOString()) {
  const updated = db.prepare(`
    UPDATE business_shop_items SET active = ?, updated_at = ?
    WHERE item_id = ? AND business_id = ? AND deleted = 0
  `).run(active ? 1 : 0, now, itemId, businessId);
  if (!updated.changes) return { ok: false, error: 'That shop item is unavailable.' };
  insertBusinessAudit(db, businessId, actorId, active ? 'shop_item_opened' : 'shop_item_closed', { itemId }, now);
  return { ok: true };
}

function removeBusinessShopItemByAuthorizedActor(db, { businessId, actorId, itemId }, now = new Date().toISOString()) {
  const removed = db.prepare(`
    UPDATE business_shop_items SET active = 0, deleted = 1, updated_at = ?
    WHERE item_id = ? AND business_id = ? AND deleted = 0
  `).run(now, itemId, businessId);
  if (!removed.changes) return { ok: false, error: 'That shop item is unavailable.' };
  insertBusinessAudit(db, businessId, actorId, 'shop_item_deleted', { itemId }, now);
  return { ok: true };
}

function listBusinessShopItems(db, businessId, { activeOnly = true } = {}) {
  return db.prepare(`
    SELECT * FROM business_shop_items
    WHERE business_id = ? AND deleted = 0 ${activeOnly ? 'AND active = 1 AND stock != 0' : ''}
    ORDER BY name
    LIMIT 25
  `).all(businessId);
}

function purchaseBusinessItem(db, { businessId, guildId, buyerId, itemId, quantity = 1, idempotencyKey }, now = new Date().toISOString()) {
  if (!guildId) return { ok: false, error: 'Choose a business from the current server.' };
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
    return { ok: false, error: 'Choose a quantity between 1 and 100.' };
  }
  const { ensureEconomyAccount, recordEconomyTransaction } = require('../commands/economy');
  return db.transaction(() => {
    const item = db.prepare(`
      SELECT i.*, b.status AS business_status, b.owner_id, b.name AS business_name
      FROM business_shop_items i JOIN businesses b ON b.business_id = i.business_id
      WHERE i.item_id = ? AND i.business_id = ? AND b.guild_id = ? AND i.deleted = 0
    `).get(itemId, businessId, guildId);
    if (!item) return { ok: false, error: 'This item is no longer in this business shop.' };
    if (!item.active) return { ok: false, error: 'This shop item is closed and cannot be purchased.' };
    if (item.stock !== -1 && item.stock < quantity) {
      return { ok: false, error: 'There is not enough stock to complete that purchase.' };
    }
    if (item.business_status !== 'open') {
      return { ok: false, error: 'This business shop is closed. The owner must open the business before purchases can be made.' };
    }
    const total = item.price * quantity;
    if (!Number.isSafeInteger(total) || total > ECONOMY_MAX_BALANCE) return { ok: false, error: 'That purchase exceeds the economy balance limit.' };
    const buyer = ensureEconomyAccount(db, buyerId, now);
    const account = db.prepare('SELECT * FROM business_accounts WHERE business_id = ?').get(businessId);
    if (buyer.wallet_balance + buyer.bank_balance < total) {
      return { ok: false, error: 'Your combined wallet and bank balance does not have enough money.' };
    }
    if (!account || account.balance + total > ECONOMY_MAX_BALANCE) return { ok: false, error: 'The business account cannot receive this payment right now.' };
    const walletPaid = Math.min(buyer.wallet_balance, total);
    const bankPaid = total - walletPaid;
    const walletAfter = buyer.wallet_balance - walletPaid;
    const bankAfter = buyer.bank_balance - bankPaid;
    const businessBalance = account.balance + total;
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ?, total_spent = total_spent + ? WHERE user_id = ?')
      .run(walletAfter, bankAfter, total, buyerId);
    db.prepare('UPDATE business_accounts SET balance = ?, updated_at = ? WHERE business_id = ?')
      .run(businessBalance, now, businessId);
    if (item.stock !== -1) {
      db.prepare('UPDATE business_shop_items SET stock = stock - ?, updated_at = ? WHERE item_id = ?')
        .run(quantity, now, itemId);
    }
    const purchaseId = makeId();
    db.prepare(`
      INSERT INTO business_shop_purchases (purchase_id, item_id, business_id, buyer_id, quantity, total, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(purchaseId, itemId, businessId, buyerId, quantity, total, now);
    recordEconomyTransaction(db, {
      userId: buyerId,
      relatedUserId: item.owner_id,
      type: 'business_shop_purchase',
      amount: total,
      walletAfter,
      bankAfter,
      description: `Purchased ${item.name} from ${item.business_name}.`,
      metadata: { businessId, itemId, quantity, purchaseId },
      idempotencyKey,
      now,
    });
    db.prepare(`
      INSERT INTO business_ledger
        (ledger_id, business_id, actor_id, related_user_id, type, amount, balance_after, idempotency_key, metadata_json, created_at)
      VALUES (?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?)
    `).run(makeId(), businessId, buyerId, buyerId, total, businessBalance, idempotencyKey,
      JSON.stringify({ itemId, itemName: item.name, quantity, purchaseId }), now);
    insertBusinessAudit(db, businessId, buyerId, 'shop_purchase_created', {
      purchaseId, itemId, itemName: item.name, quantity, total,
    }, now);
    return {
      ok: true, purchaseId, item, quantity, total, walletAfter, bankAfter,
      walletPaid, bankPaid, businessBalance,
    };
  })();
}

function getBusinessShopPurchase(db, purchaseId) {
  return db.prepare(`
    SELECT p.*, i.name AS item_name, i.description AS item_description,
      b.guild_id, b.owner_id, b.name AS business_name, b.industry,
      b.location, b.logo_url, b.employee_role_id, b.public_channel_id, b.public_thread_id
    FROM business_shop_purchases p
    JOIN business_shop_items i ON i.item_id = p.item_id
    JOIN businesses b ON b.business_id = p.business_id
    WHERE p.purchase_id = ?
  `).get(purchaseId);
}

function listBusinessShopPurchases(db, businessId, { pendingOnly = true } = {}) {
  return db.prepare(`
    SELECT p.purchase_id, p.buyer_id, p.quantity, p.total, p.created_at,
      p.fulfilled_at, i.name AS item_name
    FROM business_shop_purchases p
    JOIN business_shop_items i ON i.item_id = p.item_id
    WHERE p.business_id = ? AND p.deleted_at IS NULL
      ${pendingOnly ? 'AND p.fulfilled_at IS NULL' : ''}
    ORDER BY p.created_at DESC
    LIMIT 25
  `).all(businessId);
}

function fulfillBusinessShopPurchase(db, { purchaseId, actorId }, now = new Date().toISOString()) {
  return db.transaction(() => {
    const purchase = getBusinessShopPurchase(db, purchaseId);
    if (!purchase) return { ok: false, reason: 'missing' };
    if (purchase.deleted_at) return { ok: false, reason: 'deleted', purchase };
    if (purchase.fulfilled_at) return { ok: false, reason: 'already-fulfilled', purchase };
    const changed = db.prepare(`
      UPDATE business_shop_purchases SET fulfilled_at = ?, fulfilled_by = ?
      WHERE purchase_id = ? AND fulfilled_at IS NULL AND deleted_at IS NULL
    `).run(now, actorId, purchaseId);
    if (!changed.changes) {
      return { ok: false, reason: 'already-fulfilled', purchase: getBusinessShopPurchase(db, purchaseId) };
    }
    insertBusinessAudit(db, purchase.business_id, actorId, 'shop_purchase_fulfilled', {
      purchaseId, buyerId: purchase.buyer_id, itemName: purchase.item_name,
    }, now);
    return { ok: true, purchase: getBusinessShopPurchase(db, purchaseId) };
  })();
}

function hideBusinessShopPurchase(db, { purchaseId, actorId }, now = new Date().toISOString()) {
  return db.transaction(() => {
    const purchase = getBusinessShopPurchase(db, purchaseId);
    if (!purchase) return { ok: false, reason: 'missing' };
    if (purchase.deleted_at) return { ok: false, reason: 'already-deleted', purchase };
    const changed = db.prepare(`
      UPDATE business_shop_purchases SET deleted_at = ?, deleted_by = ?
      WHERE purchase_id = ? AND deleted_at IS NULL
    `).run(now, actorId, purchaseId);
    if (!changed.changes) {
      return { ok: false, reason: 'already-deleted', purchase: getBusinessShopPurchase(db, purchaseId) };
    }
    insertBusinessAudit(db, purchase.business_id, actorId, 'shop_purchase_hidden', {
      purchaseId, buyerId: purchase.buyer_id, itemName: purchase.item_name,
    }, now);
    return { ok: true, purchase: getBusinessShopPurchase(db, purchaseId) };
  })();
}

function claimBusinessShopPurchaseAnnouncement(db, { purchaseId }, now = new Date().toISOString()) {
  return db.transaction(() => {
    const purchase = getBusinessShopPurchase(db, purchaseId);
    if (!purchase) return { ok: false, reason: 'missing' };
    if (purchase.deleted_at) return { ok: false, reason: 'deleted', purchase };
    if (!purchase.fulfilled_at) return { ok: false, reason: 'not-fulfilled', purchase };
    if (purchase.announcement_status === 'published') return { ok: false, reason: 'already-published', purchase };
    const reclaimBefore = new Date(Date.parse(now) - 5 * 60 * 1000).toISOString();
    const claimed = db.prepare(`
      UPDATE business_shop_purchases
      SET announcement_status = 'publishing', announcement_started_at = ?
      WHERE purchase_id = ? AND deleted_at IS NULL AND fulfilled_at IS NOT NULL
        AND (announcement_status = 'none'
          OR (announcement_status = 'publishing' AND announcement_started_at < ?))
    `).run(now, purchaseId, reclaimBefore);
    if (!claimed.changes) {
      return { ok: false, reason: 'publishing', purchase: getBusinessShopPurchase(db, purchaseId) };
    }
    return { ok: true, purchase: getBusinessShopPurchase(db, purchaseId) };
  })();
}

function completeBusinessShopPurchaseAnnouncement(db, {
  purchaseId, actorId, channelId, messageId,
}, now = new Date().toISOString()) {
  return db.transaction(() => {
    const changed = db.prepare(`
      UPDATE business_shop_purchases
      SET announcement_status = 'published', announcement_started_at = NULL,
        announcement_channel_id = ?, announcement_message_id = ?
      WHERE purchase_id = ? AND announcement_status = 'publishing'
        AND announcement_message_id IS NULL
    `).run(channelId, messageId, purchaseId);
    if (!changed.changes) return { ok: false, reason: 'claim-lost' };
    const purchase = getBusinessShopPurchase(db, purchaseId);
    insertBusinessAudit(db, purchase.business_id, actorId, 'shop_purchase_announced', {
      purchaseId, channelId, messageId,
    }, now);
    return { ok: true, purchase };
  })();
}

function releaseBusinessShopPurchaseAnnouncement(db, purchaseId) {
  db.prepare(`
    UPDATE business_shop_purchases
    SET announcement_status = 'none', announcement_started_at = NULL
    WHERE purchase_id = ? AND announcement_status = 'publishing'
  `).run(purchaseId);
}

function rateBusiness(db, { businessId, guildId, userId, rating }, now = new Date().toISOString()) {
  if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5) return { ok: false, error: 'Choose a rating from 1 to 5 stars.' };
  const business = getBusiness(db, businessId, guildId);
  if (!business) return { ok: false, error: 'That business is no longer available.' };
  if (db.prepare('SELECT 1 FROM business_ratings WHERE business_id = ? AND user_id = ?').get(businessId, userId)) {
    return { ok: false, error: 'You have already rated this business. Multiple ratings are not allowed.' };
  }
  db.transaction(() => {
    db.prepare(`
      INSERT INTO business_ratings (business_id, user_id, rating, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(businessId, userId, rating, now, now);
    insertBusinessAudit(db, businessId, userId, 'rating_submitted', { rating }, now);
  })();
  return { ok: true, counts: businessCounts(db, businessId) };
}

function setBusinessRatingStyle(db, { businessId, ownerId, style }, now = new Date().toISOString()) {
  if (!['default', 'buttons', 'dropdown'].includes(style)) {
    return { ok: false, error: 'Choose the default rating style, star buttons, or dropdown.' };
  }
  const changed = db.transaction(() => {
    const result = db.prepare(`
      UPDATE businesses SET rating_style = ?, updated_at = ?
      WHERE business_id = ? AND owner_id = ?
    `).run(style, now, businessId, ownerId);
    if (!result.changes) return false;
    insertBusinessAudit(db, businessId, ownerId, 'rating_style_changed', { style }, now);
    return true;
  })();
  if (!changed) return { ok: false, error: 'That business is unavailable or you do not own it.' };
  return { ok: true, style };
}

module.exports = {
  ECONOMY_MAX_BALANCE,
  MAX_OWNED_BUSINESSES,
  acquireBusinessBankruptcyLock,
  acquireBusinessLock,
  applyForBusinessJob,
  businessCounts,
  createBusiness,
  createDemoBusinesses,
  createBusinessJob,
  createBusinessShopItem,
  createBusinessShopItemByAuthorizedActor,
  decideBusinessApplication,
  fundBusiness,
  fileBusinessBankruptcy,
  transferBusinessOwner,
  removeBusinessByStaff,
  getBusiness,
  getBusinessShopPurchase,
  claimBusinessShopPurchaseAnnouncement,
  completeBusinessShopPurchaseAnnouncement,
  fulfillBusinessShopPurchase,
  hideBusinessShopPurchase,
  insertBusinessAudit,
  listBusinessesForOwner,
  listBusinessJobs,
  listBusinessShopPurchases,
  listBusinessShopItems,
  makeId,
  normalizeImageUrl,
  normalizeBusinessName,
  payBusinessEmployee,
  payAllBusinessEmployees,
  purchaseBusinessItem,
  rateBusiness,
  releaseBusinessShopPurchaseAnnouncement,
  releaseBusinessLock,
  releaseBusinessBankruptcyLock,
  removeBusinessShopItem,
  saveBusinessCustomFields,
  setBusinessJobActive,
  setBusinessShopItemActive,
  updateBusinessShopItemByAuthorizedActor,
  setBusinessShopItemActiveByAuthorizedActor,
  removeBusinessShopItemByAuthorizedActor,
  setBusinessStatus,
  setBusinessRatingStyle,
  updateBusinessShopItem,
  updateBusinessProfile,
  validateProfile,
};
