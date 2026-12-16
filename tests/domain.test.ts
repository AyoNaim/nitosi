import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  calculateOrderTotalsKobo,
  canTransitionEnquiry,
  canTransitionOrder,
} from '../src/shared/stateMachines';
import { hashPassword, verifyPassword } from '../src/server/middleware/auth';
import { normalizeSafeReturnRoute } from '../src/server/services/googleAuthService';
import {
  getActiveTrackingStepIndex,
  getOrderTrackingStages,
  isOrderTerminalForPolling,
} from '../src/client/components/customer/OrderTrackingStepper';

describe('Nítòsí Domain State Machines, Pricing & Assets', () => {
  it('enforces valid availability enquiry transitions', () => {
    expect(canTransitionEnquiry('PENDING', 'CONFIRMED_AVAILABLE')).toBe(true);
    expect(canTransitionEnquiry('PENDING', 'EXPIRED')).toBe(true);
    expect(canTransitionEnquiry('EXPIRED', 'CONFIRMED_AVAILABLE')).toBe(false);
    expect(canTransitionEnquiry('UNAVAILABLE', 'CONFIRMED_AVAILABLE')).toBe(false);
    expect(canTransitionEnquiry('CANCELLED', 'PENDING')).toBe(false);
  });

  it('enforces valid restaurant, pharmacy, and payment retry order transitions', () => {
    expect(canTransitionOrder('PENDING', 'ACCEPTED')).toBe(true);
    expect(canTransitionOrder('PENDING', 'AWAITING_PHARMACY_CONFIRMATION')).toBe(true);
    expect(canTransitionOrder('PENDING', 'AWAITING_PRESCRIPTION_VERIFICATION')).toBe(true);
    expect(canTransitionOrder('AWAITING_PRESCRIPTION_VERIFICATION', 'ACCEPTED')).toBe(true);
    expect(canTransitionOrder('AWAITING_PHARMACY_CONFIRMATION', 'ACCEPTED')).toBe(true);
    expect(canTransitionOrder('ACCEPTED', 'PREPARING')).toBe(true);
    expect(canTransitionOrder('PREPARING', 'READY')).toBe(true);
    expect(canTransitionOrder('PREPARING', 'READY_FOR_DISPATCH')).toBe(true);
    expect(canTransitionOrder('PREPARING', 'READY_FOR_COLLECTION')).toBe(true);
    expect(canTransitionOrder('READY', 'OUT_FOR_DELIVERY')).toBe(true);
    expect(canTransitionOrder('READY_FOR_DISPATCH', 'OUT_FOR_DELIVERY')).toBe(true);
    expect(canTransitionOrder('READY_FOR_COLLECTION', 'DELIVERED')).toBe(true);
    expect(canTransitionOrder('OUT_FOR_DELIVERY', 'DELIVERED')).toBe(true);
    expect(canTransitionOrder('PAYMENT_FAILED', 'PENDING')).toBe(true);
    expect(canTransitionOrder('PAYMENT_FAILED', 'AWAITING_PHARMACY_CONFIRMATION')).toBe(true);
    expect(canTransitionOrder('PAYMENT_FAILED', 'AWAITING_PRESCRIPTION_VERIFICATION')).toBe(true);
    expect(canTransitionOrder('REJECTED', 'REFUND_PENDING')).toBe(true);
    expect(canTransitionOrder('REFUND_PENDING', 'REFUNDED')).toBe(true);
    expect(canTransitionOrder('DELIVERED', 'PENDING')).toBe(false);
    expect(canTransitionOrder('REJECTED', 'ACCEPTED')).toBe(false);
  });

  it('calculates authoritative Naira/kobo totals with capped coordination fee', () => {
    const totals = calculateOrderTotalsKobo({
      lineItems: [
        { unitPriceKobo: 650000, quantity: 2 },
        { unitPriceKobo: 140000, quantity: 1 },
      ],
      fulfilmentMethod: 'DELIVERY',
      deliveryArea: 'Oke-Fia',
    });

    expect(totals.subtotalKobo).toBe(1440000);
    expect(totals.deliveryFeeKobo).toBe(70000);
    expect(totals.serviceFeeKobo).toBe(36000);
    expect(totals.totalKobo).toBe(1546000);
  });

  it('waives delivery fee for self-collection', () => {
    const totals = calculateOrderTotalsKobo({
      lineItems: [{ unitPriceKobo: 500000, quantity: 1 }],
      fulfilmentMethod: 'COLLECTION',
      deliveryArea: 'Dada Estate',
    });
    expect(totals.deliveryFeeKobo).toBe(0);
    expect(totals.totalKobo).toBe(512500);
  });

  it('hashes and verifies scrypt passwords safely', () => {
    const hash = hashPassword('OsogboCommerce2026!');
    expect(verifyPassword('OsogboCommerce2026!', hash)).toBe(true);
    expect(verifyPassword('WrongPassword', hash)).toBe(false);
  });

  it('sanitizes returnRoute strictly to safe in-app customer routes', () => {
    expect(normalizeSafeReturnRoute('business-detail')).toBe('business-detail');
    expect(normalizeSafeReturnRoute('account')).toBe('account');
    expect(normalizeSafeReturnRoute('https://evil.example/phish')).toBe('home');
    expect(normalizeSafeReturnRoute('//evil.example')).toBe('home');
    expect(normalizeSafeReturnRoute('javascript:alert(1)')).toBe('home');
    expect(normalizeSafeReturnRoute('admin')).toBe('home');
  });

  it('maps OrderTrackingStepper stages accurately for pharmacy collection, delivery, and terminal orders', () => {
    const pharmCollection = {
      orderCategory: 'PHARMACY' as const,
      fulfilmentMethod: 'COLLECTION' as const,
      requiresPharmacistConfirmation: true,
      requiresPrescriptionValidation: false,
      status: 'AWAITING_PHARMACY_CONFIRMATION' as const,
    };
    const pharmStages = getOrderTrackingStages(pharmCollection);
    expect(pharmStages.map((s) => s.label)).toEqual([
      'Processing',
      'Pharmacist Review',
      'Preparing',
      'Ready for Collection',
      'Completed',
    ]);
    expect(getActiveTrackingStepIndex(pharmCollection)).toBe(1);
    expect(
      getActiveTrackingStepIndex({ ...pharmCollection, status: 'READY_FOR_COLLECTION' }),
    ).toBe(3);
    expect(getActiveTrackingStepIndex({ ...pharmCollection, status: 'DELIVERED' })).toBe(4);
    expect(getActiveTrackingStepIndex({ ...pharmCollection, status: 'REJECTED' })).toBe(-1);

    expect(isOrderTerminalForPolling('PROCESSING' as never)).toBe(false);
    expect(isOrderTerminalForPolling('DELIVERED')).toBe(true);
    expect(isOrderTerminalForPolling('PAYMENT_FAILED')).toBe(true);
  });

  it('verifies all seeded stock photography assets exist under public/images as valid JPEGs', () => {
    const seedSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/db/seed.ts'), 'utf8');
    const homeSource = fs.readFileSync(path.resolve(process.cwd(), 'src/client/components/home/HomePage.tsx'), 'utf8');
    const attributionPath = path.resolve(process.cwd(), 'public/images/ATTRIBUTION.md');
    expect(fs.existsSync(attributionPath)).toBe(true);

    const refs = new Set<string>();
    for (const src of [seedSource, homeSource]) {
      const matches = src.matchAll(/\/images\/[a-zA-Z0-9_-]+\.jpg/g);
      for (const m of matches) refs.add(m[0]);
    }
    expect(refs.size).toBeGreaterThanOrEqual(21);

    for (const rel of refs) {
      const absPath = path.resolve(process.cwd(), 'public', rel.slice(1));
      expect(fs.existsSync(absPath)).toBe(true);
      const buf = fs.readFileSync(absPath);
      expect(buf.length).toBeGreaterThan(3000);
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
    }
  });
});
