'use strict'

// Mirror Herdr's model-level efforts. The catalogue's default_reasoning_level
// can differ from the user's config, so let the selected CLI handle Default.
function codexModels(cache) {
  const models = []
  const seen = new Set()
  for (const entry of cache.models) {
    const id = entry?.slug
    if (entry?.visibility !== 'list' || typeof id !== 'string' ||
        !/^[a-zA-Z0-9_.-]+$/.test(id) || seen.has(id)) continue
    seen.add(id)
    const label = typeof entry.display_name === 'string' && entry.display_name || id
    const model = {id, label}
    const levels = entry.supported_reasoning_levels
    if (Array.isArray(levels)) {
      const efforts = new Set()
      for (const level of levels) {
        const value = typeof level === 'string' ? level : level?.effort
        if (typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value)) efforts.add(value)
      }
      // Empty means no selector. Missing metadata uses the server fallback.
      if (efforts.size || !levels.length) model.efforts = [...efforts]
    }
    models.push(model)
  }
  return models
}

module.exports = {codexModels}
