import { describe, expect, it } from 'vitest';
import { gentle } from '../../src/lib/components/charts/curve';
import { bandPadding } from '../../src/lib/components/charts/series';

describe('the chart curve', () => {
	const draw = (points: [number, number][]) => {
		const drawn: string[] = [];
		const curve = gentle({
			moveTo: (x, y) => drawn.push(`M${x},${y}`),
			lineTo: (x, y) => drawn.push(`L${x},${y}`),
			bezierCurveTo: (...numbers) => drawn.push(`C${numbers.join(',')}`),
			closePath: () => drawn.push('Z')
		});
		curve.lineStart();
		for (const [x, y] of points) curve.point(x, y);
		curve.lineEnd();
		return drawn.join(' ');
	};

	it('passes through every point and leaves and enters each one level', () => {
		expect(draw([])).toBe('');
		expect(
			draw([
				[0, 1],
				[10, 0],
				[20, 0.5]
			])
		).toBe('M0,1 C3.5,1,6.5,0,10,0 C13.5,0,16.5,0.5,20,0.5');
	});

	it('closes an area along the same curve, as d3 drives it', () => {
		const drawn: string[] = [];
		const curve = gentle({
			moveTo: (x, y) => drawn.push(`M${x},${y}`),
			lineTo: (x, y) => drawn.push(`L${x},${y}`),
			bezierCurveTo: (...numbers) => drawn.push(`C${numbers.join(',')}`),
			closePath: () => drawn.push('Z')
		});
		curve.areaStart();
		curve.lineStart();
		curve.point(0, 1);
		curve.point(10, 0);
		curve.lineEnd();
		curve.lineStart();
		curve.point(10, 2);
		curve.point(0, 2);
		curve.lineEnd();
		curve.areaEnd();

		expect(drawn).toEqual(['M0,1', 'C3.5,1,6.5,0,10,0', 'L10,2', 'C6.5,2,3.5,2,0,2', 'Z']);
	});
});

describe('bandPadding', () => {
	it('keeps a column at 24px in a wide plot and never packs columns closer than a fifth', () => {
		expect(bandPadding(32 + 7 * 100, 7)).toBeCloseTo(0.76);
		expect(bandPadding(32 + 90 * 10, 90)).toBe(0.2);
		expect(bandPadding(0, 30)).toBe(0.2);
	});
});
