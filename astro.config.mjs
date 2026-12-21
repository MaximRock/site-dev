// @ts-check

import tailwindcss from '@tailwindcss/vite';
import { defineConfig, envField } from 'astro/config';
import node from '@astrojs/node';

import icon from 'astro-icon';

// https://astro.build/config
export default defineConfig({
  site: 'https://style-logic.ru',

  vite: {
    plugins: [tailwindcss()],
  },

  integrations: [icon()],

  adapter: node({ mode: 'standalone' }),

  session: false,

  security: {
    csp: {
      algorithm: 'SHA-256',
      // 'self' must be listed explicitly: non-empty resources replace the default 'self'.
      scriptDirective: {
        resources: [
          "'self'",
          'https://mc.yandex.ru',
          'https://smartcaptcha.cloud.yandex.ru',
        ],
        // is:inline scripts are not hashed by Astro; test:csp-inline fails if they drift.
        hashes: [
          // theme bootstrap (src/layouts/main.astro)
          'sha256-xHx27cSaBZNlfvMCa0nOH3ubh5cDnky8LN0meu1QYSQ=',
          // consent bootstrap (src/components/CookieConsent.astro)
          'sha256-gmuJtOfXd7LJAskm5clJXzF762ZKuFKpZm9IaobfuoM=',
        ],
      },
      // <style> elements are hashed by Astro; style="" attributes can't be hashed
      // reliably (they'd need 'unsafe-hashes'), so only the attr scope is relaxed.
      styleDirective: {
        resources: ["'self'", { resource: "'unsafe-inline'", kind: 'attribute' }],
      },
      // Everything else; frame-ancestors is not supported in <meta> and stays in nginx.
      directives: [
        "default-src 'self'",
        "img-src 'self' https://mc.yandex.ru https://smartcaptcha.cloud.yandex.ru",
        "font-src 'self' data:",
        "connect-src 'self' https://mc.yandex.ru https://smartcaptcha.cloud.yandex.ru",
        "frame-src https://mc.yandex.ru https://smartcaptcha.cloud.yandex.ru",
        "worker-src 'self'",
        "manifest-src 'self'",
        "media-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
    },
  },

  env: {
    schema: {
      TELEGRAM_BOT_TOKEN: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      TELEGRAM_CHAT_ID: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      TELEGRAM_OWNER_USER_ID: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      TELEGRAM_WEBHOOK_SECRET: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      LEAD_STORE_PATH: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      SMARTCAPTCHA_SERVER_KEY: envField.string({
        context: 'server',
        access: 'secret',
        optional: true,
      }),
      SMARTCAPTCHA_CLIENT_KEY: envField.string({
        context: 'client',
        access: 'public',
        optional: true,
      }),
    },
  },
});
