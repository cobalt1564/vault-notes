# Vault Notes relay

A meeting point for the Send tab: short pairing codes, and reconnecting to remembered devices, for devices that do not share a Dropbox.
It stores small encrypted notes for at most ten minutes. Files, text and vault data never pass through it.

## Set up on Vercel (once)

1. Sign in at vercel.com with GitHub and choose **Add New… → Project**. Import the `vault-notes` repository.
2. Before deploying, set **Root Directory** to `relay`. Leave the framework as "Other" and the build settings empty. Deploy.
3. Open the project's **Storage** tab, create an **Upstash Redis** database (the free plan is enough) and connect it to the project.
4. Redeploy (Deployments → the latest one → Redeploy) so the function picks up the storage settings.
5. Open `https://<your-project>.vercel.app/api/box`. It should show `"ok":true,"storage":true`.
6. Give that address to whoever builds the app: it is written into `relay.config.json` at the top of the repository and the app is rebuilt.

## Settings (optional environment variables)

- `ALLOW_ORIGIN`: the web address allowed to use the relay. Defaults to `https://cobalt1564.github.io`. Several can be listed, separated by commas.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` and `KV_REST_API_TOKEN`): set automatically by the storage integration.

## What it can and cannot see

It sees the network address of each device that talks to it, and when. It cannot read the notes (they are encrypted with a key made from the
short code or from a secret the two devices share) and it cannot connect to your devices. Someone who learns the relay's address could waste
its free quota; they could not read or alter anything.
