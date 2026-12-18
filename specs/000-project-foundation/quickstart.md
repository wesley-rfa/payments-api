# Quickstart: validating the Project Foundation

## Prerequisites

- Docker running; Node 26 (`nvm use`).
- Ports 3100, 5434, 6381, 5673 and 15673 free.

## 1. One-command stack (User Story 1)

```bash
cp .env.example .env
docker compose up -d --build
curl -s localhost:3100/health/ready     # {"status":"ok", ...database/cache/broker up}
docker compose down                       # everything stops; ports are free again
```

## 2. Configuration failure (User Story 2)

```bash
npm run build
(cd /tmp && DATABASE_URL= PORT=abc node "$OLDPWD/dist/main.js"; echo "exit=$?")
# exit=1; one message naming DATABASE_URL and PORT; no secret values printed
```

## 3. Error contract and i18n (User Story 3)

```bash
curl -si localhost:3100/v1/nope                                   # 404 ROUTE_NOT_FOUND, application/problem+json
curl -si localhost:3100/nope                                      # same structure
curl -s -X POST localhost:3100/v1/diagnostics/validation \
  -H 'content-type: application/json' -d '{"name":"a","amount":0}' # 400 VALIDATION_FAILED, errors[] in English
curl -s -X POST localhost:3100/v1/diagnostics/validation \
  -H 'content-type: application/json' -H 'accept-language: pt-BR' \
  -d '{"name":"a","amount":0}'                                     # same codes, Portuguese messages
curl -s -X POST localhost:3100/v1/diagnostics/validation \
  -H 'content-type: application/json' -d '{"name":'               # 400 MALFORMED_REQUEST
curl -s localhost:3100/v1/diagnostics/failure                     # 500 INTERNAL_ERROR, no internals
curl -si -H 'x-request-id: my-id-123' localhost:3100/health/live | grep -i x-request-id   # echoed
```

## 4. Health and shutdown (User Story 4)

```bash
docker compose stop postgres && sleep 5 && curl -si localhost:3100/health/ready   # 503, database down
curl -s localhost:3100/health/live                                                # still ok
docker compose start postgres
```

Graceful shutdown is proven by `test/shutdown.e2e-spec.ts` (spawns the built app; 20 in-flight requests
complete after SIGTERM, exit 0; second signal ignored; watchdog forces exit 1). Outages and recovery are
proven by `test/health-outage.e2e-spec.ts`.

## 5. Quality gates (User Story 5)

```bash
git commit --allow-empty -m "fixed stuff"     # rejected by commitlint
npm run test:cov                              # unit + e2e, fails under 80% lines
```

Open a pull request: CI shows quality, test (with coverage), docker and CodeQL checks.

## 6. Repository showcase (User Story 6)

- README renders the architecture diagram and links to `specs/`, `docs/decisions.md`, `docs/error-codes.md`.
- Open `bruno/` in Bruno, select the `local` environment, run the requests.
