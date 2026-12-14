// The club's piece — the TSB throw-up from the collection cover, cut into layers (public/piece/): the
// ring with the letters, the drips, the horns, the tape. When the app opens it is sprayed on the wall:
// the ring round, the letters pass by pass, then the paint runs down, the horns pop, the tape lands.
import { spray, type Stroke } from './spray';

const BASE = './piece/';
/** Layers: left, top, width, height in % of the piece (984 × 770 of the 1000 px cover). */
const LAYERS = {
    base: [0, 0, 100, 93.766],
    drips: [8.13, 73.117, 91.87, 26.883],
    horns: [28.862, 12.338, 40.65, 11.169],
    tape: [26.829, 63.506, 44.817, 12.078],
} as const;
/** The ring on the base layer (the canvas has its box): centre and radius in shares of it. */
const RING = { x: 0.4888, y: 0.5, r: 0.308 };
/** The base layer's width to height (984 × 722). */
const ASPECT = 984 / 722;

/** The nozzle's way over the base: once round the ring, then three passes over the letters. */
function piecePath(): Stroke[] {
    const path: Stroke[] = [];
    const ry = RING.r * ASPECT;
    for (let k = 0; k <= 44; k++) {
        const a = -Math.PI / 2 + (k / 40) * Math.PI * 2; // a little more than once round
        path.push([RING.x + Math.cos(a) * RING.r, RING.y + Math.sin(a) * ry, 0.05]);
    }
    const rows = [0.34, 0.48, 0.62];
    rows.forEach((y, i) => {
        const [a, b] = i % 2 ? [0.9, 0.08] : [0.08, 0.9];
        for (let k = 0; k <= 5; k++) path.push([a + ((b - a) * k) / 5, y + Math.sin(k * 1.7 + i) * 0.015, 0.085]);
    });
    // the splashes at the sides
    path.push([0.12, 0.66, 0.07], [0.04, 0.53, 0.06], [0.95, 0.55, 0.06], [0.9, 0.75, 0.06]);
    return path;
}

export interface Piece {
    el: HTMLElement;
    /** Sprays it on (or shows it at once when motion is off / the picture fails). */
    paint(calm: boolean): void;
}

export function makePiece(label: string): Piece {
    const el = document.createElement('div');
    el.className = 'piece';
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label);
    const layer = (name: keyof typeof LAYERS) => {
        const img = document.createElement('img');
        img.className = `p-${name}`;
        img.alt = '';
        img.decoding = 'async';
        img.src = `${BASE}${name}.webp`;
        const [l, t, w, h] = LAYERS[name];
        img.style.cssText = `left:${l}%;top:${t}%;width:${w}%;height:${h}%`;
        return img;
    };
    const base = layer('base');
    const canvas = document.createElement('canvas');
    canvas.className = 'p-spray';
    const [l, t, w, h] = LAYERS.base;
    canvas.style.cssText = `left:${l}%;top:${t}%;width:${w}%;height:${h}%`;
    el.append(base, canvas, layer('drips'), layer('horns'), layer('tape'));

    let started = false;
    return {
        el,
        paint(calm) {
            if (started) return;
            started = true;
            const show = () => el.classList.add('painted', 'still');
            if (calm) return show();
            void base.decode().then(
                () => {
                    el.classList.add('spraying');
                    const run = spray(canvas, base, { path: piecePath(), ms: 1250, settle: 320, density: 1 });
                    // the drips, horns and tape go off by CSS once the paint is on
                    void run.done.then(() => {
                        el.classList.remove('spraying');
                        el.classList.add('painted');
                    });
                },
                show,
            );
        },
    };
}
