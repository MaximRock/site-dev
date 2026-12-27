import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, chmod } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import {
  isSpamLevel,
  isSpamReason,
  type SpamLevel,
  type SpamReason,
} from "./lead-anti-spam.ts";
import { LEAD_KINDS, type LeadDetail, type LeadKind } from "../data/lead-forms.ts";

export const SCHEMA_VERSION = 2 as const;
const PREVIOUS_SCHEMA_VERSION = 1;

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const RETENTION_MS = {
  sentLead: 365 * DAY_MS,
  undeliveredLead: 24 * HOUR_MS,
  securityMeta: 30 * DAY_MS,
  tokenTtl: 24 * HOUR_MS,
  route: 90 * DAY_MS,
  draft: 10 * MINUTE_MS,
  idempotency: 24 * HOUR_MS,
  processedUpdate: 48 * HOUR_MS,
  orphan: 30 * DAY_MS,
  rateLimit: 48 * HOUR_MS,
  spamBlock: 30 * DAY_MS,
} as const;

export type OwnerDeliveryStatus = "pending" | "sent" | "failed";

export type RouteKind =
  | "client_text"
  | "client_media_header"
  | "client_media"
  | "client_notice";

export type DraftState = "pending" | "sending" | "sent" | "failed" | "cancelled";

export interface SecurityMeta {
  suspiciouslyFast: boolean;
  formStartedAt: string | null;
  recordedAt: string;
  spamScore?: number;
  spamLevel?: SpamLevel;
  reasons?: SpamReason[];
  ipHash?: string | null;
  userAgent?: string | null;
  referer?: string | null;
}

export interface LeadRecord {
  id: string;
  code: string;
  name: string;
  contact: string;
  task: string;
  taskLabel: string;
  kind?: LeadKind;
  kindLabel?: string;
  details?: LeadDetail[];
  comment: string;
  consent: boolean;
  createdAt: string;
  ownerDeliveryStatus: OwnerDeliveryStatus;
  ownerDeliveryErrorCode: string | null;
  tokenHash: string | null;
  tokenExpiresAt: string | null;
  tokenUsedAt: string | null;
  telegramChatId: number | null;
  boundAt: string | null;
  securityMeta: SecurityMeta | null;
}

export interface RouteRecord {
  ownerMessageId: number;
  leadId: string | null;
  clientChatId: number;
  kind: RouteKind;
  createdAt: string;
}

export interface DraftRecord {
  id: string;
  leadId: string | null;
  clientChatId: number;
  ownerChatId: number;
  ownerSourceMessageId: number;
  cardMessageId: number | null;
  state: DraftState;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  errorCode: string | null;
}

export interface IdempotencyRecord {
  key: string;
  leadId: string;
  createdAt: string;
  expiresAt: string;
}

export interface ProcessedUpdateRecord {
  updateId: number;
  processedAt: string;
  expiresAt: string;
}

export interface OrphanRecord {
  chatId: number;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
}

export interface RateLimitRecord {
  chatId: number;
  windowStartedAt: string | null;
  windowCount: number;
  dayStartedAt: string | null;
  dayCount: number;
  lastNoticeAt: string | null;
  updatedAt: string;
  expiresAt: string;
}

export type SpamBlockKind = "contact" | "comment";

export interface SpamBlockRecord {
  id: string;
  kind: SpamBlockKind;
  valueHash: string;
  source: "owner";
  sourceLeadId: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface StoreData {
  schemaVersion: typeof SCHEMA_VERSION;
  updatedAt: string | null;
  leads: LeadRecord[];
  routes: RouteRecord[];
  drafts: DraftRecord[];
  idempotency: IdempotencyRecord[];
  processedUpdates: ProcessedUpdateRecord[];
  orphans: OrphanRecord[];
  rateLimits: RateLimitRecord[];
  spamBlocks: SpamBlockRecord[];
}

export interface CleanupSummary {
  changed: boolean;
  leadsRemoved: number;
  routesRemoved: number;
  draftsRemoved: number;
  idempotencyRemoved: number;
  processedUpdatesRemoved: number;
  orphansRemoved: number;
  rateLimitsRemoved: number;
  spamBlocksRemoved: number;
  tokensExpired: number;
  securityMetaCleared: number;
}

export interface LeadStoreLogger {
  error(message: string): void;
  warn(message: string): void;
}

export interface LeadStoreOptions {
  path?: string;
  now?: () => Date;
  logger?: LeadStoreLogger;
}

export class UnsupportedSchemaVersionError extends Error {
  observedVersion: number;

