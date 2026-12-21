import assert from "node:assert/strict";
import http from "node:http";
import {
  assessSpam,
  extractPhoneNumbers,
  hashSpamValue,
  hasLink,
  hasMessengerCta,
  normalizeCommentPattern,
  normalizeContact,
  normalizePhone,
  SPAM_SCORE_THRESHOLD_HIGH,
} from "../src/lib/lead-anti-spam.ts";
import { createSmartCaptchaVerifier } from "../src/lib/smartcaptcha.ts";

function testNormalizationAndRules() {
  assert.equal(normalizePhone("+7 (901) 188-86-26"), "79011888626");
  assert.equal(normalizePhone("8 901 188-86-26"), "79011888626");
  assert.equal(normalizePhone("9011888626"), "79011888626");
  assert.equal(normalizePhone("12345"), null);

  assert.deepEqual(extractPhoneNumbers("Пишите в ватсап +7 901 188-86-26"), [
    "79011888626",
  ]);
  assert.equal(
    normalizeContact("+7 (901) 188-86-26"),
    normalizeContact("8 901 188-86-26"),
  );
  assert.equal(normalizeContact("@Ivan"), normalizeContact("t.me/ivan"));
  assert.equal(normalizeContact("@Ivan"), "tg:ivan");
  assert.equal(
    normalizeContact("  Иван  "),
    "text:иван",
  );

  const patternA = normalizeCommentPattern(
    "Если не получится дозвониться, напишите мне в макс или ватсап +79011888626",
  );
  const patternB = normalizeCommentPattern(
    "Если не получится дозвониться, напишите мне в макс или ватсап +79028433835",
  );
  assert.ok(patternA);
  assert.equal(patternA, patternB);
  assert.equal(normalizeCommentPattern("Нужен сайт"), null);

  assert.equal(
    hasMessengerCta("Если не получится дозвониться, напишите мне в макс или ватсап"),
    true,
  );
  assert.equal(
    hasMessengerCta("Здравствуйте, если не отвечаю на звонок напишите в макс или ватсап"),
    true,
  );
  assert.equal(hasMessengerCta("Удобнее обсудить проект в WhatsApp"), false);
  assert.equal(hasMessengerCta("Нужен сайт для кофейни"), false);
  assert.equal(hasLink("Смотрите https://example.com/portfolio"), true);
  assert.equal(hasLink("Нужен сайт для кофейни"), false);

  const hashA = hashSpamValue("secret-token", "ip", "203.0.113.10");
  const hashB = hashSpamValue("secret-token", "ip", "203.0.113.10");
  const hashC = hashSpamValue("secret-token", "contact", "203.0.113.10");
  assert.equal(hashA, hashB);
  assert.match(hashA, /^[a-f0-9]{64}$/);
  assert.notEqual(hashA, hashC);
  assert.equal(hashA.includes("203.0.113.10"), false);

  console.log("ok: normalization, templates, messenger/link rules, HMAC hashing");
}

function testScoring() {
  const maria = assessSpam({
    name: "Мария",
    contact: "+79011888626",
    comment:
      "Если не получится дозвониться, напишите мне в макс или ватсап +79011888626",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: false,
  });
  assert.ok(maria.score >= SPAM_SCORE_THRESHOLD_HIGH);
  assert.equal(maria.level, "high");
  assert.deepEqual(maria.reasons, ["phone_in_comment", "messenger_cta"]);

  const anastasia = assessSpam({
    name: "Анастасия",
    contact: "+79028433835",
    comment:
      "Здравствуйте, если не отвечаю на звонок напишите в макс или ватсап +79028433835",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: false,
  });
  assert.equal(anastasia.level, "high");
  assert.ok(anastasia.score >= SPAM_SCORE_THRESHOLD_HIGH);

  const normal = assessSpam({
    name: "Иван",
    contact: "@ivan",
    comment: "Нужен сайт для кофейни",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: false,
  });
  assert.deepEqual(normal, { score: 0, level: "low", reasons: [] });

  const mediumPhone = assessSpam({
    name: "Олег",
    contact: "+79990000001",
    comment: "Мой телефон +79990000001 для связи",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: false,
  });
  assert.equal(mediumPhone.level, "medium");
  assert.equal(mediumPhone.score, 45);
  assert.deepEqual(mediumPhone.reasons, ["phone_in_comment"]);

  const fastAndUnknown = assessSpam({
    name: "Пётр",
    contact: "@petr",
    comment: "Нужен сайт",
    taskKnown: false,
    formStartedAtProvided: true,
    suspiciouslyFast: true,
    captchaUnavailable: false,
  });
  assert.equal(fastAndUnknown.score, 35);
  assert.equal(fastAndUnknown.level, "medium");

  const captchaDown = assessSpam({
    name: "Олег",
    contact: "+79990000001",
    comment: "Мой телефон +79990000001 для связи",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: true,
  });
  assert.equal(captchaDown.score, 70);
  assert.equal(captchaDown.level, "medium");
  assert.ok(captchaDown.reasons.includes("captcha_unavailable"));

  const duplicateContact = assessSpam({
    name: "Иван",
    contact: "+7 (999) 123-45-67",
    comment: "Нужен сайт",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: false,
    existingContacts: [normalizeContact("8 999 123-45-67")],
  });
  assert.equal(duplicateContact.score, 50);
  assert.equal(duplicateContact.level, "medium");
  assert.deepEqual(duplicateContact.reasons, ["duplicate_contact"]);

  const duplicateComment = assessSpam({
    name: "Иван",
    contact: "@ivan",
    comment: "Нужен сайт для кофейни в центре города",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
    captchaUnavailable: false,
    existingCommentPatterns: [
      normalizeCommentPattern("Нужен сайт для кофейни в центре города"),
    ].filter(Boolean),
  });
  assert.equal(duplicateComment.score, 40);
  assert.equal(duplicateComment.level, "medium");
  assert.deepEqual(duplicateComment.reasons, ["duplicate_comment"]);

  console.log("ok: scoring thresholds, real spam examples high, medium/low cases");
}

