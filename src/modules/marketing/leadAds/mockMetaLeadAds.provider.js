import { LeadAdsProvider } from './leadAdsProvider.interface.js';
import { MarketingApiError } from '../errors/marketingErrors.js';

/**
 * Deterministic synthetic MockMetaLeadAdsProvider for zero-cost Sandbox testing (M04.1 §8).
 * Supports normal FB/IG leads, ad metadata enrichment, form recovery sync, and fault simulation:
 * AUTH_ERROR, RATE_LIMIT, TIMEOUT, API_UNAVAILABLE, MISSING_AD_METADATA.
 */
export class MockMetaLeadAdsProvider extends LeadAdsProvider {
  constructor({ leadsById = null, adMetaById = null, faultsByLeadId = null } = {}) {
    super();
    this._leads = new Map(Object.entries(leadsById || {
      leadgen_synth_fb_001: {
        externalLeadId: 'leadgen_synth_fb_001',
        platform: 'fb',
        createdTime: '2026-12-11T10:00:00.000Z',
        pageId: 'page_tozon_plaza_001',
        formId: 'form_plaza_0pct_001',
        adId: 'ad_plaza_36m_001',
        adsetId: 'adset_plaza_khujand_001',
        campaignId: 'camp_plaza_leads_001',
        isOrganic: false,
        fieldData: [
          { name: 'full_name', values: ['Тестовый Покупатель А'] },
          { name: 'phone_number', values: ['+992927000101'] },
          { name: 'email', values: ['synth.buyer.a@example.test'] },
        ],
      },
      leadgen_synth_ig_002: {
        externalLeadId: 'leadgen_synth_ig_002',
        platform: 'ig',
        createdTime: '2026-12-11T10:15:00.000Z',
        pageId: 'page_tozon_plaza_001',
        formId: 'form_plaza_0pct_001',
        adId: 'ad_plaza_40m_002',
        adsetId: null, // tests fallback enrichment via getAdMetadata
        campaignId: null,
        isOrganic: false,
        fieldData: [
          { name: 'full_name', values: ['Харидори Санҷишӣ Б'] },
          { name: 'phone_number', values: ['+992927000202'] },
        ],
      },
      leadgen_synth_tower_003: {
        externalLeadId: 'leadgen_synth_tower_003',
        platform: 'fb',
        createdTime: '2026-12-11T11:00:00.000Z',
        pageId: 'page_tozon_tower_002',
        formId: 'form_tower_main_001',
        adId: 'ad_tower_001',
        adsetId: 'adset_tower_001',
        campaignId: 'camp_tower_001',
        isOrganic: false,
        fieldData: [
          { name: 'full_name', values: ['Тестовый Покупатель В'] },
          { name: 'phone_number', values: ['+992927000303'] },
        ],
      },
    }));

    this._adMeta = new Map(Object.entries(adMetaById || {
      ad_plaza_36m_001: {
        adId: 'ad_plaza_36m_001',
        adName: 'TP36_DP00 — 36 мес. 0% ПВ',
        adsetId: 'adset_plaza_khujand_001',
        campaignId: 'camp_plaza_leads_001',
      },
      ad_plaza_40m_002: {
        adId: 'ad_plaza_40m_002',
        adName: 'TP40_DP00 — 40 мес. 0% ПВ',
        adsetId: 'adset_plaza_khujand_001',
        campaignId: 'camp_plaza_leads_001',
      },
    }));

    this._faults = new Map(Object.entries(faultsByLeadId || {}));
    this.calls = [];
  }

  getProviderId() {
    return 'MOCK_META_LEAD_ADS_PROVIDER';
  }

  isMock() {
    return true;
  }

  setFault(leadId, faultConfig) {
    if (!faultConfig) {
      this._faults.delete(leadId);
    } else {
      this._faults.set(leadId, typeof faultConfig === 'string' ? { type: faultConfig } : faultConfig);
    }
  }

  addSyntheticLead(lead) {
    this._leads.set(lead.externalLeadId, lead);
  }