  constructor(version: number) {
    super(`Unsupported lead store schema version: ${version}`);
    this.name = "UnsupportedSchemaVersionError";
    this.observedVersion = version;
  }
}

const defaultLogger: LeadStoreLogger = {
  error: (message) => console.error(message),
  warn: (message) => console.warn(message),
};

const ROUTE_KINDS: ReadonlySet<string> = new Set<RouteKind>([
  "client_text",
  "client_media_header",
  "client_media",
  "client_notice",
]);

const DELIVERY_STATUSES: ReadonlySet<string> = new Set<OwnerDeliveryStatus>([
  "pending",
  "sent",
  "failed",
]);

const DRAFT_STATES: ReadonlySet<string> = new Set<DraftState>([
  "pending",
  "sending",
  "sent",
  "failed",
  "cancelled",
]);

const SPAM_BLOCK_KINDS: ReadonlySet<string> = new Set<SpamBlockKind>([
  "contact",
  "comment",
]);

const LEAD_KIND_SET: ReadonlySet<string> = new Set(LEAD_KINDS);
const MAX_DETAILS_PER_LEAD = 12;
const MAX_DETAIL_LABEL_LENGTH = 100;
const MAX_DETAIL_VALUE_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isIntegerOrNull(value: unknown): value is number | null {
  return value === null || isInteger(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isTimestampOrNull(value: unknown): value is string | null {
  return value === null || isTimestamp(value);
}

function isSecurityMeta(value: unknown): value is SecurityMeta {
  if (!isRecord(value)) return false;
  if (
    !isBoolean(value.suspiciouslyFast) ||
    !isTimestampOrNull(value.formStartedAt) ||
    !isTimestamp(value.recordedAt)
  ) {
    return false;
  }
  if (value.spamScore !== undefined && !isNonNegativeInteger(value.spamScore)) {
    return false;
  }
  if (value.spamLevel !== undefined && !isSpamLevel(value.spamLevel)) {
    return false;
  }
  if (
    value.reasons !== undefined &&
    (!Array.isArray(value.reasons) ||
      value.reasons.length > 20 ||
      !value.reasons.every(isSpamReason))
  ) {
    return false;
  }
  if (
    value.ipHash !== undefined &&
    !(value.ipHash === null || (isString(value.ipHash) && /^[a-f0-9]{64}$/.test(value.ipHash)))
  ) {
    return false;
  }
  if (value.userAgent !== undefined && !isStringOrNull(value.userAgent)) {
    return false;
  }
  if (value.referer !== undefined && !isStringOrNull(value.referer)) {
    return false;
  }
  return true;
}

function isLeadDetail(value: unknown): value is LeadDetail {
  return (
    isRecord(value) &&
    isString(value.label) &&
    value.label.length > 0 &&
    value.label.length <= MAX_DETAIL_LABEL_LENGTH &&
    isString(value.value) &&
    value.value.length <= MAX_DETAIL_VALUE_LENGTH
  );
}

function isLeadRecord(value: unknown): value is LeadRecord {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.code) &&
    isString(value.name) &&
    isString(value.contact) &&
    isString(value.task) &&
    isString(value.taskLabel) &&
    (value.kind === undefined ||
      (isString(value.kind) && LEAD_KIND_SET.has(value.kind))) &&
    (value.kindLabel === undefined ||
      (isString(value.kindLabel) &&
        value.kindLabel.length > 0 &&
        value.kindLabel.length <= MAX_DETAIL_LABEL_LENGTH)) &&
    (value.details === undefined ||
      (Array.isArray(value.details) &&
        value.details.length <= MAX_DETAILS_PER_LEAD &&
        value.details.every(isLeadDetail))) &&
    isString(value.comment) &&
    isBoolean(value.consent) &&
    isTimestamp(value.createdAt) &&
    typeof value.ownerDeliveryStatus === "string" &&
    DELIVERY_STATUSES.has(value.ownerDeliveryStatus) &&
    isStringOrNull(value.ownerDeliveryErrorCode) &&
    isStringOrNull(value.tokenHash) &&
    isTimestampOrNull(value.tokenExpiresAt) &&
    isTimestampOrNull(value.tokenUsedAt) &&
    isIntegerOrNull(value.telegramChatId) &&
    isTimestampOrNull(value.boundAt) &&
    (value.securityMeta === null || isSecurityMeta(value.securityMeta))
  );
}

function isRouteRecord(value: unknown): value is RouteRecord {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.ownerMessageId) &&
    isStringOrNull(value.leadId) &&
    isInteger(value.clientChatId) &&
    typeof value.kind === "string" &&
    ROUTE_KINDS.has(value.kind) &&
    isTimestamp(value.createdAt)
  );
}

