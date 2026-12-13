# Stripe → Kit membership sync: setup

Endpoint: https://t8c-char.netlify.app/.netlify/functions/stripe-kit-webhook
Health check (GET, shows which settings are missing, never values): same URL in a browser.
Tests: `node test/stripe-kit.test.js`
