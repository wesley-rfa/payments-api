# Feature Specification: Project Foundation

**Feature Branch**: `000-project-foundation`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "Project foundation for a simulated payments API, before any business feature. A developer clones the repo and runs one command to bring up the API with its database, cache and message broker. The app refuses to start with invalid or missing configuration and explains what is wrong. Every error response has the same structure with a stable machine-readable code and a human message in the language the client asks for (English by default, Brazilian Portuguese supported). All endpoints live under a version prefix. The service exposes separate liveness and readiness checks and shuts down gracefully, finishing in-flight requests. Commits that break lint, type checks, unit tests or the commit message convention are blocked locally, and every pull request runs lint, type checks, unit and end-to-end tests, coverage threshold and security scanning. The repository has an English README with an architecture diagram, a license and a ready-to-use API request collection."

## Clarifications

### Session 2026-12-18

- Q: Should the diagnostic endpoint used to demonstrate validation errors be reachable in production? → A: No; it exists only when the service runs outside production (development and test), and returns 404 otherwise.
- Q: What is the default maximum request body size? → A: 100 KB, configurable.
- Q: Which header carries the request identifier and which client values are accepted? → A: `X-Request-Id`; client values up to 128 characters of letters, digits, `-`, `_` and `.` are reused, anything else is replaced.
- Q: At which paths are the operational health checks served? → A: `/health/live` (liveness) and `/health/ready` (readiness).

## User Scenarios & Testing *(mandatory)*

Actors:

