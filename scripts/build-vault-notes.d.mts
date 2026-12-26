export type Hashes = Record<string, string>;
export interface VaultRecord { name: string; files: Hashes }
export interface Changed { file: string; hash: string; how: 'changed' | 'new' }
export function isVaultName(name: string): boolean;
export function nameFor(branch: string): string | null;
export function issueFor(name: string): string;
export function readRecord(vault: string): VaultRecord | null;
export function recordFile(vault: string): string;
export function buildVaultIn(repo: string): string | null;
export function hashes(vault: string): Hashes;
export function changedIn(vault: string, record: VaultRecord): Changed[];
export function codeFor(changed: Changed[]): string;
export function updateFor(made: Hashes, now: Hashes, fresh: Hashes): { write: string[]; remove: string[]; kept: string[]; files: Hashes };
export function updateNotes(vault: string, fresh: string, made: Hashes): { notes: number; kept: string[]; files: Hashes };
export function whyNotDelete(vault: string, repo: string): string | null;
