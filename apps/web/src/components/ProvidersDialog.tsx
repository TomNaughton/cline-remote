import type {
	MachineView,
	ProviderCatalogItem,
	ProviderSettingsField,
	ProviderSettingsView,
	RecommendedModels,
} from "@cline-remote/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { providerDetailKey, useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

const EMPTY_PROVIDERS: ProviderCatalogItem[] = [];

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function reasoningLabel(item: ProviderCatalogItem): string | undefined {
	const reasoning = item.currentReasoning;
	if (reasoning === undefined) return undefined;
	if (reasoning.enabled === false) return "off";
	const parts: string[] = [];
	if (reasoning.enabled === true) parts.push("on");
	if (reasoning.effort !== undefined && reasoning.effort.length > 0) parts.push(reasoning.effort);
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

function initialFieldValues(provider: ProviderSettingsView): Record<string, string> {
	const values: Record<string, string> = {};
	for (const field of provider.fields) {
		// Secrets are write-only: blank input means "keep the stored value".
		values[field.key] = field.secret ? "" : (field.value ?? "");
	}
	return values;
}

function buildChangedSettings(
	provider: ProviderSettingsView,
	values: Record<string, string>,
	initial: Record<string, string>,
): Record<string, string> {
	const settings: Record<string, string> = {};
	for (const field of provider.fields) {
		const value = (values[field.key] ?? "").trim();
		if (field.secret) {
			if (value.length > 0) settings[field.key] = value;
			continue;
		}
		if (value !== (initial[field.key] ?? "").trim()) settings[field.key] = value;
	}
	return settings;
}

function parseModelList(text: string): string[] {
	return [
		...new Set(
			text
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter((line) => line.length > 0),
		),
	];
}

function fieldPlaceholder(field: ProviderSettingsField, provider: ProviderSettingsView): string {
	if (field.secret) {
		if (provider.configured) return "•••• (set) — leave blank to keep";
		return field.required ? "required" : "optional";
	}
	return field.key === "baseUrl" ? "https://…" : field.required ? "required" : "optional";
}

function recommendedTiers(
	recommended: RecommendedModels,
): Array<[string, NonNullable<RecommendedModels["cline"]>]> {
	const tiers: Array<[string, RecommendedModels["cline"]]> = [
		["Cline", recommended.cline],
		["Coding", recommended.coding],
		["Free", recommended.free],
		["Cline Pass", recommended.clinePass],
	];
	return tiers.filter(
		(entry): entry is [string, NonNullable<RecommendedModels["cline"]>] =>
			entry[1] !== undefined && entry[1].length > 0,
	);
}

export interface ProvidersDialogProps {
	machine: MachineView;
	onClose: () => void;
}

/**
 * Provider configuration & Cline-account dialog for one machine: add/edit API-key providers,
 * rotate keys, edit custom model lists (with the recommended-models feed) and view account
 * status. Secrets are write-only — the browser never receives stored credential values.
 */
export function ProvidersDialog({ machine, onClose }: ProvidersDialogProps) {
	const catalogState = useAppStore((state) => state.catalogByMachine[machine.id]);
	const accountState = useAppStore((state) => state.accountByMachine[machine.id]);
	const loadCatalog = useAppStore((state) => state.actions.loadCatalog);
	const loadAccount = useAppStore((state) => state.actions.loadAccount);
	const loadProviderDetail = useAppStore((state) => state.actions.loadProviderDetail);
	const saveProviderSettings = useAppStore((state) => state.actions.saveProviderSettings);
	const addProvider = useAppStore((state) => state.actions.addProvider);
	const updateProviderModels = useAppStore((state) => state.actions.updateProviderModels);
	const loadRecommendedModels = useAppStore((state) => state.actions.loadRecommendedModels);
	const loadModels = useAppStore((state) => state.actions.loadModels);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const providers = catalogState?.providers ?? EMPTY_PROVIDERS;
	const [addChoice, setAddChoice] = useState("");
	const [editingId, setEditingId] = useState<string | undefined>(undefined);
	const [modelsId, setModelsId] = useState<string | undefined>(undefined);
	const [values, setValues] = useState<Record<string, string>>({});
	const [initialValues, setInitialValues] = useState<Record<string, string>>({});
	const [formError, setFormError] = useState<string | undefined>(undefined);
	const [saving, setSaving] = useState(false);
	const [adding, setAdding] = useState(false);
	const [modelsText, setModelsText] = useState("");
	const [modelsError, setModelsError] = useState<string | undefined>(undefined);
	const [savingModels, setSavingModels] = useState(false);
	const [recommended, setRecommended] = useState<RecommendedModels | undefined>(undefined);
	const [recommendedError, setRecommendedError] = useState<string | undefined>(undefined);
	const [loadingRecommended, setLoadingRecommended] = useState(false);

	const editingDetail = useAppStore((state) =>
		editingId !== undefined
			? state.providerDetails[providerDetailKey(machine.id, editingId)]
			: undefined,
	);

	// Refresh the catalog and account status whenever the dialog opens.
	useEffect(() => {
		void loadCatalog(machine.id, true);
		void loadAccount(machine.id, true);
	}, [machine.id, loadCatalog, loadAccount]);

	const unconfigured = providers.filter((provider) => provider.configured !== true);

	const openEdit = async (providerId: string) => {
		if (editingId === providerId) {
			setEditingId(undefined);
			setFormError(undefined);
			return;
		}
		setModelsId(undefined);
		setEditingId(providerId);
		setFormError(undefined);
		setValues({});
		setInitialValues({});
		const view = await loadProviderDetail(machine.id, providerId, true);
		if (view !== undefined) {
			const initial = initialFieldValues(view);
			setInitialValues(initial);
			setValues(initial);
		}
	};

	const openModels = async (item: ProviderCatalogItem) => {
		if (modelsId === item.id) {
			setModelsId(undefined);
			setModelsError(undefined);
			return;
		}
		setEditingId(undefined);
		setModelsId(item.id);
		setModelsError(undefined);
		setRecommended(undefined);
		setRecommendedError(undefined);
		let ids = item.models?.map((model) => model.id) ?? [];
		if (ids.length === 0) {
			try {
				ids = (await loadModels(machine.id, item.id)).map((model) => model.id);
			} catch {
				// Fall back to an empty list the user can fill in manually.
			}
		}
		setModelsText(ids.join("\n"));
	};

	const handleAdd = async () => {
		const providerId = addChoice;
		if (providerId.length === 0 || adding) return;
		setAdding(true);
		try {
			const result = await addProvider(machine.id, providerId);
			pushToast(
				"info",
				result.modelsCount > 0
					? `Added ${providerId} (${result.modelsCount} model(s)).`
					: `Added ${providerId}. Enter its credentials below.`,
			);
			setAddChoice("");
			await openEdit(providerId);
		} catch (error) {
			pushToast("error", messageOf(error));
		} finally {
			setAdding(false);
		}
	};

	const handleSave = async (event: FormEvent<HTMLFormElement>, provider: ProviderSettingsView) => {
		event.preventDefault();
		if (saving) return;
		const settings = buildChangedSettings(provider, values, initialValues);
		if (Object.keys(settings).length === 0) {
			pushToast("info", "No changes to save. Leave a secret blank to keep the stored value.");
			return;
		}
		setSaving(true);
		setFormError(undefined);
		try {
			await saveProviderSettings(machine.id, provider.providerId, settings);
			pushToast("info", `Saved ${provider.providerId} settings.`);
			setEditingId(undefined);
			setValues({});
			setInitialValues({});
		} catch (error) {
			const message = messageOf(error);
			setFormError(message);
			pushToast("error", message);
		} finally {
			setSaving(false);
		}
	};

	const handleSaveModels = async (event: FormEvent<HTMLFormElement>, providerId: string) => {
		event.preventDefault();
		if (savingModels) return;
		const models = parseModelList(modelsText);
		if (models.length === 0) {
			setModelsError("Enter at least one model id.");
			return;
		}
		setSavingModels(true);
		setModelsError(undefined);
		try {
			const result = await updateProviderModels(machine.id, providerId, models);
			pushToast("info", `Updated ${result.modelsCount} model(s) for ${providerId}.`);
			setModelsId(undefined);
		} catch (error) {
			const message = messageOf(error);
			setModelsError(message);
			pushToast("error", message);
		} finally {
			setSavingModels(false);
		}
	};

	const handleLoadRecommended = async () => {
		if (loadingRecommended) return;
		setLoadingRecommended(true);
		setRecommendedError(undefined);
		try {
			setRecommended(await loadRecommendedModels(machine.id));
		} catch (error) {
			setRecommendedError(messageOf(error));
		} finally {
			setLoadingRecommended(false);
		}
	};

	const appendModels = (ids: string[]) => {
		const merged = [...new Set([...parseModelList(modelsText), ...ids])];
		setModelsText(merged.join("\n"));
	};

	const appendAllRecommended = () => {
		if (recommended === undefined) return;
		const ids: string[] = [];
		for (const [, models] of recommendedTiers(recommended)) {
			for (const model of models) ids.push(model.id);
		}
		appendModels(ids);
	};

	const tiers = recommended !== undefined ? recommendedTiers(recommended) : [];
	const provider = editingDetail?.provider;

	return (
		<DialogFrame
			title={`Providers & account — ${machine.name}`}
			onClose={onClose}
			maxWidthClass="max-w-2xl"
		>
			<div className="space-y-4">
				<p className="rounded-lg border border-slate-700/70 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
					Provider credentials stay on {machine.name} in{" "}
					<code className="font-mono text-slate-300">~/.cline/data/settings/providers.json</code>.
					The browser never receives stored secret values: API keys are write-only and travel to the
					machine inside the authenticated connection. OAuth sign-in (Cline account, Claude Code,
					Codex) stays CLI-side — run <code className="font-mono text-slate-300">cline auth</code>{" "}
					on the machine.
				</p>

				<section aria-label="Providers" className="space-y-2">
					<div className="flex flex-wrap items-end justify-between gap-2">
						<h3 className="text-sm font-semibold text-slate-100">Providers</h3>
						<div className="flex flex-wrap items-center gap-1.5">
							<label htmlFor="provider-add" className="sr-only">
								Add a provider
							</label>
							<select
								id="provider-add"
								value={addChoice}
								onChange={(event) => setAddChoice(event.target.value)}
								disabled={adding || unconfigured.length === 0}
								className="max-w-48 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-mint-500 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								<option value="">Add provider…</option>
								{unconfigured.map((provider) => (
									<option key={provider.id} value={provider.id}>
										{provider.name}
									</option>
								))}
							</select>
							<button
								type="button"
								onClick={() => void handleAdd()}
								disabled={adding || addChoice.length === 0}
								className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
							>
								{adding ? "Adding…" : "Add"}
							</button>
						</div>
					</div>

					{catalogState?.status === "error" && catalogState.error !== undefined && (
						<p
							role="alert"
							className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
						>
							{catalogState.error}
						</p>
					)}
					{catalogState === undefined ||
					(catalogState.status === "loading" && providers.length === 0) ? (
						<p className="px-1 py-6 text-center text-xs text-slate-500">Loading providers…</p>
					) : providers.length === 0 ? (
						<p className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
							No providers were reported by this machine&apos;s hub.
						</p>
					) : (
						<ul className="space-y-2">
							{providers.map((item) => {
								const editing = editingId === item.id;
								const modelsOpen = modelsId === item.id;
								const reasoning = reasoningLabel(item);
								return (
									<li
										key={item.id}
										className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5"
									>
										<div className="flex flex-wrap items-center justify-between gap-2">
											<div className="min-w-0">
												<div className="flex flex-wrap items-center gap-2">
													<span className="truncate text-sm font-medium text-slate-100">
														{item.name}
													</span>
													<span className="font-mono text-[10px] text-slate-500">{item.id}</span>
													<span
														className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
															item.configured === true
																? "border-emerald-800 bg-emerald-950/50 text-emerald-300"
																: "border-slate-700 bg-slate-800/70 text-slate-400"
														}`}
													>
														{item.configured === true ? "Configured" : "Not configured"}
													</span>
												</div>
												<div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
													{item.currentModelId !== undefined && (
														<span title="Model configured in providers.json">
															Model:{" "}
															<span className="font-mono text-slate-400">
																{item.currentModelId}
															</span>
														</span>
													)}
													{reasoning !== undefined && (
														<span title="Reasoning defaults configured in providers.json">
															Reasoning: <span className="text-slate-400">{reasoning}</span>
														</span>
													)}
												</div>
											</div>
											<div className="flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													onClick={() => void openEdit(item.id)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
												>
													{editing ? "Close" : item.configured === true ? "Edit" : "Configure"}
												</button>
												<button
													type="button"
													onClick={() => void openModels(item)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
												>
													{modelsOpen ? "Close models" : "Models"}
												</button>
											</div>
										</div>

										{editing && (
											<div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
												{editingDetail?.status === "error" && editingDetail.error !== undefined && (
													<p role="alert" className="mb-2 text-xs text-red-300">
														{editingDetail.error}
													</p>
												)}
												{editingDetail === undefined ||
												(editingDetail.status === "loading" && provider === undefined) ? (
													<p className="text-xs text-slate-500">Loading settings…</p>
												) : provider === undefined ? (
													<p className="text-xs text-slate-500">
														Unable to load this provider&apos;s settings.
													</p>
												) : (
													<form
														onSubmit={(event) => void handleSave(event, provider)}
														className="space-y-2.5"
													>
														<h4 className="text-sm font-semibold text-slate-100">
															Configure {item.name}
														</h4>
														{provider.fields.length === 0 ? (
															<p className="text-xs text-slate-500">
																This provider has no API-key settings (OAuth or local auth). Sign in
																on the machine with{" "}
																<code className="font-mono text-slate-300">cline auth</code>.
															</p>
														) : (
															provider.fields.map((field) => (
																<div key={field.key}>
																	<label
																		htmlFor={`provider-${provider.providerId}-${field.key}`}
																		className="block text-xs font-medium text-slate-400"
																	>
																		{field.label}
																		{field.required ? " *" : ""}
																		{field.secret && provider.configured === true
																			? " (stored)"
																			: ""}
																	</label>
																	<input
																		id={`provider-${provider.providerId}-${field.key}`}
																		type={field.secret ? "password" : "text"}
																		value={values[field.key] ?? ""}
																		onChange={(event) =>
																			setValues((current) => ({
																				...current,
																				[field.key]: event.target.value,
																			}))
																		}
																		placeholder={fieldPlaceholder(field, provider)}
																		autoComplete="off"
																		disabled={saving}
																		className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
																	/>
																</div>
															))
														)}
														<p className="text-[11px] text-slate-500">
															Secrets are write-only; leave a secret blank to keep the stored value.
															Only changed fields are sent to {machine.name}.
														</p>
														{formError !== undefined && (
															<p role="alert" className="text-xs text-red-300">
																{formError}
															</p>
														)}
														<div className="flex justify-end gap-2">
															<button
																type="button"
																disabled={saving}
																onClick={() => {
																	setEditingId(undefined);
																	setFormError(undefined);
																}}
																className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
															>
																Cancel
															</button>
															<button
																type="submit"
																disabled={saving || provider.fields.length === 0}
																className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
															>
																{saving ? "Saving…" : "Save"}
															</button>
														</div>
													</form>
												)}
											</div>
										)}

										{modelsOpen && (
											<form
												onSubmit={(event) => void handleSaveModels(event, item.id)}
												className="mt-3 space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/60 p-3"
											>
												<h4 className="text-sm font-semibold text-slate-100">
													Models — {item.name}
												</h4>
												<textarea
													value={modelsText}
													onChange={(event) => setModelsText(event.target.value)}
													rows={5}
													aria-label={`Models for ${item.name}`}
													placeholder="One model id per line"
													disabled={savingModels}
													className="w-full resize-y rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60"
												/>
												<div className="flex flex-wrap items-center gap-1.5">
													<button
														type="button"
														onClick={() => void handleLoadRecommended()}
														disabled={loadingRecommended}
														className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
													>
														{loadingRecommended ? "Loading…" : "Load recommended"}
													</button>
													{tiers.length > 0 && (
														<button
															type="button"
															onClick={appendAllRecommended}
															className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
														>
															Add all recommended
														</button>
													)}
												</div>
												{recommendedError !== undefined && (
													<p role="alert" className="text-xs text-red-300">
														{recommendedError}
													</p>
												)}
												{recommended !== undefined && tiers.length === 0 && (
													<p className="text-[11px] text-slate-500">
														No recommended models were returned by the hub.
													</p>
												)}
												{tiers.map(([tier, models]) => (
													<div key={tier}>
														<p className="text-[11px] font-medium text-slate-400">{tier}</p>
														<div className="mt-1 flex flex-wrap gap-1">
															{models.map((model) => (
																<button
																	key={model.id}
																	type="button"
																	title={model.id}
																	onClick={() => appendModels([model.id])}
																	className="rounded-md border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-800 hover:text-slate-100"
																>
																	{model.name ?? model.id}
																</button>
															))}
														</div>
													</div>
												))}
												<p className="text-[11px] text-slate-500">
													One model id per line; commas are not needed. Saving replaces the
													provider&apos;s model list on {machine.name}.
												</p>
												{modelsError !== undefined && (
													<p role="alert" className="text-xs text-red-300">
														{modelsError}
													</p>
												)}
												<div className="flex justify-end gap-2">
													<button
														type="button"
														disabled={savingModels}
														onClick={() => {
															setModelsId(undefined);
															setModelsError(undefined);
														}}
														className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
													>
														Cancel
													</button>
													<button
														type="submit"
														disabled={savingModels}
														className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
													>
														{savingModels ? "Saving…" : "Save models"}
													</button>
												</div>
											</form>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</section>

				<section
					aria-label="Cline account"
					className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5"
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h3 className="text-sm font-semibold text-slate-100">Cline account</h3>
						<button
							type="button"
							onClick={() => void loadAccount(machine.id, true)}
							disabled={accountState?.status === "loading"}
							className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
						>
							{accountState?.status === "loading" ? "Refreshing…" : "Refresh"}
						</button>
					</div>
					{accountState?.status === "error" && (
						<p role="alert" className="mt-2 text-xs text-amber-300">
							{accountState.error ?? "Unable to load the Cline account status."}
						</p>
					)}
					{accountState === undefined ||
					(accountState.status === "loading" && accountState.account === undefined) ? (
						<p className="mt-2 text-xs text-slate-500">Loading account…</p>
					) : accountState.account?.authenticated === true ? (
						<div className="mt-2 space-y-0.5 text-xs text-slate-300">
							<p>
								Signed in
								{accountState.account.email !== undefined ? (
									<>
										{" "}
										as{" "}
										<span className="font-medium text-slate-100">{accountState.account.email}</span>
									</>
								) : null}
							</p>
							{accountState.account.organizationName !== undefined && (
								<p className="text-slate-400">
									Organization:{" "}
									<span className="text-slate-200">{accountState.account.organizationName}</span>
									{accountState.account.organizationId !== undefined ? (
										<span className="font-mono text-[10px] text-slate-500">
											{" "}
											({accountState.account.organizationId})
										</span>
									) : null}
								</p>
							)}
						</div>
					) : (
						<p className="mt-2 text-xs text-slate-400">Not signed in.</p>
					)}
					<p className="mt-2 text-[11px] text-slate-500">
						Read-only view. Sign-in and OAuth (Cline account, Claude Code, Codex) stay CLI-side: run{" "}
						<code className="font-mono text-slate-300">cline auth</code> on {machine.name}.
					</p>
				</section>
			</div>
		</DialogFrame>
	);
}
