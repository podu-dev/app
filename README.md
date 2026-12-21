# Podu

Podu gives developers free subdomains under podu.dev, like `name.podu.dev`. You sign in with a GitHub account, claim a name and point it at your site or server from a dashboard at dash.podu.dev. The public site is www.podu.dev.

This repository holds the source of the dashboard and its API. It is a Next.js app that stores its data in Postgres through Drizzle. Tests run with Vitest and PGlite, an in-process Postgres, so they need no database server.

## Running the tests

You need Node.js 22 or later.

```sh
npm ci
npm test
```

## Configuration

The app reads its configuration from environment variables; search the source for `process.env` to see each one where it is used. The repository contains no secrets, and the tests need none of these variables.

## Security

Please report security problems to security@podu.dev. [SECURITY.md](SECURITY.md) explains what is in scope and how we handle reports.

## Licence

The code is released under the MIT licence (see [LICENSE](LICENSE)). The policy texts in `src/content/policies` are released under CC BY 4.0.

## About this repository

This repository is a published copy of the main Podu project and is updated from it. Issues and pull requests are welcome here.
