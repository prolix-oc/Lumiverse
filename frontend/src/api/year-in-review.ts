import { get } from './client'
export type { YearInReview, ReviewChat, ReviewCharacter, ReviewCostEstimate, ReviewModelCost } from '../../../src/shared/year-in-review'
export { formatReviewUsd } from '../../../src/shared/model-pricing'
import type { YearInReview } from '../../../src/shared/year-in-review'

export const yearInReviewApi = {
  get(year: number, timeZone: string, signal?: AbortSignal) {
    return get<YearInReview>('/year-in-review', { year, timeZone }, { timeout: 125_000, signal })
  },
}