function isDraftRecord(value: unknown): value is DraftRecord {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isStringOrNull(value.leadId) &&
    isInteger(value.clientChatId) &&
    isInteger(value.ownerChatId) &&
    isInteger(value.ownerSourceMessageId) &&
    isIntegerOrNull(value.cardMessageId) &&
    typeof value.state === "string" &&
    DRAFT_STATES.has(value.state) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.expiresAt) &&
    isTimestampOrNull(value.decidedAt) &&
    isStringOrNull(value.errorCode)
  );
}

function isIdempotencyRecord(value: unknown): value is IdempotencyRecord {
  if (!isRecord(value)) return false;
  return (
    isString(value.key) &&
    isString(value.leadId) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.expiresAt)
  );
}

function isProcessedUpdateRecord(value: unknown): value is ProcessedUpdateRecord {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.updateId) &&
    isTimestamp(value.processedAt) &&
    isTimestamp(value.expiresAt)
  );
}

function isOrphanRecord(value: unknown): value is OrphanRecord {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.chatId) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.lastActivityAt) &&
    isTimestamp(value.expiresAt)
  );
}

function isRateLimitRecord(value: unknown): value is RateLimitRecord {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.chatId) &&
    isTimestampOrNull(value.windowStartedAt) &&
    isNonNegativeInteger(value.windowCount) &&
    isTimestampOrNull(value.dayStartedAt) &&
    isNonNegativeInteger(value.dayCount) &&
    isTimestampOrNull(value.lastNoticeAt) &&
    isTimestamp(value.updatedAt) &&
    isTimestamp(value.expiresAt)
  );
}

function isSpamBlockRecord(value: unknown): value is SpamBlockRecord {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    typeof value.kind === "string" &&
    SPAM_BLOCK_KINDS.has(value.kind) &&
    isString(value.valueHash) &&
    /^[a-f0-9]{64}$/.test(value.valueHash) &&
    value.source === "owner" &&
    isStringOrNull(value.sourceLeadId) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.expiresAt)
  );
}

type StoreDataBase = Omit<StoreData, "schemaVersion" | "spamBlocks">;

