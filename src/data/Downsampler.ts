/**
 * LTTB (Largest-Triangle-Three-Buckets) downsampling algorithm.
 * Reduces a large dataset to `threshold` points while preserving visual shape.
 */
export function lttbDownsample(
  timestamps: Float64Array,
  values: Float64Array,
  length: number,
  threshold: number
): { timestamps: Float64Array; values: Float64Array } {
  if (length <= threshold || threshold < 3) {
    return {
      timestamps: timestamps.slice(0, length),
      values: values.slice(0, length),
    };
  }

  const outTimestamps = new Float64Array(threshold);
  const outValues = new Float64Array(threshold);

  // Always include first point
  outTimestamps[0] = timestamps[0];
  outValues[0] = values[0];

  const bucketSize = (length - 2) / (threshold - 2);
  let a = 0; // index of previously selected point
  let outIdx = 1;

  for (let i = 0; i < threshold - 2; i++) {
    // Calculate bucket range for next bucket (for averaging)
    const nextBucketStart = Math.floor((i + 1) * bucketSize) + 1;
    const nextBucketEnd = Math.min(
      Math.floor((i + 2) * bucketSize) + 1,
      length
    );

    // Average of next bucket
    let avgT = 0;
    let avgV = 0;
    const nextBucketLen = nextBucketEnd - nextBucketStart;
    for (let j = nextBucketStart; j < nextBucketEnd; j++) {
      avgT += timestamps[j];
      avgV += values[j];
    }
    avgT /= nextBucketLen;
    avgV /= nextBucketLen;

    // Current bucket range
    const curBucketStart = Math.floor(i * bucketSize) + 1;
    const curBucketEnd = Math.floor((i + 1) * bucketSize) + 1;

    // Find point in current bucket with max triangle area
    const pointAT = timestamps[a];
    const pointAV = values[a];

    let maxArea = -1;
    let maxIdx = curBucketStart;

    for (let j = curBucketStart; j < curBucketEnd; j++) {
      const area = Math.abs(
        (pointAT - avgT) * (values[j] - pointAV) -
        (pointAT - timestamps[j]) * (avgV - pointAV)
      );
      if (area > maxArea) {
        maxArea = area;
        maxIdx = j;
      }
    }

    outTimestamps[outIdx] = timestamps[maxIdx];
    outValues[outIdx] = values[maxIdx];
    outIdx++;
    a = maxIdx;
  }

  // Always include last point
  outTimestamps[outIdx] = timestamps[length - 1];
  outValues[outIdx] = values[length - 1];

  return { timestamps: outTimestamps, values: outValues };
}

/**
 * Binary search: find index of first element >= target
 */
export function lowerBound(
  arr: Float64Array,
  length: number,
  target: number
): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Binary search: find index of last element <= target
 */
export function upperBound(
  arr: Float64Array,
  length: number,
  target: number
): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo - 1;
}

/**
 * Downsample a curve within a viewport range.
 */
export function downsampleForViewport(
  timestamps: Float64Array,
  values: Float64Array,
  length: number,
  tMin: number,
  tMax: number,
  targetPoints: number
): { timestamps: Float64Array; values: Float64Array } {
  if (length === 0) {
    return { timestamps: new Float64Array(0), values: new Float64Array(0) };
  }

  const startIdx = Math.max(0, lowerBound(timestamps, length, tMin));
  const endIdx = Math.min(length - 1, upperBound(timestamps, length, tMax));

  if (startIdx > endIdx) {
    return { timestamps: new Float64Array(0), values: new Float64Array(0) };
  }

  const rangeLen = endIdx - startIdx + 1;

  const subTimestamps = timestamps.subarray(startIdx, startIdx + rangeLen);
  const subValues = values.subarray(startIdx, startIdx + rangeLen);

  return lttbDownsample(subTimestamps, subValues, rangeLen, targetPoints);
}

/**
 * Uniform-stride downsample for multiple channels sharing the same timestamps.
 * Picks evenly-spaced indices (always including first and last) so that ALL
 * channels produce the same output timestamps array.
 */
export function downsampleMultiChannelForViewport(
  sharedTimestamps: Float64Array,
  allValues: Float64Array[],      // one per channel
  length: number,
  tMin: number,
  tMax: number,
  targetPoints: number
): { timestamps: Float64Array; values: Float64Array[] } {
  const empty = { timestamps: new Float64Array(0), values: allValues.map(() => new Float64Array(0)) };
  if (length === 0) { return empty; }

  const startIdx = Math.max(0, lowerBound(sharedTimestamps, length, tMin));
  const endIdx = Math.min(length - 1, upperBound(sharedTimestamps, length, tMax));
  if (startIdx > endIdx) { return empty; }

  const rangeLen = endIdx - startIdx + 1;

  if (rangeLen <= targetPoints) {
    // No downsampling needed — return the sub-range as-is
    const outTs = sharedTimestamps.slice(startIdx, startIdx + rangeLen);
    const outVals = allValues.map(v => v.slice(startIdx, startIdx + rangeLen));
    return { timestamps: outTs, values: outVals };
  }

  // Build uniform stride indices (always include first & last)
  const outLen = Math.min(targetPoints, rangeLen);
  const outTs = new Float64Array(outLen);
  const outVals = allValues.map(() => new Float64Array(outLen));

  for (let i = 0; i < outLen; i++) {
    const srcIdx = startIdx + Math.round(i * (rangeLen - 1) / (outLen - 1));
    outTs[i] = sharedTimestamps[srcIdx];
    for (let ch = 0; ch < allValues.length; ch++) {
      outVals[ch][i] = allValues[ch][srcIdx];
    }
  }

  return { timestamps: outTs, values: outVals };
}
