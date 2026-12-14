import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { HealthCheckQuestionModel, HealthCheckSettingsModel, type OptionLean } from '../health-check/health-check.model.js';
import { describePriceReference, resolveIndicativePrices, type IndicativePrice } from '../pricing/indicative-price.js';
import { removeQuestionnairesOf, servicesWithQuestionnaire } from '../questionnaires/questionnaire.model.js';
import { DEFAULT_SERVICE_ICON } from './service-icons.js';
import { ServiceModel, type ServiceLean, type ServiceVisualType } from './service.model.js';
import type { CreateServiceInput, ReorderServicesInput, UpdateServiceInput } from './services.validation.js';
import {
  invalidSlugMessage,
  RESERVED_SERVICE_SLUGS,
  reservedSlugMessage,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
} from '../slugs/reserved-routes.js';
import { isRedirectPath, recordRedirect, releasePaths, removeRedirectsTo } from '../slugs/slug-redirects.store.js';

// ---------------------------------------------------------------------------
// Public catalogue (website + mobile app)
// ---------------------------------------------------------------------------

/** One node of the public service tree. Clients address nodes by their slug path. */
export interface PublicServiceNode {
  /** Stable id (e.g. the serviceId of a review request made from this service page). */
  id: string;
  slug: string;
  title: string;
  listTitle: string;
  /** Own category, or the main service's when the node has none. */
  category: string;
  description: string;
  subtitle: string;
  icon: string;
  imageUrl: string;
  /** `image` only when an image is set; otherwise the icon is shown. */
  visualType: ServiceVisualType;
  /** Header image of the service page ('' = none). */
  heroImageUrl: string;
  /** Service page heading and text ('' = use title / intro / description). */
  pageTitle: string;
  pageDescription: string;
  subServicesHeading: string;
  intro: string;
  /** Own call to action, or the nearest ancestor's. */
  bookingAction: string;
  keywords: string;
  /** Main services only: shown on Home. */
  showOnHome: boolean;
  /** The page guides the customer through questions (GET /api/services/:id/questionnaire). */
  hasQuestionnaire: boolean;
  /**
   * Sub-services only, and only when enabled and available: "السعر الاسترشادي" read live from the
   * price list ("أسعارنا"). Absent = no price is shown (never a zero or a placeholder).
   */
  indicativePrice?: IndicativePrice;
  /** Website only (absent in responses to the mobile app). */
  seo?: { title: string; description: string; ogImageUrl: string; canonicalUrl: string; robotsIndex: boolean };
  children: PublicServiceNode[];
}

const PUBLIC_FIELDS = {
  slug: 1,
  parent: 1,
  ancestors: 1,
  title: 1,
  listTitle: 1,
  category: 1,
  description: 1,
  subtitle: 1,
  icon: 1,
  imageUrl: 1,
  visualType: 1,
  heroImageUrl: 1,
  pageTitle: 1,
  pageDescription: 1,
  seoTitle: 1,
  seoDescription: 1,
  ogImageUrl: 1,
  canonicalUrl: 1,
  robotsIndex: 1,
  subServicesHeading: 1,
  intro: 1,
  bookingAction: 1,
  keywords: 1,
  order: 1,
  isActive: 1,
  showOnHome: 1,
  indicativePrice: 1,
} as const;

type TreeSource = Pick<
  ServiceLean,
  | '_id'
  | 'slug'
  | 'parent'
  | 'title'
  | 'listTitle'
  | 'category'
  | 'description'
  | 'subtitle'
  | 'icon'
  | 'imageUrl'
  | 'visualType'
  | 'heroImageUrl'
  | 'pageTitle'
  | 'pageDescription'
  | 'seoTitle'
  | 'seoDescription'
  | 'ogImageUrl'
  | 'canonicalUrl'
  | 'robotsIndex'
  | 'subServicesHeading'
  | 'intro'
  | 'bookingAction'
  | 'keywords'
  | 'order'
  | 'isActive'
  | 'showOnHome'
  | 'indicativePrice'
>;

/** Image shown on cards: only when the admin chose "image" and an image exists (older records: icon). */
function effectiveVisual(node: { visualType?: string | null; imageUrl?: string | null }): ServiceVisualType {
  return node.visualType === 'image' && node.imageUrl ? 'image' : 'icon';
}

