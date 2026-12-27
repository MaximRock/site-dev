import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createLeadStore,
  resolveStorePath,
  RETENTION_MS,
  SCHEMA_VERSION,
  UnsupportedSchemaVersionError,
} from "../src/lib/lead-store.ts";

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

function makeLogger() {
  const errors = [];
  const warns = [];
  return {
    errors,
    warns,
    logger: {
      error: (message) => errors.push(message),
      warn: (message) => warns.push(message),
    },
  };
}

const quietLogger = { error: () => undefined, warn: () => undefined };

function makeLead(nowMs, overrides = {}) {
  return {
    id: overrides.id ?? `lead-${Math.random().toString(36).slice(2, 10)}`,
    code: overrides.code ?? "SL-ABC234",
    name: "Иван",
    contact: "@ivan",
    task: "new-site",
    taskLabel: "Создать сайт с нуля",
    comment: "Нужен сайт",
    consent: true,
    createdAt: iso(nowMs),
    ownerDeliveryStatus: "sent",
    ownerDeliveryErrorCode: null,
    tokenHash: null,
    tokenExpiresAt: null,
    tokenUsedAt: null,
    telegramChatId: null,
    boundAt: null,
    securityMeta: null,
    ...overrides,
  };
}

function testResolveStorePath() {
  assert.equal(
    resolveStorePath({}),
    path.resolve(process.cwd(), ".data/leads.json"),
  );
  assert.equal(
    resolveStorePath({ LEAD_STORE_PATH: "/var/lib/style-logic/leads.json" }),
    "/var/lib/style-logic/leads.json",
  );
  assert.equal(
    resolveStorePath({ LEAD_STORE_PATH: "relative/leads.json" }),
    path.resolve(process.cwd(), "relative/leads.json"),
  );
  console.log("ok: resolveStorePath env/default");
}

async function testBasicAndReload(root) {
  const dir = path.join(root, "basic", "data");
  const file = path.join(dir, "leads.json");
  const { logger, errors } = makeLogger();
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger,
  });

  assert.equal(await store.read((state) => state.leads.length), 0);

  const lead = makeLead(T0, {
    id: "lead-basic",
    code: "SL-BAS234",
    tokenHash: "hash-1",
    tokenExpiresAt: iso(T0 + RETENTION_MS.tokenTtl),
  });

  const returned = await store.update((state) => {
    state.leads.push(lead);
    return { id: lead.id };
  });
  assert.equal(returned.id, "lead-basic");
  returned.id = "changed-returned-clone";

  const state = await store.read((snapshot) => structuredClone(snapshot));
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.leads.length, 1);
  assert.equal(state.leads[0].id, "lead-basic");
  assert.equal(state.leads[0].tokenHash, "hash-1");
  assert.equal(errors.length, 0);

  const stat = await fs.stat(file);
  assert.equal(stat.mode & 0o777, 0o600);
  const dirStat = await fs.stat(dir);
  assert.equal(dirStat.mode & 0o777, 0o700);

  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(raw.schemaVersion, SCHEMA_VERSION);

  const reloaded = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger,
  });
  const loaded = await reloaded.read((snapshot) => snapshot.leads);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, "lead-basic");

  await assert.rejects(
    reloaded.update((draft) => {
      draft.leads.push(makeLead(T0, { id: "should-not-persist" }));
      throw new Error("mutation failed");
    }),
    /mutation failed/,
  );
  assert.equal(await reloaded.read((snapshot) => snapshot.leads.length), 1);

  const reloadedAgain = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger,
  });
  assert.equal(await reloadedAgain.read((snapshot) => snapshot.leads.length), 1);

  console.log("ok: basic write/read, perms 600/700, reload, rollback on mutation error");
}

async function testExtendedSecurityMeta(root) {
  const file = path.join(root, "extended-meta", "leads.json");
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger: quietLogger,
  });
  const meta = {
    suspiciouslyFast: false,
    formStartedAt: iso(T0 - 5000),
    recordedAt: iso(T0),
    spamScore: 45,
    spamLevel: "medium",
    reasons: ["phone_in_comment"],
    ipHash: "a".repeat(64),
    userAgent: "TestBrowser/1.0",
    referer: "https://style-logic.ru/",
  };
  await store.update((state) => {
    state.leads.push(
      makeLead(T0, {
        id: "lead-extended",
        code: "SL-EXT234",
        securityMeta: meta,
      }),
    );
  });

  const reloaded = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger: quietLogger,
  });
  const loaded = await reloaded.read((state) => state.leads[0]);
  assert.deepEqual(loaded.securityMeta, meta);
  console.log("ok: extended securityMeta fields round-trip and old shapes remain valid");
}

