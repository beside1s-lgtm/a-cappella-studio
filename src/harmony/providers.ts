import type { HarmonyRequest, HarmonyResult } from '../types/dsp';
import { runJob } from '../dsp/client';
import { t as tr } from '../i18n';

/**
 * Harmony engines. The built-in rule engine needs no key and no network.
 *
 * Extension point: an external AI engine implements HarmonyProvider and
 * returns the same HarmonyResult (chord labels plus grid notes per voice), so
 * the panel, the Overwrite / Skip policy and the score writer stay unchanged.
 * Its key is held in memory only (`configureExternalAi`); a settings screen
 * and the network call are future work, and nothing is sent anywhere today.
 */
export interface HarmonyProvider {
  id: string;
  label: string;
  requiresApiKey: boolean;
  isReady(): boolean;
  /** Short reason shown when not ready. */
  unavailableReason?(): string;
  generate(request: HarmonyRequest, onProgress?: (p: number) => void): { promise: Promise<HarmonyResult>; cancel: () => void };
}

export const localRulesProvider: HarmonyProvider = {
  id: 'local-rules',
  label: 'Built-in rules (no API key)',
  requiresApiKey: false,
  isReady: () => true,
  generate(request) {
    const job = runJob({ kind: 'harmony', request });
    return { promise: job.promise.then((r) => r.result), cancel: job.cancel };
  },
};

export interface ExternalAiConfig {
  endpoint: string;
  apiKey: string;
  model?: string;
}

let externalConfig: ExternalAiConfig | null = null;

/** Future settings screen calls this. Kept in memory only; never persisted. */
export function configureExternalAi(config: ExternalAiConfig | null) {
  externalConfig = config;
}

export const externalAiProvider: HarmonyProvider = {
  id: 'external-ai',
  label: 'External AI (API key)',
  requiresApiKey: true,
  isReady: () => false,
  unavailableReason: () =>
    externalConfig ? tr('The external AI connector is not implemented yet') : tr('Not connected: add an API key in a future settings panel'),
  generate() {
    return {
      promise: Promise.reject(new Error(externalAiProvider.unavailableReason!())),
      cancel: () => undefined,
    };
  },
};

export const HARMONY_PROVIDERS: HarmonyProvider[] = [localRulesProvider, externalAiProvider];