function validateBaseStoreData(raw: Record<string, unknown>): StoreDataBase | null {
  if (raw.updatedAt !== null && !isTimestamp(raw.updatedAt)) return null;
  if (
    !Array.isArray(raw.leads) ||
    !raw.leads.every(isLeadRecord) ||
    !Array.isArray(raw.routes) ||
    !raw.routes.every(isRouteRecord) ||
    !Array.isArray(raw.drafts) ||
    !raw.drafts.every(isDraftRecord) ||
    !Array.isArray(raw.idempotency) ||
    !raw.idempotency.every(isIdempotencyRecord) ||
    !Array.isArray(raw.processedUpdates) ||
    !raw.processedUpdates.every(isProcessedUpdateRecord) ||
    !Array.isArray(raw.orphans) ||
    !raw.orphans.every(isOrphanRecord) ||
    !Array.isArray(raw.rateLimits) ||
    !raw.rateLimits.every(isRateLimitRecord)
  ) {
    return null;
  }

  return {
    updatedAt: raw.updatedAt as string | null,
    leads: raw.leads as LeadRecord[],
    routes: raw.routes as RouteRecord[],
    drafts: raw.drafts as DraftRecord[],
    idempotency: raw.idempotency as IdempotencyRecord[],
    processedUpdates: raw.processedUpdates as ProcessedUpdateRecord[],
    orphans: raw.orphans as OrphanRecord[],
    rateLimits: raw.rateLimits as RateLimitRecord[],
  };
}

function validateStoreData(raw: Record<string, unknown>): StoreData | null {
  if (raw.schemaVersion !== SCHEMA_VERSION) return null;
  const base = validateBaseStoreData(raw);
  if (!base) return null;
  if (
    !Array.isArray(raw.spamBlocks) ||
    !raw.spamBlocks.every(isSpamBlockRecord)
  ) {
    return null;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    ...base,
    spamBlocks: raw.spamBlocks as SpamBlockRecord[],
  };
}

function validateV1StoreData(raw: Record<string, unknown>): StoreDataBase | null {
  if (raw.schemaVersion !== PREVIOUS_SCHEMA_VERSION) return null;
  return validateBaseStoreData(raw);
}

function createEmptyState(): StoreData {
  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: null,
    leads: [],
    routes: [],
    drafts: [],
    idempotency: [],
    processedUpdates: [],
    orphans: [],
    rateLimits: [],
    spamBlocks: [],
  };
}

