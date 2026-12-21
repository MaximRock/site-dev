import assert from "node:assert/strict";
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
  assert.equal(normalizeContact("  Иван  "), "text:иван");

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
  });
  assert.deepEqual(normal, { score: 0, level: "low", reasons: [] });

  const mediumPhone = assessSpam({
    name: "Олег",
    contact: "+79990000001",
    comment: "Мой телефон +79990000001 для связи",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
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
  });
  assert.equal(fastAndUnknown.score, 35);
  assert.equal(fastAndUnknown.level, "medium");

  const duplicateContact = assessSpam({
    name: "Иван",
    contact: "+7 (999) 123-45-67",
    comment: "Нужен сайт",
    taskKnown: true,
    formStartedAtProvided: true,
    suspiciouslyFast: false,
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
    existingCommentPatterns: [
      normalizeCommentPattern("Нужен сайт для кофейни в центре города"),
    ].filter(Boolean),
  });
  assert.equal(duplicateComment.score, 40);
  assert.equal(duplicateComment.level, "medium");
  assert.deepEqual(duplicateComment.reasons, ["duplicate_comment"]);

  console.log("ok: scoring thresholds, real spam examples high, medium/low cases");
}

testNormalizationAndRules();
testScoring();
console.log("anti-spam smoke: all checks passed");
