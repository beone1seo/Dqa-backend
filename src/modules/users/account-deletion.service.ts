import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { OtpModel } from '../auth/models/otp.model.js';
import { PasswordResetGrantModel } from '../auth/models/password-reset-grant.model.js';
import { SessionModel } from '../auth/models/session.model.js';
import { revokeAllSessions } from '../auth/token.service.js';
import { ContactMessageModel } from '../contact/contact.model.js';
import { CustomerDocumentModel } from '../documents/document.model.js';
import { removeDocumentFile } from '../documents/document-storage.js';
import { NotificationModel } from '../notifications/notification.model.js';
import { closeStreams } from '../notifications/notification.realtime.js';
import { PushSubscriptionModel } from '../notifications/push-subscription.model.js';
import { ReviewEventModel, ReviewFileModel, ReviewMessageModel, ReviewOfferModel } from '../reviews/review-records.model.js';
import { ReviewRequestModel } from '../reviews/review-request.model.js';
import { UserModel } from './user.model.js';

const log = createLogger('account-deletion');

/** Shown in place of the customer's name on the requests kept after the account was deleted. */
const DELETED_CUSTOMER_NAME = 'عميل محذوف';
const REMOVED = '-';
const REMOVED_DOCUMENT_NAME = 'مستند محذوف';

export interface AccountDeletionResult {
  deleted: true;
  /** Requests that reached a price quotation: kept, anonymized, as the office's business record. */
  retainedRequests: number;
}

/**
 * Deletes the signed-in customer's own account (POST /api/auth/delete-account). Only ever called
 * with the id of the authenticated session's user, so one account can never delete another.
 *
 * Order (every step is idempotent, so a failed run is completed by running it again):
 *  1. Every session is revoked first: from this moment no token of the account works (requireAuth
 *     checks the session on each call, the refresh token is refused) and open notification streams
 *     are closed. Login codes and password-reset grants are removed.
 *  2. Push subscriptions (browser and phone): nothing is pushed to the account's devices any more.
 *  3. Service requests (طلباتي):
 *     - a request that reached a price quotation is the office's business record (quotation,
 *       decision, status history, office files) and is kept, anonymized: the customer's name, phone,
 *       address, company and free text are removed, the conversation is deleted, and the documents
 *       the customer attached are marked removed without their names;
 *     - every other request is deleted with its messages, office files (and stored files) and history.
 *  4. Personal documents (مستنداتي) and their stored files.
 *  5. Contact messages / conversations (تواصل معانا) and the notification inbox.
 *  6. The sessions themselves, then the user record (last, so a failed run can be repeated by
 *     signing in again; email and phone become free for a new registration).
 *
 * Admin accounts are not deleted here (they are created and removed by the server's setup script).
 */
export async function deleteOwnAccount(userId: string): Promise<AccountDeletionResult> {
  const id = new Types.ObjectId(userId);
  const user = await UserModel.findById(id, { role: 1 }).lean();
  // Already deleted (a concurrent request finished first): nothing is left to remove.
  if (!user) {
    await revokeAllSessions(id, 'account_deleted');
    return { deleted: true, retainedRequests: 0 };
  }
  if (user.role === 'admin') {
    throw ApiError.forbidden('لا يمكن حذف حساب مشرف من التطبيق، تواصل مع إدارة النظام', { code: 'ADMIN_ACCOUNT_DELETION_FORBIDDEN' });
  }

  // 1. No further access.
  await revokeAllSessions(id, 'account_deleted');
  closeStreams(userId);
  await Promise.all([OtpModel.deleteMany({ user: id }), PasswordResetGrantModel.deleteMany({ user: id })]);

  // 2. Devices.
  await PushSubscriptionModel.deleteMany({ user: id });

  // 3. Service requests.
  const retainedRequests = await removeRequests(id);

  // 4. Personal documents (records first, then their files).
  const documents = await CustomerDocumentModel.find({ owner: id }).select('storageKey').lean();
  await CustomerDocumentModel.deleteMany({ owner: id });
  await removeFiles(documents.map((doc) => doc.storageKey));

  // 5. Conversations and inbox.
  await Promise.all([ContactMessageModel.deleteMany({ owner: id }), NotificationModel.deleteMany({ user: id })]);

  // 6. The account.
  await SessionModel.deleteMany({ user: id });
  await UserModel.deleteOne({ _id: id });

  log.info('Account deleted', { userId, retainedRequests });
  return { deleted: true, retainedRequests };
}

/** Deletes the customer's requests, except those with a quotation, which are anonymized. Returns how many were kept. */
async function removeRequests(owner: Types.ObjectId): Promise<number> {
  const requests = await ReviewRequestModel.find({ owner }, { _id: 1 }).lean();
  if (!requests.length) return 0;
  const ids = requests.map((request) => request._id);
  const quoted = new Set((await ReviewOfferModel.distinct('request', { request: { $in: ids } })).map(String));
  const kept = ids.filter((requestId) => quoted.has(requestId.toString()));
  const removed = ids.filter((requestId) => !quoted.has(requestId.toString()));

  // The conversation is personal on every request (kept ones included).
  await ReviewMessageModel.deleteMany({ request: { $in: ids } });

  if (removed.length) {
    const files = await ReviewFileModel.find({ request: { $in: removed } }).select('storageKey').lean();
    await ReviewFileModel.deleteMany({ request: { $in: removed } });
    await ReviewEventModel.deleteMany({ request: { $in: removed } });
    await ReviewRequestModel.deleteMany({ _id: { $in: removed } });
    await removeFiles(files.map((file) => file.storageKey));
  }

  if (kept.length) {
    const now = new Date();
    // Raw updates: these fields are immutable for every other code path on purpose.
    await ReviewRequestModel.collection.updateMany(
      { _id: { $in: kept } },
      {
        $set: {
          'profile.fullName': DELETED_CUSTOMER_NAME,
          'profile.phone': REMOVED,
          'profile.governorate': REMOVED,
          description: '',
          customerDeletedAt: now,
        },
        $unset: { 'profile.area': '', 'profile.companyName': '', 'profile.businessActivity': '', 'profile.taxOffice': '' },
      },
    );
    // The attached documents are deleted below (step 4): each attachment is marked removed, without its name or note.
    await ReviewRequestModel.collection.updateMany(
      { _id: { $in: kept }, 'documents.0': { $exists: true } },
      { $set: { 'documents.$[attachment].removedAt': now } },
      { arrayFilters: [{ 'attachment.removedAt': { $exists: false } }] },
    );
    await ReviewRequestModel.collection.updateMany(
      { _id: { $in: kept }, 'documents.0': { $exists: true } },
      { $set: { 'documents.$[].removedName': REMOVED_DOCUMENT_NAME }, $unset: { 'documents.$[].note': '' } },
    );
    // The customer's own words and document names: the decision itself (accepted / rejected) stays.
    await ReviewOfferModel.collection.updateMany({ request: { $in: kept }, 'decision.reason': { $exists: true } }, { $unset: { 'decision.reason': '' } });
    await ReviewEventModel.collection.updateMany({ request: { $in: kept }, actorRole: 'customer', 'data.fileName': { $exists: true } }, { $unset: { 'data.fileName': '' } });
  }
  return kept.length;
}

/** Removes stored files after their records are gone (a missing file is not an error). */
async function removeFiles(keys: (string | undefined)[]): Promise<void> {
  for (const key of keys) {
    if (!key) continue;
    await removeDocumentFile(key).catch((error: unknown) => log.error('Stored file could not be removed', { error: serializeError(error).message }));
  }
}
