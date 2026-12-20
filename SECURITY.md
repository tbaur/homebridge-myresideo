# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 1.x.x   | ✅ Active support  |
| < 1.0   | ❌ Deprecated — please upgrade |

## Reporting a Vulnerability

If you discover a security vulnerability, please report it responsibly:

1. **Do NOT open a public issue**
2. Email the maintainer directly or use GitHub's [private vulnerability reporting](https://github.com/tbaur/homebridge-myresideo/security/advisories/new)
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Any suggested fixes

## Security Measures

This plugin implements:

- **HTTPS only** - All API communication uses TLS to `https://api.honeywellhome.com`
- **OAuth2, no password storage** - The plugin never sees or stores your Resideo password; it exchanges an authorization code for access/refresh tokens
- **Token auto-refresh and rotation** - Access tokens are refreshed before expiry and on `401`; after each successful refresh the current refresh and access tokens are written to a plugin-owned file under Homebridge storage, not rewritten into `config.json`
- **Secret redaction in logs** - The API Key and Secret, access and refresh tokens, the `apikey` query parameter, and `Authorization` headers (both `Bearer` and `Basic`) are masked; errors are sanitized before logging
- **Input validation** - All configuration inputs are validated at startup; invalid config fails fast with a clear message
- **Request timeouts** - All API calls have bounded timeouts to avoid hanging the event loop
- **Dependency auditing** - `npm audit` runs in CI on every push and pull request, and fails on a moderate or worse runtime advisory or a high or worse advisory anywhere in the tree; the release workflow's build job repeats the runtime audit

## Best Practices for Users

1. Treat your Resideo developer **API key** and **secret** like passwords — never share them or commit them to source control
2. Keep Homebridge and this plugin updated
3. Run Homebridge with minimal system privileges
4. Use Homebridge's secure remote access features rather than exposing it directly to the internet

## Token & Credential Handling

- The `consumerKey` (API key), `consumerSecret`, and the tokens from the last Config UI save are read from the Homebridge platform config. Homebridge stores this config in plain text on the host, so host hardening is the primary mitigation.
- Token persistence is handled automatically: after every successful refresh, the plugin writes the current refresh and access tokens to a plugin-owned file under Homebridge storage (`0600`, atomic replace). Runtime refresh never reads or rewrites `config.json`. A later Config UI re-link wins over a stale store.
- When PagerDuty signals are on, the plugin writes condition rows to the homebridge-pagerduty signal file. That file holds no tokens, credentials, or detector names.
- No credentials, tokens, or personally identifying information are written to logs.

## Response Timeline

- **Acknowledgment**: Within 48 hours
- **Initial assessment**: Within 1 week
- **Fix timeline**: Depends on severity
  - Critical: 24-48 hours
  - High: 1 week
  - Medium: 2 weeks
  - Low: Next release
