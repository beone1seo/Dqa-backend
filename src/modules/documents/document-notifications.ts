import { createLogger, serializeError } from '../../utils/logger.js';
import { NotificationModel } from '../notifications/notification.model.js';
import { dispatchToAdmins } from '../notifications/notification.publisher.js';
import { UserModel } from '../users/user.model.js';

const log = createLogger('documents');

/** Uploads of one customer within this time are announced once while the admin has not read it. */
const BATCH_MS = 10 * 60_000;

/**
 * Tells the admins that a customer uploaded documents. Customers usually upload several files in a
 * row: an admin who still has an unread notification about this customer from the last few minutes
 * is not notified again (it already opens the same list). Never fails the upload.
 */
export function notifyAdminsOfUpload(userId: string, documentId: string, at: Date): void {
  setImmediate(() => {
    (async () => {
      const user = await UserModel.findById(userId, { firstName: 1, secondName: 1, thirdName: 1, role: 1 }).lean();
      if (!user || user.role === 'admin') return;
      const customerName = [user.firstName, user.secondName, user.thirdName].filter(Boolean).join(' ');
      const prefix = `documents:${userId}:`;
      dispatchToAdmins(
        { type: 'documents_uploaded', eventKey: `${prefix}${documentId}`, at, document: { id: documentId, customerName } },
        async (adminId) =>
          Boolean(
            await NotificationModel.exists({
              user: adminId,
              eventKey: { $regex: `^${prefix}` },
              readAt: null,
              createdAt: { $gte: new Date(at.getTime() - BATCH_MS) },
            }),
          ),
      );
    })().catch((error: unknown) => log.error('Could not announce a document upload', { error: serializeError(error).message }));
  });
}
