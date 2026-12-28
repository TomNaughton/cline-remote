/**
 * Composer image attachments: accepted MIME types, size/count limits, and file → data URL
 * conversion. Limits mirror the protocol's `UserImageSchema` / `MAX_USER_IMAGES` so a message the
 * composer accepts is never rejected by `sessions.create` / `sessions.send` validation.
 */

export const MAX_IMAGES_PER_MESSAGE = 8;
/** ≈ 4 MiB of base64 per image (matches the protocol's per-image max length). */
export const MAX_IMAGE_DATA_URL_LENGTH = 4 * 1024 * 1024;
/** ≈ 10 MiB of base64 total across one message. */
export const MAX_TOTAL_IMAGE_DATA_URL_LENGTH = 10 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
/** Value for `<input type="file" accept>` — the same types the protocol accepts. */
export const IMAGE_ACCEPT_ATTRIBUTE = ACCEPTED_IMAGE_TYPES.join(",");

export interface RejectedImage {
	name: string;
	reason: string;
}

export interface ValidateImageFilesResult {
	accepted: File[];
	rejected: RejectedImage[];
}

/** True when the file's MIME type is one of the accepted image types. */
export function isImageFile(file: File): boolean {
	return (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type);
}

/** Length of a data URL string — the unit of the protocol's per-image and total caps. */
export function imageDataUrlSize(dataUrl: string): number {
	return dataUrl.length;
}

/** Estimated base64 data URL length for a file (base64 inflates by 4/3, plus the `data:` prefix). */
export function estimatedImageDataUrlLength(file: File): number {
	return Math.ceil(file.size / 3) * 4 + 64;
}

/** Reads a file as a base64 data URL (`data:<type>;base64,...`). */
export function fileToDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			resolve(typeof reader.result === "string" ? reader.result : "");
		};
		reader.onerror = () => {
			reject(reader.error ?? new Error(`Could not read ${file.name}`));
		};
		reader.readAsDataURL(file);
	});
}

/**
 * Filters picked/pasted/dropped files against the attachment limits, accounting for the images
 * already attached (`existing` data URLs). Rejected files carry a user-facing reason.
 */
export function validateImageFiles(
	files: readonly File[],
	existing: readonly string[] = [],
): ValidateImageFilesResult {
	const accepted: File[] = [];
	const rejected: RejectedImage[] = [];
	let total = 0;
	for (const dataUrl of existing) total += imageDataUrlSize(dataUrl);
	for (const file of files) {
		if (!isImageFile(file)) {
			rejected.push({ name: file.name, reason: "unsupported type (PNG, JPEG, WebP, GIF only)" });
			continue;
		}
		if (existing.length + accepted.length >= MAX_IMAGES_PER_MESSAGE) {
			rejected.push({
				name: file.name,
				reason: `at most ${MAX_IMAGES_PER_MESSAGE} images per message`,
			});
			continue;
		}
		const estimated = estimatedImageDataUrlLength(file);
		if (estimated > MAX_IMAGE_DATA_URL_LENGTH) {
			rejected.push({ name: file.name, reason: "image is larger than 4 MiB" });
			continue;
		}
		if (total + estimated > MAX_TOTAL_IMAGE_DATA_URL_LENGTH) {
			rejected.push({ name: file.name, reason: "images exceed the 10 MiB total limit" });
			continue;
		}
		accepted.push(file);
		total += estimated;
	}
	return { accepted, rejected };
}
