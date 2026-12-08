# Vault Notes relay

A meeting point for the Send tab: short pairing codes, and reconnecting to remembered devices, for devices that do not share a Dropbox.
It stores small encrypted notes for at most ten minutes. Files, text and vault data never pass through it.

The same service can run on Cloudflare (recommended: storage is built in) or on Vercel. Use one.

## Option A: Cloudflare Workers (once, about 10 minutes)

1. Create a free account at dash.cloudflare.com and confirm your email.
2. Go to **Workers & Pages**, choose **Create application**, then **Get started** next to **Import a repository**.
3. Connect your GitHub account when asked and pick the `vault-notes` repository.
4. On the configure screen:
   - Project name: `vault-notes-relay` (it must be exactly this, to match `wrangler.jsonc`).
   - Root directory (it may be under advanced settings, or called Path): `relay`
   - Build command: leave empty. Deploy command: leave as `npx wrangler deploy`.
5. Choose **Save and Deploy**. If asked to pick a `workers.dev` subdomain, choose any name.
6. Open `https://vault-notes-relay.<your-subdomain>.workers.dev/api/box`. It should show `"ok":true,"storage":true`.
7. Give that address (without `/api/box`) to whoever builds the app: it is written into `relay.config.json` at the top of the repository and the app is rebuilt.

Nothing else needs setting up: the notes are kept in a Durable Object, which the deploy creates from `wrangler.jsonc`.

## Option B: Vercel

1. Sign in at vercel.com with GitHub and choose **Add New… → Project**. Import the `vault-notes` repository.
2. Before deploying, set **Root Directory** to `relay`. Leave the framework as "Other" and the build settings empty. Deploy.
3. Open the project's **Storage** tab, create an **Upstash Redis** database (the free plan is enough) and connect it to the project.
4. Redeploy so the function picks up the storage settings.
5. Open `https://<your-project>.vercel.app/api/box`. It should show `"ok":true,"storage":true`, then pass the address on as in step 7 above.

## Settings (optional)

- `ALLOW_ORIGIN`: the web address allowed to use the relay. Defaults to `https://cobalt1564.github.io`. Several can be listed, separated by commas.
  On Cloudflare it is in `wrangler.jsonc`; on Vercel it is an environment variable.

## What it can and cannot see

It sees the network address of each device that talks to it, and when. It cannot read the notes (they are encrypted with a key made from the
short code or from a secret the two devices share) and it cannot connect to your devices. Someone who learns the relay's address could waste
its free quota; they could not read or alter anything.

## Files

- `core.js`: the service itself (checks, limits, the three operations).
- `worker.js`, `box-sql.js`, `wrangler.jsonc`: the Cloudflare version.
- `api/box.js`: the Vercel version.
