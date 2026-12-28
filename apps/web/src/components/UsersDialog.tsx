import { ROLES, type Role } from "@cline-remote/protocol";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, HttpError, type UserView } from "../api/http";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

const INPUT_CLASS =
	"w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11";
const SELECT_CLASS =
	"rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-mint-500 disabled:opacity-50 pointer-coarse:min-h-11";
const BUTTON_CLASS =
	"rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11";

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof HttpError || error instanceof Error ? error.message : fallback;
}

/** Admin-only account management: list, create, change role, reset password, disable, delete. */
export function UsersDialog({ onClose }: { onClose: () => void }) {
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const currentUserId = useAppStore((state) => state.auth.user?.id);
	const [users, setUsers] = useState<UserView[] | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState(false);

	const [newUsername, setNewUsername] = useState("");
	const [newPassword, setNewPassword] = useState("");
	const [newRole, setNewRole] = useState<Role>("viewer");
	const [resetFor, setResetFor] = useState<string | undefined>(undefined);
	const [resetPassword, setResetPassword] = useState("");

	const refresh = useCallback(async () => {
		try {
			const { users: list } = await api.listUsers();
			setUsers(list);
			setError(undefined);
		} catch (err) {
			setError(errorMessage(err, "Unable to load users."));
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const replaceUser = (updated: UserView) => {
		setUsers((current) =>
			current === undefined
				? current
				: current.map((user) => (user.id === updated.id ? updated : user)),
		);
	};

	const activeAdmins = (users ?? []).filter(
		(user) => user.role === "admin" && !user.disabled,
	).length;
	const isLastActiveAdmin = (user: UserView): boolean =>
		user.role === "admin" && !user.disabled && activeAdmins <= 1;

	const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const username = newUsername.trim();
		if (busy || username.length === 0 || newPassword.length === 0) return;
		setBusy(true);
		try {
			const { user } = await api.createUser({ username, password: newPassword, role: newRole });
			setUsers((current) => (current === undefined ? [user] : [...current, user]));
			setNewUsername("");
			setNewPassword("");
			setNewRole("viewer");
			pushToast("info", `Created ${user.username} (${user.role}).`);
		} catch (err) {
			const message = errorMessage(err, "Unable to create the user.");
			pushToast("error", message);
		} finally {
			setBusy(false);
		}
	};

	const handlePatch = async (
		user: UserView,
		patch: { role?: Role; disabled?: boolean; password?: string },
	): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		try {
			const { user: updated } = await api.updateUser(user.id, patch);
			replaceUser(updated);
			return true;
		} catch (err) {
			pushToast("error", errorMessage(err, "Unable to update the user."));
			return false;
		} finally {
			setBusy(false);
		}
	};

	const handleRoleChange = async (user: UserView, role: Role) => {
		const ok = await handlePatch(user, { role });
		if (ok) pushToast("info", `${user.username} is now ${role}.`);
	};

	const handleToggleDisabled = async (user: UserView) => {
		const ok = await handlePatch(user, { disabled: !user.disabled });
		if (ok)
			pushToast("info", user.disabled ? `Enabled ${user.username}.` : `Disabled ${user.username}.`);
	};

	const handleResetPassword = async (user: UserView) => {
		if (resetPassword.length === 0) return;
		const ok = await handlePatch(user, { password: resetPassword });
		if (ok) {
			setResetFor(undefined);
			setResetPassword("");
			pushToast("info", `Password updated for ${user.username}.`);
		}
	};

	const handleDelete = async (user: UserView) => {
		if (busy) return;
		setBusy(true);
		try {
			await api.deleteUser(user.id);
			setUsers((current) => current?.filter((item) => item.id !== user.id));
			pushToast("info", `Deleted ${user.username}.`);
		} catch (err) {
			pushToast("error", errorMessage(err, "Unable to delete the user."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<DialogFrame title="Users" onClose={onClose} maxWidthClass="max-w-2xl">
			<div className="space-y-5">
				{error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300"
					>
						{error}
					</p>
				)}

				<section>
					<h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
						Accounts
					</h4>
					{users === undefined && error === undefined && (
						<p className="text-sm text-slate-400">Loading…</p>
					)}
					{users !== undefined && users.length === 0 && (
						<p className="text-sm text-slate-400">No users.</p>
					)}
					{users !== undefined && users.length > 0 && (
						<ul className="space-y-2">
							{users.map((user) => {
								const lastAdmin = isLastActiveAdmin(user);
								return (
									<li
										key={user.id}
										className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2"
									>
										<div className="flex flex-wrap items-center justify-between gap-2">
											<div className="min-w-0">
												<span className="truncate text-sm font-medium text-slate-100">
													{user.username}
												</span>
												{user.id === currentUserId && (
													<span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
														you
													</span>
												)}
												{user.disabled && (
													<span className="ml-2 rounded bg-red-950/70 px-1.5 py-0.5 text-[10px] text-red-300">
														disabled
													</span>
												)}
											</div>
											<div className="flex flex-wrap items-center gap-2">
												<label className="sr-only" htmlFor={`role-${user.id}`}>
													Role for {user.username}
												</label>
												<select
													id={`role-${user.id}`}
													value={user.role}
													onChange={(event) =>
														void handleRoleChange(user, event.target.value as Role)
													}
													disabled={busy || lastAdmin}
													title={lastAdmin ? "Cannot demote the last active admin" : undefined}
													className={SELECT_CLASS}
												>
													{ROLES.map((role) => (
														<option key={role} value={role}>
															{role}
														</option>
													))}
												</select>
												<button
													type="button"
													onClick={() => {
														setResetFor(resetFor === user.id ? undefined : user.id);
														setResetPassword("");
													}}
													disabled={busy}
													className={BUTTON_CLASS}
												>
													Reset password
												</button>
												<button
													type="button"
													onClick={() => void handleToggleDisabled(user)}
													disabled={busy || lastAdmin}
													title={lastAdmin ? "Cannot disable the last active admin" : undefined}
													className={BUTTON_CLASS}
												>
													{user.disabled ? "Enable" : "Disable"}
												</button>
												<button
													type="button"
													onClick={() => void handleDelete(user)}
													disabled={busy || lastAdmin}
													title={lastAdmin ? "Cannot delete the last active admin" : undefined}
													className="rounded-md border border-red-800 px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-950/60 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
												>
													Delete
												</button>
											</div>
										</div>
										{resetFor === user.id && (
											<div className="mt-2 flex flex-wrap items-center gap-2">
												<input
													type="password"
													autoComplete="new-password"
													value={resetPassword}
													onChange={(event) => setResetPassword(event.target.value)}
													disabled={busy}
													placeholder={`New password for ${user.username}`}
													className={`${INPUT_CLASS} min-w-0 flex-1`}
												/>
												<button
													type="button"
													onClick={() => void handleResetPassword(user)}
													disabled={busy || resetPassword.length === 0}
													className={BUTTON_CLASS}
												>
													Save password
												</button>
											</div>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</section>
				<section className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
					<h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
						Create user
					</h4>
					<form onSubmit={handleCreate} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
						<input
							value={newUsername}
							onChange={(event) => setNewUsername(event.target.value)}
							disabled={busy}
							maxLength={64}
							placeholder="Username"
							aria-label="New username"
							autoComplete="off"
							className={INPUT_CLASS}
						/>
						<input
							type="password"
							value={newPassword}
							onChange={(event) => setNewPassword(event.target.value)}
							disabled={busy}
							placeholder="Password"
							aria-label="New password"
							autoComplete="new-password"
							className={INPUT_CLASS}
						/>
						<select
							value={newRole}
							onChange={(event) => setNewRole(event.target.value as Role)}
							disabled={busy}
							aria-label="New user role"
							className={SELECT_CLASS}
						>
							{ROLES.map((role) => (
								<option key={role} value={role}>
									{role}
								</option>
							))}
						</select>
						<button
							type="submit"
							disabled={busy || newUsername.trim().length === 0 || newPassword.length === 0}
							className="rounded-lg bg-mint-400 px-3 py-2 text-sm font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
						>
							{busy ? "Working…" : "Create"}
						</button>
					</form>
					<p className="mt-2 text-xs text-slate-500">
						Roles: <strong className="text-slate-400">admin</strong> manages machines, users and
						audit; <strong className="text-slate-400">operator</strong> drives sessions and
						approvals; <strong className="text-slate-400">viewer</strong> is read-only.
					</p>
				</section>
			</div>
		</DialogFrame>
	);
}
