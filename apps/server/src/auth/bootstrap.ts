import type { ServerConfig } from "../config.js";
import type { UsersRepo } from "../db/users-repo.js";
import type { Logger } from "../log.js";
import { hashPassword } from "./password.js";

/**
 * First-boot compatibility: when no accounts exist yet and `CLINE_REMOTE_ADMIN_PASSWORD` is set,
 * creates the `admin` account with that password (scrypt-hashed). Existing deployments keep
 * working with the same credentials; later account changes live in the database, not the env.
 */
export function bootstrapAdminUser(
	users: UsersRepo,
	config: ServerConfig,
	logger?: Logger,
): boolean {
	if (users.count() > 0) return false;
	if (config.adminPassword.length === 0) return false;
	const passwordHash = hashPassword(config.adminPassword);
	users.create({ username: "admin", passwordHash, role: "admin" });
	logger?.info(
		{ username: "admin", generated: config.adminPasswordGenerated },
		"created bootstrap admin user from CLINE_REMOTE_ADMIN_PASSWORD",
	);
	return true;
}
