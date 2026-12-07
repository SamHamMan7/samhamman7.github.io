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

You need a free Cloudflare account and Node.js. From this folder:

```powershell
npx wrangler login
npx wrangler deploy
```

Wrangler prints the worker's address, such as `https://my-site-sync.YOURNAME.workers.dev`.
Put it in `web/sync.js` as `SYNC_URL` (no trailing slash), then rebuild and publish the
site (`python assemble.py --refresh`, commit, push).

Until `SYNC_URL` is set, sync stays off and Settings → Sync says "Sync not set up yet";
everything else works.

## Use

On your usual device, unlock the site with the owner passphrase to save the first copy.
Entering the same passphrase on another browser restores that copy before Home loads.
Later visits ask for the passphrase in Settings → Sync, unless you
ticked "Remember on this device" (the keys are then kept in this browser's IndexedDB as
non-extractable keys; the passphrase is never stored). If another device saved a newer copy
while this one also changed, the site asks whether to pull first or keep this device's copy.
Browser sign-in records, guest profiles, and the HAC password stay local to their device.

## Check

`node --test tests/sync.test.mjs` (from the site folder) runs the signature check and the
browser-side encryption with a throwaway key.
