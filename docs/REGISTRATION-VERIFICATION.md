# Registration verification — setup guide

The forum now requires proof that a new account belongs to a human. Two paths exist:

1. **Discord OAuth** — primary and strongest: the account is linked to a real Discord user (e-mail verified inside Discord). Bots effectively cannot pass.
2. **E-mail code** — fallback for people without Discord: the worker mails a 6-digit code, valid 15 minutes, max 6 wrong tries, max 5 code requests per IP per 10 minutes.

Both paths are configured only through Cloudflare Secrets. Nothing sensitive is stored in the repository or in `wrangler.toml` `[vars]`.

---

## 1. Apply the database migration

Open **Cloudflare Dashboard → D1 → `2020mods-forum` → Console** and run the statements from
`worker/migrations/0002_verified_registration.sql` one by one (or run the whole file with
`wrangler d1 execute 2020mods-forum --remote --file=worker/migrations/0002_verified_registration.sql`).

`ALTER TABLE` uses constant `DEFAULT` values only (`''`), as the project spec requires.

Tables created:

| table | purpose |
|---|---|
| `pending_registrations` | half-finished sign-ups (password hash, e-mail, code hash, expiry, attempts) |
| `discord_states` | short-lived CSRF `state` values for the Discord redirect |
| `login_tickets` | one-time tickets exchanged for a session without exposing a token in the URL |

New `users` columns: `email`, `discord_id`, `verified_by` (`'email'` or `'discord'`).

## 2. Create a Discord application

1. Go to <https://discord.com/developers/applications> → **New Application** (name it `2020mods`).
2. **OAuth2 → General**:
   - copy **Client ID** and **Client Secret**;
   - add redirect **`https://2020mods.github.io/forum/`** (exactly, trailing slash included).
   - for local testing add `http://localhost:8080/forum/` too.
3. Scopes used by the worker: `identify email` (no bot is added to any server — nothing to install).

The Discord account must have a confirmed e-mail, otherwise the API returns `verified: false` and registration is refused.

## 3. E-mail provider (Resend)

1. Create an account at <https://resend.com> (free tier: 3 000 e-mails/month).
2. Add your domain and publish the SPF + DKIM records Resend shows.
3. Create an API key, then set the sender address, e.g. `2020mods <no-reply@your-domain.tld>`.

## 4. Set the secrets

```bash
wrangler secret put DISCORD_CLIENT_ID
wrangler secret put DISCORD_CLIENT_SECRET
wrangler secret put RESEND_API_KEY
wrangler secret put EMAIL_FROM
```

Or via **Dashboard → Workers & Pages → 2020mods-forum-api → Settings → Variables → Encrypt**.

Behaviour when a secret is missing:

- Discord not configured → the Discord button disappears, `POST /api/auth/discord/*` answers `503`.
- E-mail not configured → the e-mail field disappears and registration by code answers `503`.
- Neither configured → the register tab says *"Verification is not configured yet"*; login is untouched.

`GET /api/auth/methods` tells the frontend which buttons to show, so no redeploy of the site is needed after adding secrets.

## 5. What changed in the flow

| endpoint | step |
|---|---|
| `POST /api/auth/register` | e-mail path, step 1: validate + captcha → store pending row → mail code → `202 {pending:true}` |
| `POST /api/auth/register/confirm` | e-mail path, step 2: check code → create `users` row → session token |
| `POST /api/auth/discord/start` | username/password + captcha → returns Discord authorize URL |
| `POST /api/auth/discord/callback` | frontend sends `code` + `state` back → worker verifies with Discord → creates account → session token |
| `POST /api/auth/discord/login` | returns authorize URL with `state=login:…` |
| `POST /api/auth/discord/login/finish` | returns one-time `ticket` (never a token inside the URL) |
| `POST /api/auth/ticket` | exchanges the ticket for a session |

`POST /api/auth/login` (username + password + Turnstile, brute-force map, superadmin lockdown) is unchanged.

## 6. Frontend routes

- `#auth` — Login / Register. Register shows a Discord button and/or an e-mail field depending on `/api/auth/methods`.
- `#verify/<username>/<email>` — 6-digit code entry after the e-mail step.

Turnstile is still required before either verification path starts, so the endpoints cannot be scripted without passing the captcha first.
