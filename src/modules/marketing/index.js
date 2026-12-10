export * from './contracts/marketing.contracts.js';
export * from './errors/marketingErrors.js';
export { AdPlatformAdapter } from './adapters/adPlatform.interface.js';
export { MockMetaPlatformAdapter, M01_REQUIRED_META_SCOPES } from './adapters/meta/mockMetaPlatform.adapter.js';
export {
  MetaMarketingPlatformAdapter,
  formatDushanbeDate,
  resolveDushanbePeriod,
  resolvePreviousPeriod,
} from './adapters/meta/metaMarketingPlatform.adapter.js';
export * from './config/marketingConfig.js';
export { buildCampaignsExcelBuffer } from './export/marketingExcel.service.js';
export { MarketingService } from './marketing.service.js';
export { createMarketingController } from './marketing.controller.js';
export { createMarketingRouter, marketingRouter } from './marketing.router.js';
export * from './rbac/marketingAccess.js';
