# Cloudflare Workers Setup

Cloudflare Workers with Static Assets is the primary runtime CDN. GitHub remains
the source of truth, and GitHub Raw remains the automatic network fallback.

The fixed production URLs are:

```text
https://praxis-translations.development-3e6.workers.dev/en.json
https://praxis-translations.development-3e6.workers.dev/fr.json
https://praxis-translations.development-3e6.workers.dev/nl.json
```

## One-Time Setup

First push the repository changes containing `wrangler.jsonc` and
`scripts/prepare-cloudflare-assets.js` to GitHub. Then:

1. Sign in to the Cloudflare dashboard.
2. Open **Workers & Pages** and select **Create application**.
3. Connect the GitHub repository
   `PRAxISDEVELOPMENT/mypraxis_translation_keys`.
4. On **Set up your application**, use:

   | Setting | Value |
   | --- | --- |
   | Project name | `praxis-translations` |
   | Build command | `npm run translations:check && npm run translations:prepare-cdn` |
   | Deploy command | `npm run translations:deploy-cdn` |
   | Builds for non-production branches | disabled |
   | Protect with Cloudflare Access | disabled |

5. Select **Deploy**.
6. Wait until the production deployment succeeds.
7. Open all three fixed URLs and confirm that they return JSON.

Wrangler reads `wrangler.jsonc` and deploys the editor Worker with the static
files in `.cloudflare-assets/`. For locale files, `_headers` enables
cross-origin reads and instructs browsers to revalidate their cached JSON.

The repository pins Wrangler as a development dependency and records its dependency
tree in `package-lock.json`. Cloudflare installs it during `npm ci`; the deploy
script runs that local executable without downloading packages through `npx`.
Keep development dependencies enabled in the Cloudflare build environment.

## Translation Editor Setup

The web and desktop editors reuse the Firebase session for requests to
`/api/translation-editor/`. The Worker verifies the Firebase ID token and
reads `account.INTERNAL.roleTemplateId` from that user's Firestore document before
calling GitHub. Template `1` matches the MyPRAxIS `internal_admin` role. Firestore
rules allow users to read their own document and protect the `account` field from
client writes. Locale JSON URLs stay public.

For an existing Worker, open **Workers & Pages → praxis-translations → Settings →
Variables and Secrets → Add**. Add `GITHUB_TOKEN` as a **Secret** in **Production**,
then select **Add variable and deploy**. Use a fine-grained token scoped to this
repository with **Contents: Read and write**, **Pull requests: Read and write**,
and **Actions: Read**. Revoke the original front-end token in GitHub.

Wrangler preserves the encrypted secret on subsequent deploys. A regular dashboard
variable can be overwritten by the next deploy. `wrangler.jsonc` declares the
required secret by name and supplies the Firebase project ID. Deploys fail if the
required binding is missing. For the first deployment of a new Worker, supply the
secret with `wrangler deploy --secrets-file <path-to-file>` using a local file kept
outside the repository.

Remove the old GitHub credential from the saved `MYPRAXIS_BUILD_ENV` in the
web repository and from any local build environment that still contains it.
Deploy the updated web and desktop apps after the Worker has its secret.

Before releasing, use an approved account to load the editor, save an existing
translation, submit a new key proposal, and confirm the workflow status and
refreshed locale text. Repeat in the web and desktop apps. Confirm that an
authenticated account without the internal administrator role gets HTTP 403, that the public
locale JSON still loads, and that release bundles contain no GitHub token.

## GitHub Verification Setup

In the GitHub repository, open **Settings -> Secrets and variables -> Actions ->
Variables** and add:

| Variable | Value |
| --- | --- |
| `TRANSLATION_CDN_BASE_URL` | `https://praxis-translations.development-3e6.workers.dev` |
| `CLOUDFLARE_WORKER_CONFIGURED` | `true` |

Then open **Actions -> Verify Cloudflare Translation CDN -> Run workflow**.
The run must report that GitHub Raw and Cloudflare Workers contain the exact
same bytes for `en.json`, `fr.json`, and `nl.json`.

## Normal Operation

1. A translation change reaches `main`.
2. Repository automation generates and commits the locale files.
3. Cloudflare Workers Builds runs the build and deploy commands.
4. The fixed URLs switch to the new static asset deployment.
5. GitHub Actions waits for the deployment and compares the three files byte
   for byte.
6. Applications load Cloudflare first and GitHub Raw only after a Cloudflare
   request failure, timeout, or invalid JSON response.

The verification also runs every six hours. That scheduled run detects drift;
Cloudflare's GitHub integration remains responsible for deployments.

The previous successful deployment stays online when a new build fails. A short
deployment interval after a GitHub commit is unavoidable; the verification
workflow confirms when both public hosts have converged.
