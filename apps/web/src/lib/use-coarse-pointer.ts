import { useEffect, useState } from "react";

const QUERY = "(pointer: coarse)";

/** True while the primary pointer is a touch screen (phones, tablets). */
export function useCoarsePointer(): boolean {
	const [coarse, setCoarse] = useState(() => window.matchMedia(QUERY).matches);

	useEffect(() => {
		const media = window.matchMedia(QUERY);
		const onChange = () => setCoarse(media.matches);
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, []);

	return coarse;
}
