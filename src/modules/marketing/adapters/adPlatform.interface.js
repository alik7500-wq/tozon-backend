import { MarketingNotImplementedError } from '../errors/marketingErrors.js';

/**
 * Platform-agnostic advertising adapter interface (M01 read-only surface).
 * Future adapters (MetaMarketingPlatformAdapter, GoogleAdsAdapter, TelegramAdsAdapter)
 * must implement all read methods and validate outputs against marketing.contracts.js.
 */
export class AdPlatformAdapter {
  getPlatform() {
    throw new Error('AdPlatformAdapter.getPlatform() must be implemented');
  }

  async checkTokenHealth(_context) {
    throw new Error('AdPlatformAdapter.checkTokenHealth() must be implemented');
  }

  async listAdAccounts(_context) {
    throw new Error('AdPlatformAdapter.listAdAccounts() must be implemented');
  }

  async getAdAccount(_externalAccountId, _context) {
    throw new Error('AdPlatformAdapter.getAdAccount() must be implemented');
  }

  async listCampaigns(_externalAccountId, _options) {
    throw new Error('AdPlatformAdapter.listCampaigns() must be implemented');
  }

  async listAdSets(_externalAccountId, _options) {
    throw new Error('AdPlatformAdapter.listAdSets() must be implemented');
  }

  async listAds(_externalAccountId, _options) {
    throw new Error('AdPlatformAdapter.listAds() must be implemented');
  }

  async getDailyInsights(_externalAccountId, _options) {
    throw new Error('AdPlatformAdapter.getDailyInsights() must be implemented');
  }

  async listPages(_context) {
    throw new Error('AdPlatformAdapter.listPages() must be implemented');
  }

  // Write operations are intentionally blocked in M01–M02 MVP.
  async createCampaign() {
    throw new MarketingNotImplementedError('createCampaign');
  }

  async updateCampaignBudget() {
    throw new MarketingNotImplementedError('updateCampaignBudget');
  }

  async setCampaignStatus() {
    throw new MarketingNotImplementedError('setCampaignStatus');
  }
}
