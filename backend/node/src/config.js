'use strict';
/**
 * Runtime-tunable controller configuration.
 *
 * Every value has hard safety bounds. The dashboard (admin role) can change
 * values through PUT /config, but it can never push the controller outside
 * these limits (for example a yellow interval shorter than 3 s).
 */
const fs = require('fs');

const DEFAULTS = Object.freeze({
  signal: {
    yellowSeconds: 3,
    allRedSeconds: 2,
    minGreenSeconds: 8,
    maxGreenSeconds: 35,
    baseGreenSeconds: 10,
    secondsPerVehicle: 2,
    extendSeconds: 3,
    gapOutSeconds: 4,
    fixedGreenSeconds: 20,
    maxRedSeconds: 75,
    degradedAssumedDemand: 5,
    weightVehicle: 2,
    weightWait: 1.5,
    weightPedestrian: 1,
  },
  pedestrian: { enabled: true, walkSeconds: 10, cooldownSeconds: 20 },
  emergency: {
    visionMode: 'confirm', // auto | confirm | off
    maxSeconds: 90,
    clearSeconds: 5,
    operatorHoldSeconds: 30,
    confirmTimeoutSeconds: 20,
    minConfidence: 0.5,
  },
  system: { sensorTimeoutMs: 8000, laneTimeoutMs: 5000, autoRecoverSeconds: 15, startupGraceSeconds: 20 },
  congestion: { moderate: 5, high: 10, severe: 16 },
});

// [min, max] for numbers, array of allowed values for enums, 'bool' for booleans.
const RULES = {
  signal: {
    yellowSeconds: [3, 6], allRedSeconds: [1, 10], minGreenSeconds: [5, 30],
    maxGreenSeconds: [10, 120], baseGreenSeconds: [5, 40], secondsPerVehicle: [0, 5],
    extendSeconds: [1, 10], gapOutSeconds: [2, 15], fixedGreenSeconds: [8, 90],
    maxRedSeconds: [30, 240], degradedAssumedDemand: [0, 20],
    weightVehicle: [0, 10], weightWait: [0, 10], weightPedestrian: [0, 10],
  },
  pedestrian: { enabled: 'bool', walkSeconds: [5, 30], cooldownSeconds: [0, 120] },
  emergency: {
    visionMode: ['auto', 'confirm', 'off'], maxSeconds: [10, 180], clearSeconds: [2, 30],
    operatorHoldSeconds: [5, 180], confirmTimeoutSeconds: [5, 120], minConfidence: [0.2, 0.99],
  },
  system: { sensorTimeoutMs: [2000, 60000], laneTimeoutMs: [2000, 60000], autoRecoverSeconds: [5, 300], startupGraceSeconds: [0, 120] },
  congestion: { moderate: [1, 100], high: [2, 100], severe: [3, 200] },
};

const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * Merge `patch` into `base` after validating it.
 * Returns { ok, errors, config }. Never throws; never mutates `base`.
 */
function applyPatch(base, patch) {
  const errors = [];
  const next = clone(base);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: ['Body must be a JSON object'], config: base };
  }
  for (const [group, values] of Object.entries(patch)) {
    if (!RULES[group]) { errors.push(`Unknown section "${group}"`); continue; }
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      errors.push(`Section "${group}" must be an object`); continue;
    }
    for (const [key, value] of Object.entries(values)) {
      const rule = RULES[group][key];
      const label = `${group}.${key}`;
      if (rule === undefined) { errors.push(`Unknown setting "${label}"`); continue; }
      if (rule === 'bool') {
        if (typeof value !== 'boolean') errors.push(`${label} must be true or false`);
        else next[group][key] = value;
      } else if (Array.isArray(rule) && typeof rule[0] === 'string') {
        if (!rule.includes(value)) errors.push(`${label} must be one of: ${rule.join(', ')}`);
        else next[group][key] = value;
      } else {
        const n = Number(value);
        if (typeof value === 'boolean' || value === null || value === '' || !Number.isFinite(n)) errors.push(`${label} must be a number`);
        else if (n < rule[0] || n > rule[1]) errors.push(`${label} must be between ${rule[0]} and ${rule[1]}`);
        else next[group][key] = n;
      }
    }
  }
  const s = next.signal;
  if (s.maxGreenSeconds < s.minGreenSeconds) errors.push('signal.maxGreenSeconds must be >= minGreenSeconds');
  if (s.fixedGreenSeconds < s.minGreenSeconds) errors.push('signal.fixedGreenSeconds must be >= minGreenSeconds');
  if (s.baseGreenSeconds > s.maxGreenSeconds) errors.push('signal.baseGreenSeconds must be <= maxGreenSeconds');
  const c = next.congestion;
  if (!(c.moderate < c.high && c.high < c.severe)) errors.push('congestion thresholds must satisfy moderate < high < severe');
  return errors.length ? { ok: false, errors, config: base } : { ok: true, errors: [], config: next };
}

function loadConfig(file, env = process.env) {
  let config = clone(DEFAULTS);
  try {
    if (file && fs.existsSync(file)) {
      const res = applyPatch(config, JSON.parse(fs.readFileSync(file, 'utf8')));
      if (res.ok) config = res.config;
      else console.warn('Ignoring invalid saved config:', res.errors.join('; '));
    }
  } catch (err) { console.warn('Could not read saved config:', err.message); }
  const mode = (env.EMERGENCY_VISION_MODE || '').toLowerCase();
  if (RULES.emergency.visionMode.includes(mode)) config.emergency.visionMode = mode;
  return config;
}

function saveConfig(file, config) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = { DEFAULTS, RULES, applyPatch, loadConfig, saveConfig, clone };
