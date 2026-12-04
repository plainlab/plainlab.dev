export interface LauncherApp { id: string; name: string; path: string; oneLine: string }
export function loadApps(repoRoot: string): LauncherApp[];
export function appsFrom(products: Array<Record<string, unknown>>): LauncherApp[];
export function appCards(apps: LauncherApp[]): string;
export function renderLauncher(html: string, apps: LauncherApp[]): string;
