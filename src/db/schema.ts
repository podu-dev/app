import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, check, foreignKey, index, integer, jsonb, pgSequence, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { MxEntry, PodRecords } from '@/lib/pods/records';

export type LastScan = { at: string; safe_browsing: boolean; resolves: boolean; reaches?: boolean };

export type AiCheck = {
  at: string;
  verdict: 'phishing' | 'suspicious' | 'clean' | 'unreadable';
  reason: string;
  brand?: string;
  url: string;
  flaggedAt?: string;
};

const ts = (name: string) => timestamp(name, { withTimezone: true });

const POD_NAME_RE = sql.raw(`'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$'`);

export const USER_LOCAL_ID_START = 1_000_000_000_000_000;
export const usersLocalIdSeq = pgSequence('users_local_id_seq', {
  startWith: USER_LOCAL_ID_START,
  minValue: USER_LOCAL_ID_START,
  maxValue: Number.MAX_SAFE_INTEGER,
});

export const users = pgTable(
  'users',
  {
    id: bigint('id', { mode: 'number' }).primaryKey(),
    login: text('login').notNull(),
    email: text('email'),
    emailVerified: boolean('email_verified').notNull().default(false),
    ghCreatedAt: ts('gh_created_at').notNull(),
    isAdmin: boolean('is_admin').notNull().default(false),
    bannedAt: ts('banned_at'),
    banReason: text('ban_reason'),
    podLimit: integer('pod_limit'),
    podLimitReason: text('pod_limit_reason'),
    lastLoginAt: ts('last_login_at'),
    notifyHealth: boolean('notify_health').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('users_pod_limit_check', sql`${t.podLimit} between 0 and 100`),
    check('users_pod_limit_reason_check', sql`${t.podLimit} is null or ${t.podLimitReason} is not null`),
    uniqueIndex('users_verified_email_uniq')
      .on(sql`translate(${t.email}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`)
      .where(sql`${t.emailVerified} and ${t.email} ~ '^[!-?A-~]*@[!-?A-~]*$'`),
  ],
);

export const providerAccounts = pgTable(
  'provider_accounts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: ['github', 'gitlab', 'google'] }).notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    login: text('login').notNull(),
    accountCreatedAt: ts('account_created_at').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastLoginAt: ts('last_login_at'),
  },
  (t) => [
    check('provider_accounts_provider_check', sql`${t.provider} in ('github','gitlab','google')`),
    check('provider_accounts_provider_account_id_check', sql`${t.providerAccountId} ~ '^[0-9]{1,32}$'`),
    uniqueIndex('provider_accounts_provider_account_uq').on(t.provider, t.providerAccountId),
    index('provider_accounts_user_idx').on(t.userId),
  ],
);

export const admins = pgTable(
  'admins',
  {
    provider: text('provider', { enum: ['github', 'gitlab', 'google'] }).notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    note: text('note').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'admins_pkey', columns: [t.provider, t.providerAccountId] }),
    foreignKey({ name: 'admins_user_id_fkey', columns: [t.userId], foreignColumns: [users.id] }).onDelete('restrict'),
    check('admins_provider_check', sql`${t.provider} in ('github', 'gitlab', 'google')`),
    check('admins_provider_account_id_check', sql`${t.providerAccountId} ~ '^[0-9]{1,32}$'`),
    check('admins_note_check', sql`length(${t.note}) between 1 and 500`),
  ],
);

export const adminSessions = pgTable(
  'admin_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    check('admin_sessions_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    foreignKey({
      name: 'admin_sessions_provider_provider_account_id_fkey',
      columns: [t.provider, t.providerAccountId],
      foreignColumns: [admins.provider, admins.providerAccountId],
    }).onDelete('cascade'),
    index('admin_sessions_account_idx').on(t.provider, t.providerAccountId),
    index('admin_sessions_expires_idx').on(t.expiresAt),
  ],
);

export const pods = pgTable(
  'pods',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull().unique(),
    userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id),
    host: text('host'),
    description: text('description'),
    records: jsonb('records').$type<PodRecords>().notNull(),
    status: text('status').notNull().default('pending'),
    dnsSyncedAt: ts('dns_synced_at'),
    dnsError: text('dns_error'),
    brokenSince: ts('broken_since'),
    unresolvedSince: ts('unresolved_since'),
    inactiveWarnedAt: ts('inactive_warned_at'),
    lastScan: jsonb('last_scan').$type<LastScan>(),
    reservedUntil: ts('reserved_until'),
    reminder7At: ts('reminder7_at'),
    reminder1At: ts('reminder1_at'),
    pointedAt: ts('pointed_at'),
    retargetedAt: ts('retargeted_at'),
    aiCheck: jsonb('ai_check').$type<AiCheck>(),
    pointSeq: integer('point_seq').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('pods_name_check', sql`${t.name} ~ ${POD_NAME_RE}`),
    check('pods_status_check', sql`${t.status} in ('reserved','pending','active','broken','suspended','deleting')`),
    check('pods_host_check', sql`${t.host} is not null or ${t.status} in ('reserved','suspended','deleting')`),
    check('pods_reserved_until_check', sql`${t.status} <> 'reserved' or ${t.reservedUntil} is not null`),
    index('pods_user_idx').on(t.userId),
    index('pods_status_idx').on(t.status),
    index('pods_reserved_until_idx').on(t.reservedUntil).where(sql`${t.status} = 'reserved'`),
  ],
);

