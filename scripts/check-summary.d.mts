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
export interface KnownMisses {
	issues: Record<string, string>;
	misses: KnownMiss[];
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
}
export function summarize(results: Result[], known: KnownMiss[], theme: string): Summary;
export function summaryLines(summary: Summary, issues?: Record<string, string>): string[];
