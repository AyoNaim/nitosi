import crypto from 'node:crypto';
import path from 'node:path';
import { getDb, withTransaction } from '../db/client';
import type {
  AuthUser,
  BusinessCategoryChoice,
  BusinessType,
  BusinessVerificationRecord,
  VerificationPhotoRecord,
  VerificationStatus,
} from '../../shared/types';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  AppError,
} from '../middleware/errorHandler';
import {
  deleteVerificationImage,
  readVerificationImage,
  saveVerificationImage,
} from './storageService';
import { rebuildSearchIndex } from '../db/seed';
import { createNotificationSafe } from './jobScheduler';

const CATEGORY_MAP: Record<
  BusinessCategoryChoice,
  { businessType: BusinessType; categoryLabel: string }
> = {
  PHARMACY: { businessType: 'PHARMACY', categoryLabel: 'Community Pharmacy' },
  RESTAURANT: { businessType: 'RESTAURANT', categoryLabel: 'Independent Kitchen' },
  RETAIL: { businessType: 'LOCAL_BUSINESS', categoryLabel: 'Retail Store' },
  OTHER_LOCAL_BUSINESS: { businessType: 'LOCAL_BUSINESS', categoryLabel: 'Other Local Business' },
};

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || 'premises.jpg').replace(/[^\w.-]+/g, '_');
  return base.slice(0, 120) || 'premises.jpg';
}

function mapPhotoRow(r: Record<string, unknown>): VerificationPhotoRecord {
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    verificationId: r.verification_id ? String(r.verification_id) : null,
    originalFilename: String(r.original_filename),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    createdAt: String(r.created_at),
  };
}

export function getLatestVerificationForBusiness(businessId: string): BusinessVerificationRecord | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT bv.*, u.email as reviewer_email
       FROM business_verifications bv
       LEFT JOIN users u ON u.id = bv.reviewer_id
       WHERE bv.business_id = ?
       ORDER BY COALESCE(bv.reviewed_at, bv.submitted_at, '') DESC, bv.rowid DESC
       LIMIT 1`,
    )
    .get(businessId) as Record<string, unknown> | undefined;

  if (!row) return null;

  const photoRows = db
    .prepare(
      `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, created_at
       FROM business_verification_photos
       WHERE business_id = ? AND verification_id = ?
       ORDER BY created_at ASC`,
    )
    .all(businessId, String(row.id)) as Record<string, unknown>[];

  return {
    id: String(row.id),
    businessId: String(row.business_id),
    submittedBusinessName: String(row.submitted_business_name || ''),
    submittedCategory: String(row.submitted_category || ''),
    submittedAddress: String(row.submitted_address || ''),
    submittedArea: String(row.submitted_area || ''),
    submittedPhone: String(row.submitted_phone || ''),
    submittedLicenseRef: String(row.submitted_license_ref || ''),
    submittedPharmacistName: String(row.submitted_pharmacist_name || ''),
    decisionStatus: row.decision_status as VerificationStatus,
    reviewNote: String(row.review_note || ''),
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    reviewerEmail: row.reviewer_email ? String(row.reviewer_email) : null,
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    photos: photoRows.map(mapPhotoRow),
  };
}

export function getMerchantVerificationWorkspace(organisationId: string): {
  verificationStatus: VerificationStatus;
  latestVerification: BusinessVerificationRecord | null;
  draftPhotos: VerificationPhotoRecord[];
} {
  const db = getDb();
  const biz = db
    .prepare('SELECT id, verification_status FROM businesses WHERE organisation_id = ? LIMIT 1')
    .get(organisationId) as { id: string; verification_status: VerificationStatus } | undefined;

  if (!biz) throw new NotFoundError('Business not found for organisation.');

  const latestVerification = getLatestVerificationForBusiness(biz.id);
  const draftRows = db
    .prepare(
      `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, created_at
       FROM business_verification_photos
       WHERE business_id = ? AND verification_id IS NULL
       ORDER BY created_at ASC`,
    )
    .all(biz.id) as Record<string, unknown>[];

  return {
    verificationStatus: biz.verification_status,
    latestVerification,
    draftPhotos: draftRows.map(mapPhotoRow),
  };
}

export function uploadBusinessVerificationPhoto(params: {
  organisationId: string;
  userId: string;
  buffer: Buffer;
  declaredMimeType?: string;
  originalFilename: string;
}): VerificationPhotoRecord {
  const db = getDb();
  const biz = db
    .prepare('SELECT id, verification_status FROM businesses WHERE organisation_id = ? LIMIT 1')
    .get(params.organisationId) as { id: string; verification_status: VerificationStatus } | undefined;

  if (!biz) throw new NotFoundError('Business not found.');
  if (biz.verification_status === 'PENDING' || biz.verification_status === 'PENDING_REVIEW') {
    throw new ConflictError('Verification is currently under review. Modifications are locked until review finishes.');
  }

  const countRow = db
    .prepare(
      'SELECT COUNT(*) as c FROM business_verification_photos WHERE business_id = ? AND verification_id IS NULL',
    )
    .get(biz.id) as { c: number };
  if (countRow.c >= 8) {
    throw new AppError(400, 'TOO_MANY_DRAFT_PHOTOS', 'Remove an unused draft photo before uploading another.');
  }

  const saved = saveVerificationImage({
    buffer: params.buffer,
    declaredMimeType: params.declaredMimeType,
  });

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const cleanName = sanitizeFilename(params.originalFilename);

  try {
    db.prepare(
      `INSERT INTO business_verification_photos (
        id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, uploaded_by, created_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
    ).run(id, biz.id, cleanName, saved.mimeType, saved.sizeBytes, saved.storageKey, params.userId, createdAt);
  } catch (err) {
    deleteVerificationImage(saved.storageKey);
    throw err;
  }

  return {
    id,
    businessId: biz.id,
    verificationId: null,
    originalFilename: cleanName,
    mimeType: saved.mimeType,
    sizeBytes: saved.sizeBytes,
    createdAt,
  };
}

