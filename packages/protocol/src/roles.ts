import { z } from "zod";

/** Account roles, most privileged first. */
export const ROLES = ["admin", "operator", "viewer"] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

/** Public view of an authenticated account carried by `welcome` and `/api/auth/me`. */
export const AuthUserSchema = z.object({
	id: z.string(),
	username: z.string(),
	role: RoleSchema,
});
export type AuthUser = z.infer<typeof AuthUserSchema>;