- **Developer / reviewer**: someone who clones the repository to run, read or evaluate it (including recruiters and interviewers).
- **API client**: a program that calls the API (future merchants' integrations).
- **Operator**: the environment that runs the service (container orchestrator, load balancer, monitoring).

### User Story 1 - Run the whole stack with one command (Priority: P1)

A developer who has just cloned the repository starts the API and all of its dependencies (database, cache, message broker) with a single command and, within a few minutes, gets a running API they can call.

**Why this priority**: Without this nothing else can be demonstrated or tested; it is also the first impression a reviewer has of the project.

**Independent Test**: On a machine with only the container runtime and the documented runtime version installed, clone the repository, run the single documented command and call the readiness check; it reports the service as ready.

**Acceptance Scenarios**:

1. **Given** a fresh clone and no running services, **When** the developer runs the documented start command, **Then** the API and its database, cache and message broker start and the readiness check reports "ready" without any manual step.
2. **Given** the stack is running, **When** the developer runs the documented stop command, **Then** every service stops and no process from the project keeps listening on its ports.
3. **Given** another project on the same machine uses common default ports, **When** the stack starts, **Then** it only uses the project's documented fixed ports (API 3100, database 5434, cache 6381, broker 5673 and 15673).

---

### User Story 2 - Refuse to start with bad configuration (Priority: P1)

When a required setting is missing or invalid (for example a malformed database address or a non-numeric port), the service refuses to start and prints a message that names every invalid setting and why, instead of failing later with an obscure error.

**Why this priority**: Misconfiguration is the most common cause of broken environments; failing fast with a clear message saves hours and is a visible quality signal.

**Independent Test**: Start the service with one required setting removed and another set to an invalid value; the process exits with a non-zero status and the output names both settings.

**Acceptance Scenarios**:

1. **Given** a required setting is missing, **When** the service starts, **Then** it exits with a non-zero status before accepting any request and the output names the missing setting.
2. **Given** several settings are invalid at once, **When** the service starts, **Then** the output lists all of them in a single message (not only the first one).
3. **Given** the output of a configuration failure, **When** it is read, **Then** it never contains the value of a secret setting.
4. **Given** a developer wants to know which settings exist, **When** they open the documented example configuration file, **Then** every setting the service reads is listed there with a safe placeholder value and a short description.

---

### User Story 3 - Consistent, localized error responses under a versioned API (Priority: P2)

An API client receives every error in the same structure: a stable machine-readable code that never changes with the language, the HTTP status, a short title and a human-readable detail. The human-readable parts are in English by default and in Brazilian Portuguese when the client asks for it. Every business endpoint is reached under a version prefix.

**Why this priority**: Every later feature depends on this contract; defining it once avoids inconsistent errors across the API.

**Independent Test**: Call an unknown route and a route that fails input validation, once without a language preference and once asking for Brazilian Portuguese; both responses share the same structure and code, and only the human-readable text changes.

**Acceptance Scenarios**:

1. **Given** a client calls a route that does not exist, **When** the response arrives, **Then** it has status 404, the standard error structure and the code `ROUTE_NOT_FOUND`.
2. **Given** a client sends input that fails validation, **When** the response arrives, **Then** it has status 400, the code `VALIDATION_FAILED` and a list of the invalid fields, each with its own message.
3. **Given** the client asks for Brazilian Portuguese, **When** any error is returned, **Then** title, detail and field messages are in Brazilian Portuguese and the code is identical to the English response.
4. **Given** the client asks for a language that is not supported (or sends a malformed preference), **When** an error is returned, **Then** the messages fall back to English and the request does not fail because of the language preference.
5. **Given** an unexpected internal failure, **When** the error is returned, **Then** it has status 500, the code `INTERNAL_ERROR`, no internal details (stack traces, queries, file paths), and a request identifier the client can quote when reporting the problem.
6. **Given** a client calls a business route without the version prefix, **When** the response arrives, **Then** it is a 404 with the standard error structure.
7. **Given** any response (success or error), **When** it arrives, **Then** it carries a request identifier; if the client sent its own identifier, the same value is echoed back.

---

### User Story 4 - Health checks and graceful shutdown (Priority: P2)

The operator can ask the service two different questions: "is the process alive?" (liveness) and "can it serve traffic right now?" (readiness, which depends on the database, cache and broker being reachable). When asked to stop, the service stops accepting new work, finishes requests already in progress and then exits.

**Why this priority**: Required to run safely behind a load balancer or orchestrator and to deploy without dropping requests.

**Independent Test**: With the stack running, stop the database: liveness stays healthy while readiness becomes unhealthy; start it again and readiness recovers. Send a slow request and immediately ask the service to stop: the request completes successfully before the process exits.

**Acceptance Scenarios**:

1. **Given** all dependencies are reachable, **When** the operator calls the readiness check, **Then** it reports ready, with the status of each dependency.
2. **Given** one dependency is unreachable, **When** the operator calls the readiness check, **Then** it reports not ready (status 503) and names the failing dependency, while the liveness check still reports alive.
3. **Given** a request is in progress, **When** the service receives a stop signal, **Then** the in-progress request completes, new requests are refused, connections to dependencies are closed and the process exits with status 0 within the shutdown timeout.
4. **Given** in-flight requests do not finish within the shutdown timeout, **When** the timeout expires, **Then** the process exits anyway and logs that it forced the shutdown.

---

### User Story 5 - Quality gates locally and on every pull request (Priority: P3)

A contributor cannot create a commit whose changed files fail lint, whose code fails type checks or unit tests, or whose message does not follow the commit convention. Every pull request automatically runs lint, type checks, unit tests, end-to-end tests against real dependencies, a minimum coverage check and a security scan, and the result is visible on the pull request.

**Why this priority**: Keeps `main` always healthy and gives reviewers immediate evidence of quality; it is valuable but does not change runtime behavior.

**Independent Test**: Try to commit a file with a lint error and, separately, a commit with a non-conforming message; both are rejected locally. Open a pull request; the automated checks run and their result is shown on it.

**Acceptance Scenarios**:

1. **Given** a staged file with a lint error, **When** the contributor commits, **Then** the commit is rejected and the error is shown.
2. **Given** a change that breaks type checks or a unit test, **When** the contributor commits, **Then** the commit is rejected.
3. **Given** a commit message that does not follow the commit convention (for example `fixed stuff`), **When** the contributor commits, **Then** the commit is rejected with an example of a valid message.
4. **Given** a pull request is opened or updated, **When** the automated checks finish, **Then** lint, type checks, unit tests, end-to-end tests, coverage and security scan results are reported on the pull request, and the pull request is marked failing if any of them fails or coverage is below the threshold.
5. **Given** a dependency has a known update or vulnerability, **When** the weekly dependency check runs, **Then** an update pull request is opened automatically.

---

### User Story 6 - A repository that explains itself (Priority: P3)

A reviewer opening the repository understands in a few minutes what the project is, that it uses no real money, how it is built (architecture diagram), how to run and test it, and can immediately send requests with a ready-made request collection. The license is explicit.

**Why this priority**: This is a portfolio project; the README is often the only thing a recruiter reads.

**Independent Test**: A person who has never seen the project follows only the README and sends a first request using the collection in under 10 minutes.

**Acceptance Scenarios**:

1. **Given** the repository home page, **When** a reviewer reads the README, **Then** it states the project is a simulation with no real money or card data, shows an architecture diagram, lists the run and test commands, and links to the decisions log and the specs.
2. **Given** the request collection, **When** a developer opens it with the documented tool, **Then** it already contains requests for the health checks and an example error, pointing at the local API by default.
3. **Given** the repository root, **When** a reviewer looks for the license, **Then** an open-source license file is present and referenced from the README.

---

### Edge Cases

- A required dependency is still starting when the API starts: the API keeps running, readiness reports "not ready" until the dependency is reachable, and no request is lost because of a crash loop.
- A stop signal arrives twice: the second signal does not interrupt the graceful shutdown already in progress before the timeout.
- A request with a body that is not valid JSON: returns 400 with code `MALFORMED_REQUEST`, not 500.
- A request body larger than the allowed limit: returns 413 with code `PAYLOAD_TOO_LARGE`.
- A method not supported on an existing route: returns the standard error structure (404 `ROUTE_NOT_FOUND`).
- A client-supplied `X-Request-Id` longer than 128 characters or containing characters other than letters, digits, `-`, `_` and `.`: it is ignored and a new identifier is generated.
- `Accept-Language` with quality weights (for example `fr;q=0.9, pt-BR;q=0.8`): the best supported language (Brazilian Portuguese) is chosen.
- Configuration file present but empty: same behavior as missing settings (clear failure, all missing settings listed).

## Requirements *(mandatory)*

### Functional Requirements

**Local environment**

- **FR-001**: The repository MUST provide one documented command that starts the API together with its database, cache and message broker, and one that stops them.
- **FR-002**: The local stack MUST use only the fixed ports API 3100, database 5434, cache 6381, broker 5673 (messaging) and 15673 (management).
- **FR-003**: The API MUST also be buildable as a production container image that runs without development tooling and as a non-root user.

**Configuration**

- **FR-004**: The service MUST validate all configuration at startup and exit with a non-zero status, before accepting requests, when any setting is missing or invalid.
- **FR-005**: The startup failure message MUST list every invalid setting with the reason, and MUST NOT print secret values.
- **FR-006**: The repository MUST include an example configuration file documenting every setting with safe placeholder values; real configuration files MUST be excluded from version control.

**API contract**

- **FR-007**: All business endpoints MUST be served under the `/v1` prefix. Operational endpoints (health checks, and later metrics and API docs) are served outside the version prefix.
- **FR-008**: Every error response MUST follow the Problem Details standard (RFC 9457) and include: `type`, `title`, `status`, `detail`, `instance`, a stable machine-readable `code` in upper snake case, and the `requestId`.
- **FR-009**: Validation errors MUST additionally include an `errors` list with, for each invalid field, its path, a stable code and a message.
- **FR-010**: Error codes MUST be documented in one catalog in the repository and MUST never be translated.
- **FR-011**: Human-readable error text (`title`, `detail`, field messages) MUST be available in English and Brazilian Portuguese, selected from the client's `Accept-Language` header, with English as the fallback.
- **FR-012**: Unexpected errors MUST return status 500 with code `INTERNAL_ERROR` and MUST NOT expose internal details; the full error MUST be logged with the request identifier.
- **FR-013**: Every response MUST include the `X-Request-Id` header; a client-supplied value of up to 128 characters made only of letters, digits, `-`, `_` and `.` MUST be reused, otherwise a new identifier is generated.
- **FR-014**: Request bodies above the configured size limit (default 100 KB) MUST be rejected with 413 `PAYLOAD_TOO_LARGE`; malformed JSON MUST be rejected with 400 `MALFORMED_REQUEST`.
- **FR-015**: Responses MUST include standard security headers (for example preventing content sniffing and framing).

**Operability**

- **FR-016**: The service MUST expose a liveness check at `/health/live` that reports healthy while the process is running, independently of dependencies.
- **FR-017**: The service MUST expose a readiness check at `/health/ready` that reports healthy only when the database, cache and message broker are reachable, returns 503 otherwise, and names each dependency's status.
- **FR-018**: On a stop signal the service MUST stop accepting new requests, let in-flight requests finish, close dependency connections and exit within a configurable shutdown timeout (default 10 seconds).
- **FR-019**: The service MUST write structured (machine-parsable) logs that include the request identifier for request-scoped entries.

**Quality gates**

- **FR-020**: Local commits MUST be blocked when staged files fail lint or formatting, when type checks or unit tests fail, or when the commit message does not follow Conventional Commits.
- **FR-021**: Every pull request MUST automatically run lint, type checks, unit tests, end-to-end tests against real database, cache and broker instances, a coverage check, and a security scan, and report each result on the pull request.
- **FR-022**: The pull request check MUST fail when line coverage is below the configured threshold (initially 80%).
- **FR-023**: The repository MUST automatically propose dependency updates at least weekly.

**Documentation**

- **FR-024**: The repository MUST include an English README with: the "simulation, no real money" notice, an architecture diagram, how to run and test, links to the specs and decisions log, and the CI status badge.
- **FR-025**: The repository MUST include an open-source license file.
- **FR-026**: The repository MUST include a request collection for a free, file-based API client, with requests for the liveness and readiness checks and an example error response, configured for the local API.

### Key Entities

- **Error response**: the standard error structure returned by every endpoint; attributes: type, title, status, detail, instance, code, requestId, optional field errors.
- **Error code catalog**: the documented list of stable codes, each with its HTTP status and its English and Brazilian Portuguese messages.
- **Health report**: overall status plus the status of each dependency (database, cache, broker).
- **Configuration setting**: name, whether it is required, whether it is secret, validation rule, example value.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a machine that already has the container images cached, the stack is ready to serve requests within 2 minutes of running the single start command; from a cold machine, within 10 minutes.
- **SC-002**: 100% of error responses produced by the API (unknown route, validation, malformed body, payload too large, internal error) match the standard error structure, verified by automated tests.
- **SC-003**: For every error code in the catalog, an English and a Brazilian Portuguese message exist (verified automatically; 0 missing translations).
- **SC-004**: In a test that stops the service while 20 requests are in flight, 100% of them complete successfully.
- **SC-005**: Readiness reflects a dependency outage within 10 seconds of the dependency becoming unreachable, and recovers within 10 seconds of it coming back.
- **SC-006**: 100% of commits that violate lint, type checks, unit tests or the message convention are rejected locally.
- **SC-007**: Every pull request shows the result of all automated checks within 15 minutes of being opened.
- **SC-008**: A first-time reader can go from the README to a successful first request in under 10 minutes.

## Assumptions

- Developers have a container runtime and the documented runtime version installed; nothing else is required.
- Health checks, metrics and API documentation are operational endpoints and therefore live outside the `/v1` prefix; this is the only exception to FR-007.
- Only English and Brazilian Portuguese are supported in this feature; adding Spanish is tracked in `docs/open-questions.md`.
- The coverage threshold starts at 80% of lines and may be raised later; the scaffold sample endpoint is removed in this feature.
- The license is MIT, the usual choice for portfolio projects.
- No business endpoint exists yet; validation behavior is exercised through a minimal diagnostic endpoint used only by tests and the request collection (it carries no business rule). It is only available outside production and returns 404 in production.
- Authentication, rate limiting per API key, metrics and tracing are delivered by later features (001 and 007); this feature only prepares the shared contract and infrastructure.
- Public deployment is out of scope (tracked in `docs/open-questions.md`).
