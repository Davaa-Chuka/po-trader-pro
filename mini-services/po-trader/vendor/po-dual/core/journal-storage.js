import { utf8ByteLength } from "./data-quality.js";
const STORAGE_KEY = "po-dual-engine-analyzer:confirmed-journal:v1";
const VALID_OUTCOMES = new Set(["WIN", "LOSS", "DRAW"]);
// RegExp#test coerces arrays/objects to strings. A one-element array
// containing the exact same hash must not acquire a second prediction key.
const validInputHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const REPLAY_INTERVALS = new Map([["1M", 60000], ["2M", 120000], ["5M", 300000]]);

export function isStaleReplaySnapshot(snapshot) {
  const interval = REPLAY_INTERVALS.get(snapshot?.timeframe);
  return interval !== undefined && Number.isSafeInteger(snapshot.asOf) &&
    Number.isSafeInteger(snapshot.lastClosedAt) && snapshot.lastClosedAt > 0 &&
    snapshot.asOf - snapshot.lastClosedAt >= interval;
}

// A dated numeric simulation describes the first next-close target
// following its frozen prefix (the legacy numeric C2, screenshot C1).
// A manual label before that close cannot describe a completed candle.
// Preserve old imported rows in storage; use this only when consuming
// chart-bound evidence or adding a new timed outcome.
export function snapshotOutcomeTimeFault(snapshot, confirmedAt) {
  if (!snapshot || (snapshot.asOf === undefined && snapshot.lastClosedAt === undefined)) return null;
  const interval = REPLAY_INTERVALS.get(snapshot.timeframe);
  if (!interval || !Number.isSafeInteger(snapshot.lastClosedAt) || snapshot.lastClosedAt <= 0 ||
      snapshot.lastClosedAt % interval !== 0 || !Number.isSafeInteger(snapshot.asOf)) return "INVALID_OUTCOME_TARGET";
  const close = snapshot.lastClosedAt + interval;
  if (!Number.isSafeInteger(close) || snapshot.asOf < snapshot.lastClosedAt ||
      snapshot.asOf >= close) return "INVALID_OUTCOME_TARGET";
  if (!Number.isSafeInteger(confirmedAt) || confirmedAt < close) return "OUTCOME_NOT_YET_CLOSED";
  return null;
}

