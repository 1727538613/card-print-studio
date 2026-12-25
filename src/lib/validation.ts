import { LIMITS, UNSUPPORTED_FORMAT_MESSAGE, formatBytes, type InputFormat } from "./spec";
import { readFormatFromBytes } from "./detect";

export interface CandidateFile {
  name: string;
  size: number;
  /** First bytes of the file, used for content sniffing rather than trusting its extension. */
  prefix: Uint8Array;
}

export interface AcceptedCandidate<T extends CandidateFile> {
  candidate: T;
  format: InputFormat;
}

export interface RejectedCandidate {
  name: string;
  message: string;
}

export const MAX_FILES_MESSAGE = `单批最多处理 ${LIMITS.maxFiles} 张，多出的图片没有加入。`;
export const MAX_TOTAL_MESSAGE = `整批图片合计不能超过 ${formatBytes(LIMITS.maxBatchBytes)}，超出的图片没有加入。`;

/**
 * Decide which selected files may join the current batch. Pure and synchronous
 * so every boundary (unsupported format, oversized single file, batch count,
 * total bytes) can be regression-tested without a browser.
 */
export function screenCandidates<T extends CandidateFile>(
  existingSizes: readonly number[],
  candidates: readonly T[],
): { accepted: AcceptedCandidate<T>[]; rejected: RejectedCandidate[] } {
  const accepted: AcceptedCandidate<T>[] = [];
  const rejected: RejectedCandidate[] = [];
  let count = existingSizes.length;
  let totalBytes = existingSizes.reduce((sum, bytes) => sum + bytes, 0);

  for (const candidate of candidates) {
    const format = readFormatFromBytes(candidate.prefix);
    if (!format) {
      rejected.push({ name: candidate.name, message: UNSUPPORTED_FORMAT_MESSAGE });
      continue;
    }
    if (candidate.size > LIMITS.maxFileBytes) {
      rejected.push({
        name: candidate.name,
        message: `文件超过 ${formatBytes(LIMITS.maxFileBytes)}，请换成更小的图片。`,
      });
      continue;
    }
    if (candidate.size <= 0) {
      rejected.push({ name: candidate.name, message: "文件是空的，无法读取图片。" });
      continue;
    }
    if (count >= LIMITS.maxFiles) {
      rejected.push({ name: candidate.name, message: MAX_FILES_MESSAGE });
      continue;
    }
    if (totalBytes + candidate.size > LIMITS.maxBatchBytes) {
      rejected.push({ name: candidate.name, message: MAX_TOTAL_MESSAGE });
      continue;
    }
    accepted.push({ candidate, format });
    count += 1;
    totalBytes += candidate.size;
  }
  return { accepted, rejected };
}
