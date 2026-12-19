export interface ConsentPrefs {
  necessary: true;
  analytics: boolean;
  webvisor: boolean;
}

export interface StoredConsent extends ConsentPrefs {
  version: number;
  date: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const normalizeConsentPrefs = (value: unknown): ConsentPrefs => {
  const source = isRecord(value) ? value : {};
  const analytics = source.analytics === true;
  return {
    necessary: true,
    analytics,
    webvisor: analytics && source.webvisor === true,
  };
};

export const parseStoredConsent = (
  raw: string | null | undefined,
  expectedVersion: number,
): StoredConsent | null => {
  if (typeof raw !== "string" || raw.length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;
  if (parsed.version !== expectedVersion) return null;
  if (parsed.necessary !== true) return null;
  if (typeof parsed.analytics !== "boolean") return null;
  if (typeof parsed.webvisor !== "boolean") return null;
  if (typeof parsed.date !== "string" || parsed.date.length === 0) return null;
  if (!Number.isFinite(Date.parse(parsed.date))) return null;

  const prefs = normalizeConsentPrefs(parsed);
  return {
    version: expectedVersion,
    ...prefs,
    date: parsed.date,
  };
};

export const readStoredConsent = (
  storage: StorageLike | null | undefined,
  key: string,
  expectedVersion: number,
): StoredConsent | null => {
  if (!storage) return null;
  try {
    return parseStoredConsent(storage.getItem(key), expectedVersion);
  } catch {
    return null;
  }
};

export const serializeStoredConsent = (
  prefs: unknown,
  version: number,
  date: Date = new Date(),
): string => {
  if (!Number.isInteger(version) || version < 1) {
    throw new RangeError("consent version must be a positive integer");
  }
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("consent date must be valid");
  }
  return JSON.stringify({
    version,
    ...normalizeConsentPrefs(prefs),
    date: date.toISOString(),
  });
};