async function testLeadKindFields(root) {
  const file = path.join(root, "lead-kinds", "leads.json");
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger: quietLogger,
  });
  const details = [
    { label: "Сайт", value: "https://example.ru/" },
    { label: "Проблема", value: "Мало заявок с сайта" },
  ];
  await store.update((state) => {
    state.leads.push(
      makeLead(T0, {
        id: "lead-audit",
        code: "SL-AUD234",
        task: "audit",
        taskLabel: "разбор сайта",
        kind: "audit",
        kindLabel: "Бесплатный разбор сайта",
        details,
      }),
    );
  });

  const reloaded = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger: quietLogger,
  });
  const loaded = await reloaded.read((state) => state.leads[0]);
  assert.equal(loaded.kind, "audit");
  assert.equal(loaded.kindLabel, "Бесплатный разбор сайта");
  assert.deepEqual(loaded.details, details);
  console.log("ok: kind, kindLabel and details round-trip; legacy records remain valid");

  const badDir = path.join(root, "lead-kinds-bad");
  const badFile = path.join(badDir, "leads.json");
  await fs.mkdir(badDir, { recursive: true });
  await fs.writeFile(
    badFile,
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      updatedAt: null,
      leads: [makeLead(T0, { id: "lead-bad", kind: "bogus" })],
      routes: [],
      drafts: [],
      idempotency: [],
      processedUpdates: [],
      orphans: [],
      rateLimits: [],
      spamBlocks: [],
    }),
    { mode: 0o600 },
  );
  const badStore = createLeadStore({
    path: badFile,
    now: () => new Date(T0),
    logger: quietLogger,
  });
  assert.equal(await badStore.read((state) => state.leads.length), 0);
  const backups = (await fs.readdir(badDir)).filter((name) =>
    name.startsWith("leads.json.corrupt-"),
  );
  assert.equal(backups.length, 1);
  console.log("ok: invalid lead kind is quarantined on load");
}

async function testConcurrent(root) {
  const file = path.join(root, "concurrent", "leads.json");
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger: quietLogger,
  });

  const count = 30;
  await Promise.all(
    Array.from({ length: count }, (_, index) =>
      store.update((state) => {
        const id = `lead-${index}`;
        state.leads.push(makeLead(T0, { id, code: `SL-C${String(index).padStart(4, "0")}23` }));
        state.routes.push({
          ownerMessageId: 1000 + index,
          leadId: id,
          clientChatId: 5000 + index,
          kind: "client_text",
          createdAt: iso(T0),
        });
        state.idempotency.push({
          key: `idem-${index}`,
          leadId: id,
          createdAt: iso(T0),
          expiresAt: iso(T0 + RETENTION_MS.idempotency),
        });
      }),
    ),
  );

  const fresh = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger: quietLogger,
  });
  const counts = await fresh.read((state) => ({
    leads: state.leads.length,
    routes: state.routes.length,
    idempotency: state.idempotency.length,
  }));
  assert.deepEqual(counts, { leads: count, routes: count, idempotency: count });

  const ids = await fresh.read((state) => state.leads.map((lead) => lead.id));
  assert.equal(new Set(ids).size, count);

  console.log("ok: concurrent updates do not lose writes");
}

async function testCorruptJson(root) {
  const dir = path.join(root, "corrupt-json");
  const file = path.join(dir, "leads.json");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, "{ definitely not json", { mode: 0o600 });

  const { logger, errors } = makeLogger();
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger,
  });

  assert.equal(await store.read((state) => state.leads.length), 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /backed up/);
  assert.ok(!errors[0].includes("definitely not json"));

  const entries = await fs.readdir(dir);
  const backups = entries.filter((name) => name.startsWith("leads.json.corrupt-"));
  assert.equal(backups.length, 1);
  assert.ok(!entries.includes("leads.json"));
  assert.equal(
    (await fs.stat(path.join(dir, backups[0]))).mode & 0o777,
    0o600,
  );

  await store.update((state) => {
    state.leads.push(makeLead(T0, { id: "after-corrupt", code: "SL-AFT234" }));
  });
  const recovered = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(recovered.schemaVersion, SCHEMA_VERSION);
  assert.equal(recovered.leads[0].id, "after-corrupt");
  assert.equal(
    (await fs.readdir(dir)).filter((name) => name.startsWith("leads.json.corrupt-")).length,
    1,
  );

  console.log("ok: corrupt JSON backed up, no content in logs, store recovers");
}