/** Groups nodes by parent id ('' for main services), each group sorted by order then title. */
function childrenIndex<T extends { parent?: Types.ObjectId | null; order: number; title: string }>(nodes: readonly T[]) {
  const byParent = new Map<string, T[]>();
  for (const node of nodes) {
    const key = node.parent ? node.parent.toString() : '';
    const list = byParent.get(key) ?? [];
    list.push(node);
    byParent.set(key, list);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'ar'));
  return byParent;
}

/**
 * Active service tree. A node is public only if it and all its ancestors are active, so
 * deactivating a service hides its whole branch. SEO metadata is included only for the website
 * (`includeSeo`); the mobile app never receives it.
 */
export async function getPublicServiceTree(options: { includeSeo: boolean }): Promise<PublicServiceNode[]> {
  const [nodes, questionnaires] = await Promise.all([ServiceModel.find({}, PUBLIC_FIELDS).lean() as unknown as Promise<TreeSource[]>, servicesWithQuestionnaire()]);
  const byParent = childrenIndex(nodes);
  // Every linked price at once, from the price list as it is now.
  const prices = await resolveIndicativePrices(nodes.filter((node) => node.parent && node.indicativePrice?.enabled).map((node) => node.indicativePrice?.item));
  const withPrice = (price: IndicativePrice | undefined): { indicativePrice?: IndicativePrice } => (price ? { indicativePrice: price } : {});
  const priceOf = (node: TreeSource) => (node.parent && node.indicativePrice?.enabled && node.indicativePrice.item ? prices.get(node.indicativePrice.item.toString()) : undefined);

  const build = (parentKey: string, inherited: { category: string; bookingAction: string }): PublicServiceNode[] =>
    (byParent.get(parentKey) ?? [])
      .filter((node) => node.isActive)
      .map((node) => {
        const category = node.category || inherited.category;
        const bookingAction = node.bookingAction || inherited.bookingAction;
        return {
          id: node._id.toString(),
          slug: node.slug,
          title: node.title,
          listTitle: node.listTitle ?? '',
          category,
          description: node.description ?? '',
          subtitle: node.subtitle ?? '',
          icon: node.icon,
          imageUrl: node.imageUrl ?? '',
          visualType: effectiveVisual(node),
          heroImageUrl: node.heroImageUrl ?? '',
          pageTitle: node.pageTitle ?? '',
          pageDescription: node.pageDescription ?? '',
          subServicesHeading: node.subServicesHeading ?? '',
          intro: node.intro ?? '',
          bookingAction,
          keywords: node.keywords ?? '',
          showOnHome: parentKey === '' ? node.showOnHome : false,
          hasQuestionnaire: questionnaires.has(node._id.toString()),
          ...withPrice(priceOf(node)),
          ...(options.includeSeo && {
            seo: {
              title: node.seoTitle ?? '',
              description: node.seoDescription ?? '',
              ogImageUrl: node.ogImageUrl ?? '',
              canonicalUrl: node.canonicalUrl ?? '',
              robotsIndex: node.robotsIndex !== false,
            },
          }),
          children: build(node._id.toString(), { category, bookingAction }),
        };
      });

  return build('', { category: '', bookingAction: '' });
}

/**
 * Slug path (root -> node) of every publicly visible node, keyed by id. Used to resolve
 * health-check destinations into routes the apps understand.
 */