// Derive archive status from the stored receipt, not a new mutable
// marker. Old journal rows and exports keep their original bytes.
// A local wall-clock string has no portable instant. A dated receipt
// imported on another phone must not acquire or lose a settled outcome
// merely because that phone has a different timezone.
function ambiguousDatedConfirmation(snapshot, confirmedAt) {
  if (!snapshot || (snapshot.asOf === undefined && snapshot.lastClosedAt === undefined)) return false;
  const match=/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(confirmedAt);
  if (!match) return true;
  // Date.parse can silently roll February 29 (nonleap year), April 31,
  // etc. into the following month. The resulting instant is not evidence
  // of the calendar day actually supplied by the archived confirmation.
  const [year,month,day]=match.slice(1,4).map(Number);
  const leap=year%4===0 && (year%100!==0 || year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  return !(month>=1&&month<=12&&day>=1&&day<=days[month-1]);
}
export function journalChronologyArchiveReason(entry) {
  if (ambiguousDatedConfirmation(entry?.signal?.snapshot, entry?.confirmedAt))
    return "AMBIGUOUS_CONFIRMATION_TIME";
  return snapshotOutcomeTimeFault(entry?.signal?.snapshot, Date.parse(entry?.confirmedAt));
}

function normalizeSnapshot(snapshot, confirmedAt) {
  if (snapshot?.version !== "offline-ohlc-v1" ||
      !["pair", "timeframe"].every(key => typeof snapshot[key] === "string" && snapshot[key].trim()) ||
      !validInputHash(snapshot.inputSha256) ||
      !Number.isSafeInteger(snapshot.predictedAt) || snapshot.predictedAt <= 0 ||
      (!ambiguousDatedConfirmation(snapshot, confirmedAt) && snapshot.predictedAt >= Date.parse(confirmedAt)) ||
      !Array.isArray(snapshot.auxiliaryDirections) || snapshot.auxiliaryDirections.length !== 6 ||
      !Array.from(snapshot.auxiliaryDirections).every(direction => ["BUY", "SELL", "NEUTRAL"].includes(direction))) return null;
  const timed = snapshot.asOf !== undefined || snapshot.lastClosedAt !== undefined;
  if (timed && (!Number.isSafeInteger(snapshot.asOf) || !Number.isSafeInteger(snapshot.lastClosedAt) ||
      snapshot.lastClosedAt <= 0 || snapshot.lastClosedAt > snapshot.asOf || snapshot.asOf > snapshot.predictedAt)) return null;
  return {
    ...(timed ? { asOf: snapshot.asOf, lastClosedAt: snapshot.lastClosedAt } : {}),
    version: snapshot.version, pair: snapshot.pair, timeframe: snapshot.timeframe,
    predictedAt: snapshot.predictedAt, inputSha256: snapshot.inputSha256,
    auxiliaryDirections: [...snapshot.auxiliaryDirections]
  };
}

export function journalPredictionKey(signal) {
  const snapshot = signal?.snapshot;
  if (!snapshot || !validInputHash(snapshot.inputSha256)) return null;
  const key = [snapshot.version, snapshot.pair, snapshot.timeframe, snapshot.inputSha256];
  // Keep pre-fix stale outcomes in storage, but do not let them occupy the
  // same deduplication slot as the corresponding complete observation.
  if (isStaleReplaySnapshot(snapshot)) key.push("stale-replay", snapshot.asOf, snapshot.lastClosedAt);
  return JSON.stringify(key);
}

// An old prematurely confirmed outcome has no settlement evidence. Keep
// its own conflict/deduplication rules, but do not let it occupy the valid
// later outcome's slot. This is a read-time key, not a migration or rewrite.
// Other malformed/stale target handling retains its previous rules.
function journalMergePredictionKey(entry) {
  const key = journalPredictionKey(entry.signal);
  const reason = journalChronologyArchiveReason(entry);
  return key && reason === "OUTCOME_NOT_YET_CLOSED"
    ? JSON.stringify([key, "premature-outcome-archive"])
    : key && reason === "AMBIGUOUS_CONFIRMATION_TIME"
      ? JSON.stringify([key, "ambiguous-confirmation-archive"]) : key;
}

// A hash and final decision are not the complete recorded Engine result.
// Prior receipts or imported backups may disagree on the model evidence even
// when both say WIN. Compare canonical normalized fields, not retry times.
export function journalEngineReceiptKey(signal) {
  return JSON.stringify([signal?.source ?? null, signal?.validOhlcCount,
    signal?.engine1 ?? null, signal?.engine2 ?? null, signal?.snapshot?.auxiliaryDirections]);
}

export function normalizeJournal(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(item =>
    item && typeof item === "object" &&
    VALID_OUTCOMES.has(item.outcome) &&
    typeof item.confirmedAt === "string" &&
    Number.isFinite(Date.parse(item.confirmedAt))
  ).map(item => {
    const entry = { outcome: item.outcome, confirmedAt: item.confirmedAt };
    if (item.signal && typeof item.signal === "object" &&
        ["BUY", "SELL", "NO TRADE"].includes(item.signal.decision) &&
        Number.isInteger(item.signal.validOhlcCount) && item.signal.validOhlcCount >= 0) {
      const snapshot = normalizeSnapshot(item.signal.snapshot, item.confirmedAt);
      // In a dated receipt, a supplied malformed primary vote is evidence
      // of an inconsistent execution, NOT an absent legacy field. Preserve
      // the supplied value in the normalized archival view so repeated
      // read/restore and chart-bound A7 conflict checks cannot turn it into
      // a compatible null. Untimed legacy normalization stays unchanged.
      const dated = snapshot && snapshot.lastClosedAt !== undefined;
      const primary = value => dated && value != null ? value :
        ["BUY", "SELL", "NO TRADE"].includes(value) ? value : null;
      entry.signal = {
        ...(snapshot ? { snapshot } : {}),
        decision: item.signal.decision,
        ...(item.signal.source === "offline_simulation" ? { source: item.signal.source } : {}),
        validOhlcCount: item.signal.validOhlcCount,
        engine1: primary(item.signal.engine1),
        engine2: primary(item.signal.engine2)
      };
    }
    return entry;
  });
}

function validateJournalEntries(entries) {
  if (!Array.isArray(entries)) throw new TypeError("Unsupported journal backup.");
  const normalized = normalizeJournal(entries);
  if (normalized.length !== entries.length ||
      entries.some((entry, index) => (entry.signal != null && !normalized[index].signal) ||
        (entry.signal?.snapshot != null && !normalized[index].signal?.snapshot))) {
    throw new TypeError("Journal contains invalid entries.");
  }
  return normalized;
}

export function loadJournal(storage, { strict = false } = {}) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw == null) return [];
    const entries = JSON.parse(raw);
    return strict ? validateJournalEntries(entries) : normalizeJournal(entries);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export function saveJournal(storage, journal) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(normalizeJournal(journal)));
    return true;
  } catch {
    return false;
  }
}

