# Quickstart: validating Merchants and API Keys

## Prerequisites

The stack from feature 000 is running (`cp .env.example .env && docker compose up -d --build --wait`). `OPERATOR_API_KEY` comes from `.env`.

```bash
OP=$(grep ^OPERATOR_API_KEY .env | cut -d= -f2)
B=localhost:3100
```

## 1. Onboard a merchant (User Story 1)

```bash
curl -s -X POST $B/v1/admin/merchants -H "authorization: Bearer $OP" \
  -H 'content-type: application/json' -d '{"name":"Acme","email":"ops@acme.test"}'
# 201: merchant + apiKey.key (sk_test_…), shown only here
KEY=<apiKey.key from the response>
```

Repeat with the same email (any letter case) to get `409 MERCHANT_EMAIL_TAKEN`. Without the operator key, or with a merchant key, the answer is `401`.

## 2. Authenticate (User Story 2)

```bash
curl -s $B/v1/merchants/me -H "authorization: Bearer $KEY"             # 200, own profile
curl -si $B/v1/merchants/me | grep -i www-authenticate                  # 401 + WWW-Authenticate: Bearer
curl -s $B/v1/merchants/me -H 'authorization: Bearer sk_test_nope'      # 401, same body shape
curl -s $B/health/live                                                  # public, 200
```

## 3. Manage keys (User Story 3)

```bash
curl -s -X POST $B/v1/api-keys -H "authorization: Bearer $KEY"                    # 201, second key
curl -s "$B/v1/api-keys?limit=1" -H "authorization: Bearer $KEY"                   # 1 item + nextCursor
curl -s -X POST $B/v1/api-keys/<id>/rotate -H "authorization: Bearer $KEY"         # 201, old key dead
curl -s -X DELETE $B/v1/api-keys/<id> -H "authorization: Bearer $KEY" -w '%{http_code}\n'  # 204
```

Revoking the last active key gives `409 LAST_ACTIVE_KEY`. Rotating a revoked key gives `409 API_KEY_REVOKED`.

## 4. Isolation (User Story 4)

Onboard a second merchant. Using merchant A's key, rotate or revoke merchant B's key id: the answer is `404 RESOURCE_NOT_FOUND`. Automated in `test/isolation.e2e-spec.ts`.

## 5. Rate limit (User Story 5)

With `RATE_LIMIT_PER_MINUTE=5` (restart the api), the sixth request within a minute gets `429` with `Retry-After`. Responses carry `X-RateLimit-*` headers. Automated, including the fail-open case, in `test/rate-limit.e2e-spec.ts`.

## 6. Bruno

The `bruno/merchants/` requests run in order: onboard, profile, list, create, rotate, revoke. A post-response script stores the key in the `local` environment.