function createSmartCaptchaStub() {
  const requests = [];
  let mode = "ok";
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const params = new URLSearchParams(body);
      requests.push({
        method: request.method,
        url: request.url,
        contentType: request.headers["content-type"],
        secret: params.get("secret"),
        token: params.get("token"),
        ip: params.get("ip"),
      });

      response.setHeader("Content-Type", "application/json");
      if (mode === "ok") {
        response.statusCode = 200;
        response.end(JSON.stringify({ status: "ok", message: "", host: "style-logic.ru" }));
      } else if (mode === "failed") {
        response.statusCode = 200;
        response.end(JSON.stringify({ status: "failed", message: "" }));
      } else if (mode === "request_failed") {
        response.statusCode = 200;
        response.end(
          JSON.stringify({ status: "failed", message: "Invalid or expired Token." }),
        );
      } else if (mode === "http500") {
        response.statusCode = 500;
        response.end(JSON.stringify({ status: "failed", message: "unavailable" }));
      } else if (mode === "badjson") {
        response.statusCode = 200;
        response.end("not-json");
      } else if (mode === "slow") {
        setTimeout(() => {
          if (!response.writableEnded) {
            response.statusCode = 200;
            response.end(JSON.stringify({ status: "ok", message: "" }));
          }
        }, 300);
      }
    });
  });

  return {
    requests,
    setMode(nextMode) {
      mode = nextMode;
    },
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address === "object");
      return address.port;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function testSmartCaptchaVerifier() {
  const stub = createSmartCaptchaStub();
  const port = await stub.listen();
  const verifier = createSmartCaptchaVerifier({
    serverKey: "test-server-key",
    apiBase: `http://127.0.0.1:${port}`,
    timeoutMs: 100,
  });

  try {
    const ok = await verifier.verify({ token: "valid-token", ip: "203.0.113.10" });
    assert.deepEqual(ok, { status: "passed", errorCode: null });
    assert.equal(stub.requests.length, 1);
    assert.equal(stub.requests[0].method, "POST");
    assert.equal(stub.requests[0].url, "/validate");
    assert.match(stub.requests[0].contentType ?? "", /application\/x-www-form-urlencoded/);
    assert.equal(stub.requests[0].secret, "test-server-key");
    assert.equal(stub.requests[0].token, "valid-token");
    assert.equal(stub.requests[0].ip, "203.0.113.10");

    stub.setMode("failed");
    assert.deepEqual(await verifier.verify({ token: "bot-token", ip: null }), {
      status: "failed",
      errorCode: "rejected",
    });

    stub.setMode("request_failed");
    assert.deepEqual(await verifier.verify({ token: "bad-token", ip: null }), {
      status: "failed",
      errorCode: "request_failed",
    });

    stub.setMode("http500");
    assert.deepEqual(await verifier.verify({ token: "valid-token", ip: null }), {
      status: "unavailable",
      errorCode: "http_500",
    });

    stub.setMode("badjson");
    assert.deepEqual(await verifier.verify({ token: "valid-token", ip: null }), {
      status: "unavailable",
      errorCode: "invalid_response",
    });

    stub.setMode("slow");
    const timedOut = await verifier.verify({ token: "valid-token", ip: null });
    assert.equal(timedOut.status, "unavailable");
    assert.ok(timedOut.errorCode);

    const before = stub.requests.length;
    assert.deepEqual(await verifier.verify({ token: null, ip: null }), {
      status: "failed",
      errorCode: "missing_token",
    });
    assert.equal(stub.requests.length, before);

    const withoutKey = createSmartCaptchaVerifier({
      serverKey: "",
      apiBase: `http://127.0.0.1:${port}`,
    });
    assert.deepEqual(await withoutKey.verify({ token: "valid-token", ip: null }), {
      status: "unavailable",
      errorCode: "not_configured",
    });

    const networkDown = createSmartCaptchaVerifier({
      serverKey: "test-server-key",
      apiBase: "http://127.0.0.1:1",
      timeoutMs: 100,
    });
    const failedNetwork = await networkDown.verify({ token: "valid-token", ip: null });
    assert.equal(failedNetwork.status, "unavailable");
    assert.ok(failedNetwork.errorCode);

    console.log("ok: SmartCaptcha verifier statuses, request shape, no-key and network fallback");
  } finally {
    await stub.close();
  }
}

testNormalizationAndRules();
testScoring();
await testSmartCaptchaVerifier();
console.log("anti-spam smoke: all checks passed");