function mergeJournalBackup(json, existing, now, existingRaw = JSON.stringify(existing)) {
  const backup = JSON.parse(json);
  const entries = Array.isArray(backup) ? backup :
    backup?.schema === "po-learning-journal-v1" ? backup.entries : null;
  const normalized = validateJournalEntries(entries);
  const addedOutcomes = { WIN: 0, LOSS: 0, DRAW: 0 };
  let addedOfflineSimulation = 0, addedChronologyArchive = 0;
  if (!Number.isSafeInteger(now) || now <= 0 || normalized.some(entry => journalChronologyArchiveReason(entry) !== "AMBIGUOUS_CONFIRMATION_TIME" && Date.parse(entry.confirmedAt) > now)) {
    throw new RangeError("Journal confirmations must be dated on or before import time.");
  }
  // Existing history is not disposable input. Do not silently normalize
  // invalid saved rows away or resolve conflicting outcomes by last-write wins.
  const merged = validateJournalEntries(existing);
  if (merged.some(entry => journalChronologyArchiveReason(entry) !== "AMBIGUOUS_CONFIRMATION_TIME" && Date.parse(entry.confirmedAt) > now)) {
    throw new RangeError("Existing journal confirmations must be dated on or before import time.");
  }
  const sourceRows = rawJournalRows(json);
  const savedRows = rawJournalRows(existingRaw);
  if (sourceRows.length !== normalized.length || savedRows.length !== merged.length)
    throw new TypeError("Journal row count mismatch.");
  // For legacy outcomes without a stable prediction key, unknown extension
  // fields can distinguish records. Do not collapse them by normalized view.
  const rowKey = (entry, raw) => JSON.stringify([entry, rawUnknownFingerprint(raw)]);
  const seen = new Set(merged.map((entry,i) => rowKey(entry,savedRows[i])));
  const predictions = new Map();
  // The hash-based key prevents one input from counting twice; it does
  // not prove two labels refer to the same dated settlement. Match the
  // next-close target separately, without treating a retry time as a
  // new target. A legacy untimed row cannot prove a dated target either.
  const targetOf = entry => entry.signal?.snapshot?.lastClosedAt ?? null;
  for (const [i,entry] of merged.entries()) {
    const prediction = journalMergePredictionKey(entry);
    if (!prediction) continue;
    if (predictions.has(prediction) && predictions.get(prediction).outcome !== entry.outcome) {
      throw new Error("Conflicting outcomes for one offline input in existing journal.");
    }
    const old = predictions.get(prediction);
    if (old && old.decision !== entry.signal.decision) {
      throw new Error("Conflicting decisions for one offline input in existing journal.");
    }
    if (old && old.target !== targetOf(entry)) {
      throw new Error("Conflicting targets for one offline input in existing journal.");
    }
    if (old && old.engineReceipt !== journalEngineReceiptKey(entry.signal)) {
      throw new Error("Conflicting engine receipts for one offline input in existing journal.");
    }
    const extensions = rawUnknownFingerprint(savedRows[i]);
    if (!old) predictions.set(prediction,{outcome:entry.outcome,decision:entry.signal.decision,target:targetOf(entry),engineReceipt:journalEngineReceiptKey(entry.signal),extensions:new Set()});
    predictions.get(prediction).extensions.add(extensions);
  }
  const addedIndices = [];
  for (const [index, entry] of normalized.entries()) {
    const prediction = journalMergePredictionKey(entry);
    if (prediction && predictions.has(prediction)) {
      if (predictions.get(prediction).outcome !== entry.outcome) throw new Error("Conflicting outcomes for one offline input.");
      // The outcome label alone is not enough: WIN for BUY and WIN for SELL
      // describe opposite predictions. Neither may silently disappear on restore.
      if (predictions.get(prediction).decision !== entry.signal.decision) throw new Error("Conflicting decisions for one offline input.");
      if (predictions.get(prediction).target !== targetOf(entry)) throw new Error("Conflicting targets for one offline input.");
      if (predictions.get(prediction).engineReceipt !== journalEngineReceiptKey(entry.signal))
        throw new Error("Conflicting engine receipts for one offline input.");
      // Stable prediction identity still deduplicates labels. If the incoming
      // backup carries new extension data, fail closed rather than discard it
      // or manufacture another distinct prediction.
      const extensions = rawUnknownFingerprint(sourceRows[index]);
      if (extensions !== "[]" && !predictions.get(prediction).extensions.has(extensions))
        throw new Error("Conflicting extension data for one offline input.");
      continue;
    }
    if (prediction) predictions.set(prediction, {outcome:entry.outcome,decision:entry.signal.decision,target:targetOf(entry),engineReceipt:journalEngineReceiptKey(entry.signal),extensions:new Set([rawUnknownFingerprint(sourceRows[index])])});
    const key = rowKey(entry,sourceRows[index]);
    if (!seen.has(key)) {
      merged.push(entry);
      addedIndices.push(index);
      seen.add(key);
      if (journalChronologyArchiveReason(entry)) addedChronologyArchive++;
      else addedOutcomes[entry.outcome]++;
      if (entry.signal?.source === "offline_simulation") addedOfflineSimulation++;
    }
  }
  return {
    merged,
    addedIndices,
    preview: {
      format: Array.isArray(backup) ? "previous_confirmed_array" : "po-learning-journal-v1",
      fileEntries: normalized.length,
      addedEntries: merged.length - existing.length,
      addedOutcomes,
      ...(addedChronologyArchive ? {addedChronologyArchive} : {}),
      addedOfflineSimulation
    }
  };
}

