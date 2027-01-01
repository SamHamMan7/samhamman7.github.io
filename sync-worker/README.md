# Sync worker

Keeps one end-to-end encrypted copy of the owner's site data (everything the site keeps in
the browser) so it follows the owner to another computer. Runs on Cloudflare Workers with
a SQLite-backed Durable Object on the free plan.

The worker never sees your data or your passphrase. The browser encrypts the data with
AES-GCM using a key derived from your passphrase (PBKDF2, 600000 rounds, its own salt,
not the gate's). The worker stores the ciphertext and replaces it only when the upload is
signed by the owner key (the site gate's Ed25519 public key in `worker.js`), with a
timestamp within five minutes and the next version. The worker checks and writes that
version atomically. Reading the ciphertext also requires a fresh owner signature. Uploads are capped
at about 2 MB. Browsers may call it only from `https://samhamman7.github.io` and
`http://127.0.0.1:4175` (local preview). Invited visitors never sync.

## Deploy (once)

From a phone or computer: open Settings on the site, then **Sync**, tap **Set up my server**, sign in to a free
Cloudflare account and deploy. Paste the address it gives you (such as `https://my-site-sync.YOURNAME.workers.dev`)
into the same Settings page, then turn on sync with the owner passphrase. Do that once on each device.

With Node.js instead: `npx wrangler login`, then `npx wrangler deploy` in this folder. To skip pasting the address on
every device, put it in `web/sync.js` as `SYNC_URL` (no trailing slash) and publish the site.
