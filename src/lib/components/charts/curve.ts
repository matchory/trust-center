type PathContext = {
	moveTo(x: number, y: number): void;
	lineTo(x: number, y: number): void;
	bezierCurveTo(ax: number, ay: number, bx: number, by: number, x: number, y: number): void;
	closePath(): void;
};

const EASE = 0.35;

/**
 * The one curve every line and area is drawn with, as a d3 curve factory: each point is left and
 * entered level, so the line never rises above a peak or dips below a trough.
 */
export function gentle(context: PathContext) {
	let line = NaN;
	let started = false;
	let fromX = 0;
	let fromY = 0;
	return {
		areaStart: () => void (line = 0),
		areaEnd: () => void (line = NaN),
		lineStart: () => void (started = false),
		lineEnd() {
			if (line) context.closePath();
			line = 1 - line;
		},
		point(x: number, y: number) {
			if (!started) {
				started = true;
				if (line) context.lineTo(x, y);
				else context.moveTo(x, y);
			} else {
				const reach = (x - fromX) * EASE;
				context.bezierCurveTo(fromX + reach, fromY, x - reach, y, x, y);
			}
			fromX = x;
			fromY = y;
		}
	};
}
