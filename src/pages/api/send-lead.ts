import {
  SMARTCAPTCHA_SERVER_KEY,
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
} from "astro:env/server";
import { getLeadStore } from "../../lib/lead-store";
import { createLeadIntake } from "../../lib/lead-intake";
import type { LeadIntake, LeadIntakeResult } from "../../lib/lead-intake";
import { createSmartCaptchaVerifier } from "../../lib/smartcaptcha";
import { ensureCleanupTimer } from "../../lib/telegram-bot";

export const prerender = false;

interface IntakeConfig {
  botToken: string;
  ownerChatId: number;
  telegramApiBase: string | undefined;
  smartCaptchaServerKey: string | undefined;
  smartCaptchaApiBase: string | undefined;
}

let intake: LeadIntake | null = null;
let intakeConfigKey = "";

function getTelegramApiBase(): string | undefined {
  if (process.env.NODE_ENV === "production") return undefined;
  const configured = process.env.TELEGRAM_API_BASE?.trim();
  return configured || undefined;
}

function getSmartCaptchaApiBase(): string | undefined {
  if (process.env.NODE_ENV === "production") return undefined;
  const configured = process.env.SMARTCAPTCHA_API_BASE?.trim();
  return configured || undefined;
}

function getIntake(config: IntakeConfig): LeadIntake {
  const key = [
    config.botToken,
    config.ownerChatId,
    config.telegramApiBase ?? "",
    config.smartCaptchaServerKey ?? "",
    config.smartCaptchaApiBase ?? "",
  ].join("\u0000");
  if (!intake || intakeConfigKey !== key) {
    const smartCaptcha = createSmartCaptchaVerifier({
      serverKey: config.smartCaptchaServerKey,
      apiBase: config.smartCaptchaApiBase,
    });
    intake = createLeadIntake({
      botToken: config.botToken,
      ownerChatId: config.ownerChatId,
      store: getLeadStore(),
      telegramApiBase: config.telegramApiBase,
      verifyCaptcha: (input) => smartCaptcha.verify(input),
    });
    intakeConfigKey = key;
  }
  return intake;
}

function json(status: number, body: LeadIntakeResult["body"]): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function unavailable(): Response {
  return json(200, {
    ok: false,
    message: "Отправка заявок временно недоступна",
  });
}

export async function POST({ request }: { request: Request }): Promise<Response> {
  const botToken = TELEGRAM_BOT_TOKEN;
  const chatId = TELEGRAM_CHAT_ID;

  if (!botToken || !chatId) {
    return unavailable();
  }

  const chatIdNumber = Number(chatId);
  if (!Number.isInteger(chatIdNumber)) {
    console.error("[send-lead] invalid TELEGRAM_CHAT_ID");
    return unavailable();
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json(400, { ok: false, message: "Некорректный запрос" });
  }

  ensureCleanupTimer(getLeadStore());

  const result = await getIntake({
    botToken,
    ownerChatId: chatIdNumber,
    telegramApiBase: getTelegramApiBase(),
    smartCaptchaServerKey: SMARTCAPTCHA_SERVER_KEY,
    smartCaptchaApiBase: getSmartCaptchaApiBase(),
  }).handle(payload, {
    ip: request.headers.get("x-real-ip"),
    userAgent: request.headers.get("user-agent"),
    referer: request.headers.get("referer"),
  });

  return json(result.status, result.body);
}
