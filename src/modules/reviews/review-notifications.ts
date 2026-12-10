import { createLogger, serializeError } from '../../utils/logger.js';
import type { ReviewNotificationType } from '../notifications/notification.model.js';
import { dispatchNotification } from '../notifications/notification.publisher.js';
import { UserModel } from '../users/user.model.js';

/**
 * Review request notifications through the existing pipeline (inbox first, then push when the
 * user allows it). Called only AFTER the operation is stored; fire-and-forget, so a notification
 * or push failure never fails the business operation. `eventKey` makes each event idempotent
 * (unique per user in the notifications collection): a retried call never notifies twice.
 */

const log = createLogger('reviews');

interface RequestRef {
  _id: { toString(): string };
  number: string;
  owner: { toString(): string };
}

interface Extra {
  offerVersion?: number;
  fileKind?: string;
}

/** Notifies the request owner. */
export function notifyCustomer(request: RequestRef, type: ReviewNotificationType, eventKey: string, extra: Extra = {}): void {
  dispatchNotification({
    userId: request.owner.toString(),
    type,
    eventKey,
    review: { id: request._id.toString(), number: request.number, audience: 'customer', ...extra },
  });
}

/** Notifies every admin (website inbox and browser push only). */
export function notifyAdmins(request: RequestRef, type: ReviewNotificationType, eventKey: string, extra: Extra = {}): void {
  setImmediate(() => {
    UserModel.find({ role: 'admin' }, { _id: 1 })
      .lean()
      .then((admins) => {
        for (const admin of admins) {
          dispatchNotification({
            userId: admin._id,
            type,
            eventKey,
            review: { id: request._id.toString(), number: request.number, audience: 'admin', ...extra },
          });
        }
      })
      .catch((error: unknown) => log.error('Could not notify admins', { type, error: serializeError(error).message }));
  });
}
