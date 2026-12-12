/**
 * Abstract LeadAdsProvider contract (M04.1 §8).
 * Implemented by MockMetaLeadAdsProvider (M04.1) and future LiveMetaLeadAdsProvider (M04.2).
 */
export class LeadAdsProvider {
  getProviderId() {
    throw new Error('LeadAdsProvider.getProviderId() must be implemented');
  }

  isMock() {
    return true;
  }

  /**
   * Fetch lead details by external leadgen_id.
   * @returns {Promise<{
   *   externalLeadId: string,
   *   platform: 'fb'|'ig',
   *   createdTime: string,
   *   pageId: string,
   *   formId: string|null,
   *   adId: string|null,
   *   adsetId: string|null,
   *   campaignId: string|null,
   *   fieldData: Array<{ name: string, values: string[] }>,
   *   isOrganic: boolean
   * }>}
   */
  async getLeadById(_params) {
    throw new Error('LeadAdsProvider.getLeadById() must be implemented');
  }

  /**
   * Fetch campaign_id / adset_id / ad_name fallback metadata via ads_read.
   */
  async getAdMetadata(_params) {
    throw new Error('LeadAdsProvider.getAdMetadata() must be implemented');
  }

  /**
   * Fetch form metadata (name, status, questions) by form_id.
   */
  async getFormMetadata(_params) {
    throw new Error('LeadAdsProvider.getFormMetadata() must be implemented');
  }

  /**
   * Fetch recent leads for a form with pagination (Recovery Sync).
   */
  async getFormLeads(params) {
    return this.listFormLeads(params);
  }

  async listFormLeads(_params) {
    throw new Error('LeadAdsProvider.listFormLeads() must be implemented');
  }

  /**
   * Validate Page / Token connectivity without fetching real lead PII.
   */
  async validateConnection(_params) {
    throw new Error('LeadAdsProvider.validateConnection() must be implemented');
  }
}
