import { Types } from 'mongoose';
import { ArticleModel } from '../articles/article.model.js';
import { CalculatorToolModel } from '../calculators/calculator.model.js';
import { ServiceModel } from '../catalog/service.model.js';
import { ContentPageModel } from '../content/content-page.model.js';
import { HealthCheckQuestionModel } from '../health-check/health-check.model.js';
import { CampaignModel } from '../notifications/campaign.model.js';
import { PricingSectionModel } from '../pricing/pricing.model.js';
import { ServiceFlowModel, ServiceQuestionModel } from '../questionnaires/questionnaire.model.js';
import { SeoPageModel } from '../seo/seo.model.js';
import { SitePageModel } from '../site-pages/site-page.model.js';
import { isSitePageKey } from '../site-pages/site-pages.constants.js';
import type { EntityKind } from './admin-policy.js';

const byId = (id: string) => (Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null);

export async function loadAuditEntity(kind: EntityKind, id: string, subId: string): Promise<unknown> {
  switch (kind) {
    case 'service': {
      const oid = byId(id);
      return oid ? ServiceModel.findById(oid).lean() : null;
    }
    case 'health-question': {
      const oid = byId(id);
      return oid ? HealthCheckQuestionModel.findById(oid).lean() : null;
    }
    case 'campaign': {
      const oid = byId(id);
      return oid ? CampaignModel.findById(oid).lean() : null;
    }
    case 'pricing-section': {
      const oid = byId(id);
      return oid ? PricingSectionModel.findById(oid).lean() : null;
    }
    case 'questionnaire-flow': {
      const oid = byId(id);
      return oid ? ServiceFlowModel.findOne({ service: oid }).lean() : null;
    }
    case 'flow-question': {
      const oid = byId(subId);
      return oid ? ServiceQuestionModel.findById(oid).lean() : null;
    }
    case 'content-page':
      return id ? ContentPageModel.findOne({ key: id }, { draft: 0 }).lean() : null;
    case 'site-page':
      // The schema types key as the SITE_PAGE_KEYS union: narrow the route id first (unknown ids match nothing).
      return isSitePageKey(id) ? SitePageModel.findOne({ key: id }, { draft: 0 }).lean() : null;
    case 'calculator-tool':
      return id ? CalculatorToolModel.findOne({ key: id }).lean() : null;
    case 'seo-page':
      return id ? SeoPageModel.findOne({ key: id }).lean() : null;
    case 'article': {
      const articleId = byId(id);
      return articleId ? ArticleModel.findById(articleId).lean() : null;
    }
    default:
      return null;
  }
}
