# GitHub Drag-and-Drop → Cloudflare Pages Deployment Guide

This application is pre-configured for **no-terminal GitHub Web Upload (Drag & Drop)** and **Cloudflare Pages Automatic Deployment** (`npm run build` → `dist/`) with Cloudflare Pages Functions (`/functions/api/*`).

---

## Step 1: Download & Extract Project
1. In Google AI Studio, click **Download** to download the project `.zip` file.
2. Extract the `.zip` file to a folder on your computer.

## Step 2: Upload Files to GitHub (Drag & Drop — No Terminal Needed)
1. Open your GitHub repository in your browser.
2. Click **Add file → Upload files**.
3. Open your extracted folder, select all project files and folders (make sure NOT to upload `node_modules/`, `dist/`, `.env`, or `.runtime-data/`), and **drag & drop** them onto GitHub.
4. Click **Commit changes** to `main`.

## Step 3: Connect & Deploy on Cloudflare Pages
1. Open **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
2. Select your GitHub repository and click **Begin setup**.
3. Configure Build Settings:
   - **Production branch**: `main`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. Click **Save and Deploy**.

## Step 4: Create & Bind `SCHOOL_KV` (Cloudflare KV)
1. In **Cloudflare Dashboard → Storage & Databases → KV**, create a new KV namespace (e.g., `SCHOOL_KV`).
2. Open your **Cloudflare Pages Project → Settings → Functions / Bindings → Add → KV Namespace**.
3. Set Variable name to exactly **`SCHOOL_KV`**, select your namespace, and save.

## Step 5: Configure Environment Variables & Secrets in Cloudflare Pages
Go to **Cloudflare Pages Project → Settings → Variables and Secrets** and configure Production values:

### Required Secrets (Encrypt / Secret type)
- `SUPER_ADMIN_EMAIL`: Exact Firebase Authentication email for Primary Super Admin (e.g. `superadmin@sajibmulla.com` — Firebase Auth requires a domain with a dot). Email verification is **not** required.
- `SUPER_ADMIN_USERNAME` *(Optional)*: Login username alias (defaults to `superadmin@sajibmulla`).
- `CONFIG_ENCRYPTION_KEY`: A long random secret passphrase used to encrypt KV-stored tokens and portal sessions.
- `CLOUDINARY_API_SECRET`: Your Cloudinary API Secret (from Cloudinary Console → Dashboard).

### Required Variables
- `FIREBASE_CONFIG_JSON`: Your Firebase Web App JSON (`{"apiKey":"...","authDomain":"...","projectId":"...","storageBucket":"...","messagingSenderId":"...","appId":"...","firestoreDatabaseId":"(default)"}`).
- `CLOUDINARY_CLOUD_NAME`: Your Cloudinary Cloud Name.
- `CLOUDINARY_API_KEY`: Your Cloudinary API Key (or set `CLOUDINARY_UPLOAD_PRESET` for unsigned uploads).

### Optional Secrets
- `FIREBASE_SERVICE_ACCOUNT_JSON`: Firebase Service Account JSON so `/api/auth/session` automatically syncs Primary Super Admin (`users/{uid}` and `admins/{uid}`) in Firestore and Messenger webhook updates work server-side.
- `WHATSAPP_CLOUD_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`
- `PAGE_ID`, `PAGE_ACCESS_TOKEN`, `APP_SECRET`, `VERIFY_TOKEN`

## Step 6: Configure Firebase Console
1. **Authentication → Sign-in method**: Enable **Email/Password** (required for Super Admin `superadmin@sajibmulla` login) and optionally **Google** for other users.
2. **Authentication → Users → Add user**: Create the Super Admin user using the **exact same email** set in `SUPER_ADMIN_EMAIL` (e.g. `superadmin@sajibmulla.com`) and your chosen password.
3. **Authentication → Settings → Authorized domains**: Add your Cloudflare Pages domain (e.g. `your-app.pages.dev`).
4. **Firestore Database → Rules**: Paste the contents of `firestore.rules` from this repository and click **Publish**.

## Step 7: Retry / Re-deploy & Verify
1. In Cloudflare Pages **Deployments**, click **Retry deployment** after adding Variables, Secrets, and `SCHOOL_KV`.
2. Open your live `.pages.dev` URL, click **Portal Login**, enter Username **`superadmin@sajibmulla`** and your Firebase password, and sign in.
3. Open **Settings → System & Integrations** to check your Cloudflare checklist and click **Test Cloudinary**, and **Firebase Config** to test Firestore connectivity.