export function importJournalBackup(json, existing, now = Date.now()) {
  return mergeJournalBackup(json, existing, now).merged
    .sort((a, b) => Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt));
}

/** Read-only projection of the merge. Chronologically invalid archived
 * rows are counted separately from supplied outcome labels, neither is
 * independent evidence or a forecast of signal accuracy. */
export function previewJournalBackup(json, existing, now = Date.now()) {
  return mergeJournalBackup(json, existing, now).preview;
}

// The backup was already parsed and validated. Locate row lexemes without
// another numeric conversion, including unknown future fields. JSON.parse
// resolves duplicate top-level keys to their last value; match that behavior.
// Parse only JSON already validated by JSON.parse. Keep numeric lexemes exact
// (including unsafe integers) and canonicalize object order/string escaping.
// Last duplicate keys follow JSON.parse semantics.
function rawUnknownFingerprint(raw) {
  let i=0;
  const ws=()=>{while(/\s/.test(raw[i]??"")) i++;};
  const string=()=>{const start=i++;while(i<raw.length){if(raw[i]==="\\"){i+=2;continue;}if(raw[i++]==='"')return JSON.parse(raw.slice(start,i));}throw new TypeError("Invalid JSON");};
  function value(){
    ws(); const ch=raw[i];
    if(ch==='"') return ["S",string()];
    if(ch==='{' || ch==='['){
      i++;ws(); const object=ch==='{',end=object?'}':']', items=object?new Map():[];
      while(raw[i]!==end){
        if(object){ws();const key=string();ws();i++;items.set(key,value());}
        else items.push(value());
        ws();if(raw[i]===',')i++;ws();
      }
      i++;
      return object?["O",items]:["A",items];
    }
    const start=i;
    while(i<raw.length&&!/[\s,\]}]/.test(raw[i]))i++;
    const token=raw.slice(start,i);
    // Compare decimal values exactly without IEEE-754 rounding or expanding
    // a huge exponent. Retain original bytes in storage, not this identity.
    const m=/^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(token);
    if(!m)return ["P",token];
    const fraction=m[3]??"", digits=(m[2]+fraction).replace(/^0+/,"");
    if(!digits)return ["N","0","0"];
    const significant=digits.replace(/0+$/,"");
    const exponent=BigInt(m[4]??0)-BigInt(fraction.length)+BigInt(digits.length-significant.length);
    return ["N",m[1]+significant,String(exponent)];
  }
  const root=value(), extra=[];
  // The numeric node includes both significant digits and its exact power
  // of ten. Dropping the exponent aliases 1e1/1e2 or 1e309/1e310 and
  // can silently deduplicate distinct archived extension data.
  const canonical=([type,v,exponent])=>type==="O"?[type,[...v.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])]:type==="A"?[type,v.map(canonical)]:type==="N"?[type,v,exponent]:[type,v];
  const scan=(node,allowed,path)=>{
    if(node?.[0]!=="O")return;
    for(const [key,v] of node[1]) {
      if(!allowed.includes(key)) extra.push([JSON.stringify([...path,key]),canonical(v)]);
      else if(key==="signal"&&path.length===0) scan(v,["decision","source","validOhlcCount","engine1","engine2","snapshot"],["signal"]);
      else if(key==="snapshot"&&path.length===1) scan(v,["version","pair","timeframe","predictedAt","inputSha256","auxiliaryDirections","asOf","lastClosedAt"],["signal","snapshot"]);
    }
  };
  scan(root,["outcome","confirmedAt","signal"],[]);
  return JSON.stringify(extra.sort(([a],[b])=>a<b?-1:a>b?1:0));
}

