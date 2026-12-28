# postmark

The AntelopeJS module that implements `@antelopejs/interface-email` on the Postmark HTTP API, published as `@antelopejs/postmark`. `src/index.ts` holds the module lifecycle and registers the implementation.

## Layout

- `src/implementations/email/index.ts` holds the four interface functions. A message is prepared (whitelist, mapping, attachments) into the JSON Postmark takes, or into the response of a message that will not be sent, then posted.
- `client.ts` holds the config and is the only code that calls Postmark. `responses.ts` turns an answer, or the lack of one, into a response. `batch.ts` packs messages into requests.
- Postmark has no idempotency key. Never retry a request that may have reached it: only a 429 is retried.
- `docs/` ships in the npm package. When a change alters an option, a limit or an error code, update `docs/1.sending.md`.

## Versioning

The `@antelopejs/interface-core` and `@antelopejs/interface-email` ranges appear in `package.json`, `playground/package.json`, and the compatibility table in `README.md`; when you change a minimum, change all three together. Write every `@antelopejs/*` range as a tilde, such as `~0.5.1` or `~1.23.3`. The `dependency:ranges` step refuses any other form in every tracked `package.json`. It runs only under `pnpm exec antelopejs-checks --registry`, never in `pnpm run checks`.

## Tests

- `pnpm test` builds `dist`, then runs `ajs module test .`. `src/test/antelope.test.ts` (`antelopeJs.test` in `package.json`) describes the test project; the suites in `src/test` run compiled from `dist/test`.
- `src/test/stand-in` is a local HTTP stand-in for Postmark. Every behaviour you add to it names its page of Postmark's documentation in `source`.
- `src/test/contract.test.ts` runs against the stand-in, or against Postmark when `POSTMARK_TEST_SERVER_TOKEN` is set, so it asserts responses only. `docs/2.testing.md` describes the live run, which CI never does.
- `src/test/benchmark` compares ways to call Postmark (`pnpm benchmark`). `pnpm run checks` and CI never run it.
- `playground/` is a pnpm workspace package used by `pnpm dev` (`ajs project dev` with variables from `.env`). On start it sends a real email to `TEST_EMAIL` with the variables listed in `.env.example`. `pnpm run checks` and CI never run it.

<!-- antelopejs-guardrails:start -->
<!-- Managed by @antelopejs/tooling-configs. `antelopejs-sync` rewrites everything between these markers; write repository-specific guidance outside them. -->

## Guardrails

CI runs `pnpm run checks` in full on every pull request and reports what failed. The commit hook formats and lints the staged files. Locally, check only what you touched, one test file and not the suite, as the [`verify-changes`](.agents/skills/verify-changes/SKILL.md) skill says.

### Comments

Say it in code: a constraint in a type, a lint rule or a test, a public item's contract in TSDoc. Other comments are lint directives naming their rules, `@ts-expect-error <reason>`, `SAFETY: <reason>` above a type assertion, and license or tool directives. A reason states what the code does now.

### Tests

Each test names the wrong implementation it fails on, or is deleted. Drive behaviour through the public interface. An invariant over many files is a lint rule.

### Review

No tool checks these:

- A type guard checks the nested elements and values it claims.
- A no-upward import rule rejects same-tier peers; probe it with an import.
- A finding only an evasion or a patched internal can trigger goes under Attention and never blocks.

### Suppressions

`guardrails.suppressions.json` caps lint directives, `@ts-expect-error`, `SAFETY:` comments and rules a lint config turns off. Over a cap, fix the code or remove another suppression of that kind; only the operator raises a number. After removing suppressions, run `pnpm run suppressions:update` and commit the file.

### Budgets

`guardrails.budgets.json` holds performance budgets, every number a ceiling the tests read. Bring a measurement back under its budget; a pull request that raises one fails `checks` unless a commit message or the pull request body has a `Budget-Raise: <reason>` line.

<!-- antelopejs-guardrails:end -->
