## Summary

<!-- What does this PR do and why? One or two sentences. -->

## Spec

<!-- Link the feature folder, e.g. specs/001-merchants-and-api-keys/. Write "n/a" for chores. -->

- Spec:
- Tasks covered:

## Type of change

- [ ] Feature
- [ ] Bug fix
- [ ] Refactor (no behavior change)
- [ ] Tests only
- [ ] Docs
- [ ] Build / CI / chore

## What changed

<!-- Main changes, grouped by module or layer (domain, application, infrastructure, http). -->

-

## API changes

<!-- New or changed endpoints, status codes, error codes, events or webhook payloads. Write "None" if not applicable. -->

| Method | Path | Change |
|---|---|---|
|  |  |  |

## How to test

```bash
docker compose up -d
npm run test
npm run test:e2e
```

<!-- Manual steps or example requests (curl / Bruno), if useful. -->

## Technical decisions

<!-- Link the docs/decisions.md entries added or changed in this PR. -->

-

## Checklist

- [ ] Lint, type check, unit and e2e tests pass locally
- [ ] Tests cover the new behavior, including failure and concurrency cases where relevant
- [ ] Error responses use Problem Details with stable codes; messages exist in `en` and `pt-BR`
- [ ] OpenAPI docs updated
- [ ] Database migrations included and reversible
- [ ] `docs/decisions.md` / `docs/open-questions.md` updated
- [ ] No secrets, real keys or real card data

## Notes for the reviewer

<!-- Trade-offs, known limitations, follow-ups. -->
