export interface PathCrumb {
	label: string;
	path: string;
}

/** Last path segment of a POSIX or Windows path (falls back to the input when empty). */
export function pathBasename(target: string): string {
	const trimmed = target.replace(/[\\/]+$/, "");
	const parts = trimmed.split(/[\\/]/).filter((part) => part.length > 0);
	return parts[parts.length - 1] ?? target;
}

/**
 * Splits an absolute path (POSIX or Windows) into breadcrumb segments. The first crumb is the
 * filesystem root (`/`, `C:\`, or a `\\server\share` prefix), followed by each directory
 * component with its cumulative path.
 */
export function buildBreadcrumbs(target: string): PathCrumb[] {
	if (target.length === 0) return [];
	const isWindows = /^[A-Za-z]:[\\/]/.test(target) || target.includes("\\");
	if (isWindows) {
		const normalized = target.replace(/\//g, "\\");
		const crumbs: PathCrumb[] = [];
		let rest = normalized;
		const drive = /^([A-Za-z]:)\\?/.exec(normalized);
		const driveName = drive?.[1];
		const driveMatch = drive?.[0];
		if (driveName !== undefined && driveMatch !== undefined) {
			const root = `${driveName}\\`;
			crumbs.push({ label: root, path: root });
			rest = normalized.slice(driveMatch.length);
		} else if (normalized.startsWith("\\\\")) {
			// UNC path: keep the `\\server\share` prefix as a single crumb.
			const unc = /^(\\\\[^\\]+\\[^\\]+)/.exec(normalized);
			const uncPrefix = unc?.[1];
			if (uncPrefix !== undefined) {
				crumbs.push({ label: uncPrefix, path: uncPrefix });
				rest = normalized.slice(uncPrefix.length);
			}
		}
		let current = crumbs[0]?.path ?? "";
		for (const part of rest.split("\\").filter((segment) => segment.length > 0)) {
			current = current.endsWith("\\") ? `${current}${part}` : `${current}\\${part}`;
			crumbs.push({ label: part, path: current });
		}
		return crumbs;
	}
	const crumbs: PathCrumb[] = [{ label: "/", path: "/" }];
	let current = "";
	for (const part of target.split("/").filter((segment) => segment.length > 0)) {
		current = `${current}/${part}`;
		crumbs.push({ label: part, path: current });
	}
	return crumbs;
}
