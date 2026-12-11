import { AIProvider } from './aiProvider.interface.js';
import { MarketingApiError } from '../errors/marketingErrors.js';

/**
 * Future Live OpenAI Provider stub.
 * Strictly fail-closed in M03 (AI_LIVE_BLOCKED) so zero paid OpenAI API requests
 * are ever executed without explicit owner authorization and key provisioning.
 */
export class OpenAIProviderStub extends AIProvider {
  constructor(options = {}) {
    super();
    this._liveEnabled = options.liveEnabled === true;
    this._apiKey = String(options.apiKey || '').trim();
  }

  getProviderId() {
    return 'OPENAI_PROVIDER';
  }

  isMock() {
    return false;
  }

  async generateStrategy() {
    throw new MarketingApiError(
      'Подключение реального OpenAI API заблокировано (AI_LIVE_BLOCKED) до отдельного разрешения владельца и настройки квоты',
      { code: 'AI_LIVE_BLOCKED', statusCode: 503, retryable: false },
    );
  }
}