export function removeBusinessVerificationPhoto(organisationId: string, photoId: string): void {
  const row = withTransaction((db) => {
    const found = db
      .prepare(
        `SELECT p.id, p.storage_key, p.verification_id, b.organisation_id, b.verification_status
         FROM business_verification_photos p
         JOIN businesses b ON b.id = p.business_id
         WHERE p.id = ?
         LIMIT 1`,
      )
      .get(photoId) as
      | {
          id: string;
          storage_key: string;
          verification_id: string | null;
          organisation_id: string;
          verification_status: VerificationStatus;
        }
      | undefined;

    if (!found) throw new NotFoundError('Photograph not found.');
    if (found.organisation_id !== organisationId) {
      throw new ForbiddenError('You can only manage photographs for your own business.');
    }
    if (found.verification_status === 'PENDING' || found.verification_status === 'PENDING_REVIEW') {
      throw new ConflictError('Cannot delete photographs while verification is under administrative review.');
    }

    db.prepare('DELETE FROM business_verification_photos WHERE id = ?').run(photoId);
    return found;
  });

  if (!row.verification_id) {
    deleteVerificationImage(row.storage_key);
  }
}

export function submitBusinessVerification(params: {
  organisationId: string;
  userId: string;
  input: {
    businessName: string;
    businessCategory: BusinessCategoryChoice;
    address: string;
    area: string;
    phone: string;
    photoIds: string[];
    pcnLicenseRef?: string;
    superintendentPharmacist?: string;
  };
}): BusinessVerificationRecord {
  const nowIso = new Date().toISOString();
  const uniquePhotoIds = Array.from(new Set(params.input.photoIds));
  const categoryInfo = CATEGORY_MAP[params.input.businessCategory];

  const businessId = withTransaction((db) => {
    const biz = db
      .prepare('SELECT id, verification_status, pcn_license_ref, superintendent_pharmacist FROM businesses WHERE organisation_id = ? LIMIT 1')
      .get(params.organisationId) as
      | {
          id: string;
          verification_status: VerificationStatus;
          pcn_license_ref: string | null;
          superintendent_pharmacist: string | null;
        }
      | undefined;

    if (!biz) throw new NotFoundError('Business profile not found.');

    if (biz.verification_status === 'PENDING' || biz.verification_status === 'PENDING_REVIEW') {
      throw new ConflictError('Verification details are already pending administrative review.');
    }
    if (biz.verification_status === 'VERIFIED') {
      throw new ConflictError('Your business is already verified.');
    }

    const placeholders = uniquePhotoIds.map(() => '?').join(',');
    const ownedPhotos = db
      .prepare(
        `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, created_at
         FROM business_verification_photos
         WHERE id IN (${placeholders}) AND business_id = ?`,
      )
      .all(...uniquePhotoIds, biz.id) as Record<string, unknown>[];

    if (ownedPhotos.length !== uniquePhotoIds.length) {
      throw new AppError(
        400,
        'INVALID_VERIFICATION_PHOTOS',
        'One or more uploaded premises photographs could not be verified for your business.',
      );
    }

    const verificationId = crypto.randomUUID();
    const cleanPcn = params.input.pcnLicenseRef?.trim() || biz.pcn_license_ref || '';
    const cleanPharm = params.input.superintendentPharmacist?.trim() || biz.superintendent_pharmacist || '';

    db.prepare(
      `INSERT INTO business_verifications (
        id, business_id, submitted_business_name, submitted_category, submitted_address, submitted_area,
        submitted_phone, submitted_license_ref, submitted_pharmacist_name, submitted_by, submitted_at,
        reviewer_id, decision_status, review_note, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'PENDING', '', NULL)`,
    ).run(
      verificationId,
      biz.id,
      params.input.businessName,
      params.input.businessCategory,
      params.input.address,
      params.input.area,
      params.input.phone,
      cleanPcn,
      cleanPharm,
      params.userId,
      nowIso,
    );

    // Bind selected photos to this verification submission (cloning metadata row if reusing a prior submission photo)
    for (const pRow of ownedPhotos) {
      if (pRow.verification_id === null) {
        db.prepare('UPDATE business_verification_photos SET verification_id = ? WHERE id = ?').run(
          verificationId,
          String(pRow.id),
        );
      } else {
        // Photo came from an earlier REJECTED / RESUBMISSION_REQUIRED submission — preserve immutability of prior audit record
        const baseStorageKey = String(pRow.storage_key).includes('-ref-')
          ? String(pRow.storage_key).slice(String(pRow.storage_key).lastIndexOf('-ref-') + 5)
          : String(pRow.storage_key);
        db.prepare(
          `INSERT INTO business_verification_photos (
            id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, uploaded_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          crypto.randomUUID(),
          biz.id,
          verificationId,
          String(pRow.original_filename),
          String(pRow.mime_type),
          Number(pRow.size_bytes),
          `${crypto.randomUUID()}-ref-${baseStorageKey}`,
          params.userId,
          nowIso,
        );
      }
    }

    // Update authoritative business attributes and set single source of truth verification_status = 'PENDING'
    db.prepare(
      `UPDATE businesses
       SET name = ?,
           type = ?,
           category_label = ?,
           address = ?,
           area = ?,
           phone = ?,
           pcn_license_ref = NULLIF(?, ''),
           superintendent_pharmacist = NULLIF(?, ''),
           verification_status = 'PENDING',
           updated_at = ?
       WHERE id = ?`,
    ).run(
      params.input.businessName,
      categoryInfo.businessType,
      categoryInfo.categoryLabel,
      params.input.address,
      params.input.area,
      params.input.phone,
      cleanPcn,
      cleanPharm,
      nowIso,
      biz.id,
    );

    rebuildSearchIndex(db);
    return biz.id;
  });

  createNotificationSafe({
    userId: params.userId,
    title: 'Verification submitted',
    message: `${params.input.businessName} is now pending review by Nítòsí Operations.`,
    category: 'SYSTEM',
  });

  return getLatestVerificationForBusiness(businessId)!;
}

export function getAuthorizedVerificationPhoto(
  actor: AuthUser,
  photoId: string,
): { buffer: Buffer; mimeType: string; filename: string } {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT p.id, p.original_filename, p.mime_type, p.storage_key, b.organisation_id
       FROM business_verification_photos p
       JOIN businesses b ON b.id = p.business_id
       WHERE p.id = ?
       LIMIT 1`,
    )
    .get(photoId) as
    | {
        id: string;
        original_filename: string;
        mime_type: string;
        storage_key: string;
        organisation_id: string;
      }
    | undefined;

  if (!row) {
    throw new NotFoundError('Verification photograph not found.');
  }

  const isAdmin = actor.role === 'ADMIN';
  const isOwner = Boolean(actor.organisationId && actor.organisationId === row.organisation_id);
  if (!isAdmin && !isOwner) {
    throw new ForbiddenError('Access to private verification photographs is restricted.');
  }

  const actualKey = row.storage_key.includes('-ref-')
    ? row.storage_key.slice(row.storage_key.lastIndexOf('-ref-') + 5)
    : row.storage_key;

  const buffer = readVerificationImage(actualKey);
  if (!buffer) {
    throw new NotFoundError('Photograph file is no longer present in storage.');
  }

  return {
    buffer,
    mimeType: row.mime_type,
    filename: row.original_filename,
  };
}
