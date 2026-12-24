import type { Result } from './check-summary.mjs';
export function longestFirst<Job extends { section: string }>(jobs: Job[], times?: Record<string, number>): Job[];
export function timesAfter(times: Record<string, number>, report: { section: string; ended: string; seconds?: number }[]): Record<string, number>;
export function mergeRerun(first: Result[], again: Result[]): { results: Result[]; passedAlone: Result[] };
