import type { ReviewNotificationType } from '../notifications/notification.model.js';
import type { StoredDestination } from '../notifications/notification.templates.js';
import type { Appointment } from '../requests/appointment.js';
import { CONTACT_PREFERENCE_LABELS, type ContactPreference, type RequestSource } from './review.constants.js';
import { dispatchNotification, dispatchToAdmins } from '../notifications/notification.publisher.js';

/**
 * Review request notifications through the existing pipeline (inbox first, then push when the
 * user allows it). Called only AFTER the operation is stored; fire-and-forget, so a notification
 * or push failure never fails the business operation. `eventKey` makes each event idempotent
 * (unique per user in the notifications collection): a retried call never notifies twice.
 */

interface RequestRef {
  _id: { toString(): string };
  number: string;
  owner: { toString(): string };
  profile?: { fullName?: string | null | undefined } | null | undefined;
  source?: string | null | undefined;
  service?: { title: string } | null | undefined;
  contactPreference?: string | null | undefined;
}

interface Extra {
  offerVersion?: number;
  fileKind?: string;
  /** Page and appointment sent with an admin message. */
  destination?: StoredDestination;
  appDestination?: StoredDestination;
  appointment?: Appointment;
}

const contextOf = (request: RequestRef) => ({
  id: request._id.toString(),
  number: request.number,
  source: (request.source ?? 'documents') as RequestSource,
  ...(request.service?.title && { serviceTitle: request.service.title }),
  ...(request.contactPreference && { contactLabel: CONTACT_PREFERENCE_LABELS[request.contactPreference as ContactPreference] }),
});

/** Notifies the request owner. */
export function notifyCustomer(request: RequestRef, type: ReviewNotificationType, eventKey: string, extra: Extra = {}): void {
  dispatchNotification({
    userId: request.owner.toString(),
    type,
    eventKey,
    review: { ...contextOf(request), audience: 'customer', ...extra },
  });
}

/** Notifies every admin (website inbox and browser push only). */
export function notifyAdmins(request: RequestRef, type: ReviewNotificationType, eventKey: string, extra: Extra = {}): void {
  const customerName = request.profile?.fullName;
  dispatchToAdmins({
    type,
    eventKey,
    at: new Date(),
    review: { ...contextOf(request), audience: 'admin', ...(customerName && { customerName }), ...extra },
  });
}
