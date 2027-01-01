import {priceBasisCurrent} from '../prototype/price-basis.js';

const MiB = 1024 * 1024;
const maxEntries = 256;
const sweepMs = 5000;

// Current refresh preferences can shorten a quote's life. Use the longest
// valid interval for idle cleanup in case the user changes that preference.
function maxTtl(source, historical) {
  if (source === 'yahoo') return 60000;
  if (source === 'eastmoney') return historical ? 300000 : 30000;
  return 1000;
}
function ttl(source, historical, refresh) {
  const longest = maxTtl(source, historical);
  if (longest !== 1000 || !Number.isFinite(refresh) || refresh === 30 || refresh <= 0) return longest;
  return Math.min(longest, Math.max(500, Math.floor(refresh * 800)));
}

// validateBars normalizes OHLCV to these six fields. Keep all 64 bits,
// including fractional price/volume. NaN is reserved for absent volume.
// Retain nonstandard rows unchanged rather than dropping extensions.
const fields = ['time','open','high','low','close','volume'];
function pack(value) {
  const {bars} = value;
  if (bars.length < 64) return value;
  const data = new Float64Array(bars.length * fields.length);
  let offset = 0;
  for (const row of bars) {
    if (Object.keys(row).length !== fields.length) return value;
    for (const name of fields) {
      const item = row[name];
      if (name === 'volume' && item === null) data[offset++] = NaN;
      else if (Number.isFinite(item)) data[offset++] = item;
      else return value;
    }
  }
  return {...value,bars:data};
}

function copyResponse(value) {
  if (!(value.bars instanceof Float64Array)) return structuredClone(value);
  const data = value.bars;
  const out = structuredClone({...value,bars:null});
  out.bars = new Array(data.length / fields.length);
  for (let k=0, i=0; k<data.length; k+=fields.length) {
    const volume = data[k+5];
    out.bars[i++] = {time:data[k],open:data[k+1],high:data[k+2],low:data[k+3],
      close:data[k+4],volume:Number.isNaN(volume) ? null : volume};
  }
  return out;
}

// Estimate retained data, never stringify the entire bars array.
// Bound work on unusual provider metadata. An unmeasurable entry is served
// normally, but omitted from the size-limited cache.
export function estimateBarBytes(key, value) {
  const barBytes = value.bars instanceof Float64Array ? value.bars.byteLength : value.bars.length * 208;
  let bytes = 1024 + key.length * 2 + barBytes;
  let objects = 0, visited = 0;
  function add(item, depth) {
    if (typeof item === 'string') { bytes += 2 * item.length; return; }
    if (item == null || typeof item !== 'object') { bytes += 8; return; }
    if (depth > 12 || ++objects > 2048) throw RangeError();
    if (ArrayBuffer.isView(item)) { bytes += item.buffer.byteLength; return; }
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype &&
        Object.getPrototypeOf(item) !== null) throw TypeError();
    bytes += 48;
    for (const field in item) {
      if (!Object.hasOwn(item, field) || (depth === 0 && field === 'bars')) continue;
      if (++visited > 8192) throw RangeError();
      bytes += 16 + field.length * 2;
      add(item[field], depth + 1);
    }
  }
  try { add(value, 0); } catch { return Infinity; }
  return bytes;
}

export function createBarCache({
  refreshSeconds = () => 30,
  sweep = process.env.GUANLAN_MARKET_SWEEP !== '0',
  mode = process.env.GUANLAN_MARKET_BUDGET || 'enforce',
  budgetMiB = Number(process.env.GUANLAN_MARKET_CACHE_MIB || 16),
} = {}) {
  if (!['off','observe','enforce'].includes(mode)) mode = 'enforce';
  const limit = ([8,12,16].includes(budgetMiB) ? budgetMiB : 16) * MiB;
  const target = limit * 0.75;
  const entries = new Map();
  // In observe mode this index is a shadow LRU. Never retain a second payload.
  const weights = new Map();
  let bytes = 0, timer = null;
  const counters = {hits:0, misses:0, expired:0, evictions:0, bypassed:0, shadowMisses:0};

  function untrack(key) {
    const size = weights.get(key);
    if (size !== undefined) { weights.delete(key); bytes -= size; }
  }
  function drop(key) {
    untrack(key);
    entries.delete(key);
  }
  function schedule() {
    if (timer !== null && !entries.size) {
      clearInterval(timer);
      timer = null;
    } else if (sweep && timer === null && entries.size) {
      timer = setInterval(prune, sweepMs);
      timer.unref?.();
    }
  }
  function fresh(entry, now, duration, checked) {
    if (now - entry.savedAt >= duration) return false;
    const basis = entry.value.source.priceBasis;
    if (!basis?.checkedDate) return false;
    // All entries in a sweep share a timestamp. Avoid hundreds of identical
    // timezone conversions per insertion when the cache is full.
    const previous = checked?.get(basis.timezone);
    if (previous && previous.date === basis.checkedDate) return previous.valid;
    try {
      const valid = priceBasisCurrent(basis, now / 1000);
      checked?.set(basis.timezone,{date:basis.checkedDate,valid});
      return valid;
    }
    catch { return false; }
  }
  function prune() {
    const now = Date.now();
    const checked = new Map();
    for (const [key,entry] of entries) {
      if (fresh(entry,now,maxTtl(entry.value.source.id,entry.historical),checked)) continue;
      drop(key);
      counters.expired++;
    }
    schedule();
  }
  function get(key) {
    const entry = entries.get(key);
    if (!entry || !fresh(entry,Date.now(),ttl(entry.value.source.id,entry.historical,Number(refreshSeconds())))) {
      counters.misses++;
      return undefined;
    }
    counters.hits++;
    const weight = weights.get(key);
    if (weight !== undefined) {
      weights.delete(key);
      weights.set(key,weight);
    } else if (mode === 'observe') counters.shadowMisses++;
    return copyResponse(entry.value);
  }
  function evictOldest() {
    const oldest = weights.keys().next().value;
    untrack(oldest);
    if (mode === 'enforce') entries.delete(oldest);
    counters.evictions++;
  }
  function set(key, value, historical) {
    // A successful forced refresh supersedes any older response, including
    // when its replacement is too large for the budget.
    untrack(key);
    if (sweep && !entries.has(key) && entries.size >= maxEntries) prune();
    if (mode !== 'off') {
      const packed = pack(value);
      const weight = estimateBarBytes(key,packed);
      if (weight > limit) {
        counters.bypassed++;
        if (mode === 'enforce') { drop(key); schedule(); return; }
      } else {
        if (bytes + weight > limit) {
          if (sweep) prune();
          if (bytes + weight > limit) {
            while (weights.size && bytes + weight > target) evictOldest();
          }
        }
        while (weights.size >= maxEntries) evictOldest();
        weights.set(key,weight);
        bytes += weight;
        if (mode === 'enforce') value = packed;
      }
    }
    entries.set(key,{value,savedAt:Date.now(),historical});
    if (entries.size > maxEntries) drop(entries.keys().next().value);
    schedule();
  }
  function clear() {
    entries.clear();
    weights.clear();
    bytes = 0;
    schedule();
  }
  function stats() {
    return {...counters,mode,limit,bytes,size:entries.size,tracked:weights.size,scheduled:timer!==null};
  }
  return {get,set,clear,stats};
}
