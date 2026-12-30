# Account Linking & Token Lifecycle

The [README](../README.md) shows you how to install the plugin. [README-DETAILED.md](README-DETAILED.md) has every option and the troubleshooting steps, and [API.md](API.md) describes the API.

## Getting credentials

1. Sign in or register at <https://developer.honeywellhome.com/user>.
2. Create a new application and give it a name.
3. Set the **Callback (Redirect) URL** to a localhost URL. The settings page and the script below both expect `http://localhost:8581/oauth/callback`. If you register another one, enter it in the settings, or give it to the script with `--redirect-uri`. It must match exactly, character for character.
4. Copy the **Consumer Key (API Key)** and **Consumer Secret (API Secret)** that you get.
5. Link your account, either in the plugin settings (recommended) or with the `get-tokens` script on the command line. Both use the same OAuth2 Authorization Code flow, and both give you a `refreshToken` and an `accessToken`. The settings page saves them in your plugin config. The script prints them, and you paste them in yourself.

## Linking your account from the plugin settings (recommended)

The plugin has its own settings page in Homebridge, which goes through the Authorization Code flow for you. It uses the same code to get tokens as the plugin itself (`src/api/auth.ts`, unit tested), and it doesn't send anything to anyone but Resideo. In the Homebridge UI, open this plugin's settings and use the **Link your Resideo account** panel:

1. Enter your **Consumer Key** and **Consumer Secret**, and check the **Redirect URL**. It must be exactly the same as the Callback URL of your developer application. The default `http://localhost:8581/oauth/callback` works for most people, and nothing has to be running at that address.
2. Click **Open Resideo sign-in**. Resideo's sign-in page opens in a new browser tab. Sign in and approve access.
3. Resideo sends that tab to your Redirect URL, with a one-time `code` and the matching `state` added to it. Nothing is running at that address, so the tab usually shows an error or a blank page. That's normal. Copy the **entire URL from the address bar**, not just the code.
4. Paste the full redirect URL into the **Paste the result** box and click **Link account**. The plugin checks `state`, exchanges the code for tokens, and saves them in your config. Then restart Homebridge.

The `code` is in the redirect URL itself, so this works the same way if Homebridge runs on another machine. You don't have to open a port or expose anything.

## Obtaining tokens with the `get-tokens` helper (command-line fallback)

The repository has a script that goes through the OAuth2 Authorization Code flow for you. It starts a temporary server on localhost at your redirect URI, and opens Resideo's sign-in page in your browser. When Resideo sends the `code` back, the script exchanges it for tokens and prints a `credentials` block that you can paste into your config. To get the tokens, it uses the same code as the plugin itself (`src/api/auth.ts`), which has unit tests.

In a clone of this repository, run:

```bash
npm install            # also builds dist/ via the prepare script
npm run get-tokens     # prompts for your Consumer Key and Secret
```

If you don't add any flags, the script asks you for the Consumer Key and Secret. That's the best way, because your secret then doesn't end up in your shell history or in the list of processes. You can also set them as environment variables:

```bash
export RESIDEO_CONSUMER_KEY=<CONSUMER_KEY>
export RESIDEO_CONSUMER_SECRET=<CONSUMER_SECRET>
npm run get-tokens
```

There are flags too (`--key`, `--secret`, `--redirect-uri`), but **don't pass the secret as a flag on a machine you share**, because other users on it can see the arguments of a command with `ps`. If your redirect URI isn't the default one, pass it to the script. It isn't secret:

```bash
RESIDEO_CONSUMER_KEY=<CONSUMER_KEY> RESIDEO_CONSUMER_SECRET=<CONSUMER_SECRET> \
  npm run get-tokens -- --redirect-uri http://localhost:8581/oauth/callback
```

The redirect URI must point to `localhost` or `127.0.0.1`, so that the script can receive the redirect. It must also be exactly the same as the one on your developer application. The script only prints your tokens in the terminal. It doesn't save anything to disk, and it doesn't send anything to anyone but Resideo.

## How the plugin manages tokens

Resideo gives you an access token that works for ~30 minutes, and a refresh token that changes over time. The `TokenManager` (`src/api/auth.ts`) keeps both up to date, so you don't have to link your account again:

- **At startup**, the plugin doesn't know when the `accessToken` in your config expires. It uses that token once, and then gets a new one with the `refreshToken`. That's why the `accessToken` is optional.
- **Before a token expires**, the plugin refreshes it. It does that one minute before `expires_in` is over, so the token doesn't expire in the middle of a poll.
- **One refresh at a time.** If several requests need a new token, they share one refresh.
- **It tries again.** A refresh has a time limit. After a network error, a timeout, or a 5xx or 429 answer, the plugin tries again and waits longer each time. If a 429 has a `Retry-After`, it waits that long. So one short problem doesn't make a whole poll fail.
- **OAuth `state`.** The settings page and the `get-tokens` script both send a random `state` when you sign in, and check it on the redirect. That's why you have to paste the full redirect URL. On the settings page, `state` only stays in the memory of the UI server, never in the browser's storage.
- **Saving the tokens.** After every successful refresh, the plugin saves the current `refresh_token` and `access_token` in its own file in the Homebridge storage folder. A refresh never reads or changes `config.json`.
  - Only the user that runs Homebridge can read the file (`0600`).
  - The plugin writes a temporary file, makes sure it's on disk (fsync), and then renames it. If Windows doesn't allow that, the plugin first moves the old file aside, and puts it back if the rename fails.
  - At startup, the plugin uses the saved tokens if they still belong to the refresh token in your config. If you've linked your account again in the settings, that refresh token is new, and the plugin ignores the old file.
  - The file name includes the platform `name`. If you rename the platform, the plugin reads the tokens from the file with the old name, so you don't have to link again.
  - If you run more than one instance with the same API key, give each platform block its own `name`.
- **When a refresh is refused**, the error says what to do. If Resideo rejects your developer credentials (`401` / `invalid_client`), it's a `ConfigurationError` ("check your API key/secret"). If the answer is `400 invalid_grant`, or any other 400, it's a `RefreshTokenInvalidError` ("re-link your account"). After any other refusal, such as a `403` or `404` during a problem at Resideo, the plugin tries again and doesn't ask you to link again. It never logs the answer itself.
