export const INCOMPLETE_SOURCE_NOTE = 'La source est partielle : certains fichiers, lignes ou résultats ne sont pas inclus. Relire toute cette sortie avec read_tool_result ne rend pas la source exhaustive. Pour un maximum, un total, un tri ou un comptage, calcule sur les fichiers entiers avec un petit script ciblé ; ne conclus pas à partir de cet échantillon.';

export function annotateCoverage(name, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result) || result.error || result.refused || result.not_executed) return result;
  const partial = result.source_incomplete === true ||
    (['find_files', 'search_text'].includes(name) && result.truncated === true) ||
    (name === 'read_file' && Number.isSafeInteger(result.lines) && (result.from > 1 || result.to < result.lines));
  return partial ? { ...result, source_incomplete: true, source_note: INCOMPLETE_SOURCE_NOTE } : result;
}

// This is a repair hint, not a claim that running any command proves a result.
export const asksForAggregate = text => /\b(?:maximum|minimum|moyenne|médiane|total|somme|combien|compter|count|average|median|largest|smallest)\b|plus\s+(?:longue?s?|grande?s?|petite?s?|élevée?s?|rapides?|lents?)/iu.test(text);
