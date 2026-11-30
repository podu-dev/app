# Podu

Podu gives developers free subdomains under podu.dev, like `name.podu.dev`. You sign in with GitHub or GitLab, claim a
name and point it at your site or server from the dashboard at [dash.podu.dev](https://dash.podu.dev). The public site
is [www.podu.dev](https://www.podu.dev), and its source is in [podu-dev/www](https://github.com/podu-dev/www).

This repository holds the source of the dashboard and its API. It is a Next.js app that stores its data in Postgres
through Drizzle. Tests run with Vitest and PGlite, an in-process Postgres, so they need no database server and no
credentials.

## Running the tests

You need Node.js 22 or later.

```sh
npm ci
npm test
```

`npm run lint`, `npm run typecheck` and `npm run build` work the same way.

## Security

Please report security problems to security@podu.dev. [SECURITY.md](SECURITY.md) explains what is in scope and how we
handle reports. A pod that hosts something harmful is an abuse issue: report it at
[www.podu.dev/abuse](https://www.podu.dev/abuse).

## Contributing

Issues and pull requests are welcome. Accepted changes are applied by the maintainers and arrive here in the next
published update, so a pull request is closed with a link to that update instead of being merged.

## Licence

The code is released under the MIT licence (see [LICENSE](LICENSE)). The policy texts in `src/content/policies` are
released under CC BY 4.0.
