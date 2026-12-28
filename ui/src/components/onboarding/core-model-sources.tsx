import type { ComponentType } from "react";
import { PAPERCLIP_RUNNER_ACPX_PROFILES } from "@paperclipai/adapter-utils";
import type { AiProvider } from "@paperclipai/shared";
import { listUIAdapters } from "@/adapters";
import { getAdapterDisplay, type AdapterDisplayInfo } from "@/adapters/adapter-display-registry";
import { isVisualAdapterChoice } from "@/adapters/metadata";
import type { AdapterInfo } from "@/api/adapters";
import type { CloudHarnessPolicy } from "@/lib/cloud-harness-policy";
import { CONNECT_SOURCE_NAMES } from "../AdapterLoginChrome";
import { isCoreProviderAdapter } from "../new-agent/agent-basics-config";
import {
  providerMetaForAdapter,
  type CoreProviderAdapterType,
  type ProviderAuthAdapterType,
} from "../provider-auth/ProviderAuthStep";
import { ModelSourceMark } from "./ModelSourceMark";
import type { ModelSource } from "./ModelSourceTiles";

export interface CoreModelSourceEntry extends AdapterDisplayInfo {
  type: CoreProviderAdapterType;
  provider: Extract<AiProvider, "anthropic" | "openai" | "xai" | "google">;
}

export interface OnboardingModelSourceEntry extends AdapterDisplayInfo {
  type: ProviderAuthAdapterType;
  provider?: Extract<AiProvider, "anthropic" | "openai" | "xai" | "google">;
}

export const CORE_MODEL_SOURCE_DEFAULT_NAMES: Record<
  CoreProviderAdapterType,
  (method: "subscription" | "api_key") => string
> = {
  claude_local: (method) =>
    method === "subscription" ? "Claude subscription" : "Anthropic API key",
  codex_local: (method) =>
    method === "subscription" ? "OpenAI subscription" : "OpenAI API key",
  grok_local: (method) =>
    method === "subscription" ? "Grok subscription" : "xAI API key",
  antigravity_runtime: (method) =>
    method === "subscription" ? "Google subscription" : "Gemini API key",
};

export function findLoadedNativeRunner(
  adapters: readonly AdapterInfo[] | undefined,
): AdapterInfo | undefined {
  return adapters?.find(
    (adapter) =>
      adapter.type === "paperclip_runner" &&
      adapter.loaded !== false &&
      !adapter.disabled &&
      adapter.supportedRunners?.length !== 0,
  );
}

export function getAntigravityAvailability(
  adapters: readonly AdapterInfo[] | undefined,
  options: {
    cloud: unknown;
    harnessPolicy: Pick<CloudHarnessPolicy, "isCloudRunnerProviderAllowed">;
    requireQualifiedOrCandidate?: boolean;
  },
) {
  const nativeRunner = findLoadedNativeRunner(adapters);
  const qualified = PAPERCLIP_RUNNER_ACPX_PROFILES.some(
    (profile) => profile.value === "antigravity" && profile.qualified,
  );
  const candidate = nativeRunner?.candidateHarnesses?.find(
    (entry) => entry.agent === "antigravity",
  );
  const runnerSupports =
    Boolean(nativeRunner) &&
    (!nativeRunner?.supportedAdapters ||
      nativeRunner.supportedAdapters.includes("antigravity_runtime"));
  const available =
    (!options.cloud || options.harnessPolicy.isCloudRunnerProviderAllowed("antigravity")) &&
    runnerSupports &&
    (options.requireQualifiedOrCandidate === false || qualified || Boolean(candidate));

  return {
    nativeRunner,
    qualified,
    candidate,
    available,
  };
}

/**
 * Shared Step 2 core model source resolver used by Onboarding, New Agent, and
 * the Connect-a-model host dialog so all three surfaces offer the exact same
 * available providers (Claude, OpenAI, Grok, Antigravity) under deployment and
 * runner policies.
 */
export interface ResolveCoreModelSourcesOptions {
  adapters?: readonly AdapterInfo[];
  cloud: unknown;
  harnessPolicy: Pick<
    CloudHarnessPolicy,
    "isCloudHarnessAllowed" | "isCloudRunnerProviderAllowed"
  >;
  disabledTypes?: ReadonlySet<string>;
  requireListedServerAdapter?: boolean;
  includeLocalAdapters?: boolean;
}

export function resolveCoreModelSources(
  options: ResolveCoreModelSourcesOptions & { includeLocalAdapters: true },
): OnboardingModelSourceEntry[];
export function resolveCoreModelSources(
  options: ResolveCoreModelSourcesOptions & { includeLocalAdapters?: false },
): CoreModelSourceEntry[];
export function resolveCoreModelSources(
  options: ResolveCoreModelSourcesOptions,
): Array<CoreModelSourceEntry | OnboardingModelSourceEntry> {
  const {
    adapters,
    cloud,
    harnessPolicy,
    disabledTypes,
    requireListedServerAdapter = false,
    includeLocalAdapters = false,
  } = options;
  const serverEnabledTypes = adapters
    ? new Set(adapters.filter((adapter) => !adapter.disabled).map((adapter) => adapter.type))
    : null;
  const serverDisabledTypes = adapters
    ? new Set(adapters.filter((adapter) => adapter.disabled).map((adapter) => adapter.type))
    : null;

  const isAdmittedAdapter = (
    type: string,
  ): type is ProviderAuthAdapterType => {
    if (type === "antigravity_runtime") return false;
    if (includeLocalAdapters && type === "hermes_local") return true;
    return isCoreProviderAdapter(type);
  };

  const listed: Array<CoreModelSourceEntry | OnboardingModelSourceEntry> = listUIAdapters()
    .filter((adapter): adapter is typeof adapter & { type: ProviderAuthAdapterType } => {
      if (!isAdmittedAdapter(adapter.type)) {
        return false;
      }
      if (!isVisualAdapterChoice(adapter.type)) return false;
      if (disabledTypes?.has(adapter.type)) return false;
      if (serverDisabledTypes?.has(adapter.type)) return false;
      if (requireListedServerAdapter && serverEnabledTypes && !serverEnabledTypes.has(adapter.type)) {
        return false;
      }
      if (cloud && !harnessPolicy.isCloudHarnessAllowed(adapter.type)) return false;
      return true;
    })
    .map((adapter) => ({
      ...getAdapterDisplay(adapter.type),
      type: adapter.type,
      provider: providerMetaForAdapter(adapter.type).aiProvider,
    }));

  if (getAntigravityAvailability(adapters, { cloud, harnessPolicy }).available) {
    listed.push({
      ...getAdapterDisplay("antigravity_runtime"),
      type: "antigravity_runtime",
      provider: providerMetaForAdapter("antigravity_runtime").aiProvider,
    });
  }

  return listed;
}

export function toCoreModelSourceTile(entry: {
  type: ProviderAuthAdapterType;
  label: string;
  icon: ComponentType<{ className?: string }>;
}): ModelSource {
  return {
    id: entry.type,
    label: CONNECT_SOURCE_NAMES[entry.type] ?? entry.label,
    icon: <ModelSourceMark type={entry.type} Fallback={entry.icon} />,
  };
}