async function testInvalidShape(root) {
  const dir = path.join(root, "corrupt-shape");
  const file = path.join(dir, "leads.json");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    file,
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      updatedAt: null,
      leads: "not-an-array",
    }),
    { mode: 0o600 },
  );

  const { logger, errors } = makeLogger();
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger,
  });

  assert.equal(await store.read((state) => state.routes.length), 0);
  assert.equal(errors.length, 1);
  const backups = (await fs.readdir(dir)).filter((name) =>
    name.startsWith("leads.json.corrupt-"),
  );
  assert.equal(backups.length, 1);

  console.log("ok: invalid store shape backed up without crash");
}

async function testUnsupportedSchema(root) {
  const dir = path.join(root, "unsupported-schema");
  const file = path.join(dir, "leads.json");
  await fs.mkdir(dir, { recursive: true });
  const original = JSON.stringify({
    schemaVersion: 3,
    updatedAt: null,
    leads: [],
    routes: [],
    drafts: [],
    idempotency: [],
    processedUpdates: [],
    orphans: [],
    rateLimits: [],
    spamBlocks: [],
  });
  await fs.writeFile(file, original, { mode: 0o600 });

  const { logger, errors } = makeLogger();
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0),
    logger,
  });

  await assert.rejects(
    () => store.init(),
    (error) => error instanceof UnsupportedSchemaVersionError && error.observedVersion === 3,
  );
  assert.equal(await fs.readFile(file, "utf8"), original);
  const entries = await fs.readdir(dir);
  assert.ok(!entries.some((name) => name.includes(".corrupt-")));
  assert.ok(errors.some((message) => message.includes("unsupported schemaVersion 3")));

  console.log("ok: unsupported schemaVersion refused without overwrite");
}

async function testMigrateV1ToV2(root) {
  const dir = path.join(root, "migrate-v1");
  const file = path.join(dir, "leads.json");
  await fs.mkdir(dir, { recursive: true });
  const lead = makeLead(T0, {
    id: "lead-v1",
    code: "SL-V1X234",
    securityMeta: {
      suspiciouslyFast: false,
      formStartedAt: iso(T0 - 5000),
      recordedAt: iso(T0),
      spamScore: 10,
      spamLevel: "low",
      reasons: ["missing_form_started_at"],
      ipHash: null,
      userAgent: "OldBrowser/1.0",
      referer: null,
    },
  });
  const v1 = {
    schemaVersion: 1,
    updatedAt: iso(T0),
    leads: [lead],
    routes: [],
    drafts: [],
    idempotency: [],
    processedUpdates: [],
    orphans: [],
    rateLimits: [],
  };
  await fs.writeFile(file, JSON.stringify(v1), { mode: 0o600 });

  const { logger, errors } = makeLogger();
  const store = createLeadStore({
    path: file,
    now: () => new Date(T0 + 1000),
    logger,
  });
  const state = await store.read((snapshot) => structuredClone(snapshot));
  assert.equal(state.schemaVersion, 2);
  assert.equal(state.leads.length, 1);
  assert.equal(state.leads[0].id, "lead-v1");
  assert.equal(state.leads[0].securityMeta.userAgent, "OldBrowser/1.0");
  assert.deepEqual(state.spamBlocks, []);
  assert.equal(errors.length, 0);

  const raw = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(raw.schemaVersion, 2);
  assert.deepEqual(raw.spamBlocks, []);
  assert.equal(raw.leads[0].id, "lead-v1");
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(
    (await fs.readdir(dir)).some((name) => name.includes(".corrupt-")),
    false,
  );

  const reloaded = createLeadStore({
    path: file,
    now: () => new Date(T0 + 1000),
    logger: quietLogger,
  });
  assert.equal(await reloaded.read((snapshot) => snapshot.leads.length), 1);
  console.log("ok: schema v1 migrates to v2 preserving leads and adding empty spamBlocks");
}

