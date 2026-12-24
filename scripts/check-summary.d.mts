export const ENDED: string;
export interface Result {
	name: string;
	ok: boolean;
	section?: string;
	detail?: unknown;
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
