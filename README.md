<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="PROVIDER · POSTMARK: part of AntelopeJS, hexagonal architecture beyond your own code. A glowing button reads Star AntelopeJS."></a>

<div align="center">

# `@antelopejs/postmark`

<a href="https://www.npmjs.com/package/@antelopejs/postmark"><img data-illustration alt="npm" src="https://img.shields.io/npm/v/@antelopejs/postmark?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="./LICENSE"><img data-illustration alt="License" src="https://img.shields.io/npm/l/@antelopejs/postmark?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="https://discord.gg/g4pFt6eXqu"><img data-illustration alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/interface-email/tree/main/docs"><img data-illustration alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration alt="Star AntelopeJS" src="https://img.shields.io/github/stars/AntelopeJS/antelopejs?label=Star%20AntelopeJS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**The AntelopeJS Postmark module. It sends transactional email through the Postmark HTTP API by implementing the email interface.**

[Documentation](./docs/1.sending.md) · [Interfaces](#interfaces) · [All interfaces and providers](https://github.com/AntelopeJS/antelopejs#ecosystem)

</div>

The AntelopeJS Postmark module sends transactional email through the [Postmark](https://postmarkapp.com) HTTP API. It implements the email interface, so application modules can send messages without depending on the provider directly.

## Interfaces

| Interface                                                                      | Documentation                                                         |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| [`@antelopejs/interface-email`](https://github.com/AntelopeJS/interface-email) | [Email](https://github.com/AntelopeJS/interface-email/tree/main/docs) |

The module implements `Send`, `SendBatch`, `SendTemplate`, and `GetCapabilities`. It supports message streams, batches of any size, inline templates, Postmark templates by ID or alias, attachments of every kind, inline images, one tag per message, metadata, priority, and open and click tracking. Postmark cannot schedule a message, so `GetCapabilities` reports `scheduling` as `false`. The module [refuses an option that Postmark cannot honour](./docs/1.sending.md#refused-options) and sends nothing.

## Install

```bash
ajs project modules add @antelopejs/postmark
```

The module ships no default configuration. Add a `config` block and supply a Postmark server token before starting the project.

## Configuration

Set `POSTMARK_SERVER_TOKEN` in your runtime environment and configure a sender confirmed in your Postmark account. Do not commit the token.

```typescript [antelope.config.ts]
import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "my-project",
  modules: {
    postmark: {
      source: {
        type: "package",
        package: "@antelopejs/postmark",
        version: ">=0.0.1 <0.1.0",
      },
      config: {
        serverToken: "",
        defaultSender: {
          email: "noreply@example.com",
          name: "My project",
        },
      },
    },
  },
  envOverrides: {
    POSTMARK_SERVER_TOKEN: "modules.postmark.config.serverToken",
  },
});
```

| Key              | Description                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `serverToken`    | Required server API token, from the API Tokens tab of your Postmark server. The module does not start with a token that holds a line break. |
| `defaultSender`  | Optional sender, an address or `{ email, name? }`, used when a message has no `from`.                                                       |
| `messageStream`  | Optional ID of the message stream used when a message names none. Postmark's default is `outbound`.                                         |
| `emailWhitelist` | Optional array of regular-expression strings applied to `to`, `cc` and `bcc`. An omitted or empty array allows all recipients.              |
| `timeoutMs`      | Optional limit on one call to Postmark, with its retries and its wait for a connection. Default 60000.                                      |
| `maxConnections` | Optional limit on open connections. Default 10, the most that Postmark documents for one IP address.                                        |
| `baseUrl`        | Optional API origin, for tests. Default `https://api.postmarkapp.com`.                                                                      |

`timeoutMs` takes a whole number from 1 to 2147483647, and `maxConnections` a whole number from 1. The module does not start with any other value. It also refuses a value from `envOverrides`, which arrives as text: convert the variable in `antelope.config.ts` instead.

Without a message sender or `defaultSender`, sending returns a `MISSING_SENDER` error. To restrict development recipients, set `emailWhitelist` to an array such as `["@example\\.com$"]`.

> **Warning:** If filtering leaves no `to` recipients, the module skips the send and returns a successful response without a message ID, even if `cc` or `bcc` recipients remain. Do not treat this response as proof of delivery.

## Quick start

In the module that sends email, add the interface:

```bash
pnpm add @antelopejs/interface-email
```

Call `Send` after AntelopeJS loads the configured Postmark module:

```typescript
import { Send } from "@antelopejs/interface-email";

const result = await Send({
  to: "user@example.com",
  subject: "Welcome",
  text: "Your account is ready.",
  html: "<p>Your account is ready.</p>",
  providerOptions: { messageStream: "outbound" },
});
```

`result.success` tells you whether Postmark accepted the message, apart from the whitelist case above. A successful send has the status `queued`, which does not confirm delivery. On a failure, `result.error` holds the error code and message.

When `result.status` is `unknown`, Postmark may have accepted the message. Postmark has no idempotency key, so the module does not send it again. [Read a response before you retry](./docs/1.sending.md#read-a-response-before-you-retry) lists the codes.

`SendTemplate` accepts inline templates with `{{variable}}` substitution, or the ID or alias of a Postmark template. Inline substitution does not escape HTML, so escape untrusted values before inserting them into HTML templates.

## Documentation

- [Sending through Postmark](./docs/1.sending.md): what each option becomes, what the module refuses, batches, limits and errors.
- [Testing](./docs/2.testing.md): the local stand-in, and how to run the same suite on a real account.
- [Email](https://github.com/AntelopeJS/interface-email/tree/main/docs): the `@antelopejs/interface-email` contract this module implements.
- [Configuration](https://framework.antelopejs.com/docs/concepts/configuration): module sources, `config` blocks and environment overrides.
- [Postmark email API](https://postmarkapp.com/developer/api/email-api): provider requirements and API behavior.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                       | Supported | Tested with |
| ----------------------------- | --------- | ----------- |
| `@antelopejs/interface-core`  | `~0.5.1`  | `0.5.5`     |
| `@antelopejs/interface-email` | `~0.2.2`  | `0.2.3`     |

<!-- antelopejs-docs-compat:end -->

## Contributing

Use the Node.js version in `.nvmrc` and the pnpm version in the `packageManager` field of `package.json`:

```bash
pnpm install --frozen-lockfile
pnpm prepack
pnpm lint
pnpm format:check
pnpm knip
pnpm typecheck
pnpm test
```

Tests run against a local stand-in for Postmark. They need no server token and send no email. Nobody has run them on a real Postmark account yet; [Testing](./docs/2.testing.md#run-on-a-real-account) says how. Read the [contribution guidelines](CONTRIBUTING.md) before opening a pull request.

## Part of AntelopeJS

This package belongs to [AntelopeJS](https://github.com/AntelopeJS/antelopejs), the TypeScript framework where modules depend on contracts and the application chooses the provider. The open-source back office [AntelopeJS DMS](https://github.com/AntelopeJS/dms) is built on it.

<!-- antelopejs-framework-modules:start -->

| Area         | Contracts                                                                                                                                                                                                                                                                                                                                                                                                                  | Providers                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | [`interface-api`](https://github.com/AntelopeJS/interface-api) · [`interface-api-util`](https://github.com/AntelopeJS/interface-api-util) · [`interface-data-api`](https://github.com/AntelopeJS/interface-data-api)                                                                                                                                                                                                       | [`api`](https://github.com/AntelopeJS/api)                                                                                                                                                                                                          |
| Auth         | [`interface-auth`](https://github.com/AntelopeJS/interface-auth)                                                                                                                                                                                                                                                                                                                                                           | [`auth-jwt`](https://github.com/AntelopeJS/auth-jwt)                                                                                                                                                                                                |
| Database     | [`interface-database`](https://github.com/AntelopeJS/interface-database) · [`interface-database-decorators`](https://github.com/AntelopeJS/interface-database-decorators) · [`interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) · [`interface-mongodb`](https://github.com/AntelopeJS/interface-mongodb) · [`interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb) | [`postgres`](https://github.com/AntelopeJS/postgres) · [`mysql`](https://github.com/AntelopeJS/mysql) · [`mongodb`](https://github.com/AntelopeJS/mongodb) · [`rethinkdb`](https://github.com/AntelopeJS/rethinkdb)                                 |
| Redis        | [`interface-redis`](https://github.com/AntelopeJS/interface-redis) · [`interface-redis-scheduler`](https://github.com/AntelopeJS/interface-redis-scheduler)                                                                                                                                                                                                                                                                | [`redis`](https://github.com/AntelopeJS/redis)                                                                                                                                                                                                      |
| Email        | [`interface-email`](https://github.com/AntelopeJS/interface-email)                                                                                                                                                                                                                                                                                                                                                         | [`nodemailer`](https://github.com/AntelopeJS/nodemailer) · [`brevo`](https://github.com/AntelopeJS/brevo)                                                                                                                                           |
| File storage | [`interface-file-storage`](https://github.com/AntelopeJS/interface-file-storage)                                                                                                                                                                                                                                                                                                                                           | [`file-storage-local`](https://github.com/AntelopeJS/file-storage-local) · [`file-storage-s3`](https://github.com/AntelopeJS/file-storage-s3)                                                                                                       |
| Payments     | [`interface-payment`](https://github.com/AntelopeJS/interface-payment) · [`interface-subscriptions`](https://github.com/AntelopeJS/interface-subscriptions) · [`interface-stripe`](https://github.com/AntelopeJS/interface-stripe)                                                                                                                                                                                         | [`stripe`](https://github.com/AntelopeJS/stripe) · [`mollie`](https://github.com/AntelopeJS/mollie) · [`checkout-com`](https://github.com/AntelopeJS/checkout-com) · [`payment-subscriptions`](https://github.com/AntelopeJS/payment-subscriptions) |

<!-- antelopejs-framework-modules:end -->

## License

[Apache-2.0](LICENSE)
