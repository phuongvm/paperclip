import type { AdapterModel } from "../../api/agents";

export function selectionFromOption(option: AdapterModel): {
  provider: string;
  model: string;
} {
  const provider = option.providerId ? option.providerId.trim().toLowerCase() : "auto";
  const model =
    typeof option.rawModelId === "string" && option.rawModelId.length > 0
      ? option.rawModelId
      : option.label || option.id;
  return { provider, model };
}

export function composeHermesOptionId(
  selection: { provider?: string | null; model?: string | null },
  models: AdapterModel[],
): string {
  const rawModel = typeof selection.model === "string" ? selection.model.trim() : "";
  if (!rawModel || rawModel.toLowerCase() === "auto") return "";
  const rawProvider =
    typeof selection.provider === "string" ? selection.provider.trim().toLowerCase() : "";
  if (rawProvider && rawProvider !== "auto") {
    const exact = models.find(
      (m) =>
        (m.providerId ?? "").trim().toLowerCase() === rawProvider &&
        (m.rawModelId ?? m.label) === rawModel,
    );
    return exact ? exact.id : rawModel;
  }
  const matches = models.filter((m) => (m.rawModelId ?? m.label) === rawModel);
  if (matches.length === 1) {
    return matches[0]!.id;
  }
  return rawModel;
}

export function resolveHermesModelDropdownChange(
  selectedId: string,
  models: AdapterModel[],
  currentProvider?: string | null,
): { provider?: string; model: string; matchedOption: boolean } {
  const trimmed = selectedId.trim();
  const normalizedCurrent =
    typeof currentProvider === "string" && currentProvider.trim().length > 0
      ? currentProvider.trim().toLowerCase()
      : undefined;
  if (!trimmed) {
    return { provider: normalizedCurrent, model: "", matchedOption: false };
  }
  const matched = models.find((m) => m.id === trimmed);
  if (matched && (matched.providerId || matched.rawModelId)) {
    const decoded = selectionFromOption(matched);
    return { provider: decoded.provider, model: decoded.model, matchedOption: true };
  }
  return {
    provider: normalizedCurrent,
    model: trimmed,
    matchedOption: false,
  };
}
