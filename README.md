# SubTracker — Subscription Management App

Track and manage all your recurring payments in one place. Built with React + Vercel Serverless Functions + MongoDB.

## Features

- **Dashboard** — Summary cards (monthly/yearly cost, active count), subscription list with edit/delete
- **Add Subscription** — Slide-out panel with icon picker, color picker, live preview
- **Calendar** — Monthly view showing payment dates with side panel details
- **Email Parser** — Import subscriptions from parsed billing emails
- **Dark Mode** — Toggle between light and dark themes
- **PWA** — Install on your phone's home screen like a native app

### Google sign-in, Gmail import and AI parsing

Sign-in is Google only: the login page renders a Google Sign-In button and posts the ID token to `/api/auth?action=login`, which verifies it with `google-auth-library` and sets an HMAC-signed `auth_token` cookie; all API routes check that cookie. On the Emails page you can connect one or more Gmail accounts through Google OAuth (`/api/gmail?action=auth`, scope `gmail.readonly`, tokens stored encrypted in MongoDB) and run a scan (`/api/gmail?action=scan`, one per minute) that reads recent billing-related messages, sends each redacted email to OpenAI (`gpt-4o`) or Anthropic Claude to decide whether it is a subscription receipt and extract service, amount and cycle, and lists the detections as parsed emails you can import one by one. This needs `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `VITE_GOOGLE_CLIENT_ID` and `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` (`AI_PROVIDER` picks one); see `.env.example`.

## Tech Stack

- **Frontend:** React 18, Tailwind CSS, shadcn/ui, TanStack Query, Wouter
- **Backend:** Vercel Serverless Functions (Node.js)
- **Database:** MongoDB (via Mongoose)
- **Build:** Vite 7, TypeScript
- **Hosting:** Vercel

---

## Deploy to Vercel (Step by Step)

### 1. Set Up MongoDB Atlas (free)

1. Go to [mongodb.com/cloud/atlas](https://www.mongodb.com/cloud/atlas) and create a free account
2. Create a free cluster (M0 Shared — $0/month)
3. Under **Database Access**, create a database user with a password
4. Under **Network Access**, allow your own IP, or `0.0.0.0/0` for a throwaway demo database
5. Click **Connect** → **Drivers** → copy the connection string
6. It looks like: `mongodb+srv://username:password@cluster0.xxxxx.mongodb.net/subtracker`
7. Replace `<password>` with your actual password

### 2. Push to GitHub

```bash
unzip subscription-tracker.zip
cd subscription-tracker
git init
git add .
git commit -m "SubTracker - subscription management app"
git remote add origin https://github.com/YOUR_USERNAME/subscription-tracker.git
git push -u origin main
```

### 3. Deploy to Vercel

1. Go to [vercel.com](https://vercel.com) and sign in with GitHub
2. Click **Add New → Project**
3. Import your `subscription-tracker` repository
4. In **Environment Variables**, add:
   - `MONGODB_URI` = your MongoDB connection string from step 1
   - `SESSION_SECRET` = any long random string (the API refuses to start without it)
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` and `VITE_GOOGLE_CLIENT_ID` from `.env.example` (sign-in is Google only)
5. Click **Deploy**

That's it. Vercel will build the frontend, set up the serverless API routes, and give you a URL.

### 4. Install as PWA on Your Phone

1. Open your Vercel URL on your phone's browser
2. **iPhone:** Tap the Share button → "Add to Home Screen"
3. **Android:** Tap the three-dot menu → "Install app" or "Add to Home Screen"

---

## Local Development

```bash
npm install

# Create a .env file with your MongoDB URI
cp .env.example .env
# Edit .env and add your MONGODB_URI

# Start the Vite dev server (frontend only)
npx vite --host

# API routes run on Vercel — for local API testing use:
npx vercel dev
```

## Project Structure

```
├── api/                    # Vercel Serverless Functions
│   ├── _lib/
│   │   ├── db.ts           # MongoDB connection (cached)
│   │   ├── models.ts       # Mongoose schemas
│   │   └── seed.ts         # Auto-seed on first run
│   ├── subscriptions/
│   │   ├── index.ts        # GET all / POST new
│   │   └── [id].ts         # GET / PATCH / DELETE by ID
│   └── emails/
│       ├── index.ts        # GET all parsed emails
│       └── [id]/
│           └── import.ts   # POST import email as subscription
├── client/
│   ├── src/
│   │   ├── pages/          # Dashboard, Calendar, Emails
│   │   ├── components/     # App shell, sheets, dialogs, UI
│   │   └── lib/            # Query client, utilities
│   └── public/
│       ├── manifest.json   # PWA manifest
│       ├── sw.js           # Service worker
│       ├── icon-192.png    # PWA icon
│       └── icon-512.png    # PWA icon
├── vercel.json             # Vercel configuration
├── vite.config.ts          # Vite build config
└── .env.example            # Environment variables template
```

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/subscriptions` | List all subscriptions |
| POST | `/api/subscriptions` | Create subscription |
| GET | `/api/subscriptions/:id` | Get single subscription |
| PATCH | `/api/subscriptions/:id` | Update subscription |
| DELETE | `/api/subscriptions/:id` | Delete subscription |
| GET | `/api/emails` | List parsed emails |
| POST | `/api/emails/:id/import` | Import email as subscription |
