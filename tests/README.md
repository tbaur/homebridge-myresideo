# Tests

```bash
npm test               # all tests with coverage
npm run test:unit      # unit tests only
npm run test:integration  # integration tests only (no coverage gate)
```

- Tests must run with `NODE_ENV=test`. If it's not set, `tests/setup.js` stops them.
- Tests never use the real network. Unit tests pass in stand-ins for the transports and the token requester, and integration tests use `nock`.
- Coverage must be at least 80% for branches, functions, lines, and statements. This counts everything in `src/` except the `index.ts` files and `settings.ts`.
