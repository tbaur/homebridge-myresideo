# Contributing to homebridge-myresideo

Thanks for helping out. This page explains how to set up the project, make a change, and open a pull request.

## Getting Started

You need **Node.js 22, 24, or 26**, the versions listed under `engines` in `package.json`. CI runs the tests on Node 22, 24, and 26, and your change must pass on all three.

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/YOUR_USERNAME/homebridge-myresideo.git
   cd homebridge-myresideo
   ```
3. Install dependencies:
   ```bash
   npm install
   ```

## Development Workflow

### Running Tests

```bash
npm test              # Run all tests with coverage
npm run lint          # Check code style
npm run lint:fix      # Auto-fix style issues
```

### Code Style

- Use `const`/`let`, never `var`
- Use async/await instead of raw Promises
- Add JSDoc comments for public functions
- Keep secrets out of the log. Pass errors through `sanitizeError` before you log them
- Write new code the way the code around it is written

### Making Changes

1. Create a feature branch:
   ```bash
   git checkout -b feature/your-feature-name
   ```
2. Make your changes
3. Add or update tests
4. Make sure all tests pass: `npm test` (coverage must stay at 80% or more)
5. Make sure the linter passes: `npm run lint`
6. Commit with a message that says what you changed

### Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org). release-please reads the PR titles to decide the next release, so start yours with a prefix like these:

- `feat:` - A new feature
- `fix:` - A bug fix
- `docs:` - Only documentation
- `test:` - Changes to the tests
- `refactor:` - Code that's reorganized but does the same thing

Example: `feat: add temperature sensor for leak detectors`

## Pull Request Process

1. Update the documentation, if your change affects it
2. Make sure CI passes (tests, linting)
3. Ask the maintainer for a review

> Leave `CHANGELOG.md` alone. release-please writes it from the Conventional Commit / PR titles. See [RELEASING.md](RELEASING.md).

### PR Checklist

- [ ] I added or updated tests
- [ ] The linter passes
- [ ] I updated the documentation ([README.md](README.md) for install, [docs/README-DETAILED.md](docs/README-DETAILED.md) for options and troubleshooting)
- [ ] The PR title says what changed (Conventional Commits)

## Adding Device Support

[DEVELOPMENT.md](DEVELOPMENT.md#adding-new-device-support) explains how to add support for another Resideo / Honeywell Home device.

## Reporting Bugs

Please use the issue template on GitHub, and include:
- Your Homebridge version
- Your plugin version
- Your Node.js version
- The steps that cause the problem
- What you expected, and what happened instead
- The log lines around the problem. Remove anything sensitive first, such as API keys and tokens

## Feature Requests

Open an issue and tell us:
- What you'd like the plugin to do
- What it would help you with
- How it could work, if you have an idea

## Questions?

Open a discussion on GitHub, or look through the existing issues.

---

Thank you for contributing.
