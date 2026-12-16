'use strict';
const fs = require('node:fs');
function dailyRefreshEligible({ recorded, saved, stateSaved, lockLost, seedOnly, violations, exitCode, blocked } = {}) {
  return stateSaved === true && !lockLost && !seedOnly && !blocked && !exitCode &&
    Array.isArray(violations) && violations.length === 0 &&
    Number.isFinite(recorded) && recorded > 0 && Number.isFinite(saved) && saved >= 0;
}
function hotRefreshEligible({ dryRun, outcome, evaluated, upserted, expired, swept } = {}) {
  return !dryRun && outcome === 'done' && evaluated === true &&
    (upserted > 0 || expired > 0 || swept === true);
}
function markRefresh(eligible, output = process.env.GITHUB_OUTPUT, append = fs.appendFileSync) {
  if (!eligible || !output) return false;
  try { append(output, 'public_cache_refresh=1\n'); return true; }
  catch (_) { console.warn('[public-cache] Could not write refresh output'); return false; }
}
module.exports = { dailyRefreshEligible, hotRefreshEligible, markRefresh };