async function testSpamBlocks(root) {
  const file = path.join(root, "spam-blocks", "leads.json");
  let nowMs = T0;
  const store = createLeadStore({
    path: file,
    now: () => new Date(nowMs),
    logger: quietLogger,
  });

  await store.update((state) => {
    state.leads.push(
      makeLead(T0, { id: "lead-blocked", code: "SL-BLK234" }),
      makeLead(T0, {
        id: "lead-failed-block",
        code: "SL-FLB234",
        ownerDeliveryStatus: "failed",
      }),
    );
    state.spamBlocks.push(
      {
        id: "block-contact",
        kind: "contact",
        valueHash: "a".repeat(64),
        source: "owner",
        sourceLeadId: "lead-blocked",
        createdAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.spamBlock),
      },
      {
        id: "block-comment",
        kind: "comment",
        valueHash: "b".repeat(64),
        source: "owner",
        sourceLeadId: null,
        createdAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.spamBlock),
      },
      {
        id: "block-failed-lead",
        kind: "contact",
        valueHash: "c".repeat(64),
        source: "owner",
        sourceLeadId: "lead-failed-block",
        createdAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.spamBlock),
      },
    );
  });

  nowMs = T0 + RETENTION_MS.undeliveredLead + 1000;
  let summary = await store.cleanup();
  assert.equal(summary.leadsRemoved, 1);
  assert.equal(summary.spamBlocksRemoved, 1);
  assert.deepEqual(
    await store.read((state) => state.spamBlocks.map((block) => block.id)),
    ["block-contact", "block-comment"],
  );

  nowMs = T0 + RETENTION_MS.spamBlock + 1000;
  summary = await store.cleanup();
  assert.equal(summary.spamBlocksRemoved, 2);
  assert.deepEqual(await store.read((state) => state.spamBlocks), []);

  console.log("ok: spamBlocks cleanup, cascade on lead removal and TTL 30 days");
}

