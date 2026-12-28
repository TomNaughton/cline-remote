import { describe, expect, it } from "vitest";
import {
	ACCEPTED_IMAGE_TYPES,
	estimatedImageDataUrlLength,
	IMAGE_ACCEPT_ATTRIBUTE,
	imageDataUrlSize,
	isImageFile,
	MAX_IMAGE_DATA_URL_LENGTH,
	MAX_IMAGES_PER_MESSAGE,
	MAX_TOTAL_IMAGE_DATA_URL_LENGTH,
	validateImageFiles,
} from "./attachments";

/** A `File` whose `size` is spoofed so size-limit tests don't allocate real buffers. */
function fakeFile(name: string, type: string, size = 16): File {
	const file = new File([new Uint8Array(0)], name, { type });
	Object.defineProperty(file, "size", { value: size });
	return file;
}

const dataUrl = "data:image/png;base64,AAAA";

describe("image attachments", () => {
	it("recognises only the accepted image MIME types", () => {
		for (const type of ACCEPTED_IMAGE_TYPES) {
			expect(isImageFile(fakeFile("a", type)), type).toBe(true);
		}
		for (const type of ["image/svg+xml", "image/bmp", "text/plain", "application/pdf", ""]) {
			expect(isImageFile(fakeFile("a", type)), type).toBe(false);
		}
		expect(IMAGE_ACCEPT_ATTRIBUTE).toBe("image/png,image/jpeg,image/webp,image/gif");
	});

	it("measures data URLs and estimates file lengths", () => {
		expect(imageDataUrlSize(dataUrl)).toBe(dataUrl.length);
		// Base64 inflates 3 bytes → 4 chars; tiny files still include the prefix allowance.
		expect(estimatedImageDataUrlLength(fakeFile("a", "image/png", 3))).toBe(4 + 64);
		expect(estimatedImageDataUrlLength(fakeFile("a", "image/png", 1_500))).toBe(2000 + 64);
	});

	it("accepts valid images and rejects non-images with a reason", () => {
		const result = validateImageFiles([
			fakeFile("ok.png", "image/png"),
			fakeFile("notes.txt", "text/plain"),
			fakeFile("vector.svg", "image/svg+xml"),
			fakeFile("photo.jpg", "image/jpeg"),
		]);
		expect(result.accepted.map((file) => file.name)).toEqual(["ok.png", "photo.jpg"]);
		expect(result.rejected.map((item) => item.name)).toEqual(["notes.txt", "vector.svg"]);
		expect(result.rejected[0]?.reason).toContain("unsupported type");
	});

	it("caps the message at 8 images, counting existing attachments", () => {
		const existing = Array.from({ length: MAX_IMAGES_PER_MESSAGE - 1 }, () => dataUrl);
		const result = validateImageFiles(
			[fakeFile("sixth.png", "image/png"), fakeFile("seventh.png", "image/png")],
			existing,
		);
		expect(result.accepted.map((file) => file.name)).toEqual(["sixth.png"]);
		expect(result.rejected).toEqual([
			{ name: "seventh.png", reason: `at most ${MAX_IMAGES_PER_MESSAGE} images per message` },
		]);

		const full = validateImageFiles(
			[fakeFile("extra.png", "image/png")],
			Array.from({ length: MAX_IMAGES_PER_MESSAGE }, () => dataUrl),
		);
		expect(full.accepted).toEqual([]);
		expect(full.rejected).toHaveLength(1);
	});

	it("rejects images over the per-image base64 limit", () => {
		// A file of 3 MiB base64-encodes to ~4 MiB plus the prefix → over the cap.
		const tooBig = fakeFile("huge.png", "image/png", 3 * 1024 * 1024);
		expect(estimatedImageDataUrlLength(tooBig)).toBeGreaterThan(MAX_IMAGE_DATA_URL_LENGTH);
		const result = validateImageFiles([tooBig]);
		expect(result.accepted).toEqual([]);
		expect(result.rejected[0]?.reason).toContain("4 MiB");

		const justUnder = fakeFile(
			"big.png",
			"image/png",
			Math.floor(((MAX_IMAGE_DATA_URL_LENGTH - 64) / 4) * 3) - 3,
		);
		expect(validateImageFiles([justUnder]).accepted).toHaveLength(1);
	});

	it("rejects images that push the message over the total cap", () => {
		const perImage = Math.ceil((MAX_TOTAL_IMAGE_DATA_URL_LENGTH / 3 - 64) / 4) * 3;
		const result = validateImageFiles([
			fakeFile("a.png", "image/png", perImage),
			fakeFile("b.png", "image/png", perImage),
			fakeFile("c.png", "image/png", perImage),
		]);
		expect(result.accepted.map((file) => file.name)).toEqual(["a.png", "b.png"]);
		expect(result.rejected).toEqual([
			{ name: "c.png", reason: "images exceed the 10 MiB total limit" },
		]);
	});
});
