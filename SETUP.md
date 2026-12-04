# Obsqura Admin Panel — Beginner Setup Guide

This guide walks you through setting up your hidden, password-protected admin panel **one step at a time**. Every step tells you exactly what to click, what to paste, and how to verify it worked.

> **Keep Your Admin URL Private:** Your admin panel lives at:
> `/admin-eb428c32bedcb417/`
> Full live URL: `https://ayushkumarjha-dev.github.io/Obsqura/admin-eb428c32bedcb417/`
> Bookmark this URL and **do not** link to it anywhere on your site or add it to `robots.txt`.

---

## Step 1: Create a Free Cloudflare Account

1. Go to [https://dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up).
2. Enter your email and create a strong password, then verify your email address.
3. If Cloudflare asks you to "Add a site/domain", **skip that** — you do **not** need a custom domain to use free Cloudflare Workers (`*.workers.dev`).
4. In the left sidebar of the Cloudflare Dashboard, click **Workers & Pages**. If prompted, choose a free **`*.workers.dev` subdomain** (for example `ayush-obsqura.workers.dev`) and click **Save**.
5. **Verify it worked:** You see your Workers & Pages overview screen with your chosen `*.workers.dev` subdomain.

---

## Step 2: Create a Fine-Grained GitHub Token (`GITHUB_TOKEN`)

Your Cloudflare Worker needs a special GitHub token that can **only** read and write files in your `Obsqura` repository.

1. Log into GitHub and click your profile picture (top right) -> **Settings**.
2. In the left sidebar, scroll all the way down and click **Developer settings**.
3. Click **Personal access tokens** -> **Fine-grained tokens** -> **Generate new token**.
4. Fill in these exact settings:
   - **Token name:** `obsqura-admin-worker`
   - **Expiration:** Choose **90 days** (recommended; set a calendar reminder to rotate it).
   - **Repository access:** Select **Only select repositories** -> choose **`ayushkumarjha-dev/Obsqura`**.
5. Scroll down to **Permissions** -> expand **Repository permissions**:
   - Find **Contents** -> change dropdown from *No access* to **Read and write**.
   - *(GitHub will automatically set **Metadata** to **Read-only** — leave that as is. Leave all other permissions as No access.)*
6. Click **Generate token** at the bottom.
7. **Copy the token right now** (starts with `github_pat_...`) and keep it somewhere safe temporarily (like a password manager). You will not be able to view it again.
8. **Verify it worked:** The token appears under **Fine-grained tokens** with access to `1 repository` (`Obsqura`).

---

## Step 3: Choose Your Admin Password & Generate `SESSION_SECRET`

You need two secrets for authentication:

1. **`ADMIN_PASSWORD`:** Pick a strong password (16+ characters, random words or password manager generated). You will type this on the admin login screen.
2. **`SESSION_SECRET`:** A random secret string (at least 32 characters) used by the Worker to sign 2-hour login tokens. Generate one in PowerShell by running:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   Copy the 64-character hex string it prints.

---

## Step 4: Deploy the Worker & Set Secrets (Choose Method A or Method B)

### Method A (Recommended): Using Wrangler CLI in PowerShell

1. Open PowerShell and go into the `worker` folder:
   ```powershell
   cd c:\Users\sanat\Downloads\Obsqura-main\Obsqura-main\worker
   ```
2. Log Wrangler into your Cloudflare account:
   ```powershell
   npx wrangler login
   ```
   Your browser will open — click **Allow** to authorize Wrangler, then return to PowerShell.
3. Set each of the 3 secrets (it will ask you to paste each value and press Enter; typing is hidden):
   ```powershell
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put SESSION_SECRET
   ```
4. Deploy the Worker:
   ```powershell
   npx wrangler deploy
   ```
5. **Verify it worked:**
   - Wrangler prints a URL like `https://obsqura-admin-worker.YOUR-SUBDOMAIN.workers.dev`.
   - Open `https://obsqura-admin-worker.YOUR-SUBDOMAIN.workers.dev/health` in your browser.
   - You should see: `{"ok":true,"service":"obsqura-admin-worker"}`.

### Method B (Alternative): Using the Cloudflare Dashboard Editor (No CLI)

1. In Cloudflare Dashboard -> **Workers & Pages** -> **Create** -> **Create Worker**.
2. Name it `obsqura-admin-worker` and click **Deploy**.
3. Click **Edit code**, delete the sample code, paste the entire contents of `worker/src/index.js`, and click **Deploy** (top right).
4. Go back to the Worker page -> **Settings** -> **Variables and Secrets**:
   - Add **4 plain Text variables**:
     - `ALLOWED_ORIGIN` = `https://ayushkumarjha-dev.github.io`
     - `GITHUB_OWNER` = `ayushkumarjha-dev`
     - `GITHUB_REPO` = `Obsqura`
     - `GITHUB_BRANCH` = `main`
   - Add **3 encrypted Secrets** (click **Add**, select **Secret**, paste value, click **Save**):
     - `GITHUB_TOKEN` = your `github_pat_...` token
     - `ADMIN_PASSWORD` = your chosen admin password
     - `SESSION_SECRET` = your 64-char random hex string
5. **Verify it worked:** Open `https://obsqura-admin-worker.YOUR-SUBDOMAIN.workers.dev/health` in your browser and confirm you see `{"ok":true,"service":"obsqura-admin-worker"}`.

---

## Step 5: Connect the Admin Panel to Your Worker URL

1. Open [`admin-eb428c32bedcb417/config.js`](admin-eb428c32bedcb417/config.js) in your editor.
2. Replace `WORKER_URL` with the exact URL from Step 4 (no trailing slash):
   ```js
   WORKER_URL: "https://obsqura-admin-worker.YOUR-SUBDOMAIN.workers.dev",
   ```
3. Save the file.

---

## Step 6: Push Files to GitHub & Open Your Secret Admin URL

1. Commit and push all new and updated files to your `main` branch on GitHub (`ayushkumarjha-dev/Obsqura`).
2. Open your repository on GitHub -> click the **Actions** tab.
3. Wait for **Build and Deploy** to finish with a green checkmark (usually 1–2 minutes).
4. Open your secret admin URL in a browser:
   ```text
   https://ayushkumarjha-dev.github.io/Obsqura/admin-eb428c32bedcb417/
   ```
5. **Verify it worked:**
   - The Obsqura Admin login card loads matching your site's theme.
   - There is **no** yellow "Setup needed: Update WORKER_URL..." warning banner.
   - Visiting `https://ayushkumarjha-dev.github.io/Obsqura/sitemap.xml` does **not** contain `admin-eb428c32bedcb417`.

---

## Step 7: End-to-End Test Checklist

Run these tests once after deployment to verify every feature works:

- [ ] **Wrong password test:** Enter a wrong password -> you should see `Invalid password. (4 attempt(s) remaining)`. *(Optional: 5 wrong attempts triggers a 15-minute `429` block.)*
- [ ] **Valid login test:** Enter your real `ADMIN_PASSWORD` -> you enter the **All Posts** dashboard, see your existing automated posts, and see `Session: 1h 59m` counting down.
- [ ] **Duplicate-slug block test:** Click **+ New Post**, type a title/slug matching an existing post -> a red error appears below Slug and publishing is blocked.
- [ ] **Image drag-and-drop & WebP compression test:** Drag an image into the Markdown editor -> confirm it shows before/after file size (compressed to WebP `<=1600px`), requires Alt text, and inserts `<figure class="img-...">` at the cursor.
- [ ] **Featured image test:** Click **Upload** (or **Pick**) next to Featured Image Path -> confirm `image.path` and `image.alt` populate.
- [ ] **Publish test post:** Fill Title, unique Slug (e.g., `admin-smoke-test`), Tags, Description, and click **Publish Post** -> confirm GitHub Actions **Build and Deploy** runs and the post appears on your blog with hero image, inline image, and social preview meta tags (`og:image`).
- [ ] **Edit test:** Find `admin-smoke-test` in **All Posts**, click **Edit**, update a sentence, click **Update Post** -> confirm the post updates on GitHub.
- [ ] **Draft test:** Create/save a post with **Save Draft** -> confirm the file in `_posts/` contains `published: false` and does **not** appear on the live blog.
- [ ] **Scheduled post test:** Set **Date & Time (IST +0530)** 5–10 minutes in the future -> badge turns to `Scheduled` -> click **Schedule Post**. Confirm it does **not** appear immediately on the live blog. After the scheduled time passes, go to GitHub -> **Actions** -> **Scheduled Post Publish** -> **Run workflow** (or wait for the hourly `:35 UTC` cron) and verify it goes live.
- [ ] **Delete cleanup test:** In **All Posts**, click **Delete** on your test posts -> confirm the confirmation modal appears and removes them cleanly from `_posts/`.
- [ ] **Logout test:** Click **Logout** -> confirm you return to the login screen and `sessionStorage` is cleared.

---

## Step 8: Troubleshooting

| Symptom | Likely Cause | How to Fix |
| :--- | :--- | :--- |
| **CORS error** in browser DevTools (`Access-Control-Allow-Origin` mismatch) | `ALLOWED_ORIGIN` in Worker has a trailing `/` or includes `/Obsqura` | Set `ALLOWED_ORIGIN` to exact scheme+host: `https://ayushkumarjha-dev.github.io` (no path, no trailing slash) and redeploy Worker. |
| **401 Unauthorized** right after login or while editing | Wrong `ADMIN_PASSWORD`, or 2-hour session expired | Sign in again. If using Cloudflare Dashboard, verify `ADMIN_PASSWORD` and `SESSION_SECRET` (32+ chars) are saved as **Secrets**. |
| **403 Forbidden** when loading/publishing posts | Fine-grained `GITHUB_TOKEN` lacks `Contents: Read and write` or wasn't granted access to `Obsqura` | Regenerate/update the GitHub token with `Contents: Read and write` on `ayushkumarjha-dev/Obsqura`, then update `GITHUB_TOKEN` in the Worker. |
| **404 Not Found** from GitHub API | `GITHUB_OWNER`, `GITHUB_REPO`, or `GITHUB_BRANCH` mismatch | Confirm `wrangler.toml` / Worker vars have `GITHUB_OWNER = "ayushkumarjha-dev"`, `GITHUB_REPO = "Obsqura"`, `GITHUB_BRANCH = "main"`. |
| **Site doesn't update** after publishing | GitHub Actions build is still running, failed `htmlproofer`, or browser cache | Check GitHub -> **Actions** -> **Build and Deploy**. Hard-refresh (`Ctrl+Shift+R`). |

---

## Step 9: How to Rotate Your Password or GitHub Token

### Rotate `ADMIN_PASSWORD` or `SESSION_SECRET`
Run in `worker/`:
```powershell
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET
```
*(Updating `SESSION_SECRET` immediately invalidates all previously issued session tokens.)*

### Rotate `GITHUB_TOKEN`
1. Create a new fine-grained PAT in GitHub (`Contents: Read and write` for `ayushkumarjha-dev/Obsqura`).
2. Run in `worker/`:
   ```powershell
   npx wrangler secret put GITHUB_TOKEN
   ```
3. Delete/revoke the old token in GitHub **Settings -> Developer settings -> Fine-grained tokens**.

---

## Honest Security Notes & Limitations

- **Public HTML/JS:** Because GitHub Pages hosts static files, anyone who guesses the secret URL (or sees the folder name in a **public** GitHub repository's files/commits) can fetch `admin-eb428c32bedcb417/index.html`.
- **Why it is still secure:** The HTML/JS files contain **zero** passwords, **zero** GitHub tokens, and **zero** private data. Without your `ADMIN_PASSWORD` (verified in constant time by the Cloudflare Worker), an attacker cannot obtain an HMAC-signed session token or read/modify anything via the Worker.
- **Brute-force scope:** The Worker applies a 600ms delay + 5-attempt 15-minute IP block per Cloudflare edge node in memory (and globally if you bind a free Cloudflare KV namespace to `RATE_LIMIT_KV` in `worker/wrangler.toml`). Use a strong, unique password so guessing is infeasible.
