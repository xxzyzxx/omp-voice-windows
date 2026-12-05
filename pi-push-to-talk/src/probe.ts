/**
 * Temporary key probe.
 *
 * Logs every sequence the terminal sends, so a binding can be chosen from
 * evidence instead of guessed. Enabled with PI_DICTATION_PROBE=1.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PROBE_LOG = path.join(os.tmpdir(), "pi-dictation-probe.log");

/** A raw terminal input listener that records the sequence and consumes nothing. */
export function probeInput(data: string): undefined {
	try {
		const hex = Buffer.from(data, "utf8").toString("hex");
		const printable = /^[\x20-\x7e]+$/.test(data) ? JSON.stringify(data) : "-";
		fs.appendFileSync(PROBE_LOG, `${new Date().toISOString()} hex=${hex} text=${printable}\n`);
	} catch {
		// A diagnostic must never break typing.
	}
	return undefined;
}
