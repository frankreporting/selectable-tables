export const ENDED: string;
export const WENT_ON: string;
export function isSkipped(name: string, skipped: string): boolean;
export interface Result {
	name: string;
	ok: boolean;
	section?: string;
	detail?: unknown;
	seconds?: number;
	skipped?: string[];
	maybe?: string[];
}
export interface KnownMiss {
	name: string;
	error?: string;
	section?: string;
	themes?: string[];
	issue: string;
	sometimes?: boolean;
	seen: { date: string; plugin: string; obsidian: string };
}
export interface Miss {
	name: string;
	section?: string;
	ended: boolean;
	skipped?: string[];
	maybe?: string[];
	issue?: string;
}
export interface Summary {
	checks: number;
	new: Miss[];
	known: Miss[];
	passes: { name: string; issue: string }[];
	passedAlone?: { name: string; section?: string }[];
}
export function summarize(results: Result[], known: KnownMiss[], theme: string, passedAlone?: Result[]): Summary;
export function summaryLines(summary: Summary): string[];
export interface Slow {
	number: string;
	name: string;
	section?: string;
	seconds: number;
	with: string[];
}
export function slowest(results: Result[], count?: number): Slow[];
export function slowestLines(results: Result[], count?: number): string[];
