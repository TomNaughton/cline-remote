import { describe, expect, it } from "vitest";
import { buildBreadcrumbs, pathBasename } from "./workspace-browse";

describe("workspace browse helpers", () => {
	it("computes basenames for POSIX and Windows paths", () => {
		expect(pathBasename("/srv/repo")).toBe("repo");
		expect(pathBasename("/srv/repo/")).toBe("repo");
		expect(pathBasename("C:\\src\\my-app")).toBe("my-app");
		expect(pathBasename("C:\\")).toBe("C:");
	});

	it("splits POSIX paths into cumulative breadcrumbs", () => {
		expect(buildBreadcrumbs("/srv/repo")).toEqual([
			{ label: "/", path: "/" },
			{ label: "srv", path: "/srv" },
			{ label: "repo", path: "/srv/repo" },
		]);
		expect(buildBreadcrumbs("/")).toEqual([{ label: "/", path: "/" }]);
	});

	it("splits Windows paths into cumulative breadcrumbs", () => {
		expect(buildBreadcrumbs("C:\\src\\app")).toEqual([
			{ label: "C:\\", path: "C:\\" },
			{ label: "src", path: "C:\\src" },
			{ label: "app", path: "C:\\src\\app" },
		]);
		expect(buildBreadcrumbs("C:\\")).toEqual([{ label: "C:\\", path: "C:\\" }]);
	});
});
