/**
 * Platform-agnostic AI Provider interface for TOZON AI Marketing (M03+).
 * Implementations:
 * - MockAIProvider (zero cost, deterministic sandbox & automated tests)
 * - OpenAIProvider (ready for future authorized live OpenAI key; fail-closed without approval)
 */
export class AIProvider {
  getProviderId() {
    throw new Error('AIProvider.getProviderId() must be implemented');
  }

  isMock() {
    throw new Error('AIProvider.isMock() must be implemented');
  }

  async generateStrategy(_payload, _options) {
    throw new Error('AIProvider.generateStrategy() must be implemented');
  }
}