function timestampMs(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isExpiredAt(value: string, nowMs: number): boolean {
  const parsed = timestampMs(value);
  return parsed === null || parsed <= nowMs;
}

function isOlderThan(value: string, ttlMs: number, nowMs: number): boolean {
  const parsed = timestampMs(value);
  return parsed === null || nowMs - parsed >= ttlMs;
}

function createEmptySummary(): CleanupSummary {
  return {
    changed: false,
    leadsRemoved: 0,
    routesRemoved: 0,
    draftsRemoved: 0,
    idempotencyRemoved: 0,
    processedUpdatesRemoved: 0,
    orphansRemoved: 0,
    rateLimitsRemoved: 0,
    spamBlocksRemoved: 0,
    tokensExpired: 0,
    securityMetaCleared: 0,
  };
}

export function runCleanup(state: StoreData, nowMs: number): CleanupSummary {
  const summary = createEmptySummary();

  const remainingLeadIds = new Set<string>();
  state.leads = state.leads.filter((lead) => {
    const ttlMs =
      lead.ownerDeliveryStatus === "sent"
        ? RETENTION_MS.sentLead
        : RETENTION_MS.undeliveredLead;
    if (isOlderThan(lead.createdAt, ttlMs, nowMs)) {
      summary.leadsRemoved += 1;
      return false;
    }
    remainingLeadIds.add(lead.id);
    return true;
  });

  for (const lead of state.leads) {
    if (
      lead.tokenHash !== null &&
      lead.tokenExpiresAt !== null &&
      isExpiredAt(lead.tokenExpiresAt, nowMs)
    ) {
      lead.tokenHash = null;
      lead.tokenExpiresAt = null;
      summary.tokensExpired += 1;
    }
    if (lead.securityMeta !== null && isOlderThan(lead.securityMeta.recordedAt, RETENTION_MS.securityMeta, nowMs)) {
      lead.securityMeta = null;
      summary.securityMetaCleared += 1;
    }
  }

  const remainingOrphanChatIds = new Set<number>();
  state.orphans = state.orphans.filter((orphan) => {
    if (isExpiredAt(orphan.expiresAt, nowMs)) {
      summary.orphansRemoved += 1;
      return false;
    }
    remainingOrphanChatIds.add(orphan.chatId);
    return true;
  });

  state.routes = state.routes.filter((route) => {
    const leadGone = route.leadId !== null && !remainingLeadIds.has(route.leadId);
    const orphanGone = route.leadId === null && !remainingOrphanChatIds.has(route.clientChatId);
    if (leadGone || orphanGone || isOlderThan(route.createdAt, RETENTION_MS.route, nowMs)) {
      summary.routesRemoved += 1;
      return false;
    }
    return true;
  });

  state.drafts = state.drafts.filter((draft) => {
    const leadGone = draft.leadId !== null && !remainingLeadIds.has(draft.leadId);
    const orphanGone = draft.leadId === null && !remainingOrphanChatIds.has(draft.clientChatId);
    if (leadGone || orphanGone || isExpiredAt(draft.expiresAt, nowMs)) {
      summary.draftsRemoved += 1;
      return false;
    }
    return true;
  });

  state.idempotency = state.idempotency.filter((entry) => {
    if (isExpiredAt(entry.expiresAt, nowMs) || !remainingLeadIds.has(entry.leadId)) {
      summary.idempotencyRemoved += 1;
      return false;
    }
    return true;
  });

  state.processedUpdates = state.processedUpdates.filter((entry) => {
    if (isExpiredAt(entry.expiresAt, nowMs)) {
      summary.processedUpdatesRemoved += 1;
      return false;
    }
    return true;
  });

  state.rateLimits = state.rateLimits.filter((entry) => {
    if (isExpiredAt(entry.expiresAt, nowMs)) {
      summary.rateLimitsRemoved += 1;
      return false;
    }
    return true;
  });

  state.spamBlocks = state.spamBlocks.filter((block) => {
    const expired = isExpiredAt(block.expiresAt, nowMs);
    const sourceGone =
      block.sourceLeadId !== null && !remainingLeadIds.has(block.sourceLeadId);
    if (expired || sourceGone) {
      summary.spamBlocksRemoved += 1;
      return false;
    }
    return true;
  });

  summary.changed =
    summary.leadsRemoved > 0 ||
    summary.routesRemoved > 0 ||
    summary.draftsRemoved > 0 ||
    summary.idempotencyRemoved > 0 ||
    summary.processedUpdatesRemoved > 0 ||
    summary.orphansRemoved > 0 ||
    summary.rateLimitsRemoved > 0 ||
    summary.spamBlocksRemoved > 0 ||
    summary.tokensExpired > 0 ||
    summary.securityMetaCleared > 0;

  return summary;
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

export function resolveStorePath(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.LEAD_STORE_PATH?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), ".data/leads.json");
}

export class LeadStore {
  readonly path: string;

