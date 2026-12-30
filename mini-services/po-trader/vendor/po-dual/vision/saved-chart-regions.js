const currentKey = "po-chart-rois";
const legacyKey = "po-chart-roi";
const edgeRoundingTolerance = 1e-8;
const emptyRegions = () => ({ candles:null, rsi:null, stoch:null });

function savedRectangle(value) {
  const { x, y, width, height } = value ?? {};
  if (![x,y,width,height].every(Number.isFinite) || x < 0 || y < 0 || x >= 1 || y >= 1 ||
      width <= 0 || height <= 0 ||
      x + width > 1 + edgeRoundingTolerance || y + height > 1 + edgeRoundingTolerance) {
    return null;
  }
  // The live analyzer checks strict bounds. Accept old rounding noise without
  // passing an out-of-frame rectangle into analysis or changing stored bytes.
  return { x, y, width:x+width>1 ? 1-x : width,
    height:y+height>1 ? 1-y : height };
}

function frameSize(value) {
  const {width,height}=value??{};
  return Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&width>0&&height>0&&
    width<=8192&&height<=8192&&width*height<=16000000?{width,height}:null;
}
// The detector includes any genuine subpixel edge but ignores floating point
// pixel-grid round-trip noise. Reuse these exact pixel bounds for calibration
// admission: a normalized rectangle is not necessarily an analyzable crop.
function alignPixelEdge(position) {
  const pixel=Math.round(position);
  const epsilon=4*Number.EPSILON*Math.max(1,Math.abs(position));
  return Math.abs(position-pixel)<=epsilon?pixel:position;
}
export function chartRegionPixelBounds(roi,width,height) {
  return {
    left:Math.max(0,Math.floor(alignPixelEdge(roi.x*width))),
    top:Math.max(0,Math.floor(alignPixelEdge(roi.y*height))),
    right:Math.min(width,Math.ceil(alignPixelEdge((roi.x+roi.width)*width))),
    bottom:Math.min(height,Math.ceil(alignPixelEdge((roi.y+roi.height)*height)))
  };
}
export function chartRegionHasUsableCandlePixels(roi,width,height) {
  const bounds=frameSize({width,height}),region=savedRectangle(roi);
  if(!bounds||!region)return false;
  const {left,top,right,bottom}=chartRegionPixelBounds(region,width,height);
  return right-left>=8&&bottom-top>=8;
}
/** Exact proportional dimensions only; neither dimensions nor aspect prove layout. */
export function chartRegionFrameCompatible(saved, width, height) {
  const frame=frameSize({width,height}),binding=frameSize(saved);
  return !!frame&&!!binding&&frame.width*binding.height===frame.height*binding.width;
}

// JSON.parse accepts repeated names (including escaped spellings), which
// could turn two different saved ROI interpretations into one silently.
// First validate JSON syntax, then scan complete string/punctuation tokens
// with an independent name set per object. Preserve all stored bytes.
export function parseChartRegionJson(raw) {
  const value=JSON.parse(raw), stack=[];
  const tokens=/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:,]/g;
  let match;
  while((match=tokens.exec(raw))) {
    const token=match[0];
    if(token==='{')stack.push(new Set());
    else if(token==='[')stack.push(null);
    else if(token==='}'||token===']')stack.pop();
    else if(token[0]==='"'&&/^\s*:/.test(raw.slice(tokens.lastIndex))) {
      const names=stack[stack.length-1],name=JSON.parse(token);
      if(names.has(name))throw TypeError("Duplicate chart settings name");
      names.add(name);
    }
  }
  return value;
}

/** Read both saved formats without repairing or deleting user data on startup. */
export function readSavedChartRegions(storage) {
  function readKey(key) {
    try {
      const raw = storage.getItem(key);
      return raw == null ? { found:false, value:null } : { found:true, value:parseChartRegionJson(raw) };
    } catch {
      return { found:true, value:null };
    }
  }

  const current = readKey(currentKey);
  const candles = savedRectangle(current.value?.candles);
  if (candles) {
    const rsi = savedRectangle(current.value.rsi);
    const stoch = savedRectangle(current.value.stoch);
    const ignore = savedRectangle(current.value.ignore);
    const invalidAuxiliary = (current.value.rsi != null && !rsi) ||
      (current.value.stoch != null && !stoch) || (current.value.ignore != null && !ignore);
    const bound=Object.prototype.hasOwnProperty.call(current.value,"frameDimensions");
    const frameDimensions=bound?frameSize(current.value.frameDimensions):null;
    return { regions:{candles,rsi,stoch,...(ignore ? {ignore} : {})}, source:"current",
      needsReview:invalidAuxiliary||(bound&&!frameDimensions), ...(bound?{frameDimensions}:{}) };
  }

  const legacy = readKey(legacyKey);
  const legacyCandles = savedRectangle(legacy.value);
  if (legacyCandles) {
    return { regions:{...emptyRegions(),candles:legacyCandles}, source:"legacy", needsReview:current.found };
  }
  return { regions:emptyRegions(), source:null, needsReview:current.found || legacy.found };
}

/** Save the current format first; the legacy copy is only a compatibility mirror. */
export function saveChartRegions(storage, draft, frameDimensions=undefined) {
  const candles = savedRectangle(draft?.candles);
  const rsi = savedRectangle(draft?.rsi);
  const stoch = savedRectangle(draft?.stoch);
  const ignore = savedRectangle(draft?.ignore);
  if (!candles || (draft.rsi != null && !rsi) || (draft.stoch != null && !stoch) || (draft.ignore != null && !ignore)) {
    throw new RangeError("Chart regions must fit inside the frame.");
  }
  const regions = { candles, rsi, stoch, ...(ignore ? {ignore} : {}) };
  const frame=frameDimensions===undefined?undefined:frameSize(frameDimensions);
  if(frameDimensions!==undefined&&!frame)throw new RangeError("Invalid chart frame dimensions.");
  if(frame&&!chartRegionHasUsableCandlePixels(candles,frame.width,frame.height))throw new RangeError("Chart ROI is too small to analyze.");
  const currentBytes=JSON.stringify({...regions,...(frame?{frameDimensions:frame}:{})});
  storage.setItem(currentKey,currentBytes);
  // A provider may silently drop or alter writes. Do not lock the current
  // in-memory draft or change the compatibility mirror without readback.
  if(storage.getItem(currentKey)!==currentBytes)throw Error("Chart regions were not confirmed by storage readback.");
  let legacySynced = true;
  try {
    const legacyBytes=JSON.stringify(candles);
    storage.setItem(legacyKey,legacyBytes);
    legacySynced=storage.getItem(legacyKey)===legacyBytes;
  } catch {
    // The new setting is durable. Do not roll it back or remove an old mirror
    // just because this separate compatibility write is unavailable.
    legacySynced = false;
  }
  return { regions, legacySynced, ...(frame?{frameDimensions:frame}:{}) };
}
