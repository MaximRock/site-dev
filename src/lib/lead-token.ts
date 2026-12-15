import { createHash, createHmac } from "node:crypto";

export const TELEGRAM_BOT_START_URL = "https://t.me/style_logic_studio_bot";

export function createStartToken(botToken: string, leadId: string): string {
  return createHmac("sha256", botToken)
    .update(`lead-start:v1:${leadId}`)
    .digest("base64url");
}

export function hashStartToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function buildTelegramStartUrl(token: string): string {
  return `${TELEGRAM_BOT_START_URL}?start=${encodeURIComponent(token)}`;
}