export const podDdnsTokens = pgTable(
  'pod_ddns_tokens',
  {
    podId: bigint('pod_id', { mode: 'number' }).primaryKey().references(() => pods.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    lastIpChangeAt: ts('last_ip_change_at'),
  },
  (t) => [check('pod_ddns_tokens_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`)],
);

export const nsRequests = pgTable(
  'ns_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull().references(() => pods.id, { onDelete: 'cascade' }),
    nameservers: text('nameservers').array().notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    check('ns_requests_status_check', sql`${t.status} in ('open','approved','rejected')`),
    uniqueIndex('ns_requests_one_open').on(t.podId).where(sql`${t.status} = 'open'`),
  ],
);

export const mxRequests = pgTable(
  'mx_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull().references(() => pods.id, { onDelete: 'cascade' }),
    mailServers: jsonb('mail_servers').$type<MxEntry[]>().notNull(),
    provider: text('provider').notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    check('mx_requests_status_check', sql`${t.status} in ('open','approved','rejected')`),
    uniqueIndex('mx_requests_one_open').on(t.podId).where(sql`${t.status} = 'open'`),
  ],
);

export const nameRequests = pgTable(
  'name_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull(),
    userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    host: text('host'),
    records: jsonb('records').$type<PodRecords>(),
    status: text('status', { enum: ['open', 'approved', 'rejected'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    check('name_requests_name_check', sql`${t.name} ~ ${POD_NAME_RE}`),
    check('name_requests_status_check', sql`${t.status} in ('open','approved','rejected')`),
    uniqueIndex('name_requests_one_open').on(t.name).where(sql`${t.status} = 'open'`),
    index('name_requests_user_idx').on(t.userId),
  ],
);

export const dnsRecords = pgTable(
  'dns_records',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull(),
    type: text('type').notNull(),
    name: text('name').notNull(),
    value: text('value').notNull(),
    writtenAt: ts('written_at').notNull().defaultNow(),
  },
  (t) => [
    check('dns_records_type_check', sql`${t.type} in ('CNAME','A','MX','TXT','NS')`),
    uniqueIndex('dns_records_rec_uq').on(t.type, t.name, t.value),
    index('dns_records_pod_idx').on(t.podId),
  ],
);

export const sharedTxt = pgTable(
  'shared_txt',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podId: bigint('pod_id', { mode: 'number' }).notNull().references(() => pods.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    value: text('value').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('shared_txt_label_value_uq').on(t.label, t.value),
    index('shared_txt_label_idx').on(t.label),
    index('shared_txt_pod_idx').on(t.podId),
  ],
);

export const sharedTxtSync = pgTable('shared_txt_sync', {
  label: text('label').primaryKey(),
  version: integer('version').notNull().default(0),
  appliedVersion: integer('applied_version').notNull().default(0),
  leaseUntil: ts('lease_until'),
  leaseOwner: text('lease_owner'),
  alertedAt: ts('alerted_at'),
});

export const rateLimits = pgTable(
  'rate_limits',
  {
    bucket: text('bucket').notNull(),
    key: text('key').notNull(),
    windowStart: ts('window_start').notNull(),
    hits: integer('hits').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.key, t.windowStart] })],
);

export const reservedNames = pgTable(
  'reserved_names',
  {
    name: text('name').primaryKey(),
    action: text('action').notNull().default('add'),
    reason: text('reason').notNull(),
    match: text('match').notNull().default('token'),
    category: text('category'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('reserved_names_action_check', sql`${t.action} in ('add','allow')`),
    check('reserved_names_match_check', sql`${t.match} in ('exact','token','substring')`),
    check(
      'reserved_names_category_check',
      sql`${t.category} is null or (${t.action} = 'add' and ${t.category} in ('platform','technical','trust','brand','country','offensive','generic'))`,
    ),
  ],
);

export const abuseReports = pgTable(
  'abuse_reports',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    podName: text('pod_name').notNull(),
    reason: text('reason').notNull(),
    details: text('details').notNull(),
    reporterEmail: text('reporter_email'),
    status: text('status', { enum: ['open', 'actioned', 'dismissed'] }).notNull().default('open'),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    check('abuse_reports_status_check', sql`${t.status} in ('open','actioned','dismissed')`),
    index('abuse_reports_resolved_idx').on(t.resolvedAt),
  ],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: bigint('user_id', { mode: 'number' }),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    podName: text('pod_name'),
    before: jsonb('before'),
    after: jsonb('after'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('audit_pod_idx').on(t.podName, t.createdAt.desc()),
    index('audit_user_idx').on(t.userId, t.createdAt),
    index('audit_created_idx').on(t.createdAt),
  ],
);