async function testCleanup(root) {
  const file = path.join(root, "cleanup", "leads.json");
  let nowMs = T0;
  const store = createLeadStore({
    path: file,
    now: () => new Date(nowMs),
    logger: quietLogger,
  });

  const leadSent = makeLead(T0, {
    id: "lead-sent",
    code: "SL-SNT234",
    tokenHash: "hash-sent",
    tokenExpiresAt: iso(T0 + RETENTION_MS.tokenTtl),
    tokenUsedAt: iso(T0 + 60 * 60 * 1000),
    telegramChatId: 1111,
    boundAt: iso(T0 + 60 * 60 * 1000),
    securityMeta: {
      suspiciouslyFast: true,
      formStartedAt: iso(T0 - 1500),
      recordedAt: iso(T0),
    },
  });
  const leadFailed = makeLead(T0, {
    id: "lead-failed",
    code: "SL-FLD234",
    ownerDeliveryStatus: "failed",
    ownerDeliveryErrorCode: "502",
  });

  await store.update((state) => {
    state.leads.push(leadSent, leadFailed);
    state.routes.push(
      {
        ownerMessageId: 101,
        leadId: "lead-sent",
        clientChatId: 1111,
        kind: "client_text",
        createdAt: iso(T0),
      },
      {
        ownerMessageId: 102,
        leadId: "lead-failed",
        clientChatId: 2222,
        kind: "client_text",
        createdAt: iso(T0),
      },
      {
        ownerMessageId: 103,
        leadId: null,
        clientChatId: 3333,
        kind: "client_text",
        createdAt: iso(T0),
      },
    );
    state.drafts.push(
      {
        id: "draft-sent",
        leadId: "lead-sent",
        clientChatId: 1111,
        ownerChatId: 999,
        ownerSourceMessageId: 201,
        cardMessageId: null,
        state: "pending",
        createdAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.draft),
        decidedAt: null,
        errorCode: null,
      },
      {
        id: "draft-orphan",
        leadId: null,
        clientChatId: 3333,
        ownerChatId: 999,
        ownerSourceMessageId: 202,
        cardMessageId: null,
        state: "pending",
        createdAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.draft),
        decidedAt: null,
        errorCode: null,
      },
    );
    state.idempotency.push({
      key: "idem-sent",
      leadId: "lead-sent",
      createdAt: iso(T0),
      expiresAt: iso(T0 + RETENTION_MS.idempotency),
    });
    state.processedUpdates.push({
      updateId: 9001,
      processedAt: iso(T0),
      expiresAt: iso(T0 + RETENTION_MS.processedUpdate),
    });
    state.orphans.push({
      chatId: 3333,
      createdAt: iso(T0),
      lastActivityAt: iso(T0),
      expiresAt: iso(T0 + RETENTION_MS.orphan),
    });
    state.rateLimits.push(
      {
        chatId: 1111,
        windowStartedAt: iso(T0),
        windowCount: 1,
        dayStartedAt: iso(T0),
        dayCount: 1,
        lastNoticeAt: null,
        updatedAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.rateLimit),
      },
      {
        chatId: 3333,
        windowStartedAt: iso(T0),
        windowCount: 1,
        dayStartedAt: iso(T0),
        dayCount: 1,
        lastNoticeAt: null,
        updatedAt: iso(T0),
        expiresAt: iso(T0 + RETENTION_MS.rateLimit),
      },
    );
  });

  const countAll = () =>
    store.read((state) => ({
      leads: state.leads.length,
      routes: state.routes.length,
      drafts: state.drafts.length,
      idempotency: state.idempotency.length,
      processedUpdates: state.processedUpdates.length,
      orphans: state.orphans.length,
      rateLimits: state.rateLimits.length,
    }));

  assert.deepEqual(await countAll(), {
    leads: 2,
    routes: 3,
    drafts: 2,
    idempotency: 1,
    processedUpdates: 1,
    orphans: 1,
    rateLimits: 2,
  });

  nowMs = T0 + RETENTION_MS.draft + 1000;
  let summary = await store.cleanup();
  assert.equal(summary.changed, true);
  assert.equal(summary.draftsRemoved, 2);
  assert.equal(summary.leadsRemoved, 0);
  assert.deepEqual(await countAll(), {
    leads: 2,
    routes: 3,
    drafts: 0,
    idempotency: 1,
    processedUpdates: 1,
    orphans: 1,
    rateLimits: 2,
  });

  nowMs =
    T0 +
    Math.max(RETENTION_MS.undeliveredLead, RETENTION_MS.tokenTtl) +
    1000;
  summary = await store.cleanup();
  assert.equal(summary.leadsRemoved, 1);
  assert.equal(summary.routesRemoved, 1);
  assert.equal(summary.idempotencyRemoved, 1);
  assert.equal(summary.tokensExpired, 1);
  assert.equal(summary.securityMetaCleared, 0);
  assert.deepEqual(await countAll(), {
    leads: 1,
    routes: 2,
    drafts: 0,
    idempotency: 0,
    processedUpdates: 1,
    orphans: 1,
    rateLimits: 2,
  });
  const afterToken = await store.read((state) => state.leads[0]);
  assert.equal(afterToken.id, "lead-sent");
  assert.equal(afterToken.tokenHash, null);
  assert.equal(afterToken.tokenExpiresAt, null);
  assert.equal(afterToken.tokenUsedAt, iso(T0 + 60 * 60 * 1000));
  assert.notEqual(afterToken.securityMeta, null);

  nowMs = T0 + RETENTION_MS.processedUpdate + 1000;
  summary = await store.cleanup();
  assert.equal(summary.processedUpdatesRemoved, 1);
  assert.equal(summary.rateLimitsRemoved, 2);
  assert.equal(summary.securityMetaCleared, 0);
  assert.deepEqual(await countAll(), {
    leads: 1,
    routes: 2,
    drafts: 0,
    idempotency: 0,
    processedUpdates: 0,
    orphans: 1,
    rateLimits: 0,
  });

  nowMs = T0 + RETENTION_MS.securityMeta + 1000;
  summary = await store.cleanup();
  assert.equal(summary.securityMetaCleared, 1);
  assert.equal(summary.orphansRemoved, 1);
  assert.equal(summary.routesRemoved, 1);
  assert.deepEqual(await countAll(), {
    leads: 1,
    routes: 1,
    drafts: 0,
    idempotency: 0,
    processedUpdates: 0,
    orphans: 0,
    rateLimits: 0,
  });

  nowMs = T0 + RETENTION_MS.route + 1000;
  summary = await store.cleanup();
  assert.equal(summary.routesRemoved, 1);
  assert.equal(summary.leadsRemoved, 0);
  assert.deepEqual(await countAll(), {
    leads: 1,
    routes: 0,
    drafts: 0,
    idempotency: 0,
    processedUpdates: 0,
    orphans: 0,
    rateLimits: 0,
  });

  nowMs = T0 + RETENTION_MS.sentLead + 1000;
  summary = await store.cleanup();
  assert.equal(summary.leadsRemoved, 1);
  assert.equal((await countAll()).leads, 0);

  summary = await store.cleanup();
  assert.equal(summary.changed, false);

  console.log("ok: retention cleanup and cascades (drafts, leads, tokens, updates, orphans, routes)");
}

async function main() {
  testResolveStorePath();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lead-store-smoke-"));
  try {
    await testBasicAndReload(root);
    await testExtendedSecurityMeta(root);
    await testLeadKindFields(root);
    await testConcurrent(root);
    await testCorruptJson(root);
    await testInvalidShape(root);
    await testUnsupportedSchema(root);
    await testMigrateV1ToV2(root);
    await testSpamBlocks(root);
    await testCleanup(root);
    console.log("lead-store smoke: all checks passed");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("lead-store smoke failed:", error);
  process.exitCode = 1;
});
