import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import { asString } from "@paperclipai/adapter-utils/server-utils";
import { GatewayAddressRefusedError, gatewayFetch, type HermesGatewayNetwork } from "./network.js";
import {
  allowsInsecureRemoteHttp,
  isLoopbackHostname,
  isRemotePlainHttp,
  remotePlainHttpDeniedMessage,
} from "./transport-security.js";
import { resolveGatewayTarget } from "./target.js";
import {
  buildRunSelection,
  fetchGatewayModelOptionsCatalog,
} from "./model-options.js";

function summarizeStatus(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
  if (checks.some((check) => check.level === "error")) return "fail";
  if (checks.some((check) => check.level === "warn")) return "warn";
  return "pass";
}

const DEFAULT_HERMES_DASHBOARD_PORT = "9119";
const HERMES_DASHBOARD_API_PATHS = new Set(["", "/", "/chat"]);

function isDefaultDashboardApiEntry(url: URL): boolean {
  const normalizedPath = url.pathname.replace(/\/+$/, "") || "/";
  return url.port === DEFAULT_HERMES_DASHBOARD_PORT && HERMES_DASHBOARD_API_PATHS.has(normalizedPath);
}

function normalizeBaseUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (isDefaultDashboardApiEntry(url)) {
      url.pathname = "/api";
    }
    return url;
  } catch {
    return null;
  }
}

function apiUrl(baseUrl: URL, path: string): string {
  const base = baseUrl.toString().replace(/\/+$/, "");
  return `${base}${path}`;
}

function errorDetail(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error ? (err as { cause?: unknown }).cause : null;
  if (!cause || typeof cause !== "object") return message;

  const causeRecord = cause as { code?: unknown; message?: unknown };
  const causeMessage = typeof causeRecord.message === "string" ? causeRecord.message : "";
  const causeCode = typeof causeRecord.code === "string" ? causeRecord.code : "";
  if (!causeMessage || causeMessage === message) return causeCode ? `${message} (${causeCode})` : message;
  return causeCode ? `${message} (${causeCode}: ${causeMessage})` : `${message} (${causeMessage})`;
}

