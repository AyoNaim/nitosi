# Nítòsí — Osogbo Local Commerce & Pharmacy Platform

> **"Find what you need nearby."**  
> Launching in Osogbo, Osun State, Nigeria.

## Overview

**Nítòsí** connects three cohesive experiences inside one modular monolith:

1. **Nítòsí Customer App** — Public neighbourhood discovery across Osogbo, FTS5 + trigram universal search, direct online ordering for Admin-approved OTC & pharmacist-reviewed healthcare essentials, live pharmacist availability enquiries, eligible restaurant ordering, and step-by-step live order tracking (with genuine backend-confirmed `"Your order wà nítòsí!"` arrival updates).
2. **Nítòsí Business (Merchant Workspace)** — Tenant-isolated workspace for licensed pharmacies and independent kitchens to respond to availability enquiries, verify prescriptions before dispensing, confirm shelf stock, update operating hours, manage delivery proximity, and fulfil paid orders.
3. **Nítòsí Operations (Administration Console)** — Protected operations console for reviewing pharmacy/business credentials, classifying pharmaceutical products into Nigerian regulatory safety tiers, gating `pharmacy_online_checkout_enabled`, monitoring enquiries and orders, resolving support tickets, issuing refunds, and inspecting immutable audit logs.

## Architecture & Safety Governance

- **Runtime & Modular Monolith**: Express + Vite 8 + React 19 + TypeScript (strict mode) running on Node.js 22 LTS (`server.ts`).
- **Database & Migrations**: Node 22 native `node:sqlite` (`DatabaseSync`) with WAL mode, foreign key enforcement, atomic transactions, FTS5 full-text search + trigram similarity fallback, and versioned SQL migrations (`src/server/db/migrations.ts`).
- **Pharmaceutical Safety Boundaries**:
  - Product regulatory classifications (`ELIGIBLE_ORDINARY`, `REQUIRES_PHARMACIST_REVIEW`, `REQUIRES_PRESCRIPTION`, `PROHIBITED_CONTROLLED`, `NOT_APPROVED`) can only be assigned by **Nítòsí Operations** (Admin).
  - Controlled/prohibited items and unapproved items are rejected server-side (`403 Forbidden`).
  - Prescription-only items require a valid prescription reference at checkout and pharmacist verification (`verifyPrescription`) before preparation.
  - Central regulatory gate `pharmacy_online_checkout_enabled` controls online medicine checkout.

## Running Locally & Testing

```bash
npm install
npm run dev
```

Run tests, lint, and production build checks:

```bash
npm test
npm run lint
npm run build
```

Configure secrets in your hosting environment (never commit real secrets):
- `SESSION_SECRET` — HMAC signing key for session bearer tokens
- `NITOSI_ADMIN_PASSCODE` — Operations console passcode (if omitted, a one-time first-run claim form unlocks the admin account)
- `FLW_SECRET_KEY` / `FLW_WEBHOOK_HASH` — Flutterwave v3 live payment & webhook verification credentials
- `PAYSTACK_SECRET_KEY` — Optional Paystack gateway credentials
