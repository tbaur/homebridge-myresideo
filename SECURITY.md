# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 2.x.x   | ✅ Active support  |
| < 2.0   | ❌ No longer supported. Please upgrade |

## Reporting a Vulnerability

If you find a security problem, please report it privately:

1. **Don't open a public issue**
2. Email the maintainer, or [report it privately on GitHub](https://github.com/tbaur/homebridge-myresideo/security/advisories/new)
3. Include:
   - What you found
   - How to reproduce it
   - What someone could do with it
   - How to fix it, if you have an idea

## Security Measures

This is what the plugin does to protect you:

- **HTTPS only** - The plugin sends every API request over TLS, to `https://api.honeywellhome.com`
- **OAuth2, no password storage** - The plugin never sees or stores your Resideo password. It gets an authorization code, and exchanges that for an access token and a refresh token
- **Token auto-refresh and rotation** - The plugin refreshes the access token before it expires, and when Resideo answers with a `401`. After each successful refresh, it saves the current refresh and access tokens in its own file in the Homebridge storage folder. It doesn't write them back to `config.json`
- **Secret redaction in logs** - The plugin removes secrets from error messages before it logs them: the API Key and Secret, access and refresh tokens, the `apikey` query parameter, and `Authorization` headers (both `Bearer` and `Basic`)
- **Input validation** - The plugin checks your credentials and the numbers in your options at startup. If a required credential is missing, it stops with a clear message. If it can't use a number, it logs a warning and uses the default or the nearest limit instead
- **Request timeouts** - Every API request has a time limit, so a request that never finishes can't stop the polling
- **Dependency auditing** - CI runs `npm audit` on every pull request and every push to the main branch. It fails if a runtime dependency has an advisory rated moderate or worse, or if any dependency has one rated high or worse. The build job of the release workflow audits the runtime dependencies again

## Best Practices for Users

1. Treat your Resideo developer **API key** and **secret** like passwords. Never share them, and never commit them to source control
2. Keep Homebridge and this plugin up to date
3. Give Homebridge only the system privileges it needs
4. If you want to reach Homebridge from outside, use its secure remote access features. Don't expose it directly to the internet

## Token & Credential Handling

- The plugin reads the `consumerKey` (API key), the `consumerSecret`, and the tokens you got when you last linked your account from the Homebridge config. Homebridge stores that config in plain text, so the best protection is to secure that machine and keep other people off it.
- After every successful refresh, the plugin saves the current refresh and access tokens in its own file in the Homebridge storage folder. Only the user that runs Homebridge can read that file (`0600`). The plugin writes a new file first and then swaps it in, so the file is never half-written. A refresh never reads or changes `config.json`. If you link your account again in the settings, the plugin uses the new tokens and ignores the old file.
- If you turn on PagerDuty signals, the plugin writes its alert conditions to the signal file of homebridge-pagerduty. That file has no tokens, credentials, or detector names in it.
- The plugin never writes credentials, tokens, or details of your account to the log. The names of your detectors are in the log, so read it before you share it.

## Response Timeline

- **First reply**: Within 48 hours
- **Initial assessment**: Within 1 week
- **Fix timeline**: Depends on severity
  - Critical: 24-48 hours
  - High: 1 week
  - Medium: 2 weeks
  - Low: Next release