export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
  network?: HermesGatewayNetwork,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const apiBaseUrl = asString(ctx.config.apiBaseUrl ?? ctx.config.url, "").trim();
  const apiKey = asString(ctx.config.apiKey ?? ctx.config.token, "").trim();

  if (!apiBaseUrl) {
    checks.push({
      code: "hermes_gateway_api_base_url_missing",
      level: "error",
      message: "Hermes Gateway requires apiBaseUrl.",
      hint: "Enable Hermes API server and set apiBaseUrl, for example http://127.0.0.1:8642.",
    });
  }

  const target = apiBaseUrl ? resolveGatewayTarget(ctx.config) : null;
  const parsed = target && target.ok ? target.root : null;
  const mappedDefaultDashboardRoot = Boolean(
    target && target.ok && target.mappedDefaultDashboardRoot,
  );
  if (apiBaseUrl && target && !target.ok) {
    if (target.errorCode === "hermes_gateway_url_invalid") {
      checks.push({
        code: "hermes_gateway_api_base_url_invalid",
        level: "error",
        message: "apiBaseUrl must be an http:// or https:// URL.",
      });
    } else {
      checks.push({
        code: target.errorCode,
        level: "error",
        message: target.message,
      });
    }
  }

  if (!apiKey) {
    checks.push({
      code: "hermes_gateway_api_key_missing",
      level: "error",
      message: "Hermes Gateway requires apiKey.",
      hint: "Set Hermes API_SERVER_KEY and copy the same value into adapterConfig.apiKey.",
    });
  }

  if (parsed && mappedDefaultDashboardRoot) {
    checks.push({
      code: "hermes_gateway_dashboard_root_mapped",
      level: "info",
      message: `Default Hermes dashboard root mapped to API base ${parsed.toString()}.`,
      hint: "Hermes dashboard routes such as /chat are browser UI routes. Paperclip gateway calls use /api/health and /api/v1/runs.",
    });
  }

  if (parsed && isRemotePlainHttp(parsed) && !allowsInsecureRemoteHttp(ctx.config)) {
    checks.push({
      code: "hermes_gateway_plain_http_remote_denied",
      level: "error",
      message: remotePlainHttpDeniedMessage(parsed.hostname),
      hint: "Use https:// for remote Hermes gateways. Loopback http://localhost and http://127.0.0.1 remain allowed.",
    });
  } else if (parsed && isRemotePlainHttp(parsed)) {
    checks.push({
      code: "hermes_gateway_plain_http_remote_unsafe_allowed",
      level: "warn",
      message: "Unsafe dev escape hatch enabled for non-loopback HTTP Hermes traffic.",
      hint: "Remove the escape hatch and use HTTPS before using this gateway for real credentials.",
    });
  } else if (parsed?.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    checks.push({
      code: "hermes_gateway_loopback_http_allowed",
      level: "info",
      message: "Loopback HTTP Hermes gateway URL is allowed.",
    });
  }

  if (checks.some((check) => check.level === "error") || !target || !target.ok || !parsed || !apiKey) {
    return {
      adapterType: ctx.adapterType,
      status: summarizeStatus(checks),
      checks,
      testedAt: new Date().toISOString(),
    };
  }

  try {
    const healthUrl = target.url("/health");
    const response = await gatewayFetch(network)(healthUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(2_000),
    });
    checks.push({
      code: response.ok ? "hermes_gateway_health_ok" : "hermes_gateway_health_failed",
      level: response.ok ? "info" : "error",
      message: response.ok
        ? "Hermes Gateway health endpoint is reachable."
        : `Hermes Gateway health endpoint returned HTTP ${response.status}.`,
      hint: response.ok
        ? undefined
        : "Check apiBaseUrl, API_SERVER_KEY, and that the Hermes API server is reachable from Paperclip.",
    });
  } catch (err) {
    checks.push(err instanceof GatewayAddressRefusedError ? {
      code: "hermes_gateway_address_not_allowed",
      level: "error",
      message: err.message,
      hint: "Set apiBaseUrl to the gateway's public address.",
    } : {
      code: "hermes_gateway_health_unreachable",
      level: "error",
      message: "Could not reach Hermes Gateway health endpoint.",
      detail: errorDetail(err),
      hint: "Check apiBaseUrl and make sure the Hermes API server is running where Paperclip can reach it.",
    });
  }

  if (!checks.some((c) => c.level === "error")) {
    const catalogRes = await fetchGatewayModelOptionsCatalog({
      apiBaseUrl,
      profile: target.profile,
      authHeader: `Bearer ${apiKey}`,
      allowInsecureRemoteHttp: allowsInsecureRemoteHttp(ctx.config),
    });

    const sel = buildRunSelection(ctx.config, catalogRes.parsed?.catalog ?? null);
    if (catalogRes.failure && !catalogRes.parsed) {
      if (catalogRes.failure.reason === "unauthorized") {
        checks.push({
          code: "hermes_gateway_catalog_unauthorized",
          level: "error",
          message: "Hermes Gateway /api/model/options rejected the configured apiKey (HTTP 401/403).",
          hint: "Verify adapterConfig.apiKey matches the gateway's API_SERVER_KEY.",
        });
      } else if (
        catalogRes.failure.reason === "invalid_payload" ||
        catalogRes.failure.reason === "duplicate_slug"
      ) {
        checks.push({
          code: "hermes_gateway_catalog_invalid",
          level: "error",
          message: `Hermes Gateway /api/model/options returned an invalid catalog (${catalogRes.failure.reason}).`,
          hint: "Verify the Hermes gateway configuration and model options endpoint.",
        });
      } else if (!sel.ok) {
        checks.push({
          code: sel.errorCode,
          level: "error",
          message: `Hermes gateway provider validation failed (${sel.errorCode}${sel.provider ? `: ${sel.provider}` : ""}).`,
        });
      } else if (catalogRes.failure.reason === "network_error") {
        checks.push({
          code: "hermes_gateway_catalog_unreachable",
          level: "error",
          message: "Hermes Gateway /api/model/options could not be reached.",
          hint: "Check apiBaseUrl and ensure Hermes Gateway is running.",
        });
      } else if (catalogRes.failure.reason === "http_error") {
        checks.push({
          code: `hermes_gateway_catalog_http_${catalogRes.failure.status ?? "error"}`,
          level: "error",
          message: `Hermes Gateway /api/model/options returned HTTP ${catalogRes.failure.status}.`,
        });
      }
    } else if (!sel.ok) {
      checks.push({
        code: sel.errorCode,
        level: "error",
        message: `Hermes gateway provider validation failed (${sel.errorCode}${sel.provider ? `: ${sel.provider}` : ""}).`,
      });
    } else {
      for (const w of sel.warnings) {
        checks.push({
          code: w,
          level: "warn",
          message: `Hermes gateway model warning: ${w}`,
        });
      }
    }
  }

  return {
    adapterType: ctx.adapterType,
    status: summarizeStatus(checks),
    checks,
    testedAt: new Date().toISOString(),
  };
}