function rawJournalRows(json) {
  const skip = at => { while (/\s/.test(json[at] ?? "")) at++; return at; };
  const endOf = start => {
    if (json[start] === '"') {
      let at = start + 1;
      while (at < json.length) {
        if (json[at] === '\\') { at += 2; continue; }
        if (json[at++] === '"') return at;
      }
    } else if (json[start] === '[' || json[start] === '{') {
      let depth = 0;
      for (let at = start; at < json.length; at++) {
        const ch = json[at];
        if (ch === '"') { at = endOf(at) - 1; continue; }
        if (ch === '[' || ch === '{') depth++;
        else if ((ch === ']' || ch === '}') && --depth === 0) return at + 1;
      }
    } else {
      let at = start;
      while (at < json.length && !/[\s,\]}]/.test(json[at])) at++;
      return at;
    }
    throw new TypeError("Invalid journal backup.");
  };
  let start = skip(0);
  if (json[start] === '{') {
    let at = skip(start + 1), entriesAt = null;
    while (json[at] !== '}') {
      const keyEnd = endOf(at);
      const key = JSON.parse(json.slice(at, keyEnd));
      const valueAt = skip(skip(keyEnd) + 1);
      const valueEnd = endOf(valueAt);
      if (key === "entries") entriesAt = valueAt;
      at = skip(valueEnd);
      if (json[at] === ',') at = skip(at + 1);
    }
    start = entriesAt;
  }
  if (start == null || json[start] !== '[') throw new TypeError("Invalid journal backup.");
  const rows = [];
  let at = skip(start + 1);
  while (json[at] !== ']') {
    const end = endOf(at);
    rows.push(json.slice(at, end));
    at = skip(end);
    if (json[at] === ',') at = skip(at + 1);
  }
  return rows;
}

/** Stage a browser-compatible restore using the exact original storage string. */
export function stageJournalRestore(storage, json, now = Date.now()) {
  const before = storage.getItem(STORAGE_KEY);
  const raw = before ?? "[]";
  const existing = JSON.parse(raw);
  const { addedIndices, preview } = mergeJournalBackup(json, existing, now, raw);
  const sourceRows = rawJournalRows(json);
  if (sourceRows.length !== preview.fileEntries) throw new TypeError("Journal row count mismatch.");
  const addedRaw = addedIndices.map(index => sourceRows[index]);
  return Object.freeze({
    preview,
    addedEntries: addedRaw.length,
    commit() {
      if (storage.getItem(STORAGE_KEY) !== before) return "CHANGED";
      if (!addedRaw.length) return "NO_CHANGE";
      // Retain existing bytes and unknown fields in any newly admitted rows.
      // Normalized projections are used for validation, deduplication and UI only.
      const at = raw.lastIndexOf("]");
      const suffix = addedRaw.join(",");
      const expected = raw.slice(0, at) + (existing.length ? "," : "") + suffix + raw.slice(at);
      storage.setItem(STORAGE_KEY, expected);
      if (storage.getItem(STORAGE_KEY) !== expected) throw new Error("Journal storage readback mismatch; recheck stored data.");
      return "RESTORED";
    }
  });
}

/** Android only restores explicitly tagged confirmed journals. */
export function stageTaggedJournalRestore(storage, json, now = Date.now()) {
  if (JSON.parse(json)?.schema !== "po-learning-journal-v1") {
    throw new TypeError("A tagged confirmed journal backup is required.");
  }
  return stageJournalRestore(storage, json, now);
}

