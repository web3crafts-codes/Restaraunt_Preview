# OrderRestro — Restaurant POS & QR Ordering Platform

A clean, self-owned restaurant management and QR table-ordering platform built as a TypeScript monorepo (`apps/web`, `apps/backend`, `packages/types`) with single-deployment **Vercel** + **Supabase PostgreSQL** support.

---

## Project Structure

```text
├── api/
│   └── index.ts              # Vercel serverless entry forwarding /api/* to NestJS
├── apps/
│   ├── backend/              # NestJS 11 + Prisma ORM + PostgreSQL API
│   └── web/                  # Next.js 16 + React 19 + Tailwind CSS v4 frontend
├── packages/
│   └── types/                # Shared Zod schemas & TypeScript types
├── .env                      # Single root environment file (DB, JWT, CORS)
├── vercel.json               # Single-deployment Vercel build & rewrite config
├── turbo.json                # Turborepo task pipeline
└── package.json              # Root workspace scripts
```

---

## Features & Customizations Built

### 1. Direct Admin Entry & Streamlined Sidebar
- **Direct Dashboard Redirect:** Opening `/` (`apps/web/app/page.tsx`) redirects straight to `/dashboard` (marketing landing page removed).
- **Expanded Navigation Sidebar:** `apps/web/components/layout/app-shell.tsx` defaults to expanded on desktop so section names are immediately visible.
- **Focused Sections:** `apps/web/components/layout/nav-items.ts` highlights core restaurant workflows: `Dashboard`, `POS`, `Orders`, `Tables`, `Reservations`, `Menu`, `Kitchen (KDS)`, `Customers`, `Team`, `Reports`, and `Settings`.

### 2. Customer QR Table-Ordering Experience (`/order/[tableNumber]` or `/order/[qrToken]`)
- **Token-Free Table Links + Geofencing:** Supports clean table links (`/order/1`, `/order/2`, …) alongside opaque QR tokens.
- **200m Geofence Protection:**
  - Configurable in **Settings → Customer Ordering Geofence** (`geofenceEnabled`, `geofenceLatitude`, `geofenceLongitude`, `geofenceRadiusMeters`, default `200m`) with a **Use current location** button.
  - `Permissions-Policy` in `apps/web/next.config.ts` enables `geolocation=(self)`.
  - Enforced server-side in `apps/backend/src/modules/public/geofence.ts` (`403 Forbidden` outside radius) and client-side in `apps/web/app/order/[qrToken]/page.tsx`.
- **Warm Cream & Orange Mobile UI:**
  - Direct menu entry (no upfront name prompt) with hero banner, horizontal category pills (`All`, `Starters`, `Main Course`, `Drinks`, `Desserts`), and dish cards with food photography.
  - **Checkout Modal:** Prompts for **Name** and **Phone Number** (`guestName` + `guestPhone`) when placing an order.
  - **Order Confirmation & Live Timeline (`/order` tab):** Displays a confirmation popup, 5-stage live kitchen timeline (`Order Sent → Received → Preparing → Ready → Served`), itemized bill, **Add More Items**, **Call Waiter**, and **Request Bill**.
- **Guest Wi-Fi Tab & Admin Settings:**
  - **Settings → Guest Wi-Fi & QR** configures `wifiSsid`, `wifiPassword`, and an optional custom uploaded QR image (`wifiQrUrl`) or auto-generated `WIFI:` QR code.
  - Customer **Wi-Fi** tab displays the centered QR code, network name, password, and **Connect** button.
- **Call Services Tab:**
  - **Call Waiter**, **Clean Table** (`CLEAN` service), **Request Bill**, and **Call Help** send live requests and notifications directly to the admin dashboard.
- **Bill Request, Payment Options & Auto-Review:**
  - **Digital Bill** (to guest phone) vs. **Hard Copy** (at table) preference.
  - **Option 1 — Online Payment (UPI / Bank — Simulate):** Marks order `PAID`, notifies admin, and triggers the automatic **Leave a Review** popup (`RatingCard` styled in the warm-cream/orange theme).
  - **Option 2 — Cash or Card:** Notifies admin/waiter to bring the bill (and card machine when **Card** is chosen).

### 3. Single-Deployment Vercel & Supabase Support
- **Single Root `.env`:** Both `apps/backend` (NestJS `ConfigModule` & `prisma.config.ts`) and `turbo` read from the root `.env`.
- **Serverless NestJS Adapter:** `apps/backend/src/app-factory.ts` + `apps/backend/src/serverless.ts` + `api/index.ts` serve `/api/*` via Vercel Functions.
- **Realtime Polling Fallback:** `apps/web/hooks/use-realtime.ts` switches from Socket.IO to 5-second React Query polling when `NEXT_PUBLIC_DISABLE_WS=1`.

---

## Quick Start (Local Development)

```powershell
# 1. Install dependencies
pnpm install

# 2. Run database migrations & seed (uses root .env DATABASE_URL)
cd apps/backend
pnpm exec prisma migrate deploy
pnpm exec prisma db seed
cd ../..

# 3. Build everything in a single command
pnpm build

# 4. Start both web (:1995) and backend (:4001)
pnpm dev
```

- **Admin Login:** `http://localhost:1995/login` (`owner@demo.local` / `Password123!`)
- **Customer Table 1:** `http://localhost:1995/order/1`

---

## Vercel Deployment

Set these Environment Variables in **Vercel Project Settings**:
- `DATABASE_URL` — Supabase **Transaction Pooler** URI (`port 6543`, `?pgbouncer=true&sslmode=require`)
- `JWT_SECRET` — Random 32+ character secret
- `CORS_ORIGIN` — Your Vercel app URL (e.g. `https://your-app.vercel.app`)
- `COOKIE_SECURE` — `true`
- `NEXT_PUBLIC_DISABLE_WS` — `1`
