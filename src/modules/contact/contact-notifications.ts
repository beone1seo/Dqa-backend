import { dispatchNotification, dispatchToAdmins } from '../notifications/notification.publisher.js';
import type { Appointment } from '../requests/appointment.js';
import { notificationTarget, type ResolvedDestination } from '../requests/reply-destination.js';
import { CONTACT_TOPIC_LABELS, type ContactTopic } from './contact.constants.js';

/**
 * Contact notifications through the existing pipeline (inbox, realtime, push). Called only after
 * the message is stored; fire-and-forget. `eventKey` is the stored message's id, so an event is
 * never notified twice.
 */

interface ConversationRef {
  _id: { toString(): string };
  number: string;
  name: string;
  topic: string;
  service?: { title: string } | null | undefined;
}

const contextOf = (doc: ConversationRef, audience: 'customer' | 'admin') => ({
  id: doc._id.toString(),
  number: doc.number,
  audience,
  customerName: doc.name,
  subject: doc.service?.title ?? CONTACT_TOPIC_LABELS[doc.topic as ContactTopic],
  isServiceRequest: Boolean(doc.service),
});

export function notifyAdminsOfContact(doc: ConversationRef, type: 'contact_message_submitted' | 'contact_customer_replied', messageId: string, at: Date): void {
  dispatchToAdmins({ type, eventKey: `contact:${messageId}`, at, contact: contextOf(doc, 'admin') });
}

/** Tells the customer about a reply; opens the chosen destination, else the conversation. */
export function notifyCustomerOfReply(
  doc: ConversationRef & { owner: { toString(): string } },
  messageId: string,
  at: Date,
  extras: { destination?: ResolvedDestination; appointment?: Appointment } = {},
): void {
  dispatchNotification({
    userId: doc.owner.toString(),
    type: 'contact_reply',
    eventKey: `contact:${messageId}`,
    at,
    contact: {
      ...contextOf(doc, 'customer'),
      ...notificationTarget(extras.destination),
      ...(extras.appointment && { appointment: extras.appointment }),
    },
  });
}
