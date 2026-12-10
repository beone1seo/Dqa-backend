import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { publicServicePathById, SERVICES_BASE_PATH, servicePathOf } from '../catalog/services.service.js';
import { ServiceModel } from '../catalog/service.model.js';
import { publicPagePathByKey } from '../content/content.service.js';
import { ContentPageModel } from '../content/content-page.model.js';

/**
 * Internal links of notifications, addressed by stable ids rather than slugs:
 *
 *  - service: params { serviceId, path }. `serviceId` is the stable reference; `path` is the slug
 *    path at the time of saving / sending, kept for older app versions (which only read `path`) and
 *    refreshed from the id when the campaign is sent. Clients resolve the id against the live
 *    catalogue first, then fall back to the path (which the old-address redirects still cover).
 *  - page:    params { key, path }. `key` is the page's stable key; `path` its address ("/slug").
 */

/** "/services/a/b" -> "a/b" (the slug path the clients use under /services). */
const slugPathOf = (path: string) => path.slice(SERVICES_BASE_PATH.length + 1);

/** Stored params of a service link, from an id (preferred) or a legacy slug path. */
export async function serviceLinkParams(input: { serviceId?: string | undefined; path?: string | undefined }): Promise<Record<string, string>> {
  if (input.serviceId) {
    const node = await ServiceModel.findById(input.serviceId, { slug: 1, ancestors: 1 }).lean();
    if (!node) throw ApiError.validation({ serviceId: 'الخدمة المختارة غير موجودة' });
    return { serviceId: node._id.toString(), path: slugPathOf(await servicePathOf(node)) };
  }
  // Legacy input (a slug path only): attach the id when the path still matches a service.
  const path = input.path ?? '';
  const slug = path.split('/').pop() ?? '';
  const node = slug ? await ServiceModel.findOne({ slug }, { slug: 1, ancestors: 1 }).lean() : null;
  if (node && slugPathOf(await servicePathOf(node)) === path) return { serviceId: node._id.toString(), path };
  return { path };
}

/** Stored params of a content page link. */
export async function pageLinkParams(key: string): Promise<Record<string, string>> {
  const doc = await ContentPageModel.findOne({ key }, { key: 1, slug: 1 }).lean();
  if (!doc) throw ApiError.validation({ pageKey: 'الصفحة المختارة غير موجودة' });
  return { key: doc.key, path: `/${doc.slug || doc.key}` };
}

/**
 * The link with its path refreshed from the stable id at send time (a slug changed since the draft
 * was saved). A target that disappeared keeps its last path: the clients then fall back gracefully.
 */
export async function refreshLinkParams(screen: string, params: Record<string, string> | undefined): Promise<Record<string, string> | undefined> {
  if (!params) return params;
  if (screen === 'service' && params.serviceId && Types.ObjectId.isValid(params.serviceId)) {
    const current = await publicServicePathById(params.serviceId);
    return current ? { ...params, path: slugPathOf(current) } : params;
  }
  if (screen === 'page' && params.key) {
    const current = await publicPagePathByKey(params.key);
    return current ? { ...params, path: current } : params;
  }
  return params;
}