  _throwFaultIfConfigured(leadId) {
    const fault = this._faults.get(leadId);
    if (!fault) return;
    if (fault.remaining !== undefined) {
      if (fault.remaining <= 0) {
        this._faults.delete(leadId);
        return;
      }
      fault.remaining -= 1;
    }

    switch (fault.type) {
      case 'AUTH_ERROR':
        throw new MarketingApiError('Ошибка авторизации Meta Lead Ads (истёк Page Access Token или отозван доступ в Leads Access Manager)', {
          code: 'META_LEAD_ADS_AUTH_ERROR',
          statusCode: 401,
          retryable: false,
          metaCode: 190,
        });
      case 'RATE_LIMIT':
        throw new MarketingApiError('Превышен лимит запросов Meta Graph API (rate limit)', {
          code: 'META_LEAD_ADS_RATE_LIMITED',
          statusCode: 429,
          retryable: true,
          metaCode: 17,
          retryAfterSeconds: fault.retryAfterSeconds ?? 60,
        });
      case 'TIMEOUT':
        throw new MarketingApiError('Превышен тайм-аут обращения к Meta Lead Ads API', {
          code: 'META_LEAD_ADS_TIMEOUT',
          statusCode: 504,
          retryable: true,
        });
      case 'API_UNAVAILABLE':
        throw new MarketingApiError('Meta Graph API временно недоступен (503)', {
          code: 'META_LEAD_ADS_UNAVAILABLE',
          statusCode: 503,
          retryable: true,
        });
      case 'MISSING_AD_METADATA':
        return; // handled in getLeadById / getAdMetadata
      default:
        break;
    }
  }

  async getLeadById({ leadgenId, pageId }) {
    this.calls.push({ method: 'getLeadById', leadgenId, pageId });
    this._throwFaultIfConfigured(leadgenId);

    const lead = this._leads.get(leadgenId);
    if (!lead) {
      throw new MarketingApiError(`Рекламная заявка leadgen_id=${leadgenId} не найдена в синтетическом каталоге`, {
        code: 'META_LEAD_NOT_FOUND',
        statusCode: 404,
        retryable: false,
      });
    }

    const fault = this._faults.get(leadgenId);
    if (fault?.type === 'MISSING_AD_METADATA') {
      return { ...lead, adId: null, adsetId: null, campaignId: null };
    }
    return { ...lead };
  }

  async getAdMetadata({ adId }) {
    this.calls.push({ method: 'getAdMetadata', adId });
    if (!adId) return null;
    const found = this._adMeta.get(adId);
    return found ? { ...found } : null;
  }

  async getFormMetadata({ formId }) {
    this.calls.push({ method: 'getFormMetadata', formId });
    return {
      formId: String(formId),
      name: `TOZON PLAZA Instant Form (${formId})`,
      status: 'ACTIVE',
      locale: 'ru_RU',
      questions: [
        { key: 'full_name', type: 'FULL_NAME', label: 'ФИО' },
        { key: 'phone_number', type: 'PHONE', label: 'Телефон' },
      ],
    };
  }

  async listFormLeads({ formId, sinceIso = null } = {}) {
    this.calls.push({ method: 'listFormLeads', formId, sinceIso });
    const sinceMs = sinceIso ? Date.parse(sinceIso) : 0;
    return [...this._leads.values()].filter((l) => {
      if (formId && l.formId !== formId) return false;
      if (sinceMs && Date.parse(l.createdTime) <= sinceMs) return false;
      return true;
    });
  }

  async getFormLeads({ formId, sinceIso = null, cursor = null, limit = 100 } = {}) {
    const all = await this.listFormLeads({ formId, sinceIso });
    const offset = cursor ? Number(cursor) : 0;
    const slice = all.slice(offset, offset + limit);
    const nextCursor = offset + limit < all.length ? String(offset + limit) : null;
    return { data: slice, nextCursor, hasMore: Boolean(nextCursor) };
  }

  async validateConnection({ pageId } = {}) {
    this.calls.push({ method: 'validateConnection', pageId });
    return {
      connected: true,
      isMock: true,
      pageId: pageId || 'page_tozon_plaza_001',
      pageName: 'TOZON PLAZA (Mock)',
    };
  }
}
