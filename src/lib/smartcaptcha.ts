export const SMARTCAPTCHA_DEFAULT_API_BASE = "https://smartcaptcha.cloud.yandex.ru";
const SMARTCAPTCHA_REQUEST_TIMEOUT_MS = 5000;
const MAX_CAPTCHA_TOKEN_LENGTH = 4096;

export type SmartCaptchaStatus = "passed" | "failed" | "unavailable";

export interface SmartCaptchaVerification {
  status: SmartCaptchaStatus;
  errorCode: string | null;
}

export interface SmartCaptchaVerifierOptions {
  serverKey?: string;
  apiBase?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SmartCaptchaVerifier {
  verify(input: {
    token: string | null;
    ip: string | null;
  }): Promise<SmartCaptchaVerification>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

export function createSmartCaptchaVerifier(
  options: SmartCaptchaVerifierOptions = {},
): SmartCaptchaVerifier {
  const serverKey = options.serverKey?.trim() ?? "";
  const apiBase = (options.apiBase ?? SMARTCAPTCHA_DEFAULT_API_BASE).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? SMARTCAPTCHA_REQUEST_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async verify({ token, ip }) {
      if (!serverKey) {
        return { status: "unavailable", errorCode: "not_configured" };
      }
      if (typeof token !== "string" || token.trim() === "") {
        return { status: "failed", errorCode: "missing_token" };
      }
      const normalizedToken = token.trim();
      if (normalizedToken.length > MAX_CAPTCHA_TOKEN_LENGTH) {
        return { status: "failed", errorCode: "invalid_token" };
      }

      const body = new URLSearchParams();
      body.set("secret", serverKey);
      body.set("token", normalizedToken);
      if (ip) body.set("ip", ip);

      try {
        const response = await fetchImpl(`${apiBase}/validate`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (response.status !== 200) {
          return { status: "unavailable", errorCode: `http_${response.status}` };
        }

        let parsed: unknown;
        try {
          parsed = await response.json();
        } catch {
          return { status: "unavailable", errorCode: "invalid_response" };
        }

        if (isRecord(parsed) && parsed.status === "ok") {
          return { status: "passed", errorCode: null };
        }
        if (isRecord(parsed) && parsed.status === "failed") {
          const hasMessage =
            typeof parsed.message === "string" && parsed.message.trim() !== "";
          return { status: "failed", errorCode: hasMessage ? "request_failed" : "rejected" };
        }
        return { status: "unavailable", errorCode: "invalid_response" };
      } catch (error) {
        return { status: "unavailable", errorCode: getErrorCode(error) };
      }
    },
  };
}