/** Browser backup: retain raw history, including fields unknown to this build. */
export function exportJournalBackup(storage, now = Date.now()) {
  const raw = storage.getItem(STORAGE_KEY) ?? "[]";
  const backup = '{"schema":"po-learning-journal-v1","entries":' + raw + '}';
  // Check the same admission path as a fresh installation. Merely parsing
  // rows can advertise future/conflicting evidence as a restorable file.
  mergeJournalBackup(backup, [], now);
  return backup;
}

/** Make a portable read-only copy without rewriting existing saved rows. */
export function exportTaggedJournalBackup(storage, now = Date.now()) {
  const raw = storage.getItem(STORAGE_KEY);
  if (raw == null) return null;
  const existing = JSON.parse(raw);
  // Verify it can be used with the same restore rules, without writing.
  const { merged } = mergeJournalBackup("[]", existing, now, raw);
  if (!merged.length) return null;
  const backup = '{"schema":"po-learning-journal-v1","entries":' + raw + '}';
  // Existing-row validation alone permits competing unknown extension data.
  // A clean installation must also be able to admit the portable file.
  mergeJournalBackup(backup, [], now);
  return backup;
}

/** Read a V5.3 ledger as an archival copy, never as confirmed training data. */
export function readLegacyJournalArchive(storage) {
  const raw = storage.getItem("poLedgerV3");
  if (raw == null) return null;
  let count = null;
  try {
    const rows = JSON.parse(raw);
    if (Array.isArray(rows) && rows.every(row => row &&
        ["BUY", "SELL"].includes(row.signal) &&
        ["WIN", "LOSS"].includes(row.result) &&
        typeof row.time === "string" && row.time.trim())) count = rows.length;
  } catch {
    // Still allow a byte-for-byte copy of data we cannot interpret.
  }
  return { raw, count };
}

const journalBackupPrefix = '{"schema":"po-learning-journal-v1","entries":';
const journalBackupSuffix = ']}';
/** Produce size-bounded, individually restorable backups without reserializing entries. */
export function splitTaggedJournalBackup(storage, maxBytes = 512 * 1024, now) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= journalBackupPrefix.length + 3) throw new RangeError('Invalid capacity');
  const backup = exportTaggedJournalBackup(storage, now);
  if (backup == null) return [];
  if (utf8ByteLength(backup) <= maxBytes) return [backup];
  // The exporter constructs this known envelope around an already validated array.
  const raw = backup.slice(journalBackupPrefix.length, -1).trim();
  const result = [];
  let start = 1, depth = 0, quoted = false, escaped = false;
  let rows = [], size = journalBackupPrefix.length + 1 + journalBackupSuffix.length;
  const add = (end) => {
    const row = raw.slice(start, end).trim();
    const bytes = utf8ByteLength(row);
    if (bytes + journalBackupPrefix.length + 1 + journalBackupSuffix.length > maxBytes) throw new RangeError('Single row exceeds capacity');
    if (size + bytes + (rows.length ? 1 : 0) > maxBytes) {
      result.push(journalBackupPrefix + '[' + rows.join(',') + journalBackupSuffix);
      rows = []; size = journalBackupPrefix.length + 1 + journalBackupSuffix.length;
    }
    size += bytes + (rows.length ? 1 : 0);
    rows.push(row);
  };
  for (let i = 1; i < raw.length - 1; i++) {
    const ch = raw[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) { add(i); start = i + 1; }
  }
  add(raw.length - 1);
  result.push(journalBackupPrefix + '[' + rows.join(',') + journalBackupSuffix);
  return result;
}

/** In-memory progress for sequential saves: only the matching confirmed write advances. */
export function prepareJournalPartSave(parts, requestId) {
  if (!parts.length || !parts.every(p=>typeof p==='string') || typeof requestId!=='function') throw new TypeError('Invalid export');
  const snapshot=parts.slice();
  let saved=0, active=null;
  const issued=new Set();
  return {
    state: ()=>({saved,total:snapshot.length,pending:active!==null,complete:saved===snapshot.length}),
    next(){
      if (active!==null || saved===snapshot.length) return null;
      const id=requestId();
      if (typeof id!=='string' || !id || issued.has(id)) throw new Error('Invalid or repeated request ID');
      issued.add(id); active=id;
      return {id,part:saved+1,total:snapshot.length,text:snapshot[saved]};
    },
    finish(id,status){
      if (active===null || id!==active || !['SAVED','CANCELLED','WRITE_FAILED'].includes(status)) return false;
      active=null;
      if(status==='SAVED') saved++;
      return true;
    }
  };
}
