/** Offset paging shared by the statement and explain_execution: every list that grows with usage is paged. */
import { wholeNumberInRange } from './validate.js';

export const PAGE = { defaultLimit: 20, maxLimit: 100 } as const;

export interface PageRequest {
  readonly limit: number;
  readonly offset: number;
}

export interface PageInfo extends PageRequest {
  /** Items across all pages. */
  readonly total: number;
  /** True when items remain after this page. */
  readonly hasMore: boolean;
  /** The offset of the next page; null on the last page. */
  readonly nextOffset: number | null;
}

/** Validates limit (1 to PAGE.maxLimit, default PAGE.defaultLimit) and offset (≥ 0, default 0). */
export function pageRequest(input: { readonly limit?: number | undefined; readonly offset?: number | undefined }): PageRequest {
  return {
    limit: wholeNumberInRange(input.limit ?? PAGE.defaultLimit, 'limit', 1, PAGE.maxLimit),
    offset: wholeNumberInRange(input.offset ?? 0, 'offset', 0, Number.MAX_SAFE_INTEGER),
  };
}

export function pageInfo(page: PageRequest, shown: number, total: number): PageInfo {
  const end = page.offset + shown;
  const hasMore = end < total;
  return { ...page, total, hasMore, nextOffset: hasMore ? end : null };
}