  private readonly now: () => Date;
  private readonly logger: LeadStoreLogger;
  private state: StoreData = createEmptyState();
  private initPromise: Promise<void> | null = null;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: LeadStoreOptions = {}) {
    this.path = path.resolve(options.path ?? resolveStorePath());
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? defaultLogger;
  }

  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.load().catch((error: unknown) => {
        this.initPromise = null;
        throw error;
      });
    }
    return this.initPromise;
  }

  async read<T>(reader: (state: StoreData) => T): Promise<T> {
    await this.init();
    return this.enqueue(async () => reader(structuredClone(this.state)));
  }

  async update<T>(mutator: (state: StoreData) => T): Promise<T> {
    await this.init();
    return this.enqueue(async () => {
      const draft = structuredClone(this.state);
      runCleanup(draft, this.now().getTime());
      const result = mutator(draft);
      draft.updatedAt = this.now().toISOString();
      await this.writeAtomic(draft);
      this.state = draft;
      return result === undefined ? result : structuredClone(result);
    });
  }

  async cleanup(): Promise<CleanupSummary> {
    await this.init();
    return this.enqueue(async () => {
      const draft = structuredClone(this.state);
      const summary = runCleanup(draft, this.now().getTime());
      if (!summary.changed) return summary;
      draft.updatedAt = this.now().toISOString();
      await this.writeAtomic(draft);
      this.state = draft;
      return summary;
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if (getErrorCode(error) === "ENOENT") {
        this.state = createEmptyState();
        return;
      }
      this.logger.error(`[lead-store] read failed: ${getErrorCode(error)}`);
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.quarantineCorrupt("invalid-json");
      this.state = createEmptyState();
      return;
    }

    if (!isRecord(parsed)) {
      await this.quarantineCorrupt("invalid-shape");
      this.state = createEmptyState();
      return;
    }

    const version = parsed.schemaVersion;
    if (version === PREVIOUS_SCHEMA_VERSION) {
      const base = validateV1StoreData(parsed);
      if (!base) {
        await this.quarantineCorrupt("invalid-shape");
        this.state = createEmptyState();
        return;
      }
      const migrated: StoreData = {
        schemaVersion: SCHEMA_VERSION,
        ...base,
        spamBlocks: [],
      };
      runCleanup(migrated, this.now().getTime());
      migrated.updatedAt = this.now().toISOString();
      await this.writeAtomic(migrated);
      this.state = migrated;
      return;
    }

    if (typeof version === "number" && Number.isFinite(version) && version !== SCHEMA_VERSION) {
      this.logger.error(`[lead-store] unsupported schemaVersion ${version}; refusing to modify ${this.path}`);
      throw new UnsupportedSchemaVersionError(version);
    }

    if (version !== SCHEMA_VERSION) {
      await this.quarantineCorrupt("invalid-shape");
      this.state = createEmptyState();
      return;
    }

    const state = validateStoreData(parsed);
    if (!state) {
      await this.quarantineCorrupt("invalid-shape");
      this.state = createEmptyState();
      return;
    }

    const summary = runCleanup(state, this.now().getTime());
    if (summary.changed) {
      state.updatedAt = this.now().toISOString();
      await this.writeAtomic(state);
    }
    this.state = state;
  }

  private async quarantineCorrupt(reason: string): Promise<void> {
    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    const backupPath = `${this.path}.corrupt-${stamp}-${randomBytes(3).toString("hex")}`;
    try {
      await rename(this.path, backupPath);
      await chmod(backupPath, 0o600).catch(() => undefined);
    } catch (error) {
      this.logger.error(`[lead-store] corrupt file backup failed (${reason}): ${getErrorCode(error)}`);
      throw error;
    }
    this.logger.error(`[lead-store] corrupt store file (${reason}) backed up to ${backupPath}`);
  }

  private async writeAtomic(state: StoreData): Promise<void> {
    const dir = path.dirname(this.path);
    const tmpPath = `${this.path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    let handle: FileHandle | null = null;

    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const payload = `${JSON.stringify(state, null, 2)}\n`;
      handle = await open(tmpPath, "wx", 0o600);
      await handle.chmod(0o600);
      await handle.writeFile(payload, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(tmpPath, this.path);
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      await unlink(tmpPath).catch(() => undefined);
      this.logger.error(`[lead-store] write failed: ${getErrorCode(error)}`);
      throw error;
    }

    try {
      const dirHandle = await open(dir, "r");
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
    } catch (error) {
      this.logger.warn(`[lead-store] directory sync failed: ${getErrorCode(error)}`);
    }
  }
}

export function createLeadStore(options: LeadStoreOptions = {}): LeadStore {
  return new LeadStore(options);
}

let singleton: LeadStore | null = null;

export function getLeadStore(): LeadStore {
  if (!singleton) {
    singleton = new LeadStore({ path: resolveStorePath() });
  }
  return singleton;
}