export async function getPublicSlugPaths(): Promise<Map<string, string[]>> {
  const nodes = (await ServiceModel.find({}, { slug: 1, parent: 1, order: 1, title: 1, isActive: 1 }).lean()) as unknown as TreeSource[];
  const byParent = childrenIndex(nodes);
  const paths = new Map<string, string[]>();
  const walk = (parentKey: string, prefix: string[]) => {
    for (const node of byParent.get(parentKey) ?? []) {
      if (!node.isActive) continue;
      const path = [...prefix, node.slug];
      paths.set(node._id.toString(), path);
      walk(node._id.toString(), path);
    }
  };
  walk('', []);
  return paths;
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface AdminService {
  id: string;
  slug: string;
  parentId: string | null;
  depth: number;
  title: string;
  listTitle: string;
  category: string;
  description: string;
  subtitle: string;
  icon: string;
  imageUrl: string;
  /** As chosen by the admin (the public API falls back to the icon when no image is set). */
  visualType: ServiceVisualType;
  heroImageUrl: string;
  pageTitle: string;
  pageDescription: string;
  seoTitle: string;
  seoDescription: string;
  ogImageUrl: string;
  canonicalUrl: string;
  robotsIndex: boolean;
  /**
   * System-generated SEO of the page (from the service's name and content), used for every SEO
   * field left empty and restored by "عودة للوضع الافتراضي".
   */
  seoDefaults: { title: string; description: string; ogImageUrl: string };
  subServicesHeading: string;
  intro: string;
  bookingAction: string;
  keywords: string;
  order: number;
  isActive: boolean;
  showOnHome: boolean;
  /** "السعر الاسترشادي" setting: the linked price list item (its details: GET /api/admin/pricing/options). */
  indicativePrice: { enabled: boolean; itemId: string | null };
  /** Current website address (/services/<slug>/<child-slug>...). */
  path: string;
  /** Health-check answer options (and the emergency button) that open this node. */
  referenceCount: number;
  createdAt: string;
  updatedAt: string;
}

/** SEO of a service page when no custom value is set (generated from its name and content). */
export function serviceSeoDefaults(node: {
  title?: string | null;
  pageTitle?: string | null;
  pageDescription?: string | null;
  intro?: string | null;
  description?: string | null;
  heroImageUrl?: string | null;
  imageUrl?: string | null;
  visualType?: string | null;
}) {
  return {
    title: node.pageTitle || node.title || '',
    description: node.pageDescription || node.intro || node.description || '',
    ogImageUrl: node.heroImageUrl || (node.visualType === 'image' ? node.imageUrl ?? '' : ''),
  };
}

function toAdminService(node: ServiceLean, referenceCount = 0, path = ''): AdminService {
  return {
    id: node._id.toString(),
    slug: node.slug,
    path,
    parentId: node.parent ? node.parent.toString() : null,
    depth: node.ancestors?.length ?? 0,
    title: node.title,
    listTitle: node.listTitle ?? '',
    category: node.category ?? '',
    description: node.description ?? '',
    subtitle: node.subtitle ?? '',
    icon: node.icon,
    imageUrl: node.imageUrl ?? '',
    visualType: node.visualType === 'image' ? 'image' : 'icon',
    heroImageUrl: node.heroImageUrl ?? '',
    pageTitle: node.pageTitle ?? '',
    pageDescription: node.pageDescription ?? '',
    seoTitle: node.seoTitle ?? '',
    seoDescription: node.seoDescription ?? '',
    ogImageUrl: node.ogImageUrl ?? '',
    canonicalUrl: node.canonicalUrl ?? '',
    robotsIndex: node.robotsIndex !== false,
    seoDefaults: serviceSeoDefaults(node),
    subServicesHeading: node.subServicesHeading ?? '',
    intro: node.intro ?? '',
    bookingAction: node.bookingAction ?? '',
    keywords: node.keywords ?? '',
    order: node.order,
    isActive: node.isActive,
    showOnHome: node.showOnHome,
    indicativePrice: { enabled: Boolean(node.indicativePrice?.enabled), itemId: node.indicativePrice?.item ? node.indicativePrice.item.toString() : null },
    referenceCount,
    createdAt: node.createdAt.toISOString(),
    updatedAt: node.updatedAt.toISOString(),
  };
}

/** Number of health-check references per service id. */
async function referenceCounts(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const rows = await HealthCheckQuestionModel.aggregate<{ _id: Types.ObjectId; count: number }>([
    { $unwind: '$options' },
    { $match: { 'options.action.type': 'service', 'options.action.service': { $ne: null } } },
    { $group: { _id: '$options.action.service', count: { $sum: 1 } } },
  ]);
  for (const row of rows) counts.set(row._id.toString(), row.count);
  const settings = await HealthCheckSettingsModel.findOne({ key: 'default' }, { emergency: 1 }).lean();
  const emergencyService = settings?.emergency?.action?.type === 'service' ? settings.emergency.action.service : null;
  if (emergencyService) counts.set(emergencyService.toString(), (counts.get(emergencyService.toString()) ?? 0) + 1);
  return counts;
}

/** Every service (active or not), siblings ordered, parents before children. */
export async function listAdminServices(): Promise<AdminService[]> {
  const [nodes, counts] = await Promise.all([ServiceModel.find({}).lean() as unknown as Promise<ServiceLean[]>, referenceCounts()]);
  const byParent = childrenIndex(nodes);
  const result: AdminService[] = [];
  const walk = (parentKey: string, prefix: string) => {
    for (const node of byParent.get(parentKey) ?? []) {
      const path = `${prefix}/${node.slug}`;
      result.push(toAdminService(node, counts.get(node._id.toString()) ?? 0, path));
      walk(node._id.toString(), path);
    }
  };
  walk('', SERVICES_BASE_PATH);
  return result;
}

const notFound = () => ApiError.notFound('الخدمة غير موجودة', { code: 'SERVICE_NOT_FOUND' });

async function findServiceOrThrow(id: string): Promise<ServiceLean> {
  const node = (await ServiceModel.findById(id).lean()) as ServiceLean | null;
  if (!node) throw notFound();
  return node;
}

/** Website / app base route of the catalogue. */
export const SERVICES_BASE_PATH = '/services';

/** Current address of a node ("/services/<root-slug>/.../<slug>"), from its ancestors' slugs. */
export async function servicePathOf(node: Pick<ServiceLean, '_id' | 'slug' | 'ancestors'>): Promise<string> {
  const ancestors = node.ancestors ?? [];
  if (ancestors.length === 0) return `${SERVICES_BASE_PATH}/${node.slug}`;
  const rows = (await ServiceModel.find({ _id: { $in: ancestors } }, { slug: 1 }).lean()) as Pick<ServiceLean, '_id' | 'slug'>[];
  const slugById = new Map(rows.map((row) => [row._id.toString(), row.slug]));
  const slugs = ancestors.map((id) => slugById.get(id.toString()) ?? '');
  return `${SERVICES_BASE_PATH}/${[...slugs, node.slug].join('/')}`;
}

/**
 * Current public address of a service by id, or null when it does not exist or is hidden (the
 * service or one of its parents is inactive). Used to resolve notification links and old addresses.
 */
export async function publicServicePathById(id: Types.ObjectId | string): Promise<string | null> {
  const node = (await ServiceModel.findById(id, { slug: 1, ancestors: 1, isActive: 1 }).lean()) as Pick<ServiceLean, '_id' | 'slug' | 'ancestors' | 'isActive'> | null;
  if (!node?.isActive) return null;
  const ancestors = node.ancestors ?? [];
  if (ancestors.length) {
    const inactive = await ServiceModel.exists({ _id: { $in: ancestors }, isActive: false });
    if (inactive) return null;
  }
  return servicePathOf(node);
}

export async function getAdminService(id: string): Promise<AdminService> {
  const [node, counts] = await Promise.all([findServiceOrThrow(id), referenceCounts()]);
  return toAdminService(node, counts.get(id) ?? 0, await servicePathOf(node));
}

export interface SlugAvailability {
  available: boolean;
  /** Arabic reason when not available. */
  reason: string | null;
  /** The address was an old address of something else: taking it replaces that redirect. */
  replacesRedirect: boolean;
}

/** Whether a slug can be given to a service (`excludeId`: the service being edited). */
export async function checkServiceSlug(slug: string, excludeId?: string): Promise<SlugAvailability> {
  const value = slug.trim().toLowerCase();
  if (!value || value.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(value)) return { available: false, reason: invalidSlugMessage, replacesRedirect: false };
  if (RESERVED_SERVICE_SLUGS.has(value)) return { available: false, reason: reservedSlugMessage, replacesRedirect: false };
  const owner = await ServiceModel.findOne({ slug: value }, { _id: 1 }).lean();
  if (owner && owner._id.toString() !== excludeId) {
    return { available: false, reason: 'هذا المعرّف مستخدم لخدمة أخرى', replacesRedirect: false };
  }
  // Slugs are unique across the catalogue, but the redirect table is keyed by full path: any old
  // address ending in this slug at the main level is the common case worth flagging.
  return { available: true, reason: null, replacesRedirect: !owner && (await isRedirectPath(`${SERVICES_BASE_PATH}/${value}`)) };
}

/** "عودة للوضع الافتراضي" of a service's SEO: clears the custom values, the generated defaults apply again. */
export async function restoreServiceSeoDefaults(id: string): Promise<AdminService> {
  await findServiceOrThrow(id);
  await ServiceModel.updateOne(
    { _id: new Types.ObjectId(id) },
    { $set: { seoTitle: '', seoDescription: '', ogImageUrl: '', canonicalUrl: '', robotsIndex: true } },
  );
  return getAdminService(id);
}

/** URL-safe slug for a new node. Arabic titles have no Latin form, so a short random suffix is used. */
function generatedSlug(): string {
  return `service-${randomBytes(4).toString('hex')}`;
}

function duplicateSlug(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;
}

const slugTaken = () =>
  ApiError.conflict('هذا المعرّف مستخدم لخدمة أخرى، اختر معرّفاً مختلفاً', { code: 'SLUG_TAKEN', errors: { slug: 'هذا المعرّف مستخدم بالفعل' } });

async function nextOrder(parent: Types.ObjectId | null): Promise<number> {
  const last = await ServiceModel.findOne({ parent }, { order: 1 }).sort({ order: -1 }).lean();
  return last ? last.order + 1 : 0;
}

async function resolveParent(parentId: string | null | undefined): Promise<{ parent: Types.ObjectId | null; ancestors: Types.ObjectId[] }> {
  if (!parentId) return { parent: null, ancestors: [] };
  const parent = (await ServiceModel.findById(parentId, { ancestors: 1 }).lean()) as Pick<ServiceLean, '_id' | 'ancestors'> | null;
  if (!parent) throw ApiError.validation({ parentId: 'الخدمة الرئيسية المختارة غير موجودة' });
  return { parent: parent._id, ancestors: [...(parent.ancestors ?? []), parent._id] };
}

/**
 * The stored "السعر الاسترشادي" setting of a save. Enabling it needs a sub-service and an item of
 * the price list that customers can see now (active, above zero): a price is never linked blind.
 * The link itself stores only the item's id; the price stays in "أسعارنا".
 */
async function indicativePriceSetting(input: CreateServiceInput['indicativePrice'], isSubService: boolean) {
  if (!input) return undefined;
  const reference = input.itemId ? await describePriceReference(input.itemId) : null;
  if (input.itemId && !reference?.label) throw ApiError.validation({ indicativePrice: 'السعر المختار غير موجود في قائمة الأسعار' }, 'بيانات غير صالحة');
  if (input.enabled) {
    if (!isSubService) throw ApiError.validation({ indicativePrice: 'السعر الاسترشادي متاح للخدمات الفرعية فقط' }, 'بيانات غير صالحة');
    if (!reference?.available) {
      throw ApiError.validation({ indicativePrice: 'السعر المختار مخفي أو قيمته صفر في صفحة الأسعار؛ فعّله أو اختر سعراً آخر' }, 'بيانات غير صالحة');
    }
  }
  return { enabled: input.enabled, item: input.itemId ? new Types.ObjectId(input.itemId) : null };
}

export async function createService(input: CreateServiceInput): Promise<AdminService> {
  const { parent, ancestors } = await resolveParent(input.parentId);
  const indicativePrice = await indicativePriceSetting(input.indicativePrice, Boolean(parent));
  const order = input.order ?? (await nextOrder(parent));
  try {
    // Absent optional fields get the schema defaults explicitly (Mongoose 9 create() typing does not
    // accept `undefined` for them under exactOptionalPropertyTypes).
    const created = await ServiceModel.create({
      slug: input.slug || generatedSlug(),
      title: input.title,
      listTitle: input.listTitle ?? '',
      category: input.category ?? '',
      description: input.description ?? '',
      subtitle: input.subtitle ?? '',
      icon: input.icon ?? DEFAULT_SERVICE_ICON,
      imageUrl: input.imageUrl ?? '',
      visualType: input.visualType ?? 'icon',
      heroImageUrl: input.heroImageUrl ?? '',
      pageTitle: input.pageTitle ?? '',
      pageDescription: input.pageDescription ?? '',
      seoTitle: input.seoTitle ?? '',
      seoDescription: input.seoDescription ?? '',
      ogImageUrl: input.ogImageUrl ?? '',
      canonicalUrl: input.canonicalUrl ?? '',
      robotsIndex: input.robotsIndex ?? true,
      subServicesHeading: input.subServicesHeading ?? '',
      intro: input.intro ?? '',
      bookingAction: input.bookingAction ?? '',
      keywords: input.keywords ?? '',
      isActive: input.isActive ?? true,
      showOnHome: input.showOnHome ?? true,
      ...(indicativePrice && { indicativePrice }),
      parent,
      ancestors,
      order,
    });
    const node = created.toObject() as unknown as ServiceLean;
    const path = await servicePathOf(node);
    // A new service at an old address: the address now opens it, not the old owner.
    await releasePaths([path]);
    return toAdminService(node, 0, path);
  } catch (error) {
    if (duplicateSlug(error)) throw slugTaken();
    throw error;
  }
}

export async function updateService(id: string, input: UpdateServiceInput): Promise<AdminService> {
  const node = await findServiceOrThrow(id);
  const { parentId, confirmSlugChange, indicativePrice, ...fields } = input;
  const update: Record<string, unknown> = { ...fields };
  if (indicativePrice) {
    const willBeSubService = parentId !== undefined ? Boolean(parentId) : Boolean(node.parent);
    update.indicativePrice = await indicativePriceSetting(indicativePrice, willBeSubService);
  }
  // An emptied slug keeps the current one (slugs are required).
  if (update.slug === '' || update.slug === node.slug) delete update.slug;

  // Changing the address of an existing page needs an explicit confirmation (the Dashboard shows
  // the old and the new address first). The old address keeps redirecting afterwards.
  if (typeof update.slug === 'string' && confirmSlugChange !== true) {
    const oldPath = await servicePathOf(node);
    throw ApiError.conflict('تغيير المعرّف يغيّر رابط الخدمة. أكّد التغيير للمتابعة (سيُحوَّل الرابط القديم تلقائياً).', {
      code: 'SLUG_CHANGE_CONFIRMATION_REQUIRED',
      details: { oldSlug: node.slug, newSlug: update.slug, oldPath, newPath: `${oldPath.slice(0, oldPath.lastIndexOf('/'))}/${update.slug}` },
    });
  }
  const oldPath = await servicePathOf(node);

  const currentParent = node.parent ? node.parent.toString() : null;
  const moving = parentId !== undefined && (parentId ?? null) !== currentParent;
  let newAncestors: Types.ObjectId[] | undefined;

  if (moving) {
    if (parentId === id) throw ApiError.validation({ parentId: 'لا يمكن نقل الخدمة تحت نفسها' });
    const target = await resolveParent(parentId);
    if (target.ancestors.some((ancestor) => ancestor.toString() === id)) {
      throw ApiError.validation({ parentId: 'لا يمكن نقل الخدمة تحت إحدى خدماتها الفرعية' });
    }
    newAncestors = target.ancestors;
    update.parent = target.parent;
    update.ancestors = target.ancestors;
    if (input.order === undefined) update.order = await nextOrder(target.parent);
  }

  try {
    await ServiceModel.updateOne({ _id: node._id }, { $set: update }, { runValidators: true });
  } catch (error) {
    if (duplicateSlug(error)) throw slugTaken();
    throw error;
  }

  // Rewrite the materialized path of the moved subtree: <new ancestors> + <node> + <path below node>.
  if (newAncestors) {
    const descendants = (await ServiceModel.find({ ancestors: node._id }, { ancestors: 1 }).lean()) as Pick<ServiceLean, '_id' | 'ancestors'>[];
    if (descendants.length > 0) {
      await ServiceModel.bulkWrite(
        descendants.map((descendant) => {
          const below = descendant.ancestors.slice(descendant.ancestors.findIndex((a) => a.toString() === id) + 1);
          return { updateOne: { filter: { _id: descendant._id }, update: { $set: { ancestors: [...newAncestors, node._id, ...below] } } } };
        }),
      );
    }
  }

  // New address (slug change or move): remember the old one, release the new one.
  const saved = await findServiceOrThrow(id);
  const newPath = await servicePathOf(saved);
  if (newPath !== oldPath) {
    await recordRedirect('service', oldPath, saved._id);
    await releasePaths([newPath]);
  }

  return getAdminService(id);
}

/** Sets the order of all children of one parent at once (drag / arrow reordering in the dashboard). */
export async function reorderServices(input: ReorderServicesInput): Promise<void> {
  const parent = input.parentId ? new Types.ObjectId(input.parentId) : null;
  const siblings = await ServiceModel.find({ parent }, { _id: 1 }).lean();
  const siblingIds = new Set(siblings.map((s) => s._id.toString()));
  const unique = new Set(input.orderedIds);
  if (unique.size !== input.orderedIds.length || unique.size !== siblingIds.size || input.orderedIds.some((id) => !siblingIds.has(id))) {
    throw ApiError.validation({ orderedIds: 'قائمة الترتيب لا تطابق الخدمات الحالية، حدّث الصفحة وحاول مرة أخرى' });
  }
  await ServiceModel.bulkWrite(
    input.orderedIds.map((id, index) => ({ updateOne: { filter: { _id: new Types.ObjectId(id) }, update: { $set: { order: index } } } })),
  );
}

export interface ServiceDeletionImpact {
  /** Sub-services (any depth) that would be deleted with the service. */
  descendantCount: number;
  descendants: { title: string; depth: number }[];
  /** Health-check answer options that open the service or one of its sub-services. */
  references: { questionId: string; questionText: string; optionId: string; optionLabel: string; serviceTitle: string }[];
  /** The emergency button opens the service or one of its sub-services. */
  emergencyReferenced: boolean;
}

export async function getDeletionImpact(id: string): Promise<ServiceDeletionImpact> {
  const node = await findServiceOrThrow(id);
  const descendants = (await ServiceModel.find({ ancestors: node._id }, { title: 1, ancestors: 1 }).lean()) as Pick<ServiceLean, '_id' | 'title' | 'ancestors'>[];
  const subtree = [node._id, ...descendants.map((d) => d._id)];
  const titleOf = new Map<string, string>([[id, node.title], ...descendants.map((d) => [d._id.toString(), d.title] as [string, string])]);

  const questions = await HealthCheckQuestionModel.find({ 'options.action.service': { $in: subtree } }, { text: 1, options: 1 }).lean();
  const references: ServiceDeletionImpact['references'] = [];
  for (const question of questions) {
    for (const option of question.options as unknown as OptionLean[]) {
      const target = option.action?.type === 'service' ? option.action.service?.toString() : undefined;
      if (target && titleOf.has(target)) {
        references.push({
          questionId: question._id.toString(),
          questionText: question.text,
          optionId: option._id.toString(),
          optionLabel: option.label,
          serviceTitle: titleOf.get(target) ?? '',
        });
      }
    }
  }
  const settings = await HealthCheckSettingsModel.findOne({ key: 'default' }, { emergency: 1 }).lean();
  const emergencyTarget = settings?.emergency?.action?.type === 'service' ? settings.emergency.action.service?.toString() : undefined;

  return {
    descendantCount: descendants.length,
    descendants: descendants.map((d) => ({ title: d.title, depth: d.ancestors.length - (node.ancestors?.length ?? 0) })),
    references,
    emergencyReferenced: Boolean(emergencyTarget && titleOf.has(emergencyTarget)),
  };
}

/**
 * Deletes a service and its sub-services. Without `force`, a service that has sub-services or is
 * used by the health check is refused with 409 SERVICE_IN_USE (details = the impact), so the
 * dashboard can show exactly what would change. With `force`, every health-check option that
 * opened a deleted node is reset to "not configured" (hidden from the apps until an admin picks a
 * new destination) and an emergency button that opened one goes back to "contact the office".
 */
export async function deleteService(id: string, force: boolean): Promise<{ deleted: number; detachedOptions: number }> {
  const node = await findServiceOrThrow(id);
  const impact = await getDeletionImpact(id);
  const blocked = impact.descendantCount > 0 || impact.references.length > 0 || impact.emergencyReferenced;
  if (blocked && !force) {
    throw ApiError.conflict('هذه الخدمة مرتبطة بخدمات فرعية أو بأسئلة الفحص السريع', { code: 'SERVICE_IN_USE', details: impact });
  }

  const descendants = await ServiceModel.find({ ancestors: node._id }, { _id: 1 }).lean();
  const subtree = [node._id, ...descendants.map((d) => d._id)];

  // 1. Detach references first, so no option ever points at a missing service.
  const detached = await HealthCheckQuestionModel.updateMany(
    { 'options.action.service': { $in: subtree } },
    { $set: { 'options.$[opt].action': { type: 'none', service: null, question: null } } },
    { arrayFilters: [{ 'opt.action.service': { $in: subtree } }] },
  );
  await HealthCheckSettingsModel.updateOne(
    { key: 'default', 'emergency.action.type': 'service', 'emergency.action.service': { $in: subtree } },
    { $set: { 'emergency.action': { type: 'contact', value: '', service: null } } },
  );

  await removeQuestionnairesOf(subtree);

  // 2. Delete the subtree, and the old addresses that led to it.
  const result = await ServiceModel.deleteMany({ _id: { $in: subtree } });
  await removeRedirectsTo(subtree);
  return { deleted: result.deletedCount, detachedOptions: impact.references.length || detached.modifiedCount };
}

/** Light lookup used by the health-check validation. */
export async function existingServiceIds(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await ServiceModel.find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } }, { _id: 1 }).lean();
  return new Set(found.map((f) => f._id.toString()));
}
