# payments-api

> **Simulated payments API — portfolio project. No real money, no real card data.**

A Stripe-like payment gateway built with NestJS 12, PostgreSQL, Redis and RabbitMQ to showcase idempotency, state machines, the transactional outbox pattern, webhooks with retries and observability.

🚧 Work in progress. See [`specs/`](specs/) for the roadmap and [`docs/decisions.md`](docs/decisions.md) for technical decisions.

## Requirements

- Node.js 26 LTS (`nvm use`)
- Docker

## Running (current scaffold)

```bash
npm install
npm run start:dev   # http://localhost:3100
npm test
npm run test:e2e
```
