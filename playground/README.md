# Playground

A local AntelopeJS project that sends one real email through `@antelopejs/postmark` while you change it. `antelope.config.ts` loads two modules: `postmark` from the parent folder and `playground` from this folder.

## Run it

Set `POSTMARK_SERVER_TOKEN`, `POSTMARK_SENDER` and `TEST_EMAIL`, in the environment or in a `.env` file at the repository root. `POSTMARK_SENDER` is a sender signature confirmed in your Postmark account. Then run the project in watch mode from the repository root:

```bash
pnpm dev
```

`pnpm dev` runs `dotenv -- ajs project dev -w -p playground`. On start, the `playground` module calls `Send` with an HTML and a text body to `TEST_EMAIL`, and logs the message ID or the error. Without one of the variables, it logs an error and sends nothing.

To check a message without delivering it, set `POSTMARK_SERVER_TOKEN=POSTMARK_API_TEST`.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                       | Supported | Tested with |
| ----------------------------- | --------- | ----------- |
| `@antelopejs/interface-core`  | `~0.5.1`  | `0.5.5`     |
| `@antelopejs/interface-email` | `~0.2.2`  | `0.2.3`     |

<!-- antelopejs-docs-compat:end -->
