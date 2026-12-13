import { Schema, type Types } from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../utils/ApiError.js';
import { ServiceModel } from '../catalog/service.model.js';
import { objectId } from '../catalog/services.validation.js';
import { APP_ONLY_DESTINATIONS, REPLY_DESTINATION_LABELS, REPLY_DESTINATIONS, type ReplyDestination } from '../contact/contact.constants.js';
import { serviceLinkParams } from '../notifications/destination-links.js';
import type { StoredDestination } from '../notifications/notification.templates.js';
import { ReviewRequestModel } from '../reviews/review-request.model.js';

/**
 * The page an admin reply sends the customer to. Shared by contact conversations and service
 * requests: the button of the message and the notification both open it.
 */

/** Stored with a message: `label` is the text of the button. */
export const destinationFields = new Schema(
  {
    screen: { type: String, enum: REPLY_DESTINATIONS, required: true },
    params: { type: Map, of: String, default: undefined },
    label: { type: String, required: true, maxlength: 200 },
  },
  { _id: false, strict: 'throw' },
);

export const replyDestinationSchema = z
  .discriminatedUnion(
    'screen',
    [
      z.strictObject({ screen: z.enum(['documents-upload', 'complete-profile', 'health-check']) }),
      z.strictObject({ screen: z.literal('service'), serviceId: objectId }),
      z.strictObject({ screen: z.enum(['contact', 'review-form']), serviceId: objectId.optional() }),
      z.strictObject({ screen: z.literal('review-request'), requestId: objectId }),
    ],
    { error: 'وجهة غير صالحة' },
  )
  .nullable();
export type ReplyDestinationInput = NonNullable<z.infer<typeof replyDestinationSchema>>;

export interface ResolvedDestination {
  screen: ReplyDestination;
  params: Record<string, string>;
  label: string;
}

/**
 * Checks the chosen destination and turns it into stored, id-based link parameters.
 * `uploadsTo`: the request the reply belongs to, while it accepts documents: an upload destination
 * then opens that request, so the uploaded documents are attached to it.
 */
export async function resolveDestination(owner: Types.ObjectId | null | undefined, input: ReplyDestinationInput, uploadsTo?: Types.ObjectId): Promise<ResolvedDestination> {
  if (!owner) throw ApiError.validation({ destination: 'إضافة وجهة متاحة للعملاء المسجلين فقط' });
  const label = REPLY_DESTINATION_LABELS[input.screen];
  if (input.screen === 'documents-upload' && uploadsTo) return { screen: 'review-request', params: { id: uploadsTo.toString(), focus: 'documents' }, label };
  if ('requestId' in input) {
    // Only this customer's own requests: a link never points to someone else's record.
    const request = await ReviewRequestModel.findOne({ _id: input.requestId, owner }, { number: 1 }).lean();
    if (!request) throw ApiError.validation({ destination: 'الطلب غير موجود لدى هذا العميل' });
    return { screen: input.screen, params: { id: request._id.toString() }, label: `${label} ${request.number}` };
  }
  if ('serviceId' in input && input.serviceId) {
    const service = await ServiceModel.findOne({ _id: input.serviceId, isActive: true }, { title: 1 }).lean();
    if (!service) throw ApiError.validation({ destination: 'الخدمة غير موجودة أو غير مفعّلة' });
    return { screen: input.screen, params: await serviceLinkParams({ serviceId: input.serviceId }), label: `${label}: ${service.title}`.slice(0, 200) };
  }
  return { screen: input.screen, params: {}, label };
}

const paramsOf = (params: unknown): Record<string, string> =>
  params instanceof Map ? (Object.fromEntries(params) as Record<string, string>) : { ...((params ?? {}) as Record<string, string>) };

export const destinationView = (destination: { screen: string; params?: unknown; label: string } | null | undefined) =>
  destination
    ? {
        screen: destination.screen,
        params: paramsOf(destination.params),
        label: destination.label,
        appOnly: APP_ONLY_DESTINATIONS.has(destination.screen as ReplyDestination),
      }
    : null;

/** Notification fields of a destination: everywhere, or only in the app for a screen the website lacks. */
export function notificationTarget(destination: ResolvedDestination | undefined): { destination?: StoredDestination; appDestination?: StoredDestination } {
  if (!destination) return {};
  const target: StoredDestination = { screen: destination.screen, params: destination.params };
  return APP_ONLY_DESTINATIONS.has(destination.screen) ? { appDestination: target } : { destination: target };
}