export const mailConnection = pgTable(
  'mail_connection',
  {
    id: smallint('id').primaryKey().default(1),
    mailbox: text('mailbox').notNull(),
    status: text('status', { enum: ['connected', 'needs_reconnect', 'disconnected'] }).notNull(),
    refreshTokenEnc: text('refresh_token_enc'),
    accessTokenEnc: text('access_token_enc'),
    accessExpiresAt: ts('access_expires_at'),
    connectedAt: ts('connected_at'),
    connectedBy: bigint('connected_by', { mode: 'number' }),
    lastOkAt: ts('last_ok_at'),
    lastErrorAt: ts('last_error_at'),
    lastErrorCode: text('last_error_code'),
    grantedScopes: text('granted_scopes'),
    version: integer('version').notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('mail_connection_id_check', sql`${t.id} = 1`),
    check('mail_connection_status_check', sql`${t.status} in ('connected','needs_reconnect','disconnected')`),
  ],
);

export const deskOutbox = pgTable(
  'desk_outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    reportId: bigint('report_id', { mode: 'number' }).notNull(),
    kind: text('kind', { enum: ['report', 'status'] }).notNull(),
    body: jsonb('body').$type<Record<string, unknown>>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    firstAttemptAt: ts('first_attempt_at'),
    nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
    sentAt: ts('sent_at'),
    gaveUpAt: ts('gave_up_at'),
    lastError: text('last_error'),
    alertedAt: ts('alerted_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('desk_outbox_kind_check', sql`${t.kind} in ('report','status')`),
    uniqueIndex('desk_outbox_report_kind_uq').on(t.reportId, t.kind),
    index('desk_outbox_due_idx').on(t.nextAttemptAt).where(sql`${t.sentAt} is null and ${t.gaveUpAt} is null`),
  ],
);

export const cronRuns = pgTable('cron_runs', {
  job: text('job').primaryKey(),
  lastStartedAt: ts('last_started_at'),
  lastOkAt: ts('last_ok_at'),
  lastErrorAt: ts('last_error_at'),
  lastError: text('last_error'),
  lastSummary: jsonb('last_summary'),
});

export const transparencyCounts = pgTable(
  'transparency_counts',
  {
    month: text('month').notNull(),
    action: text('action', { enum: ['takedown', 'release'] }).notNull(),
    reason: text('reason').notNull(),
    count: integer('count').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.month, t.action, t.reason] }),
    check('transparency_counts_action_check', sql`${t.action} in ('takedown','release')`),
    check('transparency_counts_count_check', sql`${t.count} > 0`),
    check('transparency_counts_month_check', sql`${t.month} ~ '^[0-9]{4}-[0-9]{2}$'`),
  ],
);

export const announcements = pgTable(
  'announcements',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    kind: text('kind', { enum: ['bar', 'popup'] }).notNull(),
    tone: text('tone', { enum: ['info', 'warning'] }).notNull().default('info'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    linkText: text('link_text'),
    linkUrl: text('link_url'),
    where: text('where', { enum: ['dash', 'www', 'both'] }).notNull().default('both'),
    audience: text('audience', { enum: ['everyone', 'signed_in', 'admins'] }).notNull().default('everyone'),
    enabled: boolean('enabled').notNull().default(false),
    startsAt: ts('starts_at'),
    endsAt: ts('ends_at'),
    showOnce: boolean('show_once').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
  },
  (t) => [
    check('announcements_kind_check', sql`${t.kind} in ('bar','popup')`),
    check('announcements_tone_check', sql`${t.tone} in ('info','warning')`),
    check('announcements_where_check', sql`${t.where} in ('dash','www','both')`),
    check('announcements_audience_check', sql`${t.audience} in ('everyone','signed_in','admins')`),
    check('announcements_title_check', sql`char_length(${t.title}) between 1 and 80`),
    check('announcements_body_check', sql`char_length(${t.body}) <= 300`),
    check('announcements_link_text_check', sql`${t.linkText} is null or char_length(${t.linkText}) between 1 and 60`),
    check('announcements_link_url_check', sql`${t.linkUrl} is null or (${t.linkUrl} like 'https://%' and char_length(${t.linkUrl}) <= 500)`),
    check('announcements_link_pair_check', sql`(${t.linkText} is null) = (${t.linkUrl} is null)`),
    check('announcements_dates_check', sql`${t.startsAt} is null or ${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  ],
);

export const aiUsage = pgTable(
  'ai_usage',
  {
    month: text('month').primaryKey(),
    calls: integer('calls').notNull().default(0),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [check('ai_usage_month_check', sql`${t.month} ~ '^[0-9]{4}-[0-9]{2}$'`)],
);
