import type { SeedService } from '../../catalog/initial-catalog.js';
import { FLOW_ICONS } from '../questionnaire.constants.js';
import type { FlowBlock } from '../questionnaire.model.js';


export interface SeedOption {
  label: string;
  icon: (typeof FLOW_ICONS)[number];
  blocks?: FlowBlock[];
  /** Key of the next question; absent = the flow ends with the booking button. */
  next?: string;
}
export interface SeedQuestion {
  key: string;
  stage: string;
  text: string;
  hint?: string;
  options: SeedOption[];
}
export interface SeedFlow {
  /** Slug of the service in the original catalogue. */
  service: string;
  intro?: FlowBlock[];
  /** The first one opens the flow. */
  questions: SeedQuestion[];
}
/** Message boxes added later to an answer of a questionnaire that was already imported. */
export interface SeedNotice {
  /** Marker of this addition: handled once per database. */
  key: string;
  service: string;
  /** The boxes go right after the answer's box that contains this text. */
  after: string;
  blocks: FlowBlock[];
}
export interface SeedOptionSplit {
  /** Marker of this change: handled once per database. */
  key: string;
  service: string;
  /** The answer exactly as imported: an answer an admin reworded is left as it is. */
  label: string;
  options: { label: string; icon: string; blocks: FlowBlock[] }[];
}
/**
 * A question of a seed flow added after that questionnaire was imported: it goes in front of `before`,
 * and every answer that led to `before` leads to it instead (its own answers then go on as in the seed).
 */
export interface SeedQuestionInsert {
  /** Marker of this addition: handled once per database. */
  key: string;
  service: string;
  /** Key of the added question in the service's seed flow. */
  question: string;
  /** Key, in the same seed flow, of the question it goes in front of. */
  before: string;
}
/** A sub-service the reference files describe and the original catalogue does not have. */
export interface SeedSubService {
  parent: string;
  service: Omit<SeedService, 'children'>;
}

const block = (tone: FlowBlock['tone'], title: string, text: string, items: string[]): FlowBlock => ({ tone, title, text, items });

/** Main outcome: a short headline with its points. */
export const result = (title: string, ...items: string[]) => block('result', title, '', items);
/** Main outcome written as a paragraph. */
export const outcome = (text: string, title = '') => block('result', title, text, []);
export const info = (title: string, ...items: string[]) => block('info', title, '', items);
export const note = (text: string, title = '') => block('info', title, text, []);
export const warn = (title: string, text: string, ...items: string[]) => block('warning', title, text, items);
export const legal = (title: string, text: string) => block('legal', title, text, []);
export const duration = (text: string) => block('duration', '', text, []);
export const help = (text: string) => block('help', '', text, []);
/** Government fees of a procedure: a headline, its total or basis, then one point per fee. */
export const fees = (title: string, text: string, ...items: string[]) => block('info', title, text, items);
